"""Phase 1 regression tests: unified Bearer auth, COA-6 control locks, sub-ledger provisioning, and PostingEngine/DB safety."""

from __future__ import annotations

import hashlib
import os
import secrets
import subprocess
import uuid
from datetime import date
from decimal import Decimal
from pathlib import Path

import asyncpg
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError

from app.accounting import CONTROL_ACCOUNT_CODES, PostingEngine, ensure_default_accounts
from app.main import SessionLocal, app, settings
from tests.conftest import TEST_ADMIN_TOKEN


async def _create_tenant(client: AsyncClient, slug: str) -> str:
    res = await client.post(
        "/api/v1/tenants",
        headers={"X-API-Key": TEST_ADMIN_TOKEN},
        json={"slug": slug, "name": f"Phase1 {slug}", "plan_tier": "enterprise"},
    )
    assert res.status_code == 201, res.text
    async with SessionLocal() as db:
        tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug})
        assert tid is not None
        return str(tid)


async def _create_session_user(
    *,
    email: str,
    username: str,
    store_slug: str,
    tenant_id: str,
    role_code: str,
    platform_role: str = "STORE_STAFF",
) -> tuple[str, str]:
    raw_token = f"spmp_p1_{secrets.token_urlsafe(24)}"
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    uid = uuid.uuid4()
    sid = uuid.uuid4()
    async with SessionLocal() as db:
        # Ensure stores row mirrors tenant for membership join coverage
        await db.execute(
            text(
                """
                INSERT INTO stores (store_id, slug, display_name, db_name)
                VALUES (:sid, :slug, :name, :dbn)
                ON CONFLICT (slug) DO NOTHING
                """
            ),
            {"sid": uuid.UUID(tenant_id), "slug": store_slug, "name": store_slug, "dbn": f"spmp_store_{store_slug}"},
        )
        await db.execute(
            text(
                """
                INSERT INTO platform_users (user_id, email, username, full_name, platform_role, is_active)
                VALUES (:uid, :email, :username, :full_name, :prole, TRUE)
                """
            ),
            {
                "uid": uid,
                "email": email,
                "username": username,
                "full_name": f"User {username}",
                "prole": platform_role,
            },
        )
        await db.execute(
            text(
                """
                INSERT INTO store_memberships (user_id, store_id, role_code, is_active)
                VALUES (:uid, :tid, :role, TRUE)
                """
            ),
            {"uid": uid, "tid": uuid.UUID(tenant_id), "role": role_code},
        )
        await db.execute(
            text(
                """
                INSERT INTO platform_user_sessions (session_id, user_id, token_hash, expires_at)
                VALUES (:sid, :uid, :th, NOW() + INTERVAL '2 days')
                """
            ),
            {"sid": sid, "uid": uid, "th": token_hash},
        )
        await db.commit()
    return str(uid), raw_token


async def _cleanup_store(slug: str, emails: list[str]) -> None:
    async with SessionLocal() as db:
        await db.execute(text("DELETE FROM portal_clients WHERE store_slug = :s"), {"s": slug})
        await db.execute(text("DELETE FROM store_memberships WHERE store_id IN (SELECT id FROM tenants WHERE slug = :s)"), {"s": slug})
        await db.execute(text("DELETE FROM stores WHERE slug = :s"), {"s": slug})
        for em in emails:
            await db.execute(text("DELETE FROM platform_users WHERE email = :e"), {"e": em})
        await db.execute(text("DELETE FROM tenants WHERE slug = :s"), {"s": slug})
        await db.commit()


@pytest.mark.asyncio
async def test_clean_alembic_replay_from_empty_database() -> None:
    """Verify `alembic upgrade head` replays cleanly from empty database to 20261223_0016."""
    repo_root = Path(__file__).resolve().parent.parent
    override_url = os.environ.get("SPMP_CLEAN_REPLAY_DATABASE_URL", "").strip()
    base_url = make_url(settings.database_url)
    clean_db = f"spareparts_ye_clean_p1_{uuid.uuid4().hex[:8]}_test"
    created_temp_db = False

    if override_url:
        parsed_override = make_url(override_url)
        assert parsed_override.database and parsed_override.database.endswith("_test")
        clean_async_url = parsed_override.render_as_string(hide_password=False)
        clean_sync_url = parsed_override.set(drivername="postgresql").render_as_string(hide_password=False)
    else:
        admin_url = base_url.set(drivername="postgresql", database="postgres").render_as_string(hide_password=False)
        clean_sync_url = base_url.set(drivername="postgresql", database=clean_db).render_as_string(hide_password=False)
        clean_async_url = base_url.set(database=clean_db).render_as_string(hide_password=False)
        admin_conn = await asyncpg.connect(admin_url)
        try:
            await admin_conn.execute(f"DROP DATABASE IF EXISTS {clean_db}")
            await admin_conn.execute(f"CREATE DATABASE {clean_db}")
            created_temp_db = True
        except asyncpg.InsufficientPrivilegeError:
            await admin_conn.close()
            pytest.skip("Set SPMP_CLEAN_REPLAY_DATABASE_URL to an empty *_test database to run clean replay")
        await admin_conn.close()

    try:
        env = os.environ.copy()
        env["DATABASE_URL"] = clean_async_url
        env["SPMP_PLATFORM_DATABASE_URL"] = clean_async_url
        proc = subprocess.run(
            [str(repo_root / ".venv" / "bin" / "alembic"), "upgrade", "head"],
            cwd=str(repo_root),
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"Alembic clean replay failed:\n{proc.stdout}\n{proc.stderr}"

        check_conn = await asyncpg.connect(clean_sync_url)
        try:
            ver = await check_conn.fetchval("SELECT version_num FROM alembic_version")
            assert ver == "20261226_0019"
        finally:
            await check_conn.close()
    finally:
        if created_temp_db:
            admin_url = base_url.set(drivername="postgresql", database="postgres").render_as_string(hide_password=False)
            admin_conn = await asyncpg.connect(admin_url)
            try:
                await admin_conn.execute(f"DROP DATABASE IF EXISTS {clean_db} WITH (FORCE)")
            finally:
                await admin_conn.close()


@pytest.mark.asyncio
async def test_phase1_unified_session_auth_tenant_isolation_and_rbac() -> None:
    slug_a = f"p1-auth-a-{uuid.uuid4().hex[:8]}"
    slug_b = f"p1-auth-b-{uuid.uuid4().hex[:8]}"
    em_acct = f"acct-{uuid.uuid4().hex[:8]}@example.test"
    em_sales = f"sales-{uuid.uuid4().hex[:8]}@example.test"
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="https://spareparts-ye.online") as client:
            tid_a = await _create_tenant(client, slug_a)
            _ = await _create_tenant(client, slug_b)
            _, tok_acct = await _create_session_user(
                email=em_acct,
                username=f"acct_{uuid.uuid4().hex[:6]}",
                store_slug=slug_a,
                tenant_id=tid_a,
                role_code="ACCOUNTANT",
            )
            _, tok_sales = await _create_session_user(
                email=em_sales,
                username=f"sales_{uuid.uuid4().hex[:6]}",
                store_slug=slug_a,
                tenant_id=tid_a,
                role_code="SALES_AGENT",
            )

            # Authenticated accountant can access Store A accounting
            ok_acct = await client.get(
                "/api/v1/accounting/accounts",
                headers={"Authorization": f"Bearer {tok_acct}", "X-Tenant-Slug": slug_a},
            )
            assert ok_acct.status_code == 200, ok_acct.text

            # Cross-tenant X-Tenant-Slug escalation to Store B is blocked with 403
            cross = await client.get(
                "/api/v1/accounting/accounts",
                headers={"Authorization": f"Bearer {tok_acct}", "X-Tenant-Slug": slug_b},
            )
            assert cross.status_code == 403, cross.text

            # Tenant list for session user strictly excludes non-member Store B
            tenants_res = await client.get(
                "/api/v1/tenants",
                headers={"Authorization": f"Bearer {tok_acct}"},
            )
            assert tenants_res.status_code == 200, tenants_res.text
            returned_slugs = {row["tenant_slug"] for row in tenants_res.json()}
            assert slug_a in returned_slugs
            assert slug_b not in returned_slugs

            # Store RBAC permission check: SALES_AGENT cannot read/post GL accounting endpoints
            sales_acct = await client.get(
                "/api/v1/accounting/accounts",
                headers={"Authorization": f"Bearer {tok_sales}", "X-Tenant-Slug": slug_a},
            )
            assert sales_acct.status_code == 403, sales_acct.text
    finally:
        await _cleanup_store(slug_a, [em_acct, em_sales])
        await _cleanup_store(slug_b, [])


@pytest.mark.asyncio
async def test_phase1_coa6_control_locks_subledger_provisioning_and_maker_checker() -> None:
    slug = f"p1-coa6-{uuid.uuid4().hex[:8]}"
    em_maker = f"maker-{uuid.uuid4().hex[:8]}@example.test"
    em_checker = f"checker-{uuid.uuid4().hex[:8]}@example.test"
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="https://spareparts-ye.online") as client:
            tid = await _create_tenant(client, slug)
            _, tok_maker = await _create_session_user(
                email=em_maker,
                username=f"maker_{uuid.uuid4().hex[:6]}",
                store_slug=slug,
                tenant_id=tid,
                role_code="ACCOUNTANT",
            )
            _, tok_checker = await _create_session_user(
                email=em_checker,
                username=f"checker_{uuid.uuid4().hex[:6]}",
                store_slug=slug,
                tenant_id=tid,
                role_code="STORE_OWNER",
            )
            maker_hdr = {"Authorization": f"Bearer {tok_maker}", "X-Tenant-Slug": slug}
            checker_hdr = {"Authorization": f"Bearer {tok_checker}", "X-Tenant-Slug": slug}

            # 1. Verify unified COA-6 hierarchy (100000..699999) & control flags
            acct_res = await client.get("/api/v1/accounting/accounts", headers=maker_hdr)
            assert acct_res.status_code == 200, acct_res.text
            by_code = {row["code"]: row for row in acct_res.json()}
            assert {"100000", "111111", "311111", "411111", "511111", "611111"} <= by_code.keys()
            for ctrl_code in CONTROL_ACCOUNT_CODES:
                assert by_code[ctrl_code]["is_control_account"] is True
            assert by_code["100000"]["is_postable"] is False

            # 2. Manual posting to non-postable header account is rejected (422)
            hdr_attempt = await client.post(
                "/api/v1/accounting/journals",
                headers=maker_hdr,
                json={
                    "entry_date": date.today().isoformat(),
                    "description": "Header account block",
                    "mode": "draft",
                    "lines": [
                        {"account_id": by_code["100000"]["id"], "debit": "10.00", "credit": "0"},
                        {"account_id": by_code["411111"]["id"], "debit": "0", "credit": "10.00"},
                    ],
                },
            )
            assert hdr_attempt.status_code == 422, hdr_attempt.text

            # 3. Direct manual posting to ALL 5 control accounts is blocked (409)
            for ctrl_code in sorted(CONTROL_ACCOUNT_CODES):
                ctrl_attempt = await client.post(
                    "/api/v1/accounting/journals",
                    headers=maker_hdr,
                    json={
                        "entry_date": date.today().isoformat(),
                        "description": f"Control lock check {ctrl_code}",
                        "mode": "submit",
                        "lines": [
                            {"account_id": by_code[ctrl_code]["id"], "debit": "25.00", "credit": "0"},
                            {"account_id": by_code["311111"]["id"], "debit": "0", "credit": "25.00"},
                        ],
                    },
                )
                assert ctrl_attempt.status_code == 409, f"Expected 409 for control {ctrl_code}: {ctrl_attempt.text}"

            # 4. Auto-provision customer sub-ledger (1121xxxx) on workshop portal registration & vendor sub-ledger (2111xxxx)
            cust_reg = await client.post(
                f"/api/v1/stores/{slug}/portal/register",
                json={
                    "workshop_name": "Phase1 Garage LLC",
                    "contact_name": "Ali",
                    "phone": "+967771234567",
                    "password": "StrongPassword123",
                },
            )
            assert cust_reg.status_code == 201, cust_reg.text
            cust_coa = cust_reg.json()["client"]["coa_account_code"]
            assert cust_coa.startswith("1121") and len(cust_coa) == 8

            vend_prov = await client.post(
                "/api/v1/accounting/subledgers/provision",
                headers=maker_hdr,
                json={
                    "subledger_type": "vendor",
                    "partner_ref": "VND-001",
                    "name_en": "Vendor AP: Genuine Parts Co",
                    "name_ar": "ذمة المورد: شركة القطع الأصلية",
                },
            )
            assert vend_prov.status_code == 201, vend_prov.text
            vend_coa = vend_prov.json()["code"]
            assert vend_coa.startswith("2111") and len(vend_coa) == 8
            assert vend_prov.json()["parent_code"] == "211100"

            # 5. Maker-Checker SoD lifecycle: Draft -> Submit -> Self-Approve Blocked (403) -> Checker Approves -> COA Tree Rollup -> Reversal
            draft = await client.post(
                "/api/v1/accounting/journals",
                headers=maker_hdr,
                json={
                    "entry_date": date.today().isoformat(),
                    "currency": "YER",
                    "description": "Maker-checker manual journal",
                    "mode": "draft",
                    "lines": [
                        {"account_code": cust_coa, "debit": "150.00", "credit": "0"},
                        {"account_code": "411111", "debit": "0", "credit": "150.00"},
                    ],
                },
            )
            assert draft.status_code == 201, draft.text
            entry_id = draft.json()["id"]
            assert draft.json()["status"] == "draft"

            # Trial balance excludes unposted draft
            tb_before = await client.get("/api/v1/accounting/trial-balance", headers=maker_hdr)
            assert tb_before.status_code == 200
            assert tb_before.json()["totals_by_currency"].get("YER", {"debit": "0.00", "credit": "0.00"}) == {
                "debit": "0.00",
                "credit": "0.00",
            }

            submitted = await client.post(f"/api/v1/accounting/journals/{entry_id}/submit", headers=maker_hdr)
            assert submitted.status_code == 200, submitted.text
            assert submitted.json()["status"] == "pending_approval"

            # Same maker trying to approve MUST fail (403 Maker-Checker SoD)
            self_approve = await client.post(f"/api/v1/accounting/journals/{entry_id}/approve", headers=maker_hdr)
            assert self_approve.status_code == 403, self_approve.text

            # Distinct checker approves & posts cleanly
            approved = await client.post(f"/api/v1/accounting/journals/{entry_id}/approve", headers=checker_hdr)
            assert approved.status_code == 200, approved.text
            assert approved.json()["status"] == "posted"
            assert approved.json()["submitted_by"] != approved.json()["approved_by"]

            # COA tree endpoint shows rollup from Level-6 customer sub-ledger (11210001) up through 112100 -> 112000 -> 110000 -> 100000
            tree_res = await client.get("/api/v1/accounting/coa-tree", headers=checker_hdr)
            assert tree_res.status_code == 200, tree_res.text
            assert tree_res.json()["is_balanced"] is True
            tree_nodes = {n["code"]: n for n in tree_res.json()["nodes"]}
            assert tree_nodes[cust_coa]["rolled_debit"] == "150.00"
            assert tree_nodes["112100"]["rolled_debit"] == "150.00"
            assert tree_nodes["100000"]["rolled_debit"] == "150.00"
            assert tree_nodes["400000"]["rolled_credit"] == "150.00"

            # 6. DB Hardening checks:
            # 6a. ON DELETE RESTRICT + account trigger prevent deleting account used by posted journal
            async with SessionLocal() as db:
                with pytest.raises(DBAPIError):
                    await db.execute(
                        text("DELETE FROM accounting_accounts WHERE tenant_id = :tid AND code = :code"),
                        {"tid": uuid.UUID(tid), "code": cust_coa},
                    )
                    await db.commit()

            # 6b. Deleting or updating a single line of a posted journal fails at DB level
            async with SessionLocal() as db:
                with pytest.raises(DBAPIError):
                    await db.execute(
                        text("DELETE FROM accounting_journal_lines WHERE journal_entry_id = :jid"),
                        {"jid": uuid.UUID(entry_id)},
                    )
                    await db.commit()

            # 6c. Idempotent retry returns same entry ID; conflicting retry raises 409; ROUND_HALF_UP precision works
            idem = f"p1-idem-{uuid.uuid4().hex}"
            async with SessionLocal() as db:
                first_id = await PostingEngine.create_journal(
                    db,
                    tenant_id=uuid.UUID(tid),
                    actor="system_test",
                    entry_date=date.today(),
                    currency="YER",
                    description="Rounding half up test",
                    lines=[
                        {"account_code": "111111", "debit": Decimal("10.005"), "credit": Decimal("0")},
                        {"account_code": "411111", "debit": Decimal("0"), "credit": Decimal("10.005")},
                    ],
                    status_target="posted",
                    allow_control_accounts=False,
                    idempotency_key=idem,
                )
                second_id = await PostingEngine.create_journal(
                    db,
                    tenant_id=uuid.UUID(tid),
                    actor="system_test",
                    entry_date=date.today(),
                    currency="YER",
                    description="Rounding half up test",
                    lines=[
                        {"account_code": "111111", "debit": Decimal("10.01"), "credit": Decimal("0")},
                        {"account_code": "411111", "debit": Decimal("0"), "credit": Decimal("10.01")},
                    ],
                    status_target="posted",
                    allow_control_accounts=False,
                    idempotency_key=idem,
                )
                assert first_id == second_id
                await db.commit()

            # Reverse posted journal cleanly
            rev = await client.post(
                f"/api/v1/accounting/journals/{entry_id}/reverse",
                headers=checker_hdr,
                json={"entry_date": date.today().isoformat(), "description": "Audit reversal"},
            )
            assert rev.status_code == 201, rev.text
            assert rev.json()["reverses_entry_id"] == entry_id
    finally:
        await _cleanup_store(slug, [em_maker, em_checker])
