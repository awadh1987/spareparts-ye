#!/usr/bin/env python3
"""Apply the isolated-store Alembic tree in explicit, auditable batches.

This command intentionally refuses to run unless --execute is supplied, the
platform database is named `spmp_platform`, and each target DB starts with
`spmp_store_`. It never uses the legacy DATABASE_URL / alembic.ini.
"""
from __future__ import annotations

import argparse
import asyncio
import os
import re
import sys
import uuid
from collections.abc import Sequence
from pathlib import Path

from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from alembic import command

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

STORE_CONFIG = ROOT / "alembic_store.ini"
VALID_PHASES = ("EXPAND", "BACKFILL", "CONTRACT")


class EnvironmentSecretResolver:
    """Resolve only explicit env://NAME references; never log secret material."""

    async def __call__(self, secret_ref: str) -> str:
        if not secret_ref.startswith("env://"):
            raise ValueError("Store secret references must use env://NAME")
        name = secret_ref.removeprefix("env://")
        if not re.fullmatch(r"[A-Z][A-Z0-9_]{0,127}", name):
            raise ValueError("Invalid secret environment variable reference")
        value = os.environ.get(name)
        if not value:
            raise RuntimeError("Referenced store credential is unavailable")
        return value


def _arguments(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store-id", help="Migrate one registry store; default is all READY stores")
    parser.add_argument("--batch-size", type=int, default=10)
    parser.add_argument("--phase", choices=VALID_PHASES, default="EXPAND")
    parser.add_argument("--execute", action="store_true", help="Required acknowledgement to apply migrations")
    args = parser.parse_args(argv)
    if args.batch_size < 1:
        parser.error("--batch-size must be at least one")
    if not args.execute:
        parser.error("Refusing to run without --execute")
    return args


def _assert_platform_target(url_text: str) -> str:
    url = make_url(url_text)
    if url.drivername != "postgresql+asyncpg" or url.database != "spmp_platform":
        raise RuntimeError("SPMP_PLATFORM_DATABASE_URL must target the dedicated spmp_platform database")
    return url_text


async def _platform_engine() -> tuple[object, async_sessionmaker[AsyncSession]]:
    url = os.environ.get("SPMP_PLATFORM_DATABASE_URL", "").strip()
    if not url:
        raise RuntimeError("SPMP_PLATFORM_DATABASE_URL is required")
    engine = create_async_engine(_assert_platform_target(url), pool_pre_ping=True, pool_size=2, max_overflow=3)
    return engine, async_sessionmaker(engine, expire_on_commit=False)


async def _load_stores(
    factory: async_sessionmaker[AsyncSession], store_id: str | None
) -> list[dict[str, object]]:
    query = """
      SELECT store_id, schema_version FROM stores
      WHERE provisioning_state='READY' AND left(db_name,11)='spmp_store_'
    """
    params: dict[str, object] = {}
    if store_id:
        try:
            parsed_id = uuid.UUID(store_id)
        except ValueError as exc:
            raise RuntimeError("--store-id must be a UUID") from exc
        query += " AND store_id=:store_id"
        params["store_id"] = parsed_id
    query += " ORDER BY slug"
    async with factory() as session:
        rows = (await session.execute(text(query), params)).mappings().all()
    return [dict(row) for row in rows]


async def _record_start(
    factory: async_sessionmaker[AsyncSession], store_id: uuid.UUID, phase: str
) -> uuid.UUID:
    run_id = uuid.uuid4()
    async with factory() as session, session.begin():
        await session.execute(
            text("""
              INSERT INTO store_migration_runs
                (run_id,store_id,target_version,migration_phase,status,started_at)
              VALUES (:run_id,:store_id,'head',:phase,'RUNNING',now())
            """),
            {"run_id": run_id, "store_id": store_id, "phase": phase},
        )
    return run_id


async def _finish_run(
    factory: async_sessionmaker[AsyncSession],
    run_id: uuid.UUID,
    store_id: uuid.UUID,
    *,
    succeeded: bool,
    version: str | None = None,
    error_code: str | None = None,
) -> None:
    async with factory() as session, session.begin():
        await session.execute(
            text("""
              UPDATE store_migration_runs SET status=:status, error_message=:error,
                finished_at=now() WHERE run_id=:run_id
            """),
            {
                "status": "SUCCEEDED" if succeeded else "FAILED",
                "error": error_code,
                "run_id": run_id,
            },
        )
        if succeeded and version:
            await session.execute(
                text("UPDATE stores SET schema_version=:version, updated_at=now() WHERE store_id=:store_id"),
                {"version": version, "store_id": store_id},
            )


async def _upgrade_one(
    router,
    factory: async_sessionmaker[AsyncSession],
    store_id: uuid.UUID,
    phase: str,
) -> tuple[bool, str | None]:
    run_id = await _record_start(factory, store_id, phase)
    try:
        async with router.store_session(store_id) as (session, status):
            if status != "ACTIVE":
                raise RuntimeError("Store must be ACTIVE to migrate")
            async_connection = await session.connection()

            def apply(sync_connection) -> None:
                config = Config(str(STORE_CONFIG))
                config.attributes["connection"] = sync_connection
                command.upgrade(config, "head")

            await async_connection.run_sync(apply)
            revision = (
                await session.execute(text("SELECT version_num FROM alembic_version"))
            ).scalar_one()
        await _finish_run(factory, run_id, store_id, succeeded=True, version=str(revision))
        return True, str(revision)
    except Exception as exc:  # noqa: BLE001 - record only exception class, never DSN/details
        await _finish_run(
            factory,
            run_id,
            store_id,
            succeeded=False,
            error_code=type(exc).__name__,
        )
        return False, type(exc).__name__


async def _run(args: argparse.Namespace) -> int:
    from app.db.router import StoreConnectionRouter

    engine, factory = await _platform_engine()
    router = StoreConnectionRouter(
        factory,
        EnvironmentSecretResolver(),
        db_user=os.environ.get("SPMP_STORE_DB_USER", "spmp_store_user"),
    )
    try:
        stores = await _load_stores(factory, args.store_id)
        failures = 0
        for start in range(0, len(stores), args.batch_size):
            batch = stores[start : start + args.batch_size]
            for store in batch:
                store_id = store["store_id"]
                success, result = await _upgrade_one(router, factory, store_id, args.phase)  # type: ignore[arg-type]
                print(f"store {store_id}: {'upgraded' if success else 'failed'} ({result or 'unknown'})")
                failures += not success
        print(f"processed={len(stores)} failed={failures} phase={args.phase}")
        return 1 if failures else 0
    finally:
        await router.close_all()
        await engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    args = _arguments(argv)
    try:
        return asyncio.run(_run(args))
    except Exception as exc:  # noqa: BLE001 - no connection strings or provider values to stdout
        print(f"migration runner stopped ({type(exc).__name__})", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
