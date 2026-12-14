"""Phase 2 end-to-end regression tests:
Cost Centers (BRANCH/DEPARTMENT/WORKSHOP/WAREHOUSE), Monthly Account Budgets,
Journal Line Cost Center Tracking & Reversal Preservation, Budget vs. Actual Variance
(Decimal ROUND_HALF_UP), CSV Export Sanitization, Trigger Safety, Tenant Isolation & RBAC.
"""

from __future__ import annotations

import uuid
from datetime import date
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
    _seed_liquidity,
)


@pytest.mark.asyncio
async def test_phase2_cost_centers_budgets_variance_triggers_and_csv() -> None:
    slug = f"p2-cc-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, _, _ = await _create_phase3_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            await _seed_liquidity(tenant_id, entry_date=date(2026, 12, 1))

            # 1. Create all 4 center types + verify duplicate code returns 409
            created_centers: dict[str, dict] = {}
            for code, name_ar, name_en, ctype in (
                ("BR-SAN-01", "فرع صنعاء الرئيسي", "Sanaa Main Branch", "BRANCH"),
                ("DEPT-OPS", "إدارة العمليات", "Operations Dept", "DEPARTMENT"),
                ("WK-DIESEL", "=SUM(1,2) ورشة الديزل", "Diesel Workshop", "WORKSHOP"),
                ("WH-MAIN", "المستودع المركزي", "Central Warehouse", "WAREHOUSE"),
            ):
                res = await client.post(
                    f"/api/v1/stores/{slug}/erp/cost-centers",
                    headers=headers,
                    json={
                        "code": code,
                        "name_ar": name_ar,
                        "name_en": name_en,
                        "center_type": ctype,
                    },
                )
                assert res.status_code == 201, res.text
                created_centers[code] = res.json()

            dup_res = await client.post(
                f"/api/v1/stores/{slug}/erp/cost-centers",
                headers=headers,
                json={
                    "code": "br-san-01",
                    "name_ar": "مكرر",
                    "name_en": "Duplicate",
                    "center_type": "BRANCH",
                },
            )
            assert dup_res.status_code == 409, dup_res.text

            list_res = await client.get(
                f"/api/v1/stores/{slug}/erp/cost-centers",
                headers=headers,
            )
            assert list_res.status_code == 200
            assert len(list_res.json()) == 4

            # 2. Set and revise monthly budgets + validate bad period / account
            br_id = created_centers["BR-SAN-01"]["id"]
            dept_id = created_centers["DEPT-OPS"]["id"]
            wk_id = created_centers["WK-DIESEL"]["id"]

            bad_period = await client.post(
                f"/api/v1/stores/{slug}/erp/budgets",
                headers=headers,
                json={
                    "cost_center_id": br_id,
                    "account_code": "611111",
                    "period_code": "2026-13",
                    "budget_amount": "100.00",
                },
            )
            assert bad_period.status_code == 422

            bad_acct = await client.post(
                f"/api/v1/stores/{slug}/erp/budgets",
                headers=headers,
                json={
                    "cost_center_id": br_id,
                    "account_code": "999999",
                    "period_code": "2026-12",
                    "budget_amount": "100.00",
                },
            )
            assert bad_acct.status_code == 422

            # Create budget on BR-SAN-01 / 611111 then revise (201 -> 200)
            b1 = await client.post(
                f"/api/v1/stores/{slug}/erp/budgets",
                headers=headers,
                json={
                    "cost_center_id": br_id,
                    "account_code": "611111",
                    "period_code": "2026-12",
                    "budget_amount": "500.00",
                    "notes": "Initial",
                },
            )
            assert b1.status_code == 201, b1.text

            b1_rev = await client.post(
                f"/api/v1/stores/{slug}/erp/budgets",
                headers=headers,
                json={
                    "cost_center_id": br_id,
                    "account_code": "611111",
                    "period_code": "2026-12",
                    "budget_amount": "1000.00",
                    "notes": "Revised ceiling",
                },
            )
            assert b1_rev.status_code == 200, b1_rev.text
            assert b1_rev.json()["budget_amount"] == "1000.00"

            b2 = await client.post(
                f"/api/v1/stores/{slug}/erp/budgets",
                headers=headers,
                json={
                    "cost_center_id": dept_id,
                    "account_code": "611111",
                    "period_code": "2026-12",
                    "budget_amount": "300.00",
                    "notes": "Ops fractional check",
                },
            )
            assert b2.status_code == 201, b2.text

            # 3. Post balanced journals with cost_center_id + test reversal & immutability
            j1_res = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": "2026-12-05",
                    "currency": "YER",
                    "description": "Sanaa branch expense over budget",
                    "mode": "direct_post",
                    "lines": [
                        {
                            "account_code": "611111",
                            "cost_center_id": br_id,
                            "debit": "1155.55",
                            "credit": "0.00",
                        },
                        {
                            "account_code": "111111",
                            "debit": "0.00",
                            "credit": "1155.55",
                        },
                    ],
                },
            )
            assert j1_res.status_code == 201, j1_res.text
            j1 = j1_res.json()
            j1_line = next(ln for ln in j1["lines"] if ln["account_code"] == "611111")
            assert j1_line["cost_center_id"] == br_id
            assert j1_line["cost_center_code"] == "BR-SAN-01"

            # Unbalanced journal still rejected
            unbal_res = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": "2026-12-06",
                    "currency": "YER",
                    "description": "Unbalanced check",
                    "mode": "direct_post",
                    "lines": [
                        {"account_code": "611111", "cost_center_id": dept_id, "debit": "100.00", "credit": "0.00"},
                        {"account_code": "111111", "debit": "0.00", "credit": "90.00"},
                    ],
                },
            )
            assert unbal_res.status_code == 422

            # Posted journal lines immutability trigger still intact
            async with SessionLocal() as db:
                with pytest.raises(DBAPIError):
                    await db.execute(
                        text(
                            "UPDATE accounting_journal_lines SET debit = 999.00 "
                            "WHERE journal_entry_id = CAST(:eid AS UUID)"
                        ),
                        {"eid": j1["id"]},
                    )
                await db.rollback()

            # Dept expense: post 100.00 (kept) + post 250.00 (reversed) -> net actual = 100.00
            j2_res = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": "2026-12-07",
                    "currency": "YER",
                    "description": "Ops expense",
                    "mode": "direct_post",
                    "lines": [
                        {"account_code": "611111", "cost_center_id": dept_id, "debit": "100.00", "credit": "0.00"},
                        {"account_code": "111111", "debit": "0.00", "credit": "100.00"},
                    ],
                },
            )
            assert j2_res.status_code == 201, j2_res.text

            j_rev_src = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": "2026-12-08",
                    "currency": "YER",
                    "description": "Erroneous dept expense",
                    "mode": "direct_post",
                    "lines": [
                        {"account_code": "611111", "cost_center_id": dept_id, "debit": "250.00", "credit": "0.00"},
                        {"account_code": "111111", "debit": "0.00", "credit": "250.00"},
                    ],
                },
            )
            assert j_rev_src.status_code == 201, j_rev_src.text
            rev_res = await client.post(
                f"/api/v1/accounting/journals/{j_rev_src.json()['id']}/reverse",
                headers=headers,
                json={"entry_date": "2026-12-09", "description": "Reverse erroneous expense"},
            )
            assert rev_res.status_code == 201, rev_res.text
            assert any(ln["cost_center_id"] == dept_id for ln in rev_res.json()["lines"])

            # Unbudgeted spend on WK-DIESEL
            j3_res = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": "2026-12-10",
                    "currency": "YER",
                    "description": "Unbudgeted workshop tool",
                    "mode": "direct_post",
                    "lines": [
                        {"account_code": "611111", "cost_center_code": "WK-DIESEL", "debit": "50.00", "credit": "0.00"},
                        {"account_code": "111111", "debit": "0.00", "credit": "50.00"},
                    ],
                },
            )
            assert j3_res.status_code == 201, j3_res.text

            # 4. Verify Budget vs. Actual variance Decimal ROUND_HALF_UP math
            var_res = await client.get(
                f"/api/v1/stores/{slug}/erp/budgets/variance?period=2026-12",
                headers=headers,
            )
            assert var_res.status_code == 200, var_res.text
            report = var_res.json()
            by_code = {row["cost_center_code"]: row for row in report["items"]}

            br_row = by_code["BR-SAN-01"]
            assert br_row["budget_amount"] == "1000.00"
            assert br_row["actual_amount"] == "1155.55"
            assert br_row["variance_amount"] == "-155.55"
            assert br_row["variance_pct"] == "-15.56"
            assert br_row["utilization_pct"] == "115.56"
            assert br_row["variance_status"] == "OVER_BUDGET"

            dept_row = by_code["DEPT-OPS"]
            assert dept_row["budget_amount"] == "300.00"
            assert dept_row["actual_amount"] == "100.00"
            assert dept_row["variance_amount"] == "200.00"
            assert dept_row["variance_pct"] == "66.67"
            assert dept_row["utilization_pct"] == "33.33"
            assert dept_row["variance_status"] == "UNDER_BUDGET"

            wk_row = by_code["WK-DIESEL"]
            assert wk_row["budget_amount"] == "0.00"
            assert wk_row["actual_amount"] == "50.00"
            assert wk_row["variance_status"] == "UNBUDGETED"
            assert wk_row["is_unbudgeted"] is True

            assert Decimal(report["totals"]["total_budget"]) == Decimal("1300.00")
            assert Decimal(report["totals"]["total_actual"]) == Decimal("1305.55")
            assert Decimal(report["totals"]["total_variance"]) == Decimal("-5.55")
            assert report["totals"]["over_budget_count"] == 1
            assert report["totals"]["unbudgeted_count"] == 1

            # 5. CSV export includes UTF-8 BOM and neutralizes formula injection
            csv_res = await client.get(
                f"/api/v1/stores/{slug}/erp/budgets/variance?period=2026-12&format=csv",
                headers=headers,
            )
            assert csv_res.status_code == 200
            assert csv_res.content.startswith(b"\xef\xbb\xbf")
            csv_text = csv_res.content.decode("utf-8-sig")
            assert "'=SUM(1,2) ورشة الديزل" in csv_text

            # 6. Inactive cost center cannot accept new journals or budgets (but prior actuals stay intact)
            patch_res = await client.patch(
                f"/api/v1/stores/{slug}/erp/cost-centers/{wk_id}",
                headers=headers,
                json={"is_active": False},
            )
            assert patch_res.status_code == 200
            assert patch_res.json()["is_active"] is False

            inactive_j = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": "2026-12-11",
                    "currency": "YER",
                    "description": "Inactive CC rejected",
                    "mode": "direct_post",
                    "lines": [
                        {"account_code": "611111", "cost_center_id": wk_id, "debit": "10.00", "credit": "0.00"},
                        {"account_code": "111111", "debit": "0.00", "credit": "10.00"},
                    ],
                },
            )
            assert inactive_j.status_code == 422
        finally:
            await _cleanup_phase3_tenant(slug)


@pytest.mark.asyncio
async def test_phase2_tenant_isolation_and_rbac_enforcement() -> None:
    slug_a = f"p2-iso-a-{uuid.uuid4().hex[:6]}"
    slug_b = f"p2-iso-b-{uuid.uuid4().hex[:6]}"
    sales_email = f"sales_{uuid.uuid4().hex[:6]}@test.local"
    acct_email = f"acct_{uuid.uuid4().hex[:6]}@test.local"
    owner_email = f"owner_{uuid.uuid4().hex[:6]}@test.local"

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
            _, owner_token = await _create_session_staff(
                email=owner_email,
                username=f"owner_{uuid.uuid4().hex[:6]}",
                store_slug=slug_a,
                tenant_id=tid_a,
                role_code="STORE_OWNER",
            )

            # Unauthenticated -> 401
            unauth = await client.get(f"/api/v1/stores/{slug_a}/erp/cost-centers")
            assert unauth.status_code == 401

            # SALES_AGENT lacks treasury:read and treasury:post -> 403
            sales_read = await client.get(
                f"/api/v1/stores/{slug_a}/erp/cost-centers",
                headers={"Authorization": f"Bearer {sales_token}"},
            )
            assert sales_read.status_code == 403

            sales_write = await client.post(
                f"/api/v1/stores/{slug_a}/erp/cost-centers",
                headers={"Authorization": f"Bearer {sales_token}"},
                json={"code": "BR-01", "name_ar": "فرع", "name_en": "Branch", "center_type": "BRANCH"},
            )
            assert sales_write.status_code == 403

            # STORE_OWNER creates cost center -> 201
            owner_create = await client.post(
                f"/api/v1/stores/{slug_a}/erp/cost-centers",
                headers={"Authorization": f"Bearer {owner_token}"},
                json={"code": "BR-A1", "name_ar": "فرع أ", "name_en": "Branch A", "center_type": "BRANCH"},
            )
            assert owner_create.status_code == 201, owner_create.text
            cc_a_id = owner_create.json()["id"]

            # ACCOUNTANT sets budget and reads variance -> 201 / 200
            acct_budget = await client.post(
                f"/api/v1/stores/{slug_a}/erp/budgets",
                headers={"Authorization": f"Bearer {acct_token}"},
                json={
                    "cost_center_id": cc_a_id,
                    "account_code": "611111",
                    "period_code": "2026-12",
                    "budget_amount": "5000.00",
                },
            )
            assert acct_budget.status_code == 201, acct_budget.text

            acct_var = await client.get(
                f"/api/v1/stores/{slug_a}/erp/budgets/variance?period=2026-12",
                headers={"Authorization": f"Bearer {acct_token}"},
            )
            assert acct_var.status_code == 200

            # ACCOUNTANT from Store A cannot access Store B -> 403
            cross_store = await client.get(
                f"/api/v1/stores/{slug_b}/erp/cost-centers",
                headers={"Authorization": f"Bearer {acct_token}"},
            )
            assert cross_store.status_code == 403

            # Store B staff cannot see Store A's cost centers or reference cc_a_id
            headers_b = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug_b}
            b_list = await client.get(f"/api/v1/stores/{slug_b}/erp/cost-centers", headers=headers_b)
            assert b_list.status_code == 200
            assert b_list.json() == []

            b_budget = await client.post(
                f"/api/v1/stores/{slug_b}/erp/budgets",
                headers=headers_b,
                json={
                    "cost_center_id": cc_a_id,
                    "account_code": "611111",
                    "period_code": "2026-12",
                    "budget_amount": "100.00",
                },
            )
            assert b_budget.status_code == 404

            b_journal = await client.post(
                "/api/v1/accounting/journals",
                headers=headers_b,
                json={
                    "entry_date": "2026-12-12",
                    "currency": "YER",
                    "description": "Cross tenant CC attempt",
                    "mode": "direct_post",
                    "lines": [
                        {"account_code": "611111", "cost_center_id": cc_a_id, "debit": "10.00", "credit": "0.00"},
                        {"account_code": "111111", "debit": "0.00", "credit": "10.00"},
                    ],
                },
            )
            assert b_journal.status_code == 422
        finally:
            await _cleanup_phase3_tenant(slug_a, [sales_email, acct_email, owner_email])
            await _cleanup_phase3_tenant(slug_b)
