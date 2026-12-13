"""Phase 4 end-to-end regression tests:
P4.1: Server-authoritative 6-Column Trial Balance, IAS 1 Balance Sheet, IAS 1 Income Statement,
      IAS 7 Cash Flow Statement (direct + indirect bridge + wallet tie-out), Changes in Equity,
      and AR/AP Aging reconciled to GL controls (1121% / 2111%) across multi-currency & comparative periods.
P4.2: Interactive Account Ledger & Journal -> Source Document drill-down across O2C, P2P, RMA & Treasury + tenant isolation.
P4.3: Typed numeric OpenXML `.xlsx` (numbers & SUM formulas + RTL), CSV formula-injection neutralization, and bilingual RTL/LTR `.pdf`.
"""

from __future__ import annotations

import csv
import io
import uuid
import xml.etree.ElementTree as ET
import zipfile
from datetime import date, timedelta
from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.accounting import PostingEngine, ensure_default_accounts, provision_subledger_account
from app.main import SessionLocal, app
from app.statement_exports import sanitize_csv_text
from tests.conftest import TEST_STAFF_TOKEN
from tests.test_phase3_treasury_tax_closing_controls import (
    _cleanup_phase3_tenant,
    _create_phase3_tenant,
)


@pytest.mark.asyncio
async def test_phase4_statements_trial_balance_bs_is_cf_equity_aging_reconciled() -> None:
    slug = f"p4-stm-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, wh_id, _ = await _create_phase3_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            tid_uuid = uuid.UUID(tenant_id)
            p1_date = date(2026, 1, 15)
            p2_date = date(2026, 2, 10)
            as_of_feb = date(2026, 2, 28)
            old_95_date = as_of_feb - timedelta(days=95)
            old_45_date = as_of_feb - timedelta(days=45)

            # Create 2 real AR customers + 1 vendor + 1 part
            cli1 = (
                await client.post(
                    "/api/v1/portal-clients",
                    headers=headers,
                    json={
                        "workshop_name": "Sanaa Fleet Center",
                        "phone": "777111001",
                        "credit_status": "APPROVED",
                        "credit_limit": "5000000.00",
                        "currency": "YER",
                    },
                )
            ).json()
            cli2 = (
                await client.post(
                    "/api/v1/portal-clients",
                    headers=headers,
                    json={
                        "workshop_name": "Aden Heavy Diesel",
                        "phone": "777111002",
                        "credit_status": "APPROVED",
                        "credit_limit": "5000000.00",
                        "currency": "YER",
                    },
                )
            ).json()
            vnd = (
                await client.post(
                    "/api/v1/procurement/vendors",
                    headers=headers,
                    json={
                        "code": "V-P4-01",
                        "name_en": "Gulf Parts Co",
                        "name_ar": "شركة الخليج للقطع",
                        "currency": "USD",
                    },
                )
            ).json()
            vnd_code = vnd["code"]
            vnd_coa = vnd["coa_account_code"]
            assert vnd_coa.startswith("2111")

            async with SessionLocal() as db:
                await ensure_default_accounts(db, tid_uuid)
                # Verify IAS 1 Phase 4 accounts were seeded
                cnt_ias1 = await db.scalar(
                    text(
                        """
                        SELECT COUNT(*) FROM accounting_accounts
                        WHERE tenant_id = :tid AND code IN ('120000', '121111', '121112', '221111', '311112')
                        """
                    ),
                    {"tid": tid_uuid},
                )
                assert cnt_ias1 == 5

                # 1) 2026-01 Opening Capital (1,000,000 Cash + 500,000 Kuraimi = 1,500,000 Capital 311111)
                await PostingEngine.create_journal(
                    db,
                    tenant_id=tid_uuid,
                    actor="owner",
                    entry_date=p1_date,
                    currency="YER",
                    description="Initial paid-in capital",
                    lines=(
                        {"account_code": "111111", "debit": Decimal("1000000.00"), "credit": Decimal("0.00")},
                        {"account_code": "111211", "debit": Decimal("500000.00"), "credit": Decimal("0.00")},
                        {"account_code": "311111", "debit": Decimal("0.00"), "credit": Decimal("1500000.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=False,
                    source_type="manual_capital",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-cap:{tenant_id}",
                )

                # 2) Prior period revenue + COGS (2026-01): sell 200,000 (USD/YER -> Cash) / COGS 120,000
                await PostingEngine.create_journal(
                    db,
                    tenant_id=tid_uuid,
                    actor="accountant",
                    entry_date=p1_date,
                    currency="YER",
                    description="January cash sale",
                    lines=(
                        {"account_code": "111111", "debit": Decimal("200000.00"), "credit": Decimal("0.00")},
                        {"account_code": "411111", "debit": Decimal("0.00"), "credit": Decimal("200000.00")},
                        {"account_code": "511111", "debit": Decimal("120000.00"), "credit": Decimal("0.00")},
                        {"account_code": "114100", "debit": Decimal("0.00"), "credit": Decimal("120000.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=True,
                    source_type="sales_invoice",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-p1-rev:{tenant_id}",
                )

                # 3) Aged AR Invoice > 90 days on cli1 (100,000 YER) & 45-day aged AP Bill in USD on vendor (200 USD * 535 = 107,000 YER)
                await PostingEngine.create_journal(
                    db,
                    tenant_id=tid_uuid,
                    actor="accountant",
                    entry_date=old_95_date,
                    currency="YER",
                    description="Legacy aged invoice 95d",
                    lines=(
                        {"account_code": cli1["coa_account_code"], "debit": Decimal("100000.00"), "credit": Decimal("0.00")},
                        {"account_code": "411111", "debit": Decimal("0.00"), "credit": Decimal("100000.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=True,
                    counterparty_type="client",
                    counterparty_ref=cli1["client_code"],
                    source_type="sales_invoice",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-ar-95:{tenant_id}",
                )
                await PostingEngine.create_journal(
                    db,
                    tenant_id=tid_uuid,
                    actor="accountant",
                    entry_date=old_45_date,
                    currency="USD",
                    description="USD vendor inventory import 45d",
                    lines=(
                        {"account_code": "114100", "debit": Decimal("200.00"), "credit": Decimal("0.00")},
                        {"account_code": vnd_coa, "debit": Decimal("0.00"), "credit": Decimal("200.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=True,
                    counterparty_type="vendor",
                    counterparty_ref=vnd_code,
                    source_type="vendor_bill",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-ap-45usd:{tenant_id}",
                )

                # 4) Period 2 (2026-02-10): Non-current PPE purchase 250,000 YER via Kuraimi (Investing activity)
                await PostingEngine.create_journal(
                    db,
                    tenant_id=tid_uuid,
                    actor="accountant",
                    entry_date=p2_date,
                    currency="YER",
                    description="Warehouse forklift equipment acquisition",
                    lines=(
                        {"account_code": "121111", "debit": Decimal("250000.00"), "credit": Decimal("0.00")},
                        {"account_code": "111211", "debit": Decimal("0.00"), "credit": Decimal("250000.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=False,
                    source_type="ppe_acquisition",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-ppe:{tenant_id}",
                )

                # 5) Period 2: Owner drawings 50,000 YER cash (311112 - Financing) + Operating Rent 40,000 YER cash
                await PostingEngine.create_journal(
                    db,
                    tenant_id=tid_uuid,
                    actor="owner",
                    entry_date=p2_date,
                    currency="YER",
                    description="Owner cash drawings & rent",
                    lines=(
                        {"account_code": "311112", "debit": Decimal("50000.00"), "credit": Decimal("0.00")},
                        {"account_code": "111111", "debit": Decimal("0.00"), "credit": Decimal("50000.00")},
                        {"account_code": "611111", "debit": Decimal("40000.00"), "credit": Decimal("0.00")},
                        {"account_code": "111111", "debit": Decimal("0.00"), "credit": Decimal("40000.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=False,
                    source_type="manual",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-draw-exp:{tenant_id}",
                )

                # 6) Period 2: Foreign Currency USD sale on AR cli2 (1,000 USD * 535 = 535,000 YER) + Sales return 53,500 YER + COGS 300,000
                await PostingEngine.create_journal(
                    db,
                    tenant_id=tid_uuid,
                    actor="accountant",
                    entry_date=p2_date,
                    currency="USD",
                    description="February USD fleet credit invoice",
                    lines=(
                        {"account_code": cli2["coa_account_code"], "debit": Decimal("1000.00"), "credit": Decimal("0.00")},
                        {"account_code": "411111", "debit": Decimal("0.00"), "credit": Decimal("1000.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=True,
                    counterparty_type="client",
                    counterparty_ref=cli2["client_code"],
                    source_type="sales_invoice",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-p2-ar-usd:{tenant_id}",
                )
                await PostingEngine.create_journal(
                    db,
                    tenant_id=tid_uuid,
                    actor="accountant",
                    entry_date=p2_date,
                    currency="YER",
                    description="February COGS + RMA sales return",
                    lines=(
                        {"account_code": "511111", "debit": Decimal("300000.00"), "credit": Decimal("0.00")},
                        {"account_code": "114100", "debit": Decimal("0.00"), "credit": Decimal("300000.00")},
                        {"account_code": "412111", "debit": Decimal("53500.00"), "credit": Decimal("0.00")},
                        {"account_code": cli2["coa_account_code"], "debit": Decimal("0.00"), "credit": Decimal("53500.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=True,
                    counterparty_type="client",
                    counterparty_ref=cli2["client_code"],
                    source_type="rma_refund",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-p2-cogs-ret:{tenant_id}",
                )
                await db.commit()

            # --- Assert 1: 6-Column Trial Balance (comparative & base currency) ---
            tb_res = await client.get(
                "/api/v1/accounting/statements/trial-balance",
                headers=headers,
                params={
                    "period_start": "2026-02-01",
                    "period_end": "2026-02-28",
                    "compare_start": "2026-01-01",
                    "compare_end": "2026-01-31",
                },
            )
            assert tb_res.status_code == 200, tb_res.text
            tb = tb_res.json()
            assert tb["is_balanced"] is True
            assert tb["base_currency_code"] == "YER"
            assert Decimal(tb["totals"]["opening_debit"]) == Decimal(tb["totals"]["opening_credit"])
            assert Decimal(tb["totals"]["movement_debit"]) == Decimal(tb["totals"]["movement_credit"])
            assert Decimal(tb["totals"]["closing_debit"]) == Decimal(tb["totals"]["closing_credit"])
            # 111211 opened at 500,000 DR, spent 250,000 CR in Feb -> closing DR 250,000
            kuraimi_row = next(r for r in tb["rows"] if r["account_code"] == "111211")
            assert Decimal(kuraimi_row["opening_debit"]) == Decimal("500000.00")
            assert Decimal(kuraimi_row["movement_credit"]) == Decimal("250000.00")
            assert Decimal(kuraimi_row["closing_debit"]) == Decimal("250000.00")
            assert "prior_closing_debit" in kuraimi_row

            # --- Assert 2: IAS 1 Balance Sheet (Current vs Non-Current & Comparative) ---
            bs_res = await client.get(
                "/api/v1/accounting/statements/balance-sheet",
                headers=headers,
                params={"as_of": "2026-02-28", "compare_as_of": "2026-01-31"},
            )
            assert bs_res.status_code == 200, bs_res.text
            bs = bs_res.json()
            assert bs["is_balanced"] is True
            assert bs["equilibrium_difference"] == "0.00"
            assert Decimal(bs["total_assets"]) == Decimal(bs["total_liabilities_and_equity"])
            assert any(r["account_code"] == "121111" and Decimal(r["amount"]) == Decimal("250000.00") for r in bs["non_current_assets"])
            assert Decimal(bs["prior_total_assets"]) > Decimal("0.00")

            # --- Assert 3: IAS 1 Income Statement (with Sales Returns & Comparative) ---
            is_res = await client.get(
                "/api/v1/accounting/statements/income-statement",
                headers=headers,
                params={
                    "period_start": "2026-02-01",
                    "period_end": "2026-02-28",
                    "compare_start": "2026-01-01",
                    "compare_end": "2026-01-31",
                },
            )
            assert is_res.status_code == 200, is_res.text
            inc = is_res.json()
            assert Decimal(inc["gross_revenue"]) == Decimal("535000.00")
            assert Decimal(inc["sales_returns"]) == Decimal("53500.00")
            assert Decimal(inc["net_revenue"]) == Decimal("481500.00")
            assert Decimal(inc["total_cogs"]) == Decimal("300000.00")
            assert Decimal(inc["gross_profit"]) == Decimal("181500.00")
            assert Decimal(inc["total_operating_expenses"]) == Decimal("40000.00")
            assert Decimal(inc["net_income"]) == Decimal("141500.00")
            assert Decimal(inc["prior_net_income"]) == Decimal("80000.00")  # Jan: 200k - 120k
            assert Decimal(inc["net_income_variance"]) == Decimal("61500.00")

            # --- Assert 4: IAS 7 Cash Flow Statement ---
            cf_res = await client.get(
                "/api/v1/accounting/statements/cash-flow",
                headers=headers,
                params={"period_start": "2026-02-01", "period_end": "2026-02-28"},
            )
            assert cf_res.status_code == 200, cf_res.text
            cf = cf_res.json()
            assert cf["is_reconciled"] is True
            assert cf["reconciliation_difference_base"] == "0.00"
            # Opening Cash+Kuraimi on Feb 1 = 1,200,000 + 500,000 = 1,700,000.00
            # Feb cash: -40k operating (rent), -250k investing (PPE), -50k financing (drawings) = -340k -> closing 1,360,000.00
            assert Decimal(cf["opening_cash_base"]) == Decimal("1700000.00")
            assert Decimal(cf["net_cash_from_operating"]) == Decimal("-40000.00")
            assert Decimal(cf["net_cash_from_investing"]) == Decimal("-250000.00")
            assert Decimal(cf["net_cash_from_financing"]) == Decimal("-50000.00")
            assert Decimal(cf["net_change_in_cash_base"]) == Decimal("-340000.00")
            assert Decimal(cf["closing_cash_base"]) == Decimal("1360000.00")
            assert len(cf["wallet_reconciliation"]) >= 2

            # --- Assert 5: Statement of Changes in Equity ---
            eq_res = await client.get(
                "/api/v1/accounting/statements/changes-in-equity",
                headers=headers,
                params={"period_start": "2026-02-01", "period_end": "2026-02-28"},
            )
            assert eq_res.status_code == 200, eq_res.text
            eq = eq_res.json()
            assert eq["is_reconciled"] is True
            assert Decimal(eq["closing_equity_base"]) == Decimal(eq["balance_sheet_equity_base"])
            assert Decimal(eq["owner_drawings_base"]) == Decimal("50000.00")
            assert Decimal(eq["net_income_base"]) == Decimal("141500.00")

            # --- Assert 6: AR & AP Aging reconciled to GL Controls ---
            ar_res = await client.get(
                "/api/v1/accounting/statements/aging",
                headers=headers,
                params={"scope": "ar", "as_of": "2026-02-28"},
            )
            assert ar_res.status_code == 200, ar_res.text
            ar = ar_res.json()
            assert ar["is_reconciled_to_gl"] is True
            assert ar["variance_to_gl_base"] == "0.00"
            # Total AR: cli1 100,000 (90+ days) + cli2 (535,000 - 53,500 = 481,500 in 0-30) = 581,500.00
            assert Decimal(ar["gl_control_total_base"]) == Decimal("581500.00")
            c1_age = next(r for r in ar["rows"] if r["account_code"] == cli1["coa_account_code"])
            assert Decimal(c1_age["bucket_90_plus"]) == Decimal("100000.00")
            c2_age = next(r for r in ar["rows"] if r["account_code"] == cli2["coa_account_code"])
            assert Decimal(c2_age["bucket_0_30"]) == Decimal("481500.00")

            ap_res = await client.get(
                "/api/v1/accounting/statements/aging",
                headers=headers,
                params={"scope": "ap", "as_of": "2026-02-28"},
            )
            assert ap_res.status_code == 200, ap_res.text
            ap = ap_res.json()
            assert ap["is_reconciled_to_gl"] is True
            assert ap["variance_to_gl_base"] == "0.00"
            assert Decimal(ap["gl_control_total_base"]) == Decimal("107000.00")
            v_age = next(r for r in ap["rows"] if r["account_code"] == vnd_coa)
            assert Decimal(v_age["bucket_31_60"]) == Decimal("107000.00")
        finally:
            await _cleanup_phase3_tenant(slug)


@pytest.mark.asyncio
async def test_phase4_account_ledger_and_source_document_drilldown_and_isolation() -> None:
    slug_a = f"p4-dra-{uuid.uuid4().hex[:8]}"
    slug_b = f"p4-drb-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tid_a, wh_a, _ = await _create_phase3_tenant(client, slug_a, "YER")
        _, _, _ = await _create_phase3_tenant(client, slug_b, "YER")
        headers_a = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug_a}
        headers_b = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug_b}
        try:
            # 1) Create Part + Stock + Order -> Confirm -> Fulfill (real O2C order + COGS journals)
            part = (
                await client.post(
                    "/api/v1/parts",
                    headers=headers_a,
                    json={
                        "sku": "DRILL-01",
                        "oem_part_number": "OEM-DRILL-01",
                        "name": "Oil Filter Drill",
                        "unit_price": "2500.00",
                    },
                )
            ).json()
            assert (
                await client.post(
                    "/api/v1/stock/adjust",
                    headers=headers_a,
                    json={
                        "warehouse_id": wh_a,
                        "part_id": part["id"],
                        "delta_qty": "10.000",
                        "unit_cost": "1400.000000",
                    },
                )
            ).status_code == 200

            ord_res = await client.post(
                "/api/v1/orders",
                headers=headers_a,
                json={
                    "currency": "YER",
                    "customer_name": "Drilldown Workshop",
                    "customer_phone": "777000123",
                    "reserved_warehouse_id": wh_a,
                    "items": [{"part_id": part["id"], "quantity": "2.000"}],
                },
            )
            assert ord_res.status_code == 201, ord_res.text
            order_id = ord_res.json()["id"]
            assert (
                await client.patch(f"/api/v1/orders/{order_id}/status", headers=headers_a, json={"status": "confirmed"})
            ).status_code == 200
            assert (
                await client.patch(f"/api/v1/orders/{order_id}/status", headers=headers_a, json={"status": "fulfilled"})
            ).status_code == 200

            # 2) Real P2P cycle: Vendor -> PO -> GRN -> Vendor Bill -> Vendor Payment
            async with SessionLocal() as db:
                await PostingEngine.create_journal(
                    db,
                    tenant_id=uuid.UUID(tid_a),
                    actor="owner",
                    entry_date=date.today(),
                    currency="YER",
                    description="Seed Cash",
                    lines=(
                        {"account_code": "111111", "debit": Decimal("100000.00"), "credit": Decimal("0.00")},
                        {"account_code": "311111", "debit": Decimal("0.00"), "credit": Decimal("100000.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=False,
                    source_type="manual",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-dr-cash:{tid_a}",
                )
                await db.commit()

            vnd = (
                await client.post(
                    "/api/v1/procurement/vendors",
                    headers=headers_a,
                    json={"code": "V-DR-01", "name_en": "Drill Supplier", "name_ar": "مورد الفحص", "currency": "YER"},
                )
            ).json()
            po = (
                await client.post(
                    "/api/v1/procurement/purchase-orders",
                    headers=headers_a,
                    json={
                        "vendor_id": vnd["id"],
                        "warehouse_id": wh_a,
                        "currency": "YER",
                        "lines": [{"part_id": part["id"], "ordered_qty": "3.000", "unit_cost": "1400.000000"}],
                    },
                )
            ).json()
            grn_res = await client.post(
                "/api/v1/procurement/grns",
                headers=headers_a,
                json={
                    "po_id": po["id"],
                    "vendor_id": vnd["id"],
                    "warehouse_id": wh_a,
                    "lines": [
                        {
                            "po_line_id": po["lines"][0]["id"],
                            "part_id": part["id"],
                            "received_qty": "3.000",
                            "rejected_qc_qty": "0.000",
                        }
                    ],
                },
            )
            assert grn_res.status_code == 201, grn_res.text
            grn = grn_res.json()
            bill_res = await client.post(
                "/api/v1/procurement/bills",
                headers=headers_a,
                json={
                    "vendor_id": vnd["id"],
                    "grn_id": grn["id"],
                    "supplier_invoice_number": f"SINV-{uuid.uuid4().hex[:6]}",
                    "lines": [
                        {
                            "grn_line_id": grn["lines"][0]["id"],
                            "billed_qty": "3.000",
                            "unit_cost": "1400.000000",
                        }
                    ],
                },
            )
            assert bill_res.status_code == 201, bill_res.text
            bill = bill_res.json()
            vp_res = await client.post(
                f"/api/v1/procurement/bills/{bill['id']}/payments",
                headers=headers_a,
                json={
                    "payment_method": "cash",
                    "amount": "2000.00",
                    "reference": "PAY-DR-01",
                },
            )
            assert vp_res.status_code == 201, vp_res.text

            # 3) Account Ledger Drill-Down on COGS (511111) -> Journal -> Order Document
            ldg_cogs = (
                await client.get(
                    "/api/v1/accounting/ledger/511111",
                    headers=headers_a,
                    params={
                        "period_start": (date.today() - timedelta(days=5)).isoformat(),
                        "period_end": (date.today() + timedelta(days=5)).isoformat(),
                    },
                )
            )
            assert ldg_cogs.status_code == 200, ldg_cogs.text
            cogs_data = ldg_cogs.json()
            assert Decimal(cogs_data["closing_balance_base"]) == Decimal("2800.00")
            assert len(cogs_data["entries"]) >= 1
            entry_id_order = cogs_data["entries"][0]["journal_entry_id"]

            drill_ord = await client.get(
                f"/api/v1/accounting/drilldown/journals/{entry_id_order}",
                headers=headers_a,
            )
            assert drill_ord.status_code == 200, drill_ord.text
            ord_doc = drill_ord.json()["source_document"]
            assert ord_doc is not None and ord_doc["document_kind"] == "order"
            assert ord_doc["header"]["id"] == order_id

            # Cross-tenant isolation check: Tenant B must receive 404 on Tenant A's journal
            iso_res = await client.get(
                f"/api/v1/accounting/drilldown/journals/{entry_id_order}",
                headers=headers_b,
            )
            assert iso_res.status_code == 404

            # 4) Account Ledger on AP Control (211100 rolls up vendor subledger) -> drill into Vendor Bill & Vendor Payment!
            ldg_ap = (
                await client.get(
                    "/api/v1/accounting/ledger/211100",
                    headers=headers_a,
                    params={
                        "period_start": (date.today() - timedelta(days=5)).isoformat(),
                        "period_end": (date.today() + timedelta(days=5)).isoformat(),
                    },
                )
            ).json()
            assert Decimal(ldg_ap["closing_balance_base"]) == Decimal("2200.00")  # 4,200 bill - 2,000 paid
            kinds = set()
            for ap_en in ldg_ap["entries"]:
                d_ap = (
                    await client.get(
                        f"/api/v1/accounting/drilldown/journals/{ap_en['journal_entry_id']}",
                        headers=headers_a,
                    )
                ).json()
                if d_ap["source_document"]:
                    kinds.add(d_ap["source_document"]["document_kind"])
            assert {"vendor_bill", "vendor_payment"}.issubset(kinds)
        finally:
            await _cleanup_phase3_tenant(slug_a)
            await _cleanup_phase3_tenant(slug_b)


@pytest.mark.asyncio
async def test_phase4_typed_xlsx_formula_safe_csv_and_bilingual_pdf_exports() -> None:
    # 1) Direct CSV formula injection sanitizer unit checks
    assert sanitize_csv_text("=CMD|' /C calc'!A0") == "'=CMD|' /C calc'!A0"
    assert sanitize_csv_text("+SUM(1,2)") == "'+SUM(1,2)"
    assert sanitize_csv_text("-2+3+cmd") == "'-2+3+cmd"
    assert sanitize_csv_text("@SUM(A1:A5)") == "'@SUM(A1:A5)"
    # Legitimate pure signed numbers stay raw so numeric Excel/CSV totals work
    assert sanitize_csv_text("-200000.00") == "-200000.00"
    assert sanitize_csv_text(Decimal("-150.25")) == "-150.25"

    slug = f"p4-exp-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tid, _, _ = await _create_phase3_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            tid_uuid = uuid.UUID(tid)
            async with SessionLocal() as db:
                await ensure_default_accounts(db, tid_uuid)
                cli_code = "CLI-INJ"
                cli_sub = await provision_subledger_account(
                    db,
                    tenant_id=tid_uuid,
                    subledger_type="customer",
                    partner_ref=cli_code,
                    name_en="=CMD('evil') Customer",
                    name_ar="عميل +SUM(1,1) اختبار",
                )
                cli_coa = str(cli_sub["code"])
                await PostingEngine.create_journal(
                    db,
                    tenant_id=tid_uuid,
                    actor="owner",
                    entry_date=date(2026, 2, 15),
                    currency="YER",
                    description="=HYPERLINK(\"http://bad\") Test Formula Memo",
                    lines=(
                        {"account_code": cli_coa, "debit": Decimal("12500.50"), "credit": Decimal("0.00")},
                        {"account_code": "411111", "debit": Decimal("0.00"), "credit": Decimal("12500.50")},
                    ),
                    status_target="posted",
                    allow_control_accounts=True,
                    counterparty_type="client",
                    counterparty_ref=cli_code,
                    source_type="sales_invoice",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p4-exp-jrn:{tid}",
                )
                await db.commit()

            # 2) OpenXML .xlsx export check (English LTR & Arabic RTL + numeric cells + SUM formulas)
            xlsx_en = await client.get(
                "/api/v1/accounting/statements/trial-balance",
                headers=headers,
                params={"period_start": "2026-02-01", "period_end": "2026-02-28", "format": "xlsx", "lang": "en"},
            )
            assert xlsx_en.status_code == 200
            assert xlsx_en.headers["content-type"].startswith(
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            )
            with zipfile.ZipFile(io.BytesIO(xlsx_en.content), "r") as zf:
                assert "xl/worksheets/sheet1.xml" in zf.namelist()
                xml_root = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
            ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
            formula_cells = xml_root.findall(".//m:c[m:f]", ns)
            assert len(formula_cells) >= 2
            assert any((fc.findtext("m:f", namespaces=ns) or "").startswith("SUM(") for fc in formula_cells)
            numeric_cells = [
                c
                for c in xml_root.findall(".//m:c", ns)
                if c.attrib.get("t") != "inlineStr" and c.find("m:v", ns) is not None
            ]
            assert any(Decimal(c.findtext("m:v", namespaces=ns) or "0") == Decimal("12500.50") for c in numeric_cells)

            xlsx_ar = await client.get(
                "/api/v1/accounting/statements/trial-balance",
                headers=headers,
                params={"period_start": "2026-02-01", "period_end": "2026-02-28", "format": "xlsx", "lang": "ar"},
            )
            assert xlsx_ar.status_code == 200
            with zipfile.ZipFile(io.BytesIO(xlsx_ar.content), "r") as zf:
                sheet_ar = zf.read("xl/worksheets/sheet1.xml").decode("utf-8")
            assert 'rightToLeft="1"' in sheet_ar

            # 3) Formula-safe CSV export on partner statement & ledger (dangerous memo + account name escaped!)
            csv_res = await client.get(
                f"/api/v1/accounting/clients/{cli_code}/statement",
                headers=headers,
                params={"format": "csv", "lang": "en"},
            )
            assert csv_res.status_code == 200
            assert csv_res.headers["content-type"].startswith("text/csv")
            csv_text = csv_res.content.decode("utf-8-sig")
            parsed_rows = list(csv.reader(io.StringIO(csv_text)))
            assert len(parsed_rows) >= 2
            # Description cell started with '=HYPERLINK...' -> must begin with single apostrophe "'"
            assert any(cell.startswith("'=HYPERLINK") for row in parsed_rows for cell in row)

            # 4) Bilingual RTL & LTR PDF export check across statements & counterparty endpoint
            pdf_ar = await client.get(
                "/api/v1/accounting/statements/balance-sheet",
                headers=headers,
                params={"as_of": "2026-02-28", "format": "pdf", "lang": "ar"},
            )
            assert pdf_ar.status_code == 200
            assert pdf_ar.headers["content-type"] == "application/pdf"
            assert pdf_ar.content.startswith(b"%PDF-1.4")
            assert b"%%EOF" in pdf_ar.content[-64:]
            assert b"Direction: RTL" in pdf_ar.content
            assert len(pdf_ar.content) > 5000

            pdf_en = await client.get(
                f"/api/v1/accounting/clients/{cli_code}/statement",
                headers=headers,
                params={"format": "pdf", "lang": "en"},
            )
            assert pdf_en.status_code == 200
            assert pdf_en.content.startswith(b"%PDF-1.4")
            assert b"Direction: LTR" in pdf_en.content
        finally:
            await _cleanup_phase3_tenant(slug)
