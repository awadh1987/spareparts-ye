from __future__ import annotations

import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.main import SessionLocal, app
from tests.conftest import TEST_ADMIN_TOKEN, TEST_STAFF_TOKEN


async def _remove_tenant(slug: str) -> None:
    async with SessionLocal() as db:
        tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :slug"), {"slug": slug})
        if tid is not None:
            await db.execute(
                text("SELECT set_config('spmp.tenant_teardown', CAST(:tid AS TEXT), true)"),
                {"tid": str(tid)},
            )
        await db.execute(
            text(
                "DELETE FROM notifications WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :slug)"
            ),
            {"slug": slug},
        )
        await db.execute(
            text("DELETE FROM saas_payments WHERE tenant_slug = :slug"), {"slug": slug}
        )
        await db.execute(
            text(
                "DELETE FROM payment_transactions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :slug)"
            ),
            {"slug": slug},
        )
        await db.execute(
            text(
                "DELETE FROM orders WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :slug)"
            ),
            {"slug": slug},
        )
        await db.execute(
            text(
                "DELETE FROM governance_audit_log WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :slug)"
            ),
            {"slug": slug},
        )
        await db.execute(text("DELETE FROM tenants WHERE slug = :slug"), {"slug": slug})
        await db.commit()


@pytest.mark.asyncio
async def test_batch_b9_inventory_transfers_dispatch_and_payment_settlement() -> None:
    slug = f"b9-ops-{uuid.uuid4().hex[:8]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    buyer_headers = {"X-Tenant-Slug": slug}
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
        ) as client:
            assert (
                await client.get("/api/v1/inventory", headers={"X-Tenant-Slug": slug})
            ).status_code == 401
            assert (
                await client.get("/api/v1/payments", headers={"X-Tenant-Slug": slug})
            ).status_code == 401
            created = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={
                    "slug": slug,
                    "name": "B9 Inventory Payments",
                    "plan_tier": "enterprise",
                },
            )
            assert created.status_code == 201, created.text

            part_response = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "B9-PART-01",
                    "oem_part_number": "B9-OEM-01",
                    "name": "B9 Test Part",
                    "unit_price": "125.00",
                    "is_published": True,
                },
            )
            assert part_response.status_code == 201, part_response.text
            part = part_response.json()
            warehouses = await client.get("/api/v1/warehouses", headers=staff_headers)
            assert warehouses.status_code == 200
            source = warehouses.json()[0]
            destination_response = await client.post(
                "/api/v1/warehouses",
                headers=staff_headers,
                json={"code": "B9-DEST", "name": "B9 Destination"},
            )
            assert destination_response.status_code == 201, destination_response.text
            destination = destination_response.json()

            tier = await client.post(
                f"/api/v1/parts/{part['id']}/unit-tiers",
                headers=staff_headers,
                json={
                    "unit_label": "case",
                    "base_unit_label": "piece",
                    "pack_multiplier": "6",
                },
            )
            assert tier.status_code == 201, tier.text
            adjustment = await client.post(
                "/api/v1/stock/adjust",
                headers=staff_headers,
                json={
                    "warehouse_id": source["id"],
                    "part_id": part["id"],
                    "delta_qty": "4",
                    "unit_label": "case",
                    "reason": "B9 unit conversion test",
                },
            )
            assert adjustment.status_code == 200, adjustment.text
            assert adjustment.json()["qty_on_hand"] == "24.000"

            transfer = await client.post(
                "/api/v1/stock/transfers",
                headers=staff_headers,
                json={
                    "part_id": part["id"],
                    "source_warehouse_id": source["id"],
                    "destination_warehouse_id": destination["id"],
                    "quantity": "3",
                    "reference": "B9-TRANSFER-01",
                },
            )
            assert transfer.status_code == 201, transfer.text
            assert transfer.json()["source_available_qty"] == "21.000"

            buckets = await client.get("/api/v1/inventory", headers=staff_headers)
            assert buckets.status_code == 200, buckets.text
            bucket_by_warehouse = {row["warehouse_id"]: row for row in buckets.json()}
            assert bucket_by_warehouse[source["id"]]["available_qty"] == "21.000"
            assert bucket_by_warehouse[destination["id"]]["on_hand_qty"] == "3.000"
            ledger = await client.get("/api/v1/stock/movements", headers=staff_headers)
            assert ledger.status_code == 200, ledger.text
            assert {row["movement_type"] for row in ledger.json()} >= {
                "adjustment",
                "transfer_in",
                "transfer_out",
            }

            order_response = await client.post(
                "/api/v1/orders",
                headers=buyer_headers,
                json={"items": [{"part_id": part["id"], "quantity": "2"}]},
            )
            assert order_response.status_code == 201, order_response.text
            order = order_response.json()
            confirmed = await client.patch(
                f"/api/v1/orders/{order['id']}/status",
                headers=staff_headers,
                json={"status": "confirmed"},
            )
            assert confirmed.status_code == 200, confirmed.text
            reserved_warehouse = confirmed.json()["reserved_warehouse_id"]
            allocated_adjustment = await client.post(
                "/api/v1/stock/adjust",
                headers=staff_headers,
                json={
                    "warehouse_id": reserved_warehouse,
                    "part_id": part["id"],
                    "delta_qty": "-20",
                    "reason": "Must not undercut reserved stock",
                },
            )
            assert allocated_adjustment.status_code == 409
            allocated_buckets = await client.get("/api/v1/inventory", headers=staff_headers)
            reserved_bucket = next(
                row for row in allocated_buckets.json() if row["warehouse_id"] == reserved_warehouse
            )
            assert reserved_bucket["reserved_qty"] == "2.000"
            assert reserved_bucket["available_qty"] == "19.000"
            staged = await client.post(
                "/api/v1/stock/stage",
                headers=staff_headers,
                json={
                    "order_id": order["id"],
                    "part_id": part["id"],
                    "warehouse_id": reserved_warehouse,
                    "quantity": "2",
                },
            )
            assert staged.status_code == 200, staged.text
            staged_bucket = next(
                row
                for row in (await client.get("/api/v1/inventory", headers=staff_headers)).json()
                if row["warehouse_id"] == reserved_warehouse
            )
            assert staged_bucket["reserved_qty"] == "0.000"
            assert staged_bucket["staged_qty"] == "2.000"
            dispatched = await client.post(
                "/api/v1/stock/dispatch",
                headers=staff_headers,
                json={
                    "order_id": order["id"],
                    "part_id": part["id"],
                    "warehouse_id": reserved_warehouse,
                    "quantity": "2",
                },
            )
            assert dispatched.status_code == 200, dispatched.text
            fulfilled = await client.patch(
                f"/api/v1/orders/{order['id']}/status",
                headers=staff_headers,
                json={"status": "fulfilled"},
            )
            assert fulfilled.status_code == 200, fulfilled.text
            after_dispatch = await client.get("/api/v1/inventory", headers=staff_headers)
            assert sum(int(row["on_hand_qty"].split(".")[0]) for row in after_dispatch.json()) == 22

            payment = await client.post(
                "/api/v1/payments",
                headers=staff_headers,
                json={
                    "order_id": order["id"],
                    "amount": "100.00",
                    "currency": "YER",
                    "payment_method": "kuraimi",
                    "transaction_ref": "B9-PAYMENT-01",
                },
            )
            assert payment.status_code == 201, payment.text
            duplicate = await client.post(
                "/api/v1/payments",
                headers=staff_headers,
                json={
                    "order_id": order["id"],
                    "amount": "10.00",
                    "currency": "YER",
                    "payment_method": "cash",
                    "transaction_ref": "B9-PAYMENT-01",
                },
            )
            assert duplicate.status_code == 409
            ambiguous_payment = await client.post(
                "/api/v1/payments",
                headers=staff_headers,
                json={
                    "order_id": order["id"],
                    "invoice_ref": "B9-INVOICE-01",
                    "amount": "10.00",
                    "currency": "YER",
                    "payment_method": "cash",
                    "transaction_ref": "B9-AMBIGUOUS-01",
                },
            )
            assert ambiguous_payment.status_code == 422
            settled = await client.post(
                f"/api/v1/payments/{payment.json()['id']}/settle",
                headers=staff_headers,
                json={"notes": "Verified B9 receipt"},
            )
            assert settled.status_code == 200, settled.text
            refund = await client.post(
                f"/api/v1/payments/{payment.json()['id']}/refund",
                headers=staff_headers,
                json={
                    "amount": "25.00",
                    "transaction_ref": "B9-REFUND-01",
                    "notes": "Partial refund test",
                },
            )
            assert refund.status_code == 201, refund.text
            excessive_refund = await client.post(
                f"/api/v1/payments/{payment.json()['id']}/refund",
                headers=staff_headers,
                json={
                    "amount": "80.00",
                    "transaction_ref": "B9-REFUND-EXCESS",
                    "notes": "Must be rejected",
                },
            )
            assert excessive_refund.status_code == 409
            summary = await client.get(
                f"/api/v1/orders/{order['id']}/payment-summary", headers=staff_headers
            )
            assert summary.status_code == 200, summary.text
            assert summary.json()["settled_amount"] == "75.00"
            portal_path = f"/api/v1/public/portal/orders/{order['id']}/payments"
            assert (await client.get(portal_path, headers=buyer_headers)).status_code == 401
            portal_headers = {
                **buyer_headers,
                "X-Portal-Access-Token": order["buyer_access_token"],
            }
            portal_payment = await client.post(
                portal_path,
                headers=portal_headers,
                json={
                    "amount": "25.00",
                    "currency": "YER",
                    "payment_method": "jawali",
                    "transaction_ref": "B9-PORTAL-PAYMENT-01",
                },
            )
            assert portal_payment.status_code == 201, portal_payment.text
            portal_list = await client.get(portal_path, headers=portal_headers)
            assert portal_list.status_code == 200, portal_list.text
            assert any(row["id"] == portal_payment.json()["id"] for row in portal_list.json())
            assert "notes" not in portal_payment.json()
            assert "created_by" not in portal_list.json()[0]
            wrong_tenant_portal = await client.get(
                portal_path,
                headers={
                    "X-Tenant-Slug": "sanaa-auto-parts",
                    "X-Portal-Access-Token": order["buyer_access_token"],
                },
            )
            assert wrong_tenant_portal.status_code in {401, 404}

            subscription_payment = await client.post(
                "/api/v1/payments",
                headers=staff_headers,
                json={
                    "subscription_ref": "B9-SUBSCRIPTION-01",
                    "amount": "75.00",
                    "currency": "SAR",
                    "payment_method": "jeeb",
                    "transaction_ref": "B9-SUBSCRIPTION-PAYMENT-01",
                },
            )
            assert subscription_payment.status_code == 201, subscription_payment.text
            subscription_settlement = await client.post(
                f"/api/v1/payments/{subscription_payment.json()['id']}/settle",
                headers=staff_headers,
                json={"notes": "Subscription amount received"},
            )
            assert subscription_settlement.status_code == 200, subscription_settlement.text
            invoice_payment = await client.post(
                "/api/v1/payments",
                headers=staff_headers,
                json={
                    "invoice_ref": "B9-INVOICE-01",
                    "amount": "10.00",
                    "currency": "USD",
                    "payment_method": "wallet_other",
                    "transaction_ref": "B9-INVOICE-PAYMENT-01",
                },
            )
            assert invoice_payment.status_code == 201, invoice_payment.text

            cross_tenant = await client.get(
                "/api/v1/payments",
                headers={
                    "X-Tenant-Slug": "sanaa-auto-parts",
                    "X-API-Key": TEST_STAFF_TOKEN,
                },
            )
            assert all(row["tenant_slug"] != slug for row in cross_tenant.json())
    finally:
        await _remove_tenant(slug)
