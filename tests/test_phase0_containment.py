from __future__ import annotations

import hashlib
import uuid
from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, OperationalError
from starlette.requests import Request

import app.db.router as router_module
from app.accounting import post_journal_entry
from app.db.router import StoreConnectionRouter, StoreUnavailableError, is_domain_sql_rejection
from app.isolated.catalog_orders import list_buyer_orders
from app.isolated.workers import is_isolated_topology_ready, worker_loop
from app.main import SessionLocal, app
from tests.conftest import TEST_ADMIN_TOKEN, TEST_STAFF_TOKEN, assert_safe_test_database_url


def test_conftest_database_guard_blocks_live_and_non_test_urls() -> None:
    for unsafe_url in (
        "",
        "postgresql+asyncpg://spareparts:pw@127.0.0.1:5432/spareparts_ye",
        "postgresql+asyncpg://spareparts:pw@127.0.0.1:5432/spmp_platform",
        "postgresql+asyncpg://user:pw@127.0.0.1:5432/eventledger_prod",
        "postgresql+asyncpg://user:pw@127.0.0.1:5432/trading_ye_prod",
        "postgresql+asyncpg://user:pw@127.0.0.1:5432/uas_qat_prod",
        "postgresql+asyncpg://spareparts:pw@10.0.0.5:5432/spareparts_ye_test",
        "sqlite+aiosqlite:///tmp/local.db",
        "postgresql+asyncpg://spareparts:pw@127.0.0.1:5432/prod_mirror",
    ):
        with pytest.raises(pytest.UsageError):
            assert_safe_test_database_url(unsafe_url)

    valid = "postgresql+asyncpg://spareparts:pw@127.0.0.1:5432/spareparts_ye_test"
    assert assert_safe_test_database_url(valid) == valid


@pytest.mark.asyncio
async def test_circuit_breaker_ignores_integrity_and_period_lock_rejections(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def resolve(_: str) -> str:
        return "unit-test-password"

    router = StoreConnectionRouter(
        object(),  # type: ignore[arg-type]
        resolve,
        circuit_failure_threshold=2,
        circuit_cooldown_seconds=30.0,
    )
    store_id = uuid.uuid4()

    class _FakeBegin:
        async def __aenter__(self):
            return None

        async def __aexit__(self, exc_type, exc, tb):
            return False

    class _FakeSession:
        def begin(self):
            return _FakeBegin()

    class _FakeSessionCtx:
        async def __aenter__(self):
            return _FakeSession()

        async def __aexit__(self, exc_type, exc, tb):
            return False

    class _FakeEntry:
        secret_ref = "env://TEST_SECRET"
        created_at = 9999999999.0
        session_maker = lambda self: _FakeSessionCtx()  # noqa: E731

    monkeypatch.setattr(router, "_fetch_store_routing", AsyncMock(return_value={"status": "ACTIVE"}))
    monkeypatch.setattr(router, "_get_or_create_entry", AsyncMock(return_value=_FakeEntry()))

    class _PeriodLockOrig(Exception):
        sqlstate = "55000"

    assert is_domain_sql_rejection(_PeriodLockOrig("period locked")) is True

    # Multiple domain/integrity/lock rejections must NOT trip the circuit breaker.
    for _ in range(5):
        with pytest.raises(IntegrityError):
            async with router.store_session(store_id):
                raise IntegrityError("INSERT ...", {}, Exception("duplicate"))

    router._check_circuit(store_id)
    assert store_id not in router._circuits

    # Actual connectivity / catalog failure MUST count toward opening the circuit.
    class _MissingCatalogOrig(Exception):
        sqlstate = "3D000"

    for _ in range(2):
        with pytest.raises(StoreUnavailableError):
            async with router.store_session(store_id):
                raise OperationalError("SELECT 1", {}, _MissingCatalogOrig("3D000"))

    with pytest.raises(StoreUnavailableError):
        router._check_circuit(store_id)


@pytest.mark.asyncio
async def test_isolated_worker_gates_cleanly_when_topology_unprovisioned() -> None:
    class _BrokenPlatformCtx:
        async def __aenter__(self):
            return SimpleNamespace(
                execute=AsyncMock(side_effect=RuntimeError("unprovisioned"))
            )

        async def __aexit__(self, exc_type, exc, tb):
            return False

    ready = await is_isolated_topology_ready(lambda: _BrokenPlatformCtx())
    assert ready is False
    # worker_loop must return immediately rather than crashing in a 2s loop.
    await worker_loop(lambda: _BrokenPlatformCtx(), object())


@pytest.mark.asyncio
async def test_catalog_orders_list_does_not_await_sync_platform_factory() -> None:
    token = "phase0-buyer-token-" + uuid.uuid4().hex
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    buyer_id = uuid.uuid4()

    class _MappingsResult:
        def all(self):
            return []

    class _FakeExecResult:
        def __init__(self, row=None):
            self._row = row

        def first(self):
            return self._row

        def mappings(self):
            return _MappingsResult()

    class _FakeDb:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def execute(self, sql, params=None):
            text_sql = str(sql)
            if "platform_user_sessions" in text_sql:
                assert params and params["token_hash"] == token_hash
                return _FakeExecResult((buyer_id,))
            return _FakeExecResult(None)

    def sync_factory():
        return _FakeDb()

    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/v1/orders",
        "headers": [(b"authorization", f"Bearer {token}".encode())],
        "app": SimpleNamespace(state=SimpleNamespace(platform_session_factory=sync_factory)),
    }
    request = Request(scope)

    res = await list_buyer_orders(
        request=request,
        page=1,
        page_size=20,
        x_tenant_slug=None,
        legacy_db=None,
        factory=sync_factory,
    )
    assert res == {"items": [], "page": 1, "pageSize": 20}


@pytest.mark.asyncio
async def test_public_verify_gl_posted_reflects_real_balanced_unreversed_journal() -> None:
    slug = f"p0-ver-{uuid.uuid4().hex[:8]}"
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
    ) as client:
        try:
            tenant_res = await client.post(
                "/api/v1/tenants",
                headers={"X-API-Key": TEST_ADMIN_TOKEN},
                json={"slug": slug, "name": "Phase0 Verify Co", "plan_tier": "pro"},
            )
            assert tenant_res.status_code == 201, tenant_res.text

            wh_res = await client.get("/api/v1/warehouses", headers=staff_headers)
            assert wh_res.status_code == 200, wh_res.text
            warehouses = wh_res.json()
            if not warehouses:
                create_wh = await client.post(
                    "/api/v1/warehouses",
                    headers=staff_headers,
                    json={"code": "WH-MAIN", "name": "Main Warehouse"},
                )
                assert create_wh.status_code in (200, 201), create_wh.text
                wh_id = create_wh.json()["id"]
            else:
                wh_id = warehouses[0]["id"]

            part_res = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": f"P0-SKU-{uuid.uuid4().hex[:6]}",
                    "oem_part_number": f"OEM-{uuid.uuid4().hex[:6]}",
                    "name": "Phase 0 Filter",
                    "vertical": "auto_vehicle",
                    "condition_grade": "oem",
                    "currency": "YER",
                    "unit_price": "1500.00",
                },
            )
            assert part_res.status_code == 201, part_res.text
            part_id = part_res.json()["id"]

            adj_res = await client.post(
                "/api/v1/stock/adjust",
                headers=staff_headers,
                json={
                    "warehouse_id": wh_id,
                    "part_id": part_id,
                    "delta_qty": 10,
                    "reason": "Phase 0 opening stock",
                },
            )
            assert adj_res.status_code in (200, 201), adj_res.text

            order_res = await client.post(
                "/api/v1/orders",
                headers=staff_headers,
                json={
                    "currency": "YER",
                    "customer_name": "Test Buyer",
                    "customer_phone": "+967770000111",
                    "items": [{"part_id": part_id, "quantity": 1}],
                },
            )
            assert order_res.status_code == 201, order_res.text
            order = order_res.json()
            order_id = order["id"]
            order_number = order["order_number"]

            # Confirm the order; no GL journal has been posted yet.
            conf_res = await client.patch(
                f"/api/v1/orders/{order_id}/status",
                headers=staff_headers,
                json={"status": "confirmed"},
            )
            assert conf_res.status_code == 200, conf_res.text

            verify_before = await client.get(
                f"/api/v1/public/verify/{order_number}",
                params={"store_slug": slug},
            )
            assert verify_before.status_code == 200, verify_before.text
            assert verify_before.json()["gl_posted"] is False

            # Post a balanced journal linked to this order -> gl_posted becomes True.
            acct_res = await client.get("/api/v1/accounting/accounts", headers=staff_headers)
            assert acct_res.status_code == 200
            accts = {r["code"]: r["id"] for r in acct_res.json()}

            async with SessionLocal() as db:
                tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug})
                journal_uuid = await post_journal_entry(
                    db,
                    tenant_id=tid,
                    actor="staff",
                    entry_date=date.today(),
                    currency="YER",
                    description=f"Invoice posting for {order_number}",
                    lines=[
                        {
                            "account_id": uuid.UUID(accts["112100"]),
                            "debit": Decimal("1500.00"),
                            "credit": Decimal("0.00"),
                        },
                        {
                            "account_id": uuid.UUID(accts["411111"]),
                            "debit": Decimal("0.00"),
                            "credit": Decimal("1500.00"),
                        },
                    ],
                    source_type="order",
                    source_id=str(order_id),
                )
                await db.commit()
                journal_id = str(journal_uuid)

            verify_posted = await client.get(
                f"/api/v1/public/verify/{order_number}",
                params={"store_slug": slug},
            )
            assert verify_posted.status_code == 200
            assert verify_posted.json()["gl_posted"] is True

            # Reverse the journal -> gl_posted must revert to False.
            rev_res = await client.post(
                f"/api/v1/accounting/journals/{journal_id}/reverse",
                headers=staff_headers,
                json={
                    "entry_date": date.today().isoformat(),
                    "description": "Phase 0 verification test",
                },
            )
            assert rev_res.status_code == 201, rev_res.text

            verify_reversed = await client.get(
                f"/api/v1/public/verify/{order_number}",
                params={"store_slug": slug},
            )
            assert verify_reversed.status_code == 200
            assert verify_reversed.json()["gl_posted"] is False
        finally:
            async with SessionLocal() as db:
                tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug})
                if tid is not None:
                    await db.execute(
                        text("SELECT set_config('spmp.tenant_teardown', CAST(:tid AS TEXT), true)"),
                        {"tid": str(tid)},
                    )
                await db.execute(
                    text(
                        "DELETE FROM orders WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :s)"
                    ),
                    {"s": slug},
                )
                await db.execute(
                    text("DELETE FROM saas_payments WHERE tenant_slug = :s"), {"s": slug}
                )
                await db.execute(text("DELETE FROM tenants WHERE slug = :s"), {"s": slug})
                await db.commit()


@pytest.mark.asyncio
async def test_backups_reset_blocked_when_posted_gl_entries_exist() -> None:
    slug = f"p0rst-{uuid.uuid4().hex[:8]}"
    username = f"p0u_{uuid.uuid4().hex[:8]}"
    email = f"{username}@example.com"
    password = "TestPassword99!"
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
    ) as client:
        try:
            reg = await client.post(
                "/api/v1/public/stores/instant-provision",
                json={
                    "slug": slug,
                    "brand_name_ar": "متجر اختبار التصفير",
                    "brand_name_en": "Phase0 Reset Guard Store",
                    "owner_name": "Phase0 Owner",
                    "email": email,
                    "username": username,
                    "password": password,
                },
            )
            assert reg.status_code == 201, reg.text

            login = await client.post(
                "/api/v1/auth/login",
                json={"identifier": email, "password": password},
            )
            assert login.status_code == 200, login.text
            bearer = login.json()["access_token"]

            acct_res = await client.get("/api/v1/accounting/accounts", headers=staff_headers)
            assert acct_res.status_code == 200
            accts = {r["code"]: r["id"] for r in acct_res.json()}

            jrn_res = await client.post(
                "/api/v1/accounting/journals",
                headers=staff_headers,
                json={
                    "entry_date": date.today().isoformat(),
                    "currency": "YER",
                    "description": "Posted GL guard test",
                    "lines": [
                        {"account_id": accts["111111"], "debit": "500.00", "credit": "0.00"},
                        {"account_id": accts["311111"], "debit": "0.00", "credit": "500.00"},
                    ],
                },
            )
            assert jrn_res.status_code == 201, jrn_res.text

            reset_res = await client.post(
                f"/api/v1/stores/{slug}/backups/reset",
                headers={"Authorization": f"Bearer {bearer}"},
                json={"confirm": True, "mode": "transactions_only"},
            )
            assert reset_res.status_code == 409, reset_res.text

            # Confirm the journal count remained untouched
            async with SessionLocal() as db:
                count = await db.scalar(
                    text("""
                        SELECT COUNT(*) FROM accounting_journal_entries j
                        JOIN tenants t ON t.id = j.tenant_id
                        WHERE t.slug = :s
                    """),
                    {"s": slug},
                )
                assert count == 1
        finally:
            async with SessionLocal() as db:
                tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug})
                if tid is not None:
                    await db.execute(
                        text("SELECT set_config('spmp.tenant_teardown', CAST(:tid AS TEXT), true)"),
                        {"tid": str(tid)},
                    )
                await db.execute(
                    text("DELETE FROM store_memberships WHERE store_id IN (SELECT store_id FROM stores WHERE slug = :s)"),
                    {"s": slug},
                )
                await db.execute(text("DELETE FROM stores WHERE slug = :s"), {"s": slug})
                await db.execute(text("DELETE FROM platform_users WHERE email = :e"), {"e": email})
                await db.execute(text("DELETE FROM governance_audit_log WHERE entity_id = :s"), {"s": slug})
                await db.execute(text("DELETE FROM tenants WHERE slug = :s"), {"s": slug})
                await db.commit()
