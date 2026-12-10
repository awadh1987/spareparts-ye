from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

import app.db.router as router_module
from app.db.migration_sql import split_sql_script
from app.db.router import StoreConnectionRouter, StoreUnavailableError


class _FakeEngine:
    def __init__(self) -> None:
        self.dispose = AsyncMock()


def _meta(secret_ref: str = "env://TEST_STORE_SECRET") -> dict[str, object]:
    return {
        "status": "ACTIVE",
        "provisioning_state": "READY",
        "db_name": "spmp_test_store",
        "db_host": "127.0.0.1",
        "db_port": 5432,
        "db_secret_ref": secret_ref,
    }


def _router(**kwargs: object) -> StoreConnectionRouter:
    async def resolve(_: str) -> str:
        return "unit-test-password"

    return StoreConnectionRouter(object(), resolve, **kwargs)  # type: ignore[arg-type]


def test_ordered_dict_lru_evicts_least_recently_used_and_disposes(monkeypatch: pytest.MonkeyPatch) -> None:
    engines: list[_FakeEngine] = []

    def create_engine(*args: object, **kwargs: object) -> _FakeEngine:
        engine = _FakeEngine()
        engines.append(engine)
        return engine

    monkeypatch.setattr(router_module, "create_async_engine", create_engine)
    monkeypatch.setattr(router_module, "async_sessionmaker", lambda engine, **kwargs: object())
    router = _router(max_pools=2)
    store_a, store_b, store_c = uuid4(), uuid4(), uuid4()

    async def scenario() -> None:
        await router._get_or_create_entry(store_a, _meta())
        await router._get_or_create_entry(store_b, _meta())
        await router._get_or_create_entry(store_a, _meta())  # A becomes most-recently-used.
        assert await router.pool_store_ids() == (store_b, store_a)
        await router._get_or_create_entry(store_c, _meta())
        assert await router.pool_store_ids() == (store_a, store_c)
        engines[1].dispose.assert_awaited_once()
        await router.close_all()
        assert all(engine.dispose.await_count == 1 for engine in engines)

    asyncio.run(scenario())


def test_ttl_and_secret_rotation_dispose_stale_engines(monkeypatch: pytest.MonkeyPatch) -> None:
    engines: list[_FakeEngine] = []
    monkeypatch.setattr(router_module, "create_async_engine", lambda *a, **k: engines.append(_FakeEngine()) or engines[-1])
    monkeypatch.setattr(router_module, "async_sessionmaker", lambda engine, **kwargs: object())
    router = _router(engine_ttl_seconds=10)
    store_id = uuid4()

    async def scenario() -> None:
        old = await router._get_or_create_entry(store_id, _meta())
        old.created_at -= 11
        await router._get_or_create_entry(store_id, _meta())
        engines[0].dispose.assert_awaited_once()
        await router._get_or_create_entry(store_id, _meta("env://ROTATED_SECRET"))
        engines[1].dispose.assert_awaited_once()
        await router.invalidate(store_id)
        engines[2].dispose.assert_awaited_once()

    asyncio.run(scenario())


def test_circuit_breaker_opens_after_threshold_and_invalidation_resets() -> None:
    router = _router(circuit_failure_threshold=2, circuit_cooldown_seconds=60)
    store_id = uuid4()
    router._record_failure(store_id)
    router._check_circuit(store_id)
    router._record_failure(store_id)
    with pytest.raises(StoreUnavailableError):
        router._check_circuit(store_id)

    async def scenario() -> None:
        await router.invalidate(store_id)
        router._check_circuit(store_id)

    asyncio.run(scenario())


def test_router_uses_url_create_and_caps_default_pool(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, object] = {}
    engine = _FakeEngine()

    async def resolve(_: str) -> str:
        return "p@ss:word"

    def create_engine(url: object, **kwargs: object) -> _FakeEngine:
        captured["url"] = url
        captured.update(kwargs)
        return engine

    monkeypatch.setattr(router_module, "create_async_engine", create_engine)
    monkeypatch.setattr(router_module, "async_sessionmaker", lambda engine, **kwargs: object())
    router = StoreConnectionRouter(object(), resolve)  # type: ignore[arg-type]

    async def scenario() -> None:
        await router._get_or_create_entry(uuid4(), _meta())
        assert captured["pool_size"] == 2
        assert captured["max_overflow"] == 3
        assert "p@ss:word" not in repr(captured["url"])
        assert captured["connect_args"]["server_settings"]["statement_timeout"] == "15000"  # type: ignore[index]

    asyncio.run(scenario())


def test_migration_sql_splitter_keeps_function_bodies_atomic() -> None:
    script = """
    CREATE TABLE example (value text DEFAULT 'a;b');
    CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE NOTICE 'x;y'; RETURN NEW; END $$;
    DO $$ BEGIN EXECUTE 'CREATE INDEX i ON example(value)'; END $$;
    """
    statements = split_sql_script(script)
    assert len(statements) == 3
    assert "NOTICE 'x;y'" in statements[1]
    assert statements[2].startswith("DO $$")
