"""Phase 3 end-to-end regression tests:
P3.1: Treasury per-wallet balances, non-negative overdraft guard, Bank Reconciliation, PDC register & Petty Cash imprest
P3.2: Tax Engine (effective-dated VAT/WHT, exemptions, IAS 2 Input VAT exclusion, Output VAT & WHT GL reconciliation)
P3.3: Fiscal Years, non-overlapping periods, DB period-lock triggers + anti-spoofing, Year-End Close -> 321100, Maker-Checker SoD & audit log immutability.
"""

from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import date, timedelta
from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.accounting import PostingEngine
from app.main import SessionLocal, app
from tests.conftest import TEST_ADMIN_TOKEN, TEST_STAFF_TOKEN


async def _create_phase3_tenant(
    client: AsyncClient, slug: str, default_currency: str = "YER"
) -> tuple[str, str, str]:
    res = await client.post(
        "/api/v1/tenants",
        headers={"X-API-Key": TEST_ADMIN_TOKEN},
        json={
            "slug": slug,
            "name": f"Phase3 {slug}",
            "default_currency": default_currency,
            "plan_tier": "enterprise",
        },
    )
    assert res.status_code == 201, res.text
    headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
    wh_res = await client.get("/api/v1/warehouses", headers=headers)
    assert wh_res.status_code == 200 and wh_res.json(), wh_res.text
    wh_id = wh_res.json()[0]["id"]
    async with SessionLocal() as db:
        tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug})
        assert tid is not None
        return str(tid), wh_id, slug


async def _create_session_staff(
    *,
    email: str,
    username: str,
    store_slug: str,
    tenant_id: str,
    role_code: str = "ACCOUNTANT",
    platform_role: str = "STORE_STAFF",
) -> tuple[str, str]:
    raw_token = f"spmp_p3_{secrets.token_urlsafe(24)}"
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    uid = uuid.uuid4()
    sid = uuid.uuid4()
    async with SessionLocal() as db:
        await db.execute(
            text(
                """
                INSERT INTO stores (store_id, slug, display_name, db_name)
                VALUES (:sid, :slug, :name, :dbn)
                ON CONFLICT (slug) DO NOTHING
                """
            ),
            {
                "sid": uuid.UUID(tenant_id),
                "slug": store_slug,
                "name": store_slug,
                "dbn": f"spmp_store_{store_slug}",
            },
        )
        await db.execute(
            text(
                """
                INSERT INTO platform_users (user_id, email, username, full_name, platform_role, is_active)
                VALUES (:uid, :email, :username, :full_name, :prole, TRUE)
                """
            ),
            {"uid": uid, "email": email, "username": username, "full_name": f"Staff {username}", "prole": platform_role},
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


async def _seed_liquidity(
    tenant_id: str,
    *,
    entry_date: date | None = None,
    cash: Decimal = Decimal("200000.00"),
    kuraimi: Decimal = Decimal("300000.00"),
    bank: Decimal = Decimal("500000.00"),
) -> None:
    dt = entry_date or date.today()
    total = cash + kuraimi + bank
    lines = []
    if cash > 0:
        lines.append({"account_code": "111111", "debit": cash, "credit": Decimal("0.00")})
    if kuraimi > 0:
        lines.append({"account_code": "111211", "debit": kuraimi, "credit": Decimal("0.00")})
    if bank > 0:
        lines.append({"account_code": "111215", "debit": bank, "credit": Decimal("0.00")})
    lines.append({"account_code": "311111", "debit": Decimal("0.00"), "credit": total})
    async with SessionLocal() as db:
        await PostingEngine.create_journal(
            db,
            tenant_id=uuid.UUID(tenant_id),
            actor="owner",
            entry_date=dt,
            currency="YER",
            description="Opening liquidity capital",
            lines=tuple(lines),
            status_target="posted",
            allow_control_accounts=False,
            source_type="manual_capital",
            source_id=str(uuid.uuid4()),
            idempotency_key=f"p3-cap:{tenant_id}:{uuid.uuid4()}",
        )
        await db.commit()


async def _cleanup_phase3_tenant(slug: str, emails: list[str] | None = None) -> None:
    async with SessionLocal() as db:
        tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug})
        if tid is not None:
            await db.execute(
                text("SELECT set_config('spmp.tenant_teardown', CAST(:tid AS TEXT), true)"),
                {"tid": str(tid)},
            )
            await db.execute(text("DELETE FROM portal_clients WHERE store_slug = :s"), {"s": slug})
            await db.execute(text("DELETE FROM stock_movements WHERE tenant_id = :tid"), {"tid": tid})
            await db.execute(
                text(
                    "DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE tenant_id = :tid)"
                ),
                {"tid": tid},
            )
            await db.execute(text("DELETE FROM orders WHERE tenant_id = :tid"), {"tid": tid})
            await db.execute(text("DELETE FROM store_memberships WHERE store_id = :tid"), {"tid": tid})
            await db.execute(text("DELETE FROM stores WHERE slug = :s"), {"s": slug})
            await db.execute(text("DELETE FROM tenants WHERE id = :tid"), {"tid": tid})
        for em in emails or []:
            await db.execute(text("DELETE FROM platform_users WHERE email = :e"), {"e": em})
        await db.commit()


@pytest.mark.asyncio
async def test_phase3_treasury_overdraft_guard_reconciliation_pdc_and_petty_cash() -> None:
    slug = f"p3-trs-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, _, _ = await _create_phase3_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            today = date.today()
            await _seed_liquidity(
                tenant_id,
                entry_date=today,
                cash=Decimal("200000.00"),
                kuraimi=Decimal("300000.00"),
                bank=Decimal("500000.00"),
            )

            # 1. Per-wallet live balances + strict overdraft guard on treasury transfer
            accts_res = await client.get("/api/v1/treasury/accounts", headers=headers)
            assert accts_res.status_code == 200, accts_res.text
            by_code = {a["code"]: a for a in accts_res.json()["accounts"]}
            assert Decimal(by_code["111111"]["balance_base"]) == Decimal("200000.00")
            assert Decimal(by_code["111211"]["balance_base"]) == Decimal("300000.00")
            assert Decimal(by_code["111215"]["balance_base"]) == Decimal("500000.00")
            assert Decimal(accts_res.json()["liquid_total_base"]) == Decimal("1000000.00")

            overdraft = await client.post(
                "/api/v1/accounting/treasury-transfers",
                headers=headers,
                json={
                    "from_account_code": "111211",
                    "to_account_code": "111111",
                    "amount": "350000.00",
                    "currency": "YER",
                    "entry_date": today.isoformat(),
                    "description": "Excessive wallet withdrawal",
                },
            )
            assert overdraft.status_code == 409, overdraft.text

            # Valid transfer 50,000 Kuraimi (111211) -> Bank (111215)
            xfer = await client.post(
                "/api/v1/accounting/treasury-transfers",
                headers=headers,
                json={
                    "from_account_code": "111211",
                    "to_account_code": "111215",
                    "amount": "50000.00",
                    "currency": "YER",
                    "entry_date": today.isoformat(),
                    "description": "Sweep Kuraimi to Corporate Bank",
                },
            )
            assert xfer.status_code == 201, xfer.text

            # 2. Bank Reconciliation CSV import -> auto-match 50,000 + adjust -1,500 bank fee -> finalize
            csv_body = "\n".join(
                [
                    f"{today.isoformat()},KRM-SWEEP,Sweep from Kuraimi,50000.00",
                    f"{today.isoformat()},FEE-DEC,Monthly bank service fee,-1500.00",
                ]
            )
            imp = await client.post(
                "/api/v1/treasury/reconciliations/import",
                headers=headers,
                json={
                    "account_code": "111215",
                    "statement_ref": "BANK-STMT-01",
                    "period_start": (today - timedelta(days=2)).isoformat(),
                    "period_end": today.isoformat(),
                    "opening_balance": "500000.00",
                    "closing_balance": "548500.00",
                    "csv_text": csv_body,
                },
            )
            assert imp.status_code == 201, imp.text
            sess = imp.json()
            assert sess["matched_count"] == 1
            assert sess["unmatched_count"] == 1

            # Finalizing while unmatched lines exist must fail 409
            fin_early = await client.post(
                f"/api/v1/treasury/reconciliations/{sess['id']}/finalize",
                headers=headers,
                json={},
            )
            assert fin_early.status_code == 409

            unmatched_line = next(ln for ln in sess["lines"] if ln["match_status"] == "UNMATCHED")
            adj = await client.post(
                f"/api/v1/treasury/reconciliations/{sess['id']}/lines/{unmatched_line['id']}/match",
                headers=headers,
                json={
                    "action": "post_adjustment",
                    "offset_account_code": "611115",
                    "description": "Bank service charges",
                },
            )
            assert adj.status_code == 200, adj.text
            assert adj.json()["unmatched_count"] == 0
            assert Decimal(adj.json()["difference_base"]) == Decimal("0.00")

            fin = await client.post(
                f"/api/v1/treasury/reconciliations/{sess['id']}/finalize",
                headers=headers,
                json={},
            )
            assert fin.status_code == 200, fin.text
            assert fin.json()["status"] == "RECONCILED"
            assert Decimal(fin.json()["gl_book_balance_base"]) == Decimal("548500.00")

            # 3. PDC / Cheque Register (Inbound & Outbound: maturity guard, clear & bounce)
            cli = (
                await client.post(
                    "/api/v1/portal-clients",
                    headers=headers,
                    json={
                        "workshop_name": "P3 Motor Works",
                        "phone": "777000111",
                        "credit_status": "APPROVED",
                        "credit_limit": "500000.00",
                        "currency": "YER",
                    },
                )
            ).json()
            vnd = (
                await client.post(
                    "/api/v1/procurement/vendors",
                    headers=headers,
                    json={"code": "V-P3", "name_en": "P3 Supplier", "name_ar": "مورد 3", "currency": "YER"},
                )
            ).json()

            future_date = today + timedelta(days=5)
            chq_fut = await client.post(
                "/api/v1/treasury/cheques",
                headers=headers,
                json={
                    "cheque_number": "CHQ-IN-01",
                    "direction": "INBOUND",
                    "counterparty_type": "client",
                    "counterparty_ref": cli["client_code"],
                    "bank_account_code": "111215",
                    "drawer_bank_name": "Tadhamon Bank",
                    "issue_date": today.isoformat(),
                    "maturity_date": future_date.isoformat(),
                    "amount": "40000.00",
                },
            )
            assert chq_fut.status_code == 201, chq_fut.text
            # Cannot clear before maturity date
            early_clr = await client.post(
                f"/api/v1/treasury/cheques/{chq_fut.json()['id']}/clear",
                headers=headers,
                json={"cleared_date": today.isoformat()},
            )
            assert early_clr.status_code == 409

            # Clear mature inbound cheque -> debits 111215 (+25,000), credits 111312
            chq_mat = await client.post(
                "/api/v1/treasury/cheques",
                headers=headers,
                json={
                    "cheque_number": "CHQ-IN-02",
                    "direction": "INBOUND",
                    "counterparty_type": "client",
                    "counterparty_ref": cli["client_code"],
                    "bank_account_code": "111215",
                    "drawer_bank_name": "CAC Bank",
                    "issue_date": (today - timedelta(days=3)).isoformat(),
                    "maturity_date": today.isoformat(),
                    "amount": "25000.00",
                },
            )
            assert chq_mat.status_code == 201, chq_mat.text
            clr_ok = await client.post(
                f"/api/v1/treasury/cheques/{chq_mat.json()['id']}/clear",
                headers=headers,
                json={"cleared_date": today.isoformat()},
            )
            assert clr_ok.status_code == 200 and clr_ok.json()["status"] == "CLEARED"

            # Bounce the first inbound cheque -> reinstates client AR (1121xxxx) and clears 111312!
            bnc_in = await client.post(
                f"/api/v1/treasury/cheques/{chq_fut.json()['id']}/bounce",
                headers=headers,
                json={"bounced_date": today.isoformat(), "reason": "Insufficient funds"},
            )
            assert bnc_in.status_code == 200 and bnc_in.json()["status"] == "BOUNCED"

            # Register & clear outbound vendor PDC (214114 -> 111215)
            chq_out = await client.post(
                "/api/v1/treasury/cheques",
                headers=headers,
                json={
                    "cheque_number": "CHQ-OUT-01",
                    "direction": "OUTBOUND",
                    "counterparty_type": "vendor",
                    "counterparty_ref": vnd["code"],
                    "bank_account_code": "111215",
                    "drawer_bank_name": "Corporate Bank",
                    "issue_date": (today - timedelta(days=2)).isoformat(),
                    "maturity_date": today.isoformat(),
                    "amount": "15000.00",
                },
            )
            assert chq_out.status_code == 201, chq_out.text
            clr_out = await client.post(
                f"/api/v1/treasury/cheques/{chq_out.json()['id']}/clear",
                headers=headers,
                json={"cleared_date": today.isoformat()},
            )
            assert clr_out.status_code == 200 and clr_out.json()["status"] == "CLEARED"

            # 4. Petty Cash Imprest Fund: Establish 50,000, Expense w/ VAT5, cap checks & Replenish
            fund = (
                await client.post(
                    "/api/v1/treasury/petty-cash/funds",
                    headers=headers,
                    json={
                        "fund_code": "PC-HQ",
                        "name_en": "HQ Imprest",
                        "name_ar": "عهدة المركز الرئيسي",
                        "custodian_name": "Salim",
                        "imprest_limit": "50000.00",
                        "account_code": "111112",
                    },
                )
            )
            assert fund.status_code == 201, fund.text
            fid = fund.json()["id"]

            est = await client.post(
                "/api/v1/treasury/petty-cash/vouchers",
                headers=headers,
                json={
                    "fund_id": fid,
                    "voucher_type": "ESTABLISH",
                    "voucher_date": today.isoformat(),
                    "payee_or_source": "111111 Main Vault",
                    "subtotal_amount": "50000.00",
                    "funding_account_code": "111111",
                    "description": "Establish imprest fund",
                },
            )
            assert est.status_code == 201, est.text

            # Expense exceeding balance -> 409
            over_exp = await client.post(
                "/api/v1/treasury/petty-cash/vouchers",
                headers=headers,
                json={
                    "fund_id": fid,
                    "voucher_type": "EXPENSE",
                    "voucher_date": today.isoformat(),
                    "payee_or_source": "Hardware Store",
                    "subtotal_amount": "60000.00",
                    "expense_account_code": "611111",
                    "description": "Over limit",
                },
            )
            assert over_exp.status_code == 409

            # Valid Expense: 10,000 + 5% VAT5 = 10,500 total -> 111112 balance drops to 39,500
            exp_ok = await client.post(
                "/api/v1/treasury/petty-cash/vouchers",
                headers=headers,
                json={
                    "fund_id": fid,
                    "voucher_type": "EXPENSE",
                    "voucher_date": today.isoformat(),
                    "payee_or_source": "Stationery Shop",
                    "subtotal_amount": "10000.00",
                    "expense_account_code": "611111",
                    "tax_code": "VAT5",
                    "description": "Office consumables with VAT",
                },
            )
            assert exp_ok.status_code == 201, exp_ok.text
            assert Decimal(exp_ok.json()["tax_amount"]) == Decimal("500.00")
            assert Decimal(exp_ok.json()["total_amount"]) == Decimal("10500.00")

            # Replenishing more than missing imprest (12,000 > 10,500) -> 409
            over_rep = await client.post(
                "/api/v1/treasury/petty-cash/vouchers",
                headers=headers,
                json={
                    "fund_id": fid,
                    "voucher_type": "REPLENISH",
                    "voucher_date": today.isoformat(),
                    "payee_or_source": "111111 Main Vault",
                    "subtotal_amount": "12000.00",
                    "funding_account_code": "111111",
                    "description": "Over-replenishment attempt",
                },
            )
            assert over_rep.status_code == 409

            rep_ok = await client.post(
                "/api/v1/treasury/petty-cash/vouchers",
                headers=headers,
                json={
                    "fund_id": fid,
                    "voucher_type": "REPLENISH",
                    "voucher_date": today.isoformat(),
                    "payee_or_source": "111111 Main Vault",
                    "subtotal_amount": "10500.00",
                    "funding_account_code": "111111",
                    "description": "Exact imprest replenishment",
                },
            )
            assert rep_ok.status_code == 201, rep_ok.text
            funds_after = (await client.get("/api/v1/treasury/petty-cash/funds", headers=headers)).json()
            assert Decimal(funds_after[0]["current_gl_balance_base"]) == Decimal("50000.00")
        finally:
            await _cleanup_phase3_tenant(slug)


@pytest.mark.asyncio
async def test_phase3_vat_wht_exemptions_and_tax_returns_reconcile_to_gl() -> None:
    slug = f"p3-tax-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, wh_id, _ = await _create_phase3_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            await _seed_liquidity(tenant_id, entry_date=date(2026, 6, 1))

            # 1. Seed defaults and schedule effective-dated VAT5 change: 5% -> 10% starting 2026-07-01
            codes_res = await client.get("/api/v1/tax/codes", headers=headers)
            assert codes_res.status_code == 200, codes_res.text
            code_map = {c["code"]: c for c in codes_res.json()}
            assert {"VAT5", "VAT0", "EXEMPT", "WHT2", "WHT5"}.issubset(code_map.keys())

            rate_res = await client.post(
                "/api/v1/tax/codes/VAT5/rates",
                headers=headers,
                json={"rate_percent": "10.0000", "effective_from": "2026-07-01"},
            )
            assert rate_res.status_code == 201, rate_res.text

            # 2. P2P 3-Way Bill on 2026-06-15 uses 5% rate: 10 * 1,000 + 500 VAT = 10,500
            # Verify IAS 2.11: Input VAT (115111 = 500.00) is EXCLUDED from Inventory WAC (1,000.000000)!
            vnd = (
                await client.post(
                    "/api/v1/procurement/vendors",
                    headers=headers,
                    json={"code": "V-TAX", "name_en": "Taxable Supplier", "name_ar": "مورد خاضع", "currency": "YER"},
                )
            ).json()
            part_tax = (
                await client.post(
                    "/api/v1/parts",
                    headers=headers,
                    json={
                        "sku": "FILTER-TAX",
                        "oem_part_number": "OEM-F-TAX",
                        "name": "Taxable Filter",
                        "unit_price": "2000.00",
                        "tax_code": "VAT5",
                    },
                )
            ).json()
            po = (
                await client.post(
                    "/api/v1/procurement/purchase-orders",
                    headers=headers,
                    json={
                        "vendor_id": vnd["id"],
                        "warehouse_id": wh_id,
                        "tax_code": "VAT5",
                        "lines": [{"part_id": part_tax["id"], "ordered_qty": "10.000", "unit_cost": "1000.00"}],
                    },
                )
            ).json()
            grn = (
                await client.post(
                    "/api/v1/procurement/grns",
                    headers=headers,
                    json={
                        "po_id": po["id"],
                        "vendor_id": vnd["id"],
                        "warehouse_id": wh_id,
                        "receipt_date": "2026-06-15",
                        "lines": [
                            {
                                "po_line_id": po["lines"][0]["id"],
                                "part_id": part_tax["id"],
                                "received_qty": "10.000",
                            }
                        ],
                    },
                )
            ).json()
            bill = await client.post(
                "/api/v1/procurement/bills",
                headers=headers,
                json={
                    "vendor_id": vnd["id"],
                    "grn_id": grn["id"],
                    "supplier_invoice_number": "SUP-TAX-01",
                    "bill_date": "2026-06-15",
                    "tax_code": "VAT5",
                    "lines": [
                        {
                            "grn_line_id": grn["lines"][0]["id"],
                            "billed_qty": "10.000",
                            "unit_cost": "1000.00",
                            "tax_code": "VAT5",
                        }
                    ],
                },
            )
            assert bill.status_code == 201, bill.text
            assert Decimal(bill.json()["subtotal_amount"]) == Decimal("10000.00")
            assert Decimal(bill.json()["tax_amount"]) == Decimal("500.00")
            assert Decimal(bill.json()["total_amount"]) == Decimal("10500.00")

            inv_check = (
                await client.get(f"/api/v1/inventory?part_id={part_tax['id']}", headers=headers)
            ).json()[0]
            assert Decimal(inv_check["unit_cost_avg"]) == Decimal("1000.000000")
            assert Decimal(inv_check["total_cost_value"]) == Decimal("10000.00")

            # Pay full 10,500 bill with WHT2 (2% of pre-VAT 10,000 = 200.00 WHT, net cash = 10,300.00)
            vpay = await client.post(
                f"/api/v1/procurement/bills/{bill.json()['id']}/payments",
                headers=headers,
                json={
                    "amount": "10500.00",
                    "payment_method": "bank_transfer",
                    "payment_date": "2026-06-20",
                    "wht_code": "WHT2",
                    "reference": "VP-WHT-01",
                },
            )
            assert vpay.status_code == 201, vpay.text
            assert Decimal(vpay.json()["wht_amount"]) == Decimal("200.00")
            assert Decimal(vpay.json()["net_cash_amount"]) == Decimal("10300.00")
            assert vpay.json()["bill_status"] == "paid"

            # 3. O2C Taxable Invoice vs Tax-Exempt Customer + RMA Output VAT Reversal
            taxable_cli = (
                await client.post(
                    "/api/v1/portal-clients",
                    headers=headers,
                    json={
                        "workshop_name": "Taxable Garage",
                        "phone": "771111111",
                        "credit_status": "APPROVED",
                        "credit_limit": "50000.00",
                        "tax_exempt": False,
                    },
                )
            ).json()
            exempt_cli = (
                await client.post(
                    "/api/v1/portal-clients",
                    headers=headers,
                    json={
                        "workshop_name": "NGO Exempt Workshop",
                        "phone": "772222222",
                        "credit_status": "APPROVED",
                        "credit_limit": "50000.00",
                        "tax_exempt": True,
                        "tax_exemption_reason": "Diplomatic / Charity exemption cert #88",
                    },
                )
            ).json()

            # Taxable order (uses default date = today >= 2026-07-01, so effective VAT5 = 10%!)
            # 2 units * 2,000 = 4,000 subtotal + 400 Output VAT = 4,400 total
            o_tax = await client.post(
                "/api/v1/orders",
                headers=headers,
                json={
                    "currency": "YER",
                    "portal_client_id": taxable_cli["id"],
                    "reserved_warehouse_id": wh_id,
                    "tax_code": "VAT5",
                    "items": [{"part_id": part_tax["id"], "quantity": "2.000", "tax_code": "VAT5"}],
                },
            )
            assert o_tax.status_code == 201, o_tax.text
            assert Decimal(o_tax.json()["subtotal_amount"]) == Decimal("4000.00")
            assert Decimal(o_tax.json()["tax_amount"]) == Decimal("400.00")
            assert Decimal(o_tax.json()["total_amount"]) == Decimal("4400.00")

            assert (
                await client.patch(f"/api/v1/orders/{o_tax.json()['id']}/status", headers=headers, json={"status": "confirmed"})
            ).status_code == 200
            assert (
                await client.patch(f"/api/v1/orders/{o_tax.json()['id']}/status", headers=headers, json={"status": "fulfilled"})
            ).status_code == 200

            # Exempt order for same taxable part -> must compute 0.00 VAT!
            o_ex = await client.post(
                "/api/v1/orders",
                headers=headers,
                json={
                    "currency": "YER",
                    "portal_client_id": exempt_cli["id"],
                    "reserved_warehouse_id": wh_id,
                    "tax_code": "VAT5",
                    "items": [{"part_id": part_tax["id"], "quantity": "1.000", "tax_code": "VAT5"}],
                },
            )
            assert o_ex.status_code == 201, o_ex.text
            assert Decimal(o_ex.json()["tax_amount"]) == Decimal("0.00")
            assert Decimal(o_ex.json()["total_amount"]) == Decimal("2000.00")

            # RMA returning 1 unit of o_tax (2,000 pre-VAT): proportionally reverses 200.00 Output VAT!
            o_detail = (await client.get(f"/api/v1/orders/{o_tax.json()['id']}", headers=headers)).json()
            rma = await client.post(
                f"/api/v1/orders/{o_tax.json()['id']}/rmas",
                headers=headers,
                json={
                    "order_item_id": o_detail["items"][0]["id"],
                    "warehouse_id": wh_id,
                    "reason_code": "NO_LONGER_NEEDED",
                    "qty_requested": "1.000",
                },
            )
            assert rma.status_code == 201, rma.text
            # RMA returning 1 unit of o_tax (2,000 pre-VAT + 200 VAT = 2,200 gross): reverses 200.00 Output VAT!
            rma_res = await client.post(
                f"/api/v1/rmas/{rma.json()['id']}/resolve",
                headers=headers,
                json={"disposition": "RESTOCK_SELLABLE", "qty_accepted": "1.000", "refund_amount": "2200.00"},
            )
            assert rma_res.status_code == 200, rma_res.text

            # 4. Verify VAT Return & WHT Summary reconcile cleanly to GL
            today = date.today()
            vat_ret = await client.get(
                f"/api/v1/tax/vat-return?period_start=2026-06-01&period_end={today.isoformat()}",
                headers=headers,
            )
            assert vat_ret.status_code == 200, vat_ret.text
            vr = vat_ret.json()
            assert vr["gl_reconciled"] is True
            assert Decimal(vr["output_vat_gross_base"]) == Decimal("400.00")
            assert Decimal(vr["output_vat_returns_base"]) == Decimal("200.00")
            assert Decimal(vr["output_vat_net_base"]) == Decimal("200.00")
            assert Decimal(vr["input_vat_net_base"]) == Decimal("500.00")
            assert Decimal(vr["net_vat_payable_base"]) == Decimal("-300.00")

            wht_ret = await client.get(
                f"/api/v1/tax/wht-summary?period_start=2026-06-01&period_end={today.isoformat()}",
                headers=headers,
            )
            assert wht_ret.status_code == 200, wht_ret.text
            wr = wht_ret.json()
            assert wr["gl_reconciled"] is True
            assert Decimal(wr["wht_withheld_subledger_base"]) == Decimal("200.00")
            assert Decimal(wr["wht_payable_gl_base"]) == Decimal("200.00")
        finally:
            await _cleanup_phase3_tenant(slug)


@pytest.mark.asyncio
async def test_phase3_period_locks_spoofing_year_end_close_sod_and_audit_immutability() -> None:
    slug = f"p3-cls-{uuid.uuid4().hex[:8]}"
    u1_email = f"maker-{uuid.uuid4().hex[:6]}@p3.test"
    u2_email = f"checker-{uuid.uuid4().hex[:6]}@p3.test"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, wh_id, _ = await _create_phase3_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            _, u1_token = await _create_session_staff(
                email=u1_email,
                username=f"maker_{uuid.uuid4().hex[:6]}",
                store_slug=slug,
                tenant_id=tenant_id,
                platform_role="PLATFORM_ADMIN",
            )
            _, u2_token = await _create_session_staff(
                email=u2_email,
                username=f"checker_{uuid.uuid4().hex[:6]}",
                store_slug=slug,
                tenant_id=tenant_id,
                platform_role="PLATFORM_ADMIN",
            )

            # 1. Create Fiscal Year FY2025 with 12 auto-periods & verify overlapping period returns 409
            fy = await client.post(
                "/api/v1/fiscal-years",
                headers=headers,
                json={
                    "year_code": "FY2025",
                    "name_en": "Fiscal Year 2025",
                    "name_ar": "السنة المالية 2025",
                    "starts_on": "2025-01-01",
                    "ends_on": "2025-12-31",
                    "retained_earnings_account_code": "321100",
                    "auto_create_monthly_periods": True,
                },
            )
            assert fy.status_code == 201, fy.text
            fy_id = fy.json()["id"]

            overlap = await client.post(
                "/api/v1/accounting/periods",
                headers=headers,
                json={"starts_on": "2025-12-15", "ends_on": "2026-01-15"},
            )
            assert overlap.status_code == 409

            periods = (await client.get("/api/v1/accounting/periods", headers=headers)).json()
            dec_period = next(p for p in periods if p["period_code"] == "2025-12")

            # Seed 2025 revenue (10,000) & expense (3,000) -> Net Profit = 7,000, plus a 2025 vendor bill
            await _seed_liquidity(tenant_id, entry_date=date(2025, 12, 10))
            async with SessionLocal() as db:
                await PostingEngine.create_journal(
                    db,
                    tenant_id=uuid.UUID(tenant_id),
                    actor="accountant",
                    entry_date=date(2025, 12, 12),
                    currency="YER",
                    description="2025 Cash Sales",
                    lines=(
                        {"account_code": "111111", "debit": Decimal("10000.00"), "credit": Decimal("0.00")},
                        {"account_code": "411111", "debit": Decimal("0.00"), "credit": Decimal("10000.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=False,
                    source_type="manual_journal",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p3-rev:{uuid.uuid4()}",
                )
                await PostingEngine.create_journal(
                    db,
                    tenant_id=uuid.UUID(tenant_id),
                    actor="accountant",
                    entry_date=date(2025, 12, 14),
                    currency="YER",
                    description="2025 Operating Expense",
                    lines=(
                        {"account_code": "611111", "debit": Decimal("3000.00"), "credit": Decimal("0.00")},
                        {"account_code": "111111", "debit": Decimal("0.00"), "credit": Decimal("3000.00")},
                    ),
                    status_target="posted",
                    allow_control_accounts=False,
                    source_type="manual_journal",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p3-exp:{uuid.uuid4()}",
                )
                # Also create a draft journal in 2025-12 to verify close-checklist gate!
                draft_id = await PostingEngine.create_journal(
                    db,
                    tenant_id=uuid.UUID(tenant_id),
                    actor="accountant",
                    entry_date=date(2025, 12, 18),
                    currency="YER",
                    description="Unposted draft blocking close",
                    lines=(
                        {"account_code": "611111", "debit": Decimal("100.00"), "credit": Decimal("0.00")},
                        {"account_code": "111111", "debit": Decimal("0.00"), "credit": Decimal("100.00")},
                    ),
                    status_target="draft",
                    allow_control_accounts=False,
                    source_type="manual_journal",
                    source_id=str(uuid.uuid4()),
                    idempotency_key=f"p3-drf:{uuid.uuid4()}",
                )
                await db.commit()

            # Create a 2025-12 GRN + Vendor Bill before closing 2025-12 (must still be payable in 2026-01!)
            vnd = (
                await client.post(
                    "/api/v1/procurement/vendors",
                    headers=headers,
                    json={"code": "V-2025", "name_en": "Prior Year Vendor", "name_ar": "مورد 2025", "currency": "YER"},
                )
            ).json()
            part = (
                await client.post(
                    "/api/v1/parts",
                    headers=headers,
                    json={"sku": "P-2025", "oem_part_number": "O-2025", "name": "2025 Gasket", "unit_price": "500.00"},
                )
            ).json()
            grn_2025 = (
                await client.post(
                    "/api/v1/procurement/grns",
                    headers=headers,
                    json={
                        "vendor_id": vnd["id"],
                        "warehouse_id": wh_id,
                        "receipt_date": "2025-12-20",
                        "lines": [{"part_id": part["id"], "received_qty": "2.000", "unit_cost": "250.00"}],
                    },
                )
            ).json()
            bill_2025 = (
                await client.post(
                    "/api/v1/procurement/bills",
                    headers=headers,
                    json={
                        "vendor_id": vnd["id"],
                        "grn_id": grn_2025["id"],
                        "supplier_invoice_number": "INV-2025-99",
                        "bill_date": "2025-12-21",
                        "lines": [{"grn_line_id": grn_2025["lines"][0]["id"], "billed_qty": "2.000", "unit_cost": "250.00"}],
                    },
                )
            ).json()

            # Checklist detects 1 unposted draft; closing without override returns 409
            chk_res = await client.get(
                f"/api/v1/accounting/periods/{dec_period['id']}/close-checklist", headers=headers
            )
            assert chk_res.status_code == 200 and chk_res.json()["unposted_journals"] == 1
            cls_block = await client.post(
                f"/api/v1/accounting/periods/{dec_period['id']}/close",
                headers=headers,
                json={"ignore_unposted_drafts": False},
            )
            assert cls_block.status_code == 409

            # Post/remove draft -> close 2025-12 cleanly
            async with SessionLocal() as db:
                await db.execute(text("DELETE FROM accounting_journal_lines WHERE journal_entry_id = :jid"), {"jid": draft_id})
                await db.execute(text("DELETE FROM accounting_journal_entries WHERE id = :jid"), {"jid": draft_id})
                await db.commit()

            cls_ok = await client.post(
                f"/api/v1/accounting/periods/{dec_period['id']}/close",
                headers=headers,
                json={"ignore_unposted_drafts": False},
            )
            assert cls_ok.status_code == 200 and cls_ok.json()["status"] == "closed"

            # 2. DB period-lock trigger blocks backdated writes + anti-spoofing, WITHOUT tripping 503 circuit breaker!
            backdated_bill = await client.post(
                "/api/v1/procurement/bills",
                headers=headers,
                json={
                    "vendor_id": vnd["id"],
                    "grn_id": grn_2025["id"],
                    "supplier_invoice_number": "INV-2025-LATE",
                    "bill_date": "2025-12-25",
                    "lines": [{"grn_line_id": grn_2025["lines"][0]["id"], "billed_qty": "1.000", "unit_cost": "250.00"}],
                },
            )
            assert backdated_bill.status_code == 409

            # Raw SQL spoof attempt: period_code = '2026-01' while entry_date = '2025-12-28' -> DBAPIError!
            async with SessionLocal() as db:
                with pytest.raises(DBAPIError):
                    await db.execute(
                        text(
                            """
                            INSERT INTO accounting_journal_entries
                                (id, tenant_id, entry_number, entry_date, period_code, currency, base_currency_code, fx_rate_to_base, description, status)
                            VALUES
                                (:id, :tid, 'JRN-SPOOF', '2025-12-28', '2026-01', 'YER', 'YER', 1.0, 'Spoof period', 'draft')
                            """
                        ),
                        {"id": uuid.uuid4(), "tid": uuid.UUID(tenant_id)},
                    )
                await db.rollback()

            # Open-period payment (2026-01-10) on closed-period 2025-12 vendor bill MUST succeed!
            open_pay = await client.post(
                f"/api/v1/procurement/bills/{bill_2025['id']}/payments",
                headers=headers,
                json={
                    "amount": "500.00",
                    "payment_method": "cash",
                    "payment_date": "2026-01-10",
                    "reference": "PAY-2026-JAN",
                },
            )
            assert open_pay.status_code == 201, open_pay.text

            # 3. Year-End Close -> zeros 4xxxxx-6xxxxx into 321100 Retained Earnings & blocks period reopen!
            yec = await client.post(
                f"/api/v1/fiscal-years/{fy_id}/year-end-close",
                headers=headers,
                json={"close_date": "2025-12-31"},
            )
            assert yec.status_code == 200, yec.text
            assert Decimal(yec.json()["net_income_base"]) == Decimal("7000.00")

            tb_pre = (
                await client.get(
                    "/api/v1/accounting/trial-balance?as_of=2025-12-31&post_close=false",
                    headers=headers,
                )
            ).json()
            pre_rev = sum(Decimal(r["base_credit"]) - Decimal(r["base_debit"]) for r in tb_pre["accounts"] if r["code"] == "411111")
            assert pre_rev == Decimal("10000.00")

            tb_post = (
                await client.get(
                    "/api/v1/accounting/trial-balance?as_of=2025-12-31&post_close=true",
                    headers=headers,
                )
            ).json()
            post_pnl_net = sum(
                Decimal(r["base_balance"])
                for r in tb_post["accounts"]
                if r["code"][0] in ("4", "5", "6")
            )
            assert post_pnl_net == Decimal("0.00")
            post_re = sum(
                Decimal(r["base_credit"]) - Decimal(r["base_debit"])
                for r in tb_post["accounts"]
                if r["code"] == "321100"
            )
            assert post_re == Decimal("7000.00")

            # Cannot reopen period inside closed fiscal year
            reopen_blk = await client.post(
                f"/api/v1/accounting/periods/{dec_period['id']}/reopen",
                headers=headers,
                json={"reopen_reason": "Attempting post-FY close reopen"},
            )
            assert reopen_blk.status_code == 409

            # 4. Governance Maker-Checker SoD + append-only audit log immutability
            maker_headers = {"Authorization": f"Bearer {u1_token}", "X-Tenant-Slug": slug}
            checker_headers = {"Authorization": f"Bearer {u2_token}", "X-Tenant-Slug": slug}
            gov_req = await client.post(
                "/api/v1/governance/requests",
                headers=maker_headers,
                json={
                    "entity_type": "order",
                    "requested_action": "status_change",
                    "payload": {"note": "SoD check"},
                },
            )
            assert gov_req.status_code == 201, gov_req.text
            req_id = gov_req.json()["id"]

            self_rev = await client.post(
                f"/api/v1/admin/governance/requests/{req_id}/review",
                headers=maker_headers,
                json={"decision": "approved", "notes": "Self approval test"},
            )
            assert self_rev.status_code == 403

            peer_rev = await client.post(
                f"/api/v1/admin/governance/requests/{req_id}/review",
                headers=checker_headers,
                json={"decision": "rejected", "notes": "Reviewed by independent checker"},
            )
            assert peer_rev.status_code == 200, peer_rev.text

            # DB CHECK constraint enforces Maker-Checker even on raw SQL bypass attempts
            async with SessionLocal() as db:
                with pytest.raises(DBAPIError):
                    await db.execute(
                        text(
                            "UPDATE governance_requests SET reviewed_by = submitted_by WHERE id = :rid"
                        ),
                        {"rid": uuid.UUID(req_id)},
                    )
                await db.rollback()

            async with SessionLocal() as db:
                with pytest.raises(DBAPIError):
                    await db.execute(
                        text("UPDATE governance_audit_log SET notes = 'tampered' WHERE tenant_id = :tid"),
                        {"tid": uuid.UUID(tenant_id)},
                    )
                await db.rollback()
                with pytest.raises(DBAPIError):
                    await db.execute(
                        text("DELETE FROM governance_audit_log WHERE tenant_id = :tid"),
                        {"tid": uuid.UUID(tenant_id)},
                    )
                await db.rollback()
        finally:
            await _cleanup_phase3_tenant(slug, [u1_email, u2_email])
