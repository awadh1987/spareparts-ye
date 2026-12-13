"""Phase 2 end-to-end regression tests: IAS 21 FX, IAS 2 WAC & 4-bucket & UOM, O2C/P2P, RMA, and Core Deposits."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.accounting import PostingEngine, resolve_spot_fx_rate
from app.main import SessionLocal, app
from tests.conftest import TEST_ADMIN_TOKEN, TEST_STAFF_TOKEN


async def _create_phase2_tenant(client: AsyncClient, slug: str, default_currency: str = "YER") -> tuple[str, str, str]:
    res = await client.post(
        "/api/v1/tenants",
        headers={"X-API-Key": TEST_ADMIN_TOKEN},
        json={
            "slug": slug,
            "name": f"Phase2 {slug}",
            "default_currency": default_currency,
            "plan_tier": "enterprise",
        },
    )
    assert res.status_code == 201, res.text

    staff_headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
    wh_res = await client.get("/api/v1/warehouses", headers=staff_headers)
    assert wh_res.status_code == 200 and wh_res.json(), wh_res.text
    wh_id = wh_res.json()[0]["id"]

    async with SessionLocal() as db:
        tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug})
        assert tid is not None
        return str(tid), wh_id, slug


async def _seed_treasury_cash(tenant_id: str, amount: Decimal, currency: str = "YER") -> None:
    async with SessionLocal() as db:
        await PostingEngine.create_journal(
            db,
            tenant_id=uuid.UUID(tenant_id),
            actor="owner",
            entry_date=date.today(),
            currency=currency,
            description="Initial treasury capital funding",
            lines=(
                {"account_code": "111111", "debit": amount, "credit": Decimal("0.00")},
                {"account_code": "311111", "debit": Decimal("0.00"), "credit": amount},
            ),
            status_target="posted",
            allow_control_accounts=False,
            source_type="manual_capital",
            source_id=str(uuid.uuid4()),
            idempotency_key=f"cap:{tenant_id}:{uuid.uuid4()}",
        )
        await db.commit()


async def _cleanup_phase2_tenant(slug: str) -> None:
    async with SessionLocal() as db:
        tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug})
        if tid is not None:
            await db.execute(
                text("SELECT set_config('spmp.tenant_teardown', CAST(:tid AS TEXT), true)"),
                {"tid": str(tid)},
            )
            await db.execute(text("DELETE FROM portal_clients WHERE store_slug = :s"), {"s": slug})
            await db.execute(
                text("DELETE FROM stock_movements WHERE tenant_id = :tid"), {"tid": tid}
            )
            await db.execute(
                text(
                    "DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE tenant_id = :tid)"
                ),
                {"tid": tid},
            )
            await db.execute(text("DELETE FROM orders WHERE tenant_id = :tid"), {"tid": tid})
            await db.execute(text("DELETE FROM tenants WHERE id = :tid"), {"tid": tid})
        await db.commit()


@pytest.mark.asyncio
async def test_phase2_ias21_fx_spot_realized_gain_and_revaluation() -> None:
    slug = f"p2-fx-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, wh_id, _ = await _create_phase2_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            # 1. Verify missing historical spot rate (before bootstrap 2020-01-01) raises 409 rather than silent 1.
            async with SessionLocal() as db:
                with pytest.raises(Exception) as exc_info:
                    await resolve_spot_fx_rate(
                        db,
                        tenant_id=uuid.UUID(tenant_id),
                        from_currency="USD",
                        to_currency="YER",
                        as_of=datetime(2019, 1, 1, tzinfo=UTC),
                    )
                assert getattr(exc_info.value, "status_code", None) == 409

            # 2. Verify explicit fx_rate_to_base=1 for USD->YER is rejected (422).
            bad_jrn = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": date.today().isoformat(),
                    "currency": "USD",
                    "description": "Invalid FX 1 test",
                    "mode": "direct_post",
                    "lines": [
                        {"account_code": "111111", "debit": "10.00", "credit": "0.00"},
                        {"account_code": "411111", "debit": "0.00", "credit": "10.00"},
                    ],
                },
            )
            assert bad_jrn.status_code == 201  # Uses bootstrap FX 535 automatically!
            assert Decimal(bad_jrn.json()["fx_rate_to_base"]) == Decimal("535.00000000")
            assert Decimal(bad_jrn.json()["base_debit_total"]) == Decimal("5350.00")

            # Direct PostingEngine check rejecting silent rate=1 for foreign currency:
            async with SessionLocal() as db:
                with pytest.raises(Exception) as exc_one:
                    await PostingEngine.create_journal(
                        db,
                        tenant_id=uuid.UUID(tenant_id),
                        actor="accountant",
                        entry_date=date.today(),
                        currency="USD",
                        description="Must reject explicit 1",
                        lines=(
                            {"account_code": "111111", "debit": Decimal("10"), "credit": Decimal("0")},
                            {"account_code": "411111", "debit": Decimal("0"), "credit": Decimal("10")},
                        ),
                        fx_rate_to_base=Decimal("1.00000000"),
                    )
                assert getattr(exc_one.value, "status_code", None) == 422

            # 3. Create YER part priced at 53,500 YER, receive stock @ 30,000 YER, order in USD -> charges 100.00 USD!
            part_res = await client.post(
                "/api/v1/parts",
                headers=headers,
                json={
                    "sku": "FX-ALT-01",
                    "oem_part_number": "OEM-FX-01",
                    "name": "Alternator FX Test",
                    "currency": "YER",
                    "unit_price": "53500.00",
                    "unit_cost": "30000.000000",
                    "is_published": True,
                },
            )
            assert part_res.status_code == 201, part_res.text
            part_id = part_res.json()["id"]

            adj = await client.post(
                "/api/v1/stock/adjust",
                headers=headers,
                json={
                    "warehouse_id": wh_id,
                    "part_id": part_id,
                    "delta_qty": "5.000",
                    "unit_cost": "30000.00",
                    "reason": "Opening FX stock",
                },
            )
            assert adj.status_code == 200, adj.text

            ord_res = await client.post(
                "/api/v1/orders",
                headers=headers,
                json={
                    "currency": "USD",
                    "customer_name": "USD Workshop",
                    "customer_phone": "770123456",
                    "reserved_warehouse_id": wh_id,
                    "items": [{"part_id": part_id, "quantity": "1.000"}],
                },
            )
            assert ord_res.status_code == 201, ord_res.text
            ord_json = ord_res.json()
            assert Decimal(ord_json["total_amount"]) == Decimal("100.00")
            assert Decimal(ord_json["fx_rate_to_base"]) == Decimal("535.00000000")
            assert Decimal(ord_json["base_total_amount"]) == Decimal("53500.00")
            order_id = ord_json["id"]

            assert (
                await client.patch(
                    f"/api/v1/orders/{order_id}/status", headers=headers, json={"status": "confirmed"}
                )
            ).status_code == 200
            assert (
                await client.patch(
                    f"/api/v1/orders/{order_id}/status", headers=headers, json={"status": "fulfilled"}
                )
            ).status_code == 200

            # 4. Update FX rate USD->YER to 560.00 and settle the 100 USD invoice -> Realized FX Gain of 2,500 YER!
            fx_up = await client.post(
                "/api/v1/accounting/fx-rates",
                headers=headers,
                json={
                    "from_currency": "USD",
                    "to_currency": "YER",
                    "rate": "560.00000000",
                    "source": "treasury_closing",
                },
            )
            assert fx_up.status_code == 201, fx_up.text

            pay_res = await client.post(
                "/api/v1/payments",
                headers=headers,
                json={
                    "order_id": order_id,
                    "amount": "100.00",
                    "currency": "USD",
                    "payment_method": "cash",
                    "transaction_ref": f"FX-PAY-{uuid.uuid4().hex[:6]}",
                },
            )
            assert pay_res.status_code == 201, pay_res.text
            settle_res = await client.post(
                f"/api/v1/payments/{pay_res.json()['id']}/settle",
                headers=headers,
                json={"notes": "Settled at 560"},
            )
            assert settle_res.status_code == 200, settle_res.text
            assert Decimal(settle_res.json()["fx_rate_to_base"]) == Decimal("560.00000000")
            assert Decimal(settle_res.json()["realized_fx_gain_loss_base"]) == Decimal("2500.00")

            # Verify 112100 AR cleared to 0.00 in base currency AND 421112 has 2,500 YER realized gain!
            tb = (await client.get("/api/v1/accounting/trial-balance", headers=headers)).json()
            assert tb["functional_totals"]["is_balanced"] is True
            ar_base = sum(
                Decimal(r["base_debit"]) - Decimal(r["base_credit"])
                for r in tb["accounts"]
                if r["code"] == "112100"
            )
            assert ar_base == Decimal("0.00")
            fx_gain_base = sum(
                Decimal(r["base_credit"]) - Decimal(r["base_debit"])
                for r in tb["accounts"]
                if r["code"] == "421112"
            )
            assert fx_gain_base == Decimal("2500.00")

            # 5. Period-end unrealized FX revaluation: bump USD->YER to 580 and revalue open USD Cash (110 USD net open)!
            assert (
                await client.post(
                    "/api/v1/accounting/fx-rates",
                    headers=headers,
                    json={"from_currency": "USD", "to_currency": "YER", "rate": "580.00000000"},
                )
            ).status_code == 201
            reval = await client.post(
                "/api/v1/accounting/fx-revaluation",
                headers=headers,
                json={"valuation_date": date.today().isoformat()},
            )
            assert reval.status_code == 200, reval.text
            reval_json = reval.json()
            assert reval_json["revalued_accounts_count"] >= 1
            assert Decimal(reval_json["net_gain_loss_base"]) != Decimal("0.00")
            runs = (await client.get("/api/v1/accounting/fx-revaluations", headers=headers)).json()
            assert len(runs) == 1
        finally:
            await _cleanup_phase2_tenant(slug)


@pytest.mark.asyncio
async def test_phase2_ias2_wac_landed_cost_4bucket_and_uom_packaging() -> None:
    slug = f"p2-wac-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, wh_id, _ = await _create_phase2_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            # Create Vendor + Part
            vnd_id = (
                await client.post(
                    "/api/v1/procurement/vendors",
                    headers=headers,
                    json={"code": "V-WAC", "name_ar": "مورد التكلفة", "name_en": "WAC Supplier", "currency": "YER"},
                )
            ).json()["id"]
            part_id = (
                await client.post(
                    "/api/v1/parts",
                    headers=headers,
                    json={
                        "sku": "FILTER-WAC",
                        "oem_part_number": "OEM-FILT-1",
                        "name": "Filter Packable",
                        "currency": "YER",
                        "unit_price": "300.00",
                    },
                )
            ).json()["id"]

            # Add 'box' unit tier = 5 pieces @ 1200 YER
            assert (
                await client.post(
                    f"/api/v1/parts/{part_id}/unit-tiers",
                    headers=headers,
                    json={
                        "unit_label": "box",
                        "base_unit_label": "piece",
                        "pack_multiplier": "5.000",
                        "unit_price": "1200.00",
                    },
                )
            ).status_code == 201

            # GRN #1: 10 pieces @ 100 YER = 1,000 YER
            g1 = await client.post(
                "/api/v1/procurement/grns",
                headers=headers,
                json={
                    "vendor_id": vnd_id,
                    "warehouse_id": wh_id,
                    "lines": [{"part_id": part_id, "received_qty": "10.000", "rejected_qc_qty": "0.000", "unit_cost": "100.00"}],
                },
            )
            assert g1.status_code == 201, g1.text

            # GRN #2: 10 pieces @ 200 YER + 200 YER freight landed cost -> total inventory = 3,200 / 20 = 160.000000 WAC!
            g2 = await client.post(
                "/api/v1/procurement/grns",
                headers=headers,
                json={
                    "vendor_id": vnd_id,
                    "warehouse_id": wh_id,
                    "landed_costs": [{"charge_type": "freight", "allocation_method": "value", "amount": "200.00"}],
                    "lines": [{"part_id": part_id, "received_qty": "10.000", "rejected_qc_qty": "0.000", "unit_cost": "200.00"}],
                },
            )
            assert g2.status_code == 201, g2.text

            inv = (await client.get(f"/api/v1/inventory?part_id={part_id}", headers=headers)).json()[0]
            assert Decimal(inv["on_hand_qty"]) == Decimal("20.000")
            assert Decimal(inv["unit_cost_avg"]) == Decimal("160.000000")
            assert Decimal(inv["total_cost_value"]) == Decimal("3200.00")

            # Add 3 damaged units (bucket="damaged"): on_hand=23, damaged=3, available_qty stays 20 (or deduct if quarantine):
            # Test 4-bucket: adjust +2 damaged -> on_hand=22, damaged=2, available=20!
            dmg = await client.post(
                "/api/v1/stock/adjust",
                headers=headers,
                json={
                    "warehouse_id": wh_id,
                    "part_id": part_id,
                    "delta_qty": "2.000",
                    "bucket": "damaged",
                    "reason": "Quarantined broken units",
                },
            )
            assert dmg.status_code == 200, dmg.text
            assert Decimal(dmg.json()["qty_on_hand"]) == Decimal("22.000")
            assert Decimal(dmg.json()["qty_damaged"]) == Decimal("2.000")
            assert Decimal(dmg.json()["available_qty"]) == Decimal("20.000")

            # Attempting to confirm an order for 5 boxes (= 25 pieces > 20 available sellable) must fail 409!
            too_big = await client.post(
                "/api/v1/orders",
                headers=headers,
                json={
                    "currency": "YER",
                    "reserved_warehouse_id": wh_id,
                    "items": [{"part_id": part_id, "quantity": "5.000", "unit_label": "box"}],
                },
            )
            assert too_big.status_code == 201
            assert (
                await client.patch(
                    f"/api/v1/orders/{too_big.json()['id']}/status",
                    headers=headers,
                    json={"status": "confirmed"},
                )
            ).status_code == 409

            # Order 2 boxes (= 10 base pieces) @ 1,200 = 2,400 YER. Confirm & fulfill -> COGS MUST equal 10 * 160 = 1,600.00!
            ord_res = await client.post(
                "/api/v1/orders",
                headers=headers,
                json={
                    "currency": "YER",
                    "customer_name": "Pack Buyer",
                    "reserved_warehouse_id": wh_id,
                    "items": [{"part_id": part_id, "quantity": "2.000", "unit_label": "box"}],
                },
            )
            assert ord_res.status_code == 201
            assert Decimal(ord_res.json()["total_amount"]) == Decimal("2400.00")
            oid = ord_res.json()["id"]

            assert (
                await client.patch(f"/api/v1/orders/{oid}/status", headers=headers, json={"status": "confirmed"})
            ).status_code == 200
            inv_res = (await client.get(f"/api/v1/inventory?part_id={part_id}", headers=headers)).json()[0]
            assert Decimal(inv_res["reserved_qty"]) == Decimal("10.000")
            assert Decimal(inv_res["available_qty"]) == Decimal("10.000")

            assert (
                await client.patch(f"/api/v1/orders/{oid}/status", headers=headers, json={"status": "fulfilled"})
            ).status_code == 200

            inv_after = (await client.get(f"/api/v1/inventory?part_id={part_id}", headers=headers)).json()[0]
            assert Decimal(inv_after["on_hand_qty"]) == Decimal("12.000")
            assert Decimal(inv_after["damaged_qty"]) == Decimal("2.000")
            assert Decimal(inv_after["available_qty"]) == Decimal("10.000")
            assert Decimal(inv_after["total_cost_value"]) == Decimal("1600.00")

            tb = (await client.get("/api/v1/accounting/trial-balance", headers=headers)).json()
            cogs_bal = sum(Decimal(r["debit"]) - Decimal(r["credit"]) for r in tb["accounts"] if r["code"] == "511111")
            assert cogs_bal == Decimal("1600.00")
        finally:
            await _cleanup_phase2_tenant(slug)


@pytest.mark.asyncio
async def test_phase2_o2c_credit_limit_deposit_clear_statement_shortpick_pod() -> None:
    slug = f"p2-o2c-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, wh_id, _ = await _create_phase2_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            cli_res = await client.post(
                "/api/v1/portal-clients",
                headers=headers,
                json={
                    "workshop_name": "Al-Ameen Garage",
                    "phone": "777555111",
                    "credit_status": "APPROVED",
                    "credit_limit": "5000.00",
                    "currency": "YER",
                },
            )
            assert cli_res.status_code == 201, cli_res.text
            client_id = cli_res.json()["id"]
            client_code = cli_res.json()["client_code"]
            sub_ar_code = cli_res.json()["coa_account_code"]
            assert sub_ar_code.startswith("1121")

            part_id = (
                await client.post(
                    "/api/v1/parts",
                    headers=headers,
                    json={"sku": "O2C-PART", "oem_part_number": "OEM-O2C", "name": "Brake Pad", "unit_price": "1000.00"},
                )
            ).json()["id"]
            assert (
                await client.post(
                    "/api/v1/stock/adjust",
                    headers=headers,
                    json={"warehouse_id": wh_id, "part_id": part_id, "delta_qty": "20.000", "unit_cost": "600.00"},
                )
            ).status_code == 200

            # Order 6 units (6,000 > credit_limit 5,000) -> 409!
            over = await client.post(
                "/api/v1/orders",
                headers=headers,
                json={
                    "currency": "YER",
                    "portal_client_id": client_id,
                    "reserved_warehouse_id": wh_id,
                    "items": [{"part_id": part_id, "quantity": "6.000"}],
                },
            )
            assert over.status_code == 409

            # Valid order: 4 units = 4,000 YER. Pay 1,000 advance deposit -> short-pick to 3 units -> fulfill -> POD return 1 unit!
            ok_ord = await client.post(
                "/api/v1/orders",
                headers=headers,
                json={
                    "currency": "YER",
                    "portal_client_id": client_id,
                    "customer_name": "Al-Ameen Garage",
                    "customer_phone": client_code,
                    "reserved_warehouse_id": wh_id,
                    "items": [{"part_id": part_id, "quantity": "4.000"}],
                },
            )
            assert ok_ord.status_code == 201, ok_ord.text
            oid = ok_ord.json()["id"]

            dep = await client.post(
                "/api/v1/payments",
                headers=headers,
                json={
                    "order_id": oid,
                    "amount": "1000.00",
                    "currency": "YER",
                    "payment_method": "cash",
                    "transaction_ref": f"ADV-{uuid.uuid4().hex[:6]}",
                },
            )
            assert dep.status_code == 201
            assert (
                await client.post(f"/api/v1/payments/{dep.json()['id']}/settle", headers=headers, json={})
            ).status_code == 200

            assert (
                await client.patch(f"/api/v1/orders/{oid}/status", headers=headers, json={"status": "confirmed"})
            ).status_code == 200

            # Short-pick to 3 units (total reduces to 3,000, 1 unit reservation released)
            sp = await client.post(
                f"/api/v1/orders/{oid}/stage-pick",
                headers=headers,
                json={"warehouse_id": wh_id, "pack_box_count": 1, "short_pick_note": "1 scratched", "lines": [{"part_id": part_id, "picked_qty": "3.000"}]},
            )
            assert sp.status_code == 200, sp.text
            assert Decimal(sp.json()["total_amount"]) == Decimal("3000.00")

            # Fulfill: Invoice = 3,000 (DR sub_ar / CR 411111), Deposit 1,000 cleared (DR 212000 / CR sub_ar) -> Net AR = 2,000!
            assert (
                await client.patch(f"/api/v1/orders/{oid}/status", headers=headers, json={"status": "fulfilled"})
            ).status_code == 200

            # POD partial return 1 unit (sellable) -> Net AR drops by 1,000 -> 1,000.00 closing balance!
            pod = await client.post(
                f"/api/v1/orders/{oid}/pod",
                headers=headers,
                json={
                    "pod_status": "partial_return",
                    "receiver_name": "Foreman Ali",
                    "warehouse_id": wh_id,
                    "returned_items": [{"part_id": part_id, "returned_qty": "1.000", "restock_sellable": True}],
                },
            )
            assert pod.status_code == 200, pod.text
            assert Decimal(pod.json()["return_credit_amount"]) == Decimal("1000.00")
            assert Decimal(pod.json()["cogs_restored_base"]) == Decimal("600.00")

            # Check non-zero running balance in counterparty statement (DEF-032)!
            stmt = (await client.get(f"/api/v1/accounting/clients/{client_code}/statement", headers=headers)).json()
            assert Decimal(stmt["closing_balance"]) == Decimal("1000.00")
            assert len(stmt["entries"]) == 4  # Invoice, Deposit, Deposit-Clear, POD Return

            # Check Customer Deposits (212000) cleared to 0.00 and Portal Client available_credit reflects 1,000.00 AR exposure!
            tb = (await client.get("/api/v1/accounting/trial-balance", headers=headers)).json()
            dep_bal = sum(Decimal(r["credit"]) - Decimal(r["debit"]) for r in tb["accounts"] if r["code"] == "212000")
            assert dep_bal == Decimal("0.00")

            clients_now = (await client.get("/api/v1/portal-clients", headers=headers)).json()
            me_cli = next(c for c in clients_now if c["id"] == client_id)
            assert Decimal(me_cli["open_ar_base"]) == Decimal("1000.00")
            assert Decimal(me_cli["available_credit"]) == Decimal("4000.00")
        finally:
            await _cleanup_phase2_tenant(slug)


@pytest.mark.asyncio
async def test_phase2_p2p_3way_match_memos_and_overdraft_guard() -> None:
    slug = f"p2-p2p-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, wh_id, _ = await _create_phase2_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            vnd = (
                await client.post(
                    "/api/v1/procurement/vendors",
                    headers=headers,
                    json={"code": "V-P2P", "name_ar": "مورد 3Way", "name_en": "3Way Vendor", "currency": "YER"},
                )
            ).json()
            assert vnd["coa_account_code"].startswith("2111")

            p1 = (await client.post("/api/v1/parts", headers=headers, json={"sku": "P2P-1", "oem_part_number": "O-1", "name": "Part 1", "unit_price": "500.00"})).json()["id"]
            p2 = (await client.post("/api/v1/parts", headers=headers, json={"sku": "P2P-2", "oem_part_number": "O-2", "name": "Part 2", "unit_price": "800.00"})).json()["id"]

            po = await client.post(
                "/api/v1/procurement/purchase-orders",
                headers=headers,
                json={
                    "vendor_id": vnd["id"],
                    "warehouse_id": wh_id,
                    "lines": [
                        {"part_id": p1, "ordered_qty": "10.000", "unit_cost": "300.00"},
                        {"part_id": p2, "ordered_qty": "5.000", "unit_cost": "500.00"},
                    ],
                },
            )
            assert po.status_code == 201, po.text
            po_lines = po.json()["lines"]
            po_by_part = {ln["part_id"]: ln for ln in po_lines}

            grn = await client.post(
                "/api/v1/procurement/grns",
                headers=headers,
                json={
                    "po_id": po.json()["id"],
                    "vendor_id": vnd["id"],
                    "warehouse_id": wh_id,
                    "lines": [
                        {"po_line_id": po_by_part[p1]["id"], "part_id": p1, "received_qty": "10.000", "rejected_qc_qty": "0.000"},
                        {"po_line_id": po_by_part[p2]["id"], "part_id": p2, "received_qty": "5.000", "rejected_qc_qty": "0.000"},
                    ],
                },
            )
            assert grn.status_code == 201, grn.text
            grn_by_part = {ln["part_id"]: ln for ln in grn.json()["lines"]}

            # Bill with > 5% price variance without approve_price_variance must fail 409!
            bad_bill = await client.post(
                "/api/v1/procurement/bills",
                headers=headers,
                json={
                    "vendor_id": vnd["id"],
                    "grn_id": grn.json()["id"],
                    "supplier_invoice_number": "SUP-INV-BAD",
                    "lines": [
                        {"grn_line_id": grn_by_part[p1]["id"], "billed_qty": "10.000", "unit_cost": "450.00"},
                    ],
                },
            )
            assert bad_bill.status_code == 409

            # Exact 3-way matched bill (3,000 + 2,500 = 5,500) -> clears 214112 GRNI to 0.00!
            bill = await client.post(
                "/api/v1/procurement/bills",
                headers=headers,
                json={
                    "vendor_id": vnd["id"],
                    "grn_id": grn.json()["id"],
                    "supplier_invoice_number": "SUP-INV-100",
                    "lines": [
                        {"grn_line_id": grn_by_part[p1]["id"], "billed_qty": "10.000", "unit_cost": "300.00"},
                        {"grn_line_id": grn_by_part[p2]["id"], "billed_qty": "5.000", "unit_cost": "500.00"},
                    ],
                },
            )
            assert bill.status_code == 201, bill.text
            bill_id = bill.json()["id"]
            assert Decimal(bill.json()["total_amount"]) == Decimal("5500.00")

            # Vendor Debit Memo (-500 YER -> net AP = 5,000 YER)
            memo = await client.post(
                f"/api/v1/procurement/bills/{bill_id}/memos",
                headers=headers,
                json={"memo_type": "debit_memo", "amount": "500.00", "reason": "Damaged outer box rebate"},
            )
            assert memo.status_code == 201, memo.text

            # Payment must fail 409 when Treasury Cash (111111) has 0 balance (overdraft guard)!
            no_cash = await client.post(
                f"/api/v1/procurement/bills/{bill_id}/payments",
                headers=headers,
                json={"amount": "2000.00", "payment_method": "cash"},
            )
            assert no_cash.status_code == 409

            await _seed_treasury_cash(tenant_id, Decimal("10000.00"), "YER")
            p_part = await client.post(
                f"/api/v1/procurement/bills/{bill_id}/payments",
                headers=headers,
                json={"amount": "2000.00", "payment_method": "cash", "reference": "VP-1"},
            )
            assert p_part.status_code == 201
            assert p_part.json()["bill_status"] == "partially_paid"

            p_full = await client.post(
                f"/api/v1/procurement/bills/{bill_id}/payments",
                headers=headers,
                json={"amount": "3000.00", "payment_method": "cash", "reference": "VP-2"},
            )
            assert p_full.status_code == 201
            assert p_full.json()["bill_status"] == "paid"

            # Verify GRNI (214112) = 0.00 and Vendor Statement closing balance = 0.00!
            tb = (await client.get("/api/v1/accounting/trial-balance", headers=headers)).json()
            grni_bal = sum(Decimal(r["credit"]) - Decimal(r["debit"]) for r in tb["accounts"] if r["code"] == "214112")
            assert grni_bal == Decimal("0.00")

            vstmt = (await client.get(f"/api/v1/accounting/vendors/{vnd['code']}/statement", headers=headers)).json()
            assert Decimal(vstmt["closing_balance"]) == Decimal("0.00")
        finally:
            await _cleanup_phase2_tenant(slug)


@pytest.mark.asyncio
async def test_phase2_rma_dispositions_and_scaled_core_deposits() -> None:
    slug = f"p2-rma-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tenant_id, wh_id, _ = await _create_phase2_tenant(client, slug, "YER")
        headers = {"X-API-Key": TEST_STAFF_TOKEN, "X-Tenant-Slug": slug}
        try:
            await _seed_treasury_cash(tenant_id, Decimal("20000.00"), "YER")
            part_res = await client.post(
                "/api/v1/parts",
                headers=headers,
                json={
                    "sku": "CALIPER-CORE",
                    "oem_part_number": "OEM-CAL-4",
                    "name": "Reman Caliper w/ Core",
                    "unit_price": "1000.00",
                    "core_deposit_amount": "250.00",
                    "core_return_window_days": 14,
                },
            )
            assert part_res.status_code == 201, part_res.text
            part_id = part_res.json()["id"]

            assert (
                await client.post(
                    "/api/v1/stock/adjust",
                    headers=headers,
                    json={"warehouse_id": wh_id, "part_id": part_id, "delta_qty": "10.000", "unit_cost": "700.00"},
                )
            ).status_code == 200

            # Order 4 calipers: goods = 4,000 + core = 4 * 250 = 1,000 -> total 5,000 YER!
            ord_res = await client.post(
                "/api/v1/orders",
                headers=headers,
                json={
                    "currency": "YER",
                    "customer_name": "Core Workshop",
                    "customer_phone": "771222333",
                    "reserved_warehouse_id": wh_id,
                    "items": [{"part_id": part_id, "quantity": "4.000"}],
                },
            )
            assert ord_res.status_code == 201, ord_res.text
            assert Decimal(ord_res.json()["core_deposit_total"]) == Decimal("1000.00")
            assert Decimal(ord_res.json()["total_amount"]) == Decimal("5000.00")
            order_id = ord_res.json()["id"]

            assert (await client.patch(f"/api/v1/orders/{order_id}/status", headers=headers, json={"status": "confirmed"})).status_code == 200
            assert (await client.patch(f"/api/v1/orders/{order_id}/status", headers=headers, json={"status": "fulfilled"})).status_code == 200

            order_detail = (await client.get(f"/api/v1/orders/{order_id}", headers=headers)).json()
            item_id = order_detail["items"][0]["id"]

            # 1. Verify scaled qty_cores=4 core deposit record: return 2 rebuildable + expire 2 remaining -> clears 213000 to 0.00!
            cores = (await client.get("/api/v1/core-deposits", headers=headers)).json()
            assert len(cores) == 1
            core_id = cores[0]["id"]
            assert Decimal(cores[0]["qty_cores"]) == Decimal("4.000")
            assert Decimal(cores[0]["total_core_amount"]) == Decimal("1000.00")

            ret_core = await client.post(
                f"/api/v1/core-deposits/{core_id}/return",
                headers=headers,
                json={"qty_to_process": "2.000", "disposition": "REBUILDABLE", "refund_mode": "ar_credit"},
            )
            assert ret_core.status_code == 200, ret_core.text
            assert Decimal(ret_core.json()["cleared_amount"]) == Decimal("500.00")
            assert ret_core.json()["core_status"] == "PARTIALLY_RETURNED"

            # Expire remaining 2 cores after window:
            async with SessionLocal() as db:
                await db.execute(
                    text("UPDATE core_deposit_records SET return_due_at = :past WHERE id = :cid"),
                    {"past": datetime.now(UTC) - timedelta(days=2), "cid": uuid.UUID(core_id)},
                )
                await db.commit()
            exp = await client.post("/api/v1/core-deposits/expire-overdue", headers=headers, json={})
            assert exp.status_code == 200, exp.text
            assert (
                sum(Decimal(r["cleared_base_amount"]) for r in exp.json()["results"])
                == Decimal("500.00")
            )

            # Verify 213000 Core Liability = 0.00 and 421111 Forfeited Core Income = 500.00!
            tb = (await client.get("/api/v1/accounting/trial-balance", headers=headers)).json()
            core_liab = sum(Decimal(r["credit"]) - Decimal(r["debit"]) for r in tb["accounts"] if r["code"] == "213000")
            core_inc = sum(Decimal(r["credit"]) - Decimal(r["debit"]) for r in tb["accounts"] if r["code"] == "421111")
            assert core_liab == Decimal("0.00")
            assert core_inc == Decimal("500.00")

            # 2. Create & resolve 2 RMAs: 1 RESTOCK_SELLABLE + 1 SUPPLIER_WARRANTY -> check sellable vs non_sellable_stock_items!
            r1 = await client.post(
                f"/api/v1/orders/{order_id}/rmas",
                headers=headers,
                json={
                    "order_item_id": item_id,
                    "warehouse_id": wh_id,
                    "reason_code": "NO_LONGER_NEEDED",
                    "qty_requested": "1.000",
                },
            )
            assert r1.status_code == 201, r1.text
            res1 = await client.post(
                f"/api/v1/rmas/{r1.json()['id']}/resolve",
                headers=headers,
                json={"disposition": "RESTOCK_SELLABLE", "qty_accepted": "1.000", "refund_amount": "1000.00"},
            )
            assert res1.status_code == 200, res1.text

            r2 = await client.post(
                f"/api/v1/orders/{order_id}/rmas",
                headers=headers,
                json={
                    "order_item_id": item_id,
                    "warehouse_id": wh_id,
                    "reason_code": "DEFECTIVE_WARRANTY",
                    "qty_requested": "1.000",
                },
            )
            assert r2.status_code == 201, r2.text
            res2 = await client.post(
                f"/api/v1/rmas/{r2.json()['id']}/resolve",
                headers=headers,
                json={
                    "disposition": "SUPPLIER_WARRANTY",
                    "qty_accepted": "1.000",
                    "refund_amount": "1000.00",
                    "quarantine_bin": "Q-SUP-01",
                    "supplier_claim_ref": "CLM-99",
                },
            )
            assert res2.status_code == 200, res2.text

            inv_final = (await client.get(f"/api/v1/inventory?part_id={part_id}", headers=headers)).json()[0]
            # Started 10 -> fulfilled 4 (=6) -> restocked 1 sellable (=7) + 1 quarantined damaged (=8 on_hand, 1 damaged, 7 available)!
            assert Decimal(inv_final["on_hand_qty"]) == Decimal("8.000")
            assert Decimal(inv_final["damaged_qty"]) == Decimal("1.000")
            assert Decimal(inv_final["available_qty"]) == Decimal("7.000")
        finally:
            await _cleanup_phase2_tenant(slug)
