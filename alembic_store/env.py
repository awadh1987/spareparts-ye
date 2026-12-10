from __future__ import annotations

import asyncio
import os
from logging.config import fileConfig

from sqlalchemy import pool
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_engine_from_config

from alembic import context

config = context.config
if config.config_file_name:
    fileConfig(config.config_file_name)


def _url() -> str:
    url = os.environ.get("SPMP_STORE_DATABASE_URL", "").strip()
    if not url:
        raise RuntimeError("SPMP_STORE_DATABASE_URL must be set explicitly for store migrations")
    if not (make_url(url).database or "").startswith("spmp_store_"):
        raise RuntimeError("Store Alembic tree only targets spmp_store_<slug> databases")
    return url


if config.attributes.get("connection") is None:
    config.set_main_option("sqlalchemy.url", _url().replace("%", "%%"))
target_metadata = None


def run_migrations_offline() -> None:
    context.configure(url=_url(), target_metadata=target_metadata, literal_binds=True, dialect_opts={"paramstyle": "named"})
    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    supplied = config.attributes.get("connection")
    if supplied is not None:
        do_run_migrations(supplied)
        return
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


def run_migrations_online() -> None:
    supplied = config.attributes.get("connection")
    if supplied is not None:
        do_run_migrations(supplied)
    else:
        if os.environ.get("SPMP_ALLOW_DIRECT_STORE_MIGRATIONS") != "1":
            raise RuntimeError("Direct store migrations require SPMP_ALLOW_DIRECT_STORE_MIGRATIONS=1")
        asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
