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

            # SALES_AGENT cannot dispose/remeasure/terminate -> 403
            fa_a_id = fa.json()["id"]
            assert (
                await client.post(
                    f"/api/v1/stores/{slug_a}/erp/fixed-assets/{fa_a_id}/dispose",
                    headers={"Authorization": f"Bearer {sales_token}"},
                    json={"disposal_date": "2026-01-15", "proceeds_amount": "100.00"},
                )
            ).status_code == 403
            assert (
                await client.post(
                    f"/api/v1/stores/{slug_a}/erp/leases/{lease_a_id}/remeasure",
                    headers={"Authorization": f"Bearer {sales_token}"},
                    json={
                        "effective_date": "2026-02-01",
                        "new_monthly_payment": "450.00",
                        "new_remaining_term_months": 2,
                        "new_annual_discount_rate_pct": "6",
                    },
                )
            ).status_code == 403
            assert (
                await client.post(
                    f"/api/v1/stores/{slug_a}/erp/leases/{lease_a_id}/terminate",
                    headers={"Authorization": f"Bearer {sales_token}"},
                    json={"termination_date": "2026-02-01"},
                )
            ).status_code == 403

            # Cross-store staff gets 404 trying to dispose/remeasure/terminate Store A assets/leases
            assert (
                await client.post(
                    f"/api/v1/stores/{slug_b}/erp/fixed-assets/{fa_a_id}/dispose",
                    headers=headers_b,
                    json={"disposal_date": "2026-01-15", "proceeds_amount": "100.00"},
                )
            ).status_code == 404
            assert (
                await client.post(
                    f"/api/v1/stores/{slug_b}/erp/leases/{lease_a_id}/remeasure",
                    headers=headers_b,
                    json={
                        "effective_date": "2026-02-01",
                        "new_monthly_payment": "450.00",
                        "new_remaining_term_months": 2,
                        "new_annual_discount_rate_pct": "6",
                    },
                )
            ).status_code == 404
            assert (
                await client.post(
                    f"/api/v1/stores/{slug_b}/erp/leases/{lease_a_id}/terminate",
                    headers=headers_b,
                    json={"termination_date": "2026-02-01"},
                )
            ).status_code == 404
        finally:
            await _cleanup_phase3_tenant(slug_a, [sales_email, acct_email])
            await _cleanup_phase3_tenant(slug_b)


@pytest.mark.asyncio
async def test_phase3_asset_disposal_and_lease_remeasurement_termination() -> None:
    slug = f"p3-optb-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        await _create_phase3_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            cc_res = await client.post(
                f"/api/v1/stores/{slug}/erp/cost-centers",
                headers=headers,
                json={
                    "code": "BRANCH-01",
                    "name_ar": "الفرع الرئيسي",
                    "name_en": "Main Branch",
                    "center_type": "BRANCH",
                },
            )
            assert cc_res.status_code == 201, cc_res.text
            cc_id = cc_res.json()["id"]

            # 1. IAS 16 Asset Disposal with Gain (Proceeds > NBV)
            fa_gain_res = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets",
                headers=headers,
                json={
                    "asset_code": "FA-DISP-GAIN",
                    "name_ar": "معدة بيع بربح",
                    "name_en": "Asset Sold at Gain",
                    "asset_category": "EQUIPMENT",
                    "acquisition_date": "2026-01-05",
                    "acquisition_cost": "1000.00",
                    "salvage_value": "0.00",
                    "useful_life_months": 4,
                    "cost_center_id": cc_id,
                    "post_acquisition_journal": True,
                },
            )
            assert fa_gain_res.status_code == 201, fa_gain_res.text
            fa_gain_id = fa_gain_res.json()["id"]

            # Depreciate 1 month (250.00 -> NBV 750.00)
            dep_res = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets/depreciate?period=2026-01&asset_id={fa_gain_id}",
                headers=headers,
            )
            assert dep_res.status_code == 200, dep_res.text
            assert dep_res.json()["runs"][0]["net_book_value_after"] == "750.00"

            # Dispose for 900.00 -> Gain = +150.00 (CR 421115)
            disp_gain = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets/{fa_gain_id}/dispose",
                headers=headers,
                json={
                    "disposal_date": "2026-02-15",
                    "proceeds_amount": "900.00",
                    "settlement_account_code": "111111",
                    "notes": "Sold above carrying amount",
                },
            )
            assert disp_gain.status_code == 200, disp_gain.text
            dg = disp_gain.json()
            assert dg["carrying_amount"] == "750.00"
            assert dg["gain_loss_amount"] == "150.00"
            assert dg["asset"]["status"] == "DISPOSED"
            assert dg["asset"]["disposal_period"] == "2026-02"

            journals = (await client.get("/api/v1/accounting/journals", headers=headers)).json()
            j_dg = next(j for j in journals if j["id"] == dg["journal_entry_id"])
            assert j_dg["debit_total"] == j_dg["credit_total"] == "1150.00"
            assert any(
                ln["account_code"] == "421115" and ln["credit"] == "150.00"
                for ln in j_dg["lines"]
            )
            assert any(
                ln["account_code"] == "121112" and ln["debit"] == "250.00"
                for ln in j_dg["lines"]
            )

            # Repeat disposal fails with 409, and subsequent depreciation skips disposed asset
            assert (
                await client.post(
                    f"/api/v1/stores/{slug}/erp/fixed-assets/{fa_gain_id}/dispose",
                    headers=headers,
                    json={"disposal_date": "2026-02-20", "proceeds_amount": "100.00"},
                )
            ).status_code == 409
            dep_after = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets/depreciate?period=2026-02&asset_id={fa_gain_id}",
                headers=headers,
            )
            assert dep_after.status_code == 200 and dep_after.json()["posted_count"] == 0

            # 2. IAS 16 Asset Disposal with Loss (Proceeds < NBV)
            fa_loss_res = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets",
                headers=headers,
                json={
                    "asset_code": "FA-DISP-LOSS",
                    "name_ar": "معدة استبعاد بخسارة",
                    "name_en": "Asset Scrapped at Loss",
                    "asset_category": "IT_HARDWARE",
                    "acquisition_date": "2026-01-10",
                    "acquisition_cost": "800.00",
                    "salvage_value": "0.00",
                    "useful_life_months": 8,
                    "post_acquisition_journal": True,
                },
            )
            assert fa_loss_res.status_code == 201, fa_loss_res.text
            fa_loss_id = fa_loss_res.json()["id"]
            disp_loss = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets/{fa_loss_id}/dispose",
                headers=headers,
                json={
                    "disposal_period": "2026-02",
                    "proceeds_amount": "200.00",
                    "settlement_account_code": "111215",
                },
            )
            assert disp_loss.status_code == 200, disp_loss.text
            dl = disp_loss.json()
            assert dl["carrying_amount"] == "800.00"
            assert dl["gain_loss_amount"] == "-600.00"
            journals = (await client.get("/api/v1/accounting/journals", headers=headers)).json()
            j_dl = next(j for j in journals if j["id"] == dl["journal_entry_id"])
            assert j_dl["debit_total"] == j_dl["credit_total"] == "800.00"
            assert any(
                ln["account_code"] == "611119" and ln["debit"] == "600.00"
                for ln in j_dl["lines"]
            )

            # 3. IFRS 16 Lease Remeasurement (post Month 1, then remeasure remaining term/payment/rate)
            lse_rem_res = await client.post(
                f"/api/v1/stores/{slug}/erp/leases",
                headers=headers,
                json={
                    "lease_code": "LSE-REM-01",
                    "name_ar": "عقد إيجار قابل للتعديل",
                    "name_en": "Remeasurable Lease",
                    "lessor_name": "Gulf Lessor",
                    "commencement_date": "2026-01-01",
                    "term_months": 6,
                    "monthly_payment": "1000.00",
                    "annual_discount_rate_pct": "12.0000",
                    "cost_center_id": cc_id,
                },
            )
            assert lse_rem_res.status_code == 201, lse_rem_res.text
            lse_rem_id = lse_rem_res.json()["id"]

            m1 = await client.post(
                f"/api/v1/stores/{slug}/erp/leases/{lse_rem_id}/post-period?period=2026-01",
                headers=headers,
            )
            assert m1.status_code == 200, m1.text

            rem_res = await client.post(
                f"/api/v1/stores/{slug}/erp/leases/{lse_rem_id}/remeasure",
                headers=headers,
                json={
                    "effective_date": "2026-02-01",
                    "new_monthly_payment": "1200.00",
                    "new_remaining_term_months": 6,
                    "new_annual_discount_rate_pct": "6.0000",
                    "notes": "Extended term & revised rent",
                },
            )
            assert rem_res.status_code == 200, rem_res.text
            rem = rem_res.json()
            assert rem["journal_entry_id"] is not None
            assert Decimal(rem["liability_delta"]) > Decimal("0.00")
            sched_rem = rem["lease"]["schedule"]
            assert len(sched_rem) == 7  # 1 POSTED + 6 newly scheduled
            assert sched_rem[0]["status"] == "POSTED"
            assert sched_rem[1]["period_code"] == "2026-02"
            assert sched_rem[-1]["closing_liability"] == "0.00"
            assert sched_rem[-1]["rou_nbv_after"] == "0.00"

            # Post the first remeasured installment (2026-02)
            m2_rem = await client.post(
                f"/api/v1/stores/{slug}/erp/leases/{lse_rem_id}/post-period?period=2026-02",
                headers=headers,
            )
            assert m2_rem.status_code == 200, m2_rem.text

            # 4. IFRS 16 Early Lease Termination (with penalty)
            term_res = await client.post(
                f"/api/v1/stores/{slug}/erp/leases/{lse_rem_id}/terminate",
                headers=headers,
                json={
                    "termination_date": "2026-03-05",
                    "termination_penalty": "150.00",
                    "settlement_account_code": "214111",
                    "notes": "Early exit agreement",
                },
            )
            assert term_res.status_code == 200, term_res.text
            trm = term_res.json()
            assert trm["cancelled_installments"] == 5
            assert trm["lease"]["status"] == "TERMINATED"
            assert trm["lease"]["remaining_lease_liability"] == "0.00"
            assert trm["lease"]["rou_net_book_value"] == "0.00"
            assert sum(1 for s in trm["lease"]["schedule"] if s["status"] == "CANCELLED") == 5

            journals = (await client.get("/api/v1/accounting/journals", headers=headers)).json()
            j_trm = next(j for j in journals if j["id"] == trm["journal_entry_id"])
            assert j_trm["debit_total"] == j_trm["credit_total"]

            # Repeat termination must fail with 409
            assert (
                await client.post(
                    f"/api/v1/stores/{slug}/erp/leases/{lse_rem_id}/terminate",
                    headers=headers,
                    json={"termination_date": "2026-03-10"},
                )
            ).status_code == 409

            # Balance sheet remains balanced after all disposals, remeasurements & terminations
            bs_res = await client.get(
                "/api/v1/accounting/statements/balance-sheet?as_of=2026-03-31",
                headers=headers,
            )
            assert bs_res.status_code == 200, bs_res.text
            assert bs_res.json()["is_balanced"] is True, bs_res.json()

            # 5. Locked accounting period blocks disposal, remeasurement & termination -> 409
            fa3 = await client.post(
                f"/api/v1/stores/{slug}/erp/fixed-assets",
                headers=headers,
                json={
                    "asset_code": "FA-LOCK-DISP",
                    "name_ar": "أصل لاختبار الاستبعاد المقفل",
                    "name_en": "Lock Disposal Check",
                    "asset_category": "OTHER",
                    "acquisition_date": "2026-01-01",
                    "acquisition_cost": "500.00",
                    "useful_life_months": 5,
                },
            )
            assert fa3.status_code == 201

            lse2 = await client.post(
                f"/api/v1/stores/{slug}/erp/leases",
                headers=headers,
                json={
                    "lease_code": "LSE-LOCK-02",
                    "name_ar": "عقد مقفل",
                    "name_en": "Locked Lease Check",
                    "lessor_name": "Lessor Z",
                    "commencement_date": "2026-01-01",
                    "term_months": 3,
                    "monthly_payment": "300.00",
                    "annual_discount_rate_pct": "0",
                },
            )
            assert lse2.status_code == 201
            lse2_id = lse2.json()["id"]

            lock_res = await client.put(
                "/api/v1/accounting/settings",
                headers=headers,
                json={"period_lock_date": "2026-05-31"},
            )
            assert lock_res.status_code == 200

            assert (
                await client.post(
                    f"/api/v1/stores/{slug}/erp/fixed-assets/{fa3.json()['id']}/dispose",
                    headers=headers,
                    json={"disposal_date": "2026-04-15", "proceeds_amount": "300.00"},
                )
            ).status_code == 409
            assert (
                await client.post(
                    f"/api/v1/stores/{slug}/erp/leases/{lse2_id}/remeasure",
                    headers=headers,
                    json={
                        "effective_date": "2026-05-01",
                        "new_monthly_payment": "350.00",
                        "new_remaining_term_months": 3,
                        "new_annual_discount_rate_pct": "0",
                    },
                )
            ).status_code == 409
            assert (
                await client.post(
                    f"/api/v1/stores/{slug}/erp/leases/{lse2_id}/terminate",
                    headers=headers,
                    json={"termination_date": "2026-05-01"},
                )
            ).status_code == 409
        finally:
            await _cleanup_phase3_tenant(slug)
