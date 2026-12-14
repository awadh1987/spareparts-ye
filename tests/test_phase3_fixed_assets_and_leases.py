"""Phase 3 end-to-end regression tests:
IAS 16 Fixed Assets & Straight-Line Depreciation (penny-exact final-month true-up, idempotency,
acquisition capitalization, Balance Sheet tie-out, immutability trigger),
IFRS 16 Leases (PV lease liability, ROU asset, schedule tie-out, sequential posting, idempotency),
Locked Accounting Period enforcement (409), and Multi-Tenant + RBAC isolation.
"""

from __future__ import annotations

import uuid
from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.main import SessionLocal, app
from tests.conftest import TEST_STAFF_TOKEN
from tests.test_phase3_treasury_tax_closing_controls import (
    _cleanup_phase3_tenant,
    _create_phase3_tenant,
    _create_session_staff,
)


@pytest.mark.asyncio
async def test_phase3_ias16_fixed_assets_and_ifrs16_leases_lifecycle() -> None:
    slug = f"p3-fa-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        await _create_phase3_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            # Create a cost center for attribution
            cc_res = await client.post(
                f"/api/v1/stores/{slug}/erp/cost-centers",
                headers=headers,
                json={
                    "code": "WH-OPS",
                    "name_ar": "تشغيل المستودع",
                    "name_en": "Warehouse Ops",
                    "center_type": "WAREHOUSE",
                },
            )
            assert cc_res.status_code == 201, cc_res.text
            cc_id = cc_res.json()["id"]

            # 1. Register IAS 16 Fixed Asset: 1000.00 cost, 0.00 salvage, 3-month life -> 333.33, 333.33, 333.34
            fa_res = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets",
                headers=headers,
                json={
                    "asset_code": "FA-GEN-01",
                    "name_ar": "مولد احتياطي",
                    "name_en": "Backup Generator",
                    "asset_category": "GENERATOR",
                    "acquisition_date": "2026-01-10",
                    "currency_code": "YER",
                    "acquisition_cost": "1000.00",
                    "salvage_value": "0.00",
                    "useful_life_months": 3,
                    "cost_center_id": cc_id,
                    "post_acquisition_journal": True,
                },
            )
            assert fa_res.status_code == 201, fa_res.text
            fa = fa_res.json()
            assert fa["net_book_value"] == "1000.00"
            assert fa["monthly_depreciation"] == "333.33"
            assert fa["acquisition_journal_entry_id"] is not None

            # Month 1 depreciation (2026-01): 333.33 -> NBV 666.67
            d1 = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets/depreciate?period=2026-01",
                headers=headers,
            )
            assert d1.status_code == 200, d1.text
            d1_body = d1.json()
            assert d1_body["posted_count"] == 1
            assert d1_body["total_depreciation_amount"] == "333.33"
            assert d1_body["runs"][0]["net_book_value_after"] == "666.67"
            j_id_m1 = d1_body["runs"][0]["journal_entry_id"]

            # Idempotent repeat for 2026-01 posts 0 journals
            d1_dup = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets/depreciate?period=2026-01",
                headers=headers,
            )
            assert d1_dup.status_code == 200, d1_dup.text
            assert d1_dup.json()["posted_count"] == 0
            assert d1_dup.json()["skipped_count"] == 1

            # Verify posted journal lines hit 611116 (DR) and 121112 (CR) with cost_center_id, and immutability holds
            j_list_res = await client.get("/api/v1/accounting/journals", headers=headers)
            assert j_list_res.status_code == 200, j_list_res.text
            j1_json = next(j for j in j_list_res.json() if j["id"] == j_id_m1)
            assert j1_json["debit_total"] == "333.33"
            assert j1_json["credit_total"] == "333.33"
            dr_line = next(ln for ln in j1_json["lines"] if ln["account_code"] == "611116")
            cr_line = next(ln for ln in j1_json["lines"] if ln["account_code"] == "121112")
            assert dr_line["debit"] == "333.33" and dr_line["cost_center_id"] == cc_id
            assert cr_line["credit"] == "333.33" and cr_line["cost_center_id"] == cc_id

            async with SessionLocal() as db:
                with pytest.raises(DBAPIError):
                    await db.execute(
                        text(
                            "UPDATE accounting_journal_lines SET debit = 500.00 "
                            "WHERE journal_entry_id = CAST(:eid AS UUID)"
                        ),
                        {"eid": j_id_m1},
                    )
                await db.rollback()

            # Month 2 (2026-02 -> 333.33, NBV 333.34) & Month 3 (2026-03 -> final true-up 333.34, NBV 0.00)
            d2 = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets/depreciate?period=2026-02",
                headers=headers,
            )
            assert d2.status_code == 200 and d2.json()["runs"][0]["net_book_value_after"] == "333.34"

            d3 = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets/depreciate?period=2026-03",
                headers=headers,
            )
            assert d3.status_code == 200
            d3_run = d3.json()["runs"][0]
            assert d3_run["depreciation_amount"] == "333.34"
            assert d3_run["accumulated_depreciation_after"] == "1000.00"
            assert d3_run["net_book_value_after"] == "0.00"

            fa_list = await client.get(f"/api/v1/stores/{slug}/erp/fixed-assets", headers=headers)
            assert fa_list.status_code == 200
            assert fa_list.json()[0]["status"] == "FULLY_DEPRECIATED"
            assert fa_list.json()[0]["net_book_value"] == "0.00"

            # 2. Register IFRS 16 12-month Lease Contract
            lease_res = await client.post(
                f"/api/v1/stores/{slug}/erp/leases",
                headers=headers,
                json={
                    "lease_code": "LSE-WH-01",
                    "name_ar": "إيجار المستودع الرئيسي",
                    "name_en": "Main Warehouse Lease",
                    "lessor_name": "Yemen Logistics Holdings",
                    "commencement_date": "2026-01-01",
                    "term_months": 12,
                    "currency_code": "YER",
                    "monthly_payment": "1000.00",
                    "annual_discount_rate_pct": "12.0000",
                    "initial_direct_costs": "240.00",
                    "cost_center_id": cc_id,
                },
            )
            assert lease_res.status_code == 201, lease_res.text
            lease = lease_res.json()
            sched = lease["schedule"]
            assert len(sched) == 12
            init_liab = Decimal(lease["initial_lease_liability"])
            init_rou = Decimal(lease["initial_rou_asset"])
            assert init_rou == init_liab + Decimal("240.00")
            assert sum((Decimal(s["principal_amount"]) for s in sched), Decimal("0.00")) == init_liab
            assert sched[-1]["closing_liability"] == "0.00"
            assert sum((Decimal(s["rou_amortization_amount"]) for s in sched), Decimal("0.00")) == init_rou
            assert sched[-1]["rou_nbv_after"] == "0.00"

            # Verify initial recognition journal balances
            all_journals = (await client.get("/api/v1/accounting/journals", headers=headers)).json()
            recog_j = next(j for j in all_journals if j["id"] == lease["recognition_journal_entry_id"])
            assert recog_j["debit_total"] == recog_j["credit_total"] == str(init_rou)

            # Skipping month 2 to post month 3 directly must fail -> 409
            skip_res = await client.post(
                f"/api/v1/stores/{slug}/erp/leases/{lease['id']}/post-period?period=2026-03",
                headers=headers,
            )
            assert skip_res.status_code == 409

            # Post month 1 (2026-01) -> balanced journal + updates remaining liability and ROU NBV
            p1_res = await client.post(
                f"/api/v1/stores/{slug}/erp/leases/{lease['id']}/post-period?period=2026-01",
                headers=headers,
            )
            assert p1_res.status_code == 200, p1_res.text
            p1 = p1_res.json()
            assert p1["already_posted"] is False
            assert p1["remaining_lease_liability"] == sched[0]["closing_liability"]
            assert p1["rou_net_book_value"] == sched[0]["rou_nbv_after"]

            # Idempotent repeat of month 1 returns already_posted=True without duplicate journal
            p1_dup = await client.post(
                f"/api/v1/stores/{slug}/erp/leases/{lease['id']}/post-period?period=2026-01",
                headers=headers,
            )
            assert p1_dup.status_code == 200
            assert p1_dup.json()["already_posted"] is True
            assert p1_dup.json()["journal_entry_id"] == p1["journal_entry_id"]

            # 3. Verify IAS 1 Balance Sheet stays balanced (Assets == Liabilities + Equity)
            bs_res = await client.get(
                "/api/v1/accounting/statements/balance-sheet?as_of=2026-03-31",
                headers=headers,
            )
            assert bs_res.status_code == 200, bs_res.text
            bs = bs_res.json()
            assert bs["is_balanced"] is True, bs

            # 4. Locked accounting period blocks BOTH depreciation and lease posting -> 409
            lock_res = await client.put(
                "/api/v1/accounting/settings",
                headers=headers,
                json={"period_lock_date": "2026-04-30"},
            )
            assert lock_res.status_code == 200, lock_res.text

            # Register a new asset in May (after lock) or try depreciating locked Feb lease period
            locked_lease_res = await client.post(
                f"/api/v1/stores/{slug}/erp/leases/{lease['id']}/post-period?period=2026-02",
                headers=headers,
            )
            assert locked_lease_res.status_code == 409

            # Register asset acquired in 2026-01 (no acq journal) and try depreciating locked 2026-04
            fa2 = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets",
                headers=headers,
                json={
                    "asset_code": "FA-LOCK-02",
                    "name_ar": "أصل لاختبار الإقفال",
                    "name_en": "Lock Check Asset",
                    "asset_category": "IT_HARDWARE",
                    "acquisition_date": "2026-01-15",
                    "acquisition_cost": "600.00",
                    "salvage_value": "0.00",
                    "useful_life_months": 6,
                    "post_acquisition_journal": False,
                },
            )
            assert fa2.status_code == 201, fa2.text
            locked_depr = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets/depreciate?period=2026-04",
                headers=headers,
            )
            assert locked_depr.status_code == 409
        finally:
            await _cleanup_phase3_tenant(slug)


@pytest.mark.asyncio
async def test_phase3_tenant_isolation_and_rbac_for_assets_and_leases() -> None:
    slug_a = f"p3-iso-a-{uuid.uuid4().hex[:6]}"
    slug_b = f"p3-iso-b-{uuid.uuid4().hex[:6]}"
    sales_email = f"sales_{uuid.uuid4().hex[:6]}@test.local"
    acct_email = f"acct_{uuid.uuid4().hex[:6]}@test.local"

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tid_a, _, _ = await _create_phase3_tenant(client, slug_a, "YER")
        _, _, _ = await _create_phase3_tenant(client, slug_b, "YER")
        try:
            _, sales_token = await _create_session_staff(
                email=sales_email,
                username=f"sales_{uuid.uuid4().hex[:6]}",
                store_slug=slug_a,
                tenant_id=tid_a,
                role_code="SALES_AGENT",
            )
            _, acct_token = await _create_session_staff(
                email=acct_email,
                username=f"acct_{uuid.uuid4().hex[:6]}",
                store_slug=slug_a,
                tenant_id=tid_a,
                role_code="ACCOUNTANT",
            )

            assert (await client.get(f"/api/v1/stores/{slug_a}/erp/fixed-assets")).status_code == 401
            assert (
                await client.get(
                    f"/api/v1/stores/{slug_a}/erp/fixed-assets",
                    headers={"Authorization": f"Bearer {sales_token}"},
                )
            ).status_code == 403
            assert (
                await client.get(
                    f"/api/v1/stores/{slug_a}/erp/leases",
                    headers={"Authorization": f"Bearer {sales_token}"},
                )
            ).status_code == 403

            # ACCOUNTANT can register fixed asset & lease in Store A
            fa = await client.post(
                f"/api/v1/stores/{slug_a}/erp/fixed-assets",
                headers={"Authorization": f"Bearer {acct_token}"},
                json={
                    "asset_code": "FA-ISO-01",
                    "name_ar": "معدة عزل",
                    "name_en": "Isolation Forklift",
                    "asset_category": "EQUIPMENT",
                    "acquisition_date": "2026-01-01",
                    "acquisition_cost": "1200.00",
                    "useful_life_months": 12,
                },
            )
            assert fa.status_code == 201, fa.text

            lse = await client.post(
                f"/api/v1/stores/{slug_a}/erp/leases",
                headers={"Authorization": f"Bearer {acct_token}"},
                json={
                    "lease_code": "LSE-ISO-01",
                    "name_ar": "عقد عزل",
                    "name_en": "Isolation Lease",
                    "lessor_name": "Lessor A",
                    "commencement_date": "2026-01-01",
                    "term_months": 3,
                    "monthly_payment": "500.00",
                    "annual_discount_rate_pct": "0",
                },
            )
            assert lse.status_code == 201, lse.text
            lease_a_id = lse.json()["id"]

            # ACCOUNTANT of Store A cannot access Store B -> 403
            assert (
                await client.get(
                    f"/api/v1/stores/{slug_b}/erp/fixed-assets",
                    headers={"Authorization": f"Bearer {acct_token}"},
                )
            ).status_code == 403

            # Store B staff sees empty list and gets 404 trying to post Store A's lease
            headers_b = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug_b}
            b_fa = await client.get(f"/api/v1/stores/{slug_b}/erp/fixed-assets", headers=headers_b)
            assert b_fa.status_code == 200 and b_fa.json() == []
            b_post_a = await client.post(
                f"/api/v1/stores/{slug_b}/erp/leases/{lease_a_id}/post-period?period=2026-01",
                headers=headers_b,
            )
            assert b_post_a.status_code == 404
        finally:
            await _cleanup_phase3_tenant(slug_a, [sales_email, acct_email])
            await _cleanup_phase3_tenant(slug_b)
