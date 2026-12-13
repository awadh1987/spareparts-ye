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
                "DELETE FROM orders WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :slug)"
            ),
            {"slug": slug},
        )
        await db.execute(
            text(
                "DELETE FROM governance_audit_log "
                "WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :slug)"
            ),
            {"slug": slug},
        )
        await db.execute(text("DELETE FROM tenants WHERE slug = :slug"), {"slug": slug})
        await db.commit()


@pytest.mark.asyncio
async def test_notifications_scope_reads_and_order_events() -> None:
    slug = f"b8-notify-{uuid.uuid4().hex[:8]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    buyer_headers = {"X-Tenant-Slug": slug}
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
    ) as client:
        try:
            assert (
                await client.get("/api/v1/notifications", headers={"X-Tenant-Slug": slug})
            ).status_code == 401
            created = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={"slug": slug, "name": "B8 Notifications"},
            )
            assert created.status_code == 201, created.text

            part = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "B8-NOTIFY-01",
                    "oem_part_number": "B8-OEM-01",
                    "name": "Notification Test Part",
                    "unit_price": "125.00",
                    "is_published": True,
                },
            )
            assert part.status_code == 201, part.text
            warehouses = await client.get("/api/v1/warehouses", headers=staff_headers)
            assert warehouses.status_code == 200, warehouses.text
            stock_adjustment = await client.post(
                "/api/v1/stock/adjust",
                headers=staff_headers,
                json={
                    "warehouse_id": warehouses.json()[0]["id"],
                    "part_id": part.json()["id"],
                    "delta_qty": "2",
                    "reason": "B8 low stock notification test",
                },
            )
            assert stock_adjustment.status_code == 200, stock_adjustment.text
            order_response = await client.post(
                "/api/v1/orders",
                headers=buyer_headers,
                json={"items": [{"part_id": part.json()["id"], "quantity": "1"}]},
            )
            assert order_response.status_code == 201, order_response.text
            order = order_response.json()

            staff_notifications = await client.get("/api/v1/notifications", headers=staff_headers)
            assert staff_notifications.status_code == 200, staff_notifications.text
            staff_rows = staff_notifications.json()
            order_rows = [row for row in staff_rows if row["entity_id"] == order["id"]]
            assert len(order_rows) == 1
            assert order_rows[0]["recipient_scope"] == "staff"
            assert any(row["category"] == "stock" for row in staff_rows)

            portal_path = f"/api/v1/public/portal/orders/{order['id']}/notifications"
            unauthorized_portal = await client.get(portal_path, headers=buyer_headers)
            assert unauthorized_portal.status_code == 401
            portal_headers = {
                **buyer_headers,
                "X-Portal-Access-Token": order["buyer_access_token"],
            }
            portal_notifications = await client.get(portal_path, headers=portal_headers)
            assert portal_notifications.status_code == 200, portal_notifications.text
            assert len(portal_notifications.json()) == 1
            assert portal_notifications.json()[0]["recipient_scope"] == "portal"

            unread = await client.get("/api/v1/notifications/unread-count", headers=staff_headers)
            unread_before = unread.json()["unread_count"]
            assert unread_before >= 2
            read = await client.patch(
                f"/api/v1/notifications/{order_rows[0]['id']}/read",
                headers=staff_headers,
            )
            assert read.status_code == 200, read.text
            assert read.json()["is_read"] is True
            assert (
                await client.get("/api/v1/notifications/unread-count", headers=staff_headers)
            ).json()["unread_count"] == unread_before - 1

            other_tenant_notifications = await client.get(
                "/api/v1/notifications",
                headers={"X-Tenant-Slug": "sanaa-auto-parts", "X-API-Key": TEST_STAFF_TOKEN},
            )
            assert all(row["tenant_slug"] != slug for row in other_tenant_notifications.json())
        finally:
            await _remove_tenant(slug)


@pytest.mark.asyncio
async def test_governance_and_payment_notifications_are_emitted() -> None:
    slug = f"b8-events-{uuid.uuid4().hex[:8]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
    ) as client:
        try:
            created = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={"slug": slug, "name": "B8 Event Tenant"},
            )
            assert created.status_code == 201, created.text
            request = await client.post(
                "/api/v1/governance/requests",
                headers=staff_headers,
                json={
                    "entity_type": "tenant",
                    "requested_action": "update",
                    "payload": {"brand_name_en": "B8 Governed Name"},
                },
            )
            assert request.status_code == 201, request.text
            submitted = await client.get(
                "/api/v1/admin/notifications",
                headers=admin_headers,
                params={"tenant_slug": slug, "category": "governance"},
            )
            assert any(row["entity_id"] == request.json()["id"] for row in submitted.json())

            reviewed = await client.post(
                f"/api/v1/admin/governance/requests/{request.json()['id']}/review",
                headers=admin_headers,
                json={"decision": "approved", "notes": "B8 approved"},
            )
            assert reviewed.status_code == 200, reviewed.text
            staff_notifications = await client.get("/api/v1/notifications", headers=staff_headers)
            assert any(
                row["category"] == "governance" and "approved" in row["body_en"]
                for row in staff_notifications.json()
            )

            rejected_request = await client.post(
                "/api/v1/governance/requests",
                headers=staff_headers,
                json={
                    "entity_type": "tenant",
                    "requested_action": "update",
                    "payload": {"brand_name_en": "Must Not Be Applied"},
                },
            )
            assert rejected_request.status_code == 201, rejected_request.text
            rejection = await client.post(
                f"/api/v1/admin/governance/requests/{rejected_request.json()['id']}/review",
                headers=admin_headers,
                json={"decision": "rejected", "notes": "Needs revision"},
            )
            assert rejection.status_code == 200, rejection.text
            rejected_events = await client.get(
                "/api/v1/notifications?category=governance", headers=staff_headers
            )
            assert any(
                row["entity_id"] == rejected_request.json()["id"] and "rejected" in row["body_en"]
                for row in rejected_events.json()
            )

            payment = await client.post(
                "/api/v1/saas/payments",
                headers=staff_headers,
                json={
                    "tenant_slug": slug,
                    "reference_no": f"B8-{uuid.uuid4().hex[:8]}",
                    "proof_url": "https://example.com/payment-proof",
                },
            )
            assert payment.status_code == 201, payment.text
            payment_submitted = await client.get(
                "/api/v1/admin/notifications",
                headers=admin_headers,
                params={"tenant_slug": slug, "category": "payments"},
            )
            assert any(
                row["category"] == "payments" and row["entity_id"] == payment.json()["id"]
                for row in payment_submitted.json()
            )

            payment_review = await client.post(
                f"/api/v1/saas/payments/{payment.json()['id']}/review",
                headers=admin_headers,
                json={"status": "rejected", "notes": "Proof needs correction"},
            )
            assert payment_review.status_code == 200, payment_review.text
            payment_events = await client.get(
                "/api/v1/admin/notifications?category=payments", headers=admin_headers
            )
            assert (
                sum(row["entity_id"] == payment.json()["id"] for row in payment_events.json()) == 2
            )
        finally:
            await _remove_tenant(slug)
