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


async def _create_tenant(client: AsyncClient, slug: str, plan_tier: str = "pro") -> None:
    response = await client.post(
        "/api/v1/tenants",
        headers={"X-API-Key": TEST_ADMIN_TOKEN},
        json={"slug": slug, "name": "B7 Governance Store", "plan_tier": plan_tier},
    )
    assert response.status_code == 201, response.text


async def _submit_request(
    client: AsyncClient,
    staff_headers: dict[str, str],
    *,
    entity_type: str,
    requested_action: str,
    payload: dict[str, object],
    entity_id: str | None = None,
) -> str:
    response = await client.post(
        "/api/v1/governance/requests",
        headers=staff_headers,
        json={
            "entity_type": entity_type,
            "entity_id": entity_id,
            "requested_action": requested_action,
            "payload": payload,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _review(
    client: AsyncClient,
    request_id: str,
    decision: str = "approved",
    notes: str = "Reviewed and approved",
):
    return await client.post(
        f"/api/v1/admin/governance/requests/{request_id}/review",
        headers={"X-API-Key": TEST_ADMIN_TOKEN},
        json={"decision": decision, "notes": notes},
    )


@pytest.mark.asyncio
async def test_b7_approved_part_payload_executes_and_is_audited() -> None:
    slug = f"b7-part-{uuid.uuid4().hex[:8]}"
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(
            transport=transport, base_url="https://spareparts-ye.online"
        ) as client:
            await _create_tenant(client, slug)
            create_id = await _submit_request(
                client,
                staff_headers,
                entity_type="part",
                requested_action="create",
                payload={
                    "sku": "B7-APPROVED-01",
                    "oem_part_number": "B7-OEM-01",
                    "name": "Governed Starter Motor",
                    "unit_price": "125.00",
                    "is_published": True,
                },
            )
            async with SessionLocal() as db:
                before = await db.scalar(
                    text(
                        """
                        SELECT count(*) FROM spare_parts p
                        JOIN tenants t ON t.id = p.tenant_id
                        WHERE t.slug = :slug AND p.sku = 'B7-APPROVED-01'
                        """
                    ),
                    {"slug": slug},
                )
            assert before == 0

            approved = await _review(client, create_id)
            assert approved.status_code == 200, approved.text
            approved_request = approved.json()
            assert approved_request["status"] == "approved"
            assert approved_request["execution_status"] == "succeeded"
            assert approved_request["executed_at"]
            part_id = approved_request["execution_result"]["part_id"]
            async with SessionLocal() as db:
                part = (
                    (
                        await db.execute(
                            text(
                                """
                            SELECT unit_price::text AS unit_price, is_published
                            FROM spare_parts WHERE id = :part_id
                            """
                            ),
                            {"part_id": part_id},
                        )
                    )
                    .mappings()
                    .one()
                )
            assert part["unit_price"] == "125.00"
            assert part["is_published"] is True

            repeated = await _review(client, create_id)
            assert repeated.status_code == 409

            pending_update_id = await _submit_request(
                client,
                staff_headers,
                entity_type="part",
                requested_action="update",
                entity_id=part_id,
                payload={"unit_price": "810.00"},
            )
            async with SessionLocal() as db:
                pending_price = await db.scalar(
                    text("SELECT unit_price::text FROM spare_parts WHERE id = :part_id"),
                    {"part_id": part_id},
                )
            assert pending_price == "125.00"
            invalid_tenant_update_id = await _submit_request(
                client,
                staff_headers,
                entity_type="tenant",
                requested_action="update",
                payload={"default_currency": "USD", "brand_color": "invalid-color"},
            )
            invalid_tenant_update = await _review(client, invalid_tenant_update_id)
            assert invalid_tenant_update.status_code == 422
            async with SessionLocal() as db:
                default_currency = await db.scalar(
                    text(
                        """
                        SELECT t.default_currency FROM tenants t WHERE t.slug = :slug
                        """
                    ),
                    {"slug": slug},
                )
            assert default_currency == "YER"

            rejected_update_id = await _submit_request(
                client,
                staff_headers,
                entity_type="part",
                requested_action="update",
                entity_id=part_id,
                payload={"unit_price": "910.00"},
            )
            rejected = await _review(
                client, rejected_update_id, "rejected", "Price revision is not approved"
            )
            assert rejected.status_code == 200
            assert rejected.json()["execution_status"] is None

            invalid_id = await _submit_request(
                client,
                staff_headers,
                entity_type="part",
                requested_action="update",
                entity_id=part_id,
                payload={"unit_price": "not-a-price"},
            )
            invalid = await _review(client, invalid_id)
            assert invalid.status_code == 422
            assert invalid.json()["detail"]["execution_status"] == "failed"

            async with SessionLocal() as db:
                unchanged = await db.scalar(
                    text("SELECT unit_price::text FROM spare_parts WHERE id = :part_id"),
                    {"part_id": part_id},
                )
                pending_row = (
                    (
                        await db.execute(
                            text(
                                """
                            SELECT status, execution_status
                            FROM governance_requests WHERE id = :request_id
                            """
                            ),
                            {"request_id": uuid.UUID(invalid_id)},
                        )
                    )
                    .mappings()
                    .one()
                )
            assert unchanged == "125.00"
            assert pending_row["status"] == "pending_approval"
            assert pending_row["execution_status"] == "failed"
            failed_audit = await client.get(
                "/api/v1/governance/audit",
                headers=staff_headers,
                params={"entity_type": "part", "action": "execution_failed"},
            )
            assert failed_audit.status_code == 200
            assert any(
                row["details"].get("request_id") == invalid_id for row in failed_audit.json()
            )
            assert (await _review(client, pending_update_id)).status_code == 200
            async with SessionLocal() as db:
                updated_price = await db.scalar(
                    text("SELECT unit_price::text FROM spare_parts WHERE id = :part_id"),
                    {"part_id": part_id},
                )
            assert updated_price == "810.00"

            audit = await client.get(
                "/api/v1/governance/audit",
                headers=staff_headers,
                params={"entity_type": "part", "action": "approved"},
            )
            assert audit.status_code == 200
            assert any(
                row["details"].get("execution_status") == "succeeded" for row in audit.json()
            )
    finally:
        await _remove_tenant(slug)


@pytest.mark.asyncio
async def test_b7_stock_order_tenant_plan_and_payment_actions_execute() -> None:
    slug = f"b7-domain-{uuid.uuid4().hex[:8]}"
    child_slug = f"{slug}-child"
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    buyer_headers = {"X-Tenant-Slug": slug}
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(
            transport=transport, base_url="https://spareparts-ye.online"
        ) as client:
            await _create_tenant(client, slug)
            tenant_create_id = await _submit_request(
                client,
                staff_headers,
                entity_type="tenant",
                requested_action="create",
                payload={
                    "slug": child_slug,
                    "name": "Governed Child Tenant",
                    "plan_tier": "starter",
                },
            )
            tenant_created = await _review(client, tenant_create_id)
            assert tenant_created.status_code == 200, tenant_created.text
            assert tenant_created.json()["execution_result"]["tenant_slug"] == child_slug
            async with SessionLocal() as db:
                child = (
                    (
                        await db.execute(
                            text(
                                """
                            SELECT t.name, count(w.id) AS warehouse_count
                            FROM tenants t LEFT JOIN warehouses w ON w.tenant_id = t.id
                            WHERE t.slug = :slug
                            GROUP BY t.id
                            """
                            ),
                            {"slug": child_slug},
                        )
                    )
                    .mappings()
                    .one()
                )
            assert child["name"] == "Governed Child Tenant"
            assert child["warehouse_count"] == 1

            part_response = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "B7-STOCK-01",
                    "oem_part_number": "B7-STOCK-OEM",
                    "name": "B7 Stock Part",
                    "unit_price": "75.00",
                    "is_published": True,
                },
            )
            assert part_response.status_code == 201, part_response.text
            part_id = part_response.json()["id"]
            warehouses = await client.get("/api/v1/warehouses", headers=staff_headers)
            assert warehouses.status_code == 200, warehouses.text
            assert warehouses.json()
            warehouse_id = warehouses.json()[0]["id"]

            stock_request = await _submit_request(
                client,
                staff_headers,
                entity_type="stock_adjustment",
                requested_action="adjust",
                entity_id=part_id,
                payload={
                    "warehouse_id": warehouse_id,
                    "part_id": part_id,
                    "delta_qty": "5",
                    "reason": "B7 approval stock receipt",
                },
            )
            stock_approval = await _review(client, stock_request)
            assert stock_approval.status_code == 200, stock_approval.text
            async with SessionLocal() as db:
                stock = (
                    (
                        await db.execute(
                            text(
                                """
                            SELECT qty_on_hand::text AS qty_on_hand
                            FROM warehouse_stock WHERE warehouse_id = :warehouse_id
                              AND part_id = :part_id
                            """
                            ),
                            {"warehouse_id": warehouse_id, "part_id": part_id},
                        )
                    )
                    .mappings()
                    .one()
                )
            assert stock["qty_on_hand"] == "5.000"

            order_response = await client.post(
                "/api/v1/orders",
                headers=buyer_headers,
                json={"items": [{"part_id": part_id, "quantity": "2"}]},
            )
            assert order_response.status_code == 201, order_response.text
            order_id = order_response.json()["id"]
            confirm_id = await _submit_request(
                client,
                staff_headers,
                entity_type="order",
                requested_action="status_change",
                entity_id=order_id,
                payload={"status": "confirmed"},
            )
            confirmed = await _review(client, confirm_id)
            assert confirmed.status_code == 200, confirmed.text
            async with SessionLocal() as db:
                reservation = await db.scalar(
                    text(
                        """
                        SELECT qty_reserved::text FROM warehouse_stock
                        WHERE warehouse_id = :warehouse_id AND part_id = :part_id
                        """
                    ),
                    {"warehouse_id": warehouse_id, "part_id": part_id},
                )
            assert reservation == "2.000"

            cancel_id = await _submit_request(
                client,
                staff_headers,
                entity_type="order",
                requested_action="status_change",
                entity_id=order_id,
                payload={"status": "cancelled"},
            )
            cancelled = await _review(client, cancel_id)
            assert cancelled.status_code == 200, cancelled.text
            async with SessionLocal() as db:
                reservation_after_cancel = await db.scalar(
                    text(
                        """
                        SELECT qty_reserved::text FROM warehouse_stock
                        WHERE warehouse_id = :warehouse_id AND part_id = :part_id
                        """
                    ),
                    {"warehouse_id": warehouse_id, "part_id": part_id},
                )
            assert reservation_after_cancel == "0.000"

            tenant_update_id = await _submit_request(
                client,
                staff_headers,
                entity_type="tenant",
                requested_action="update",
                payload={
                    "brand_name_en": "Governance Approved Parts",
                    "marketplace_opt_in": False,
                },
            )
            tenant_update = await _review(client, tenant_update_id)
            assert tenant_update.status_code == 200, tenant_update.text
            plan_update_id = await _submit_request(
                client,
                staff_headers,
                entity_type="plan",
                requested_action="plan_change",
                payload={"plan_tier": "starter", "billing_cycle": "monthly"},
            )
            plan_update = await _review(client, plan_update_id)
            assert plan_update.status_code == 200, plan_update.text

            payment_response = await client.post(
                "/api/v1/saas/payments",
                headers=staff_headers,
                json={
                    "tenant_slug": slug,
                    "plan_tier": "pro",
                    "billing_cycle": "monthly",
                    "reference_no": "B7-GOV-PAYMENT-01",
                },
            )
            assert payment_response.status_code == 201, payment_response.text
            payment_id = payment_response.json()["id"]
            payment_request = await _submit_request(
                client,
                staff_headers,
                entity_type="payment",
                requested_action="payment_review",
                entity_id=payment_id,
                payload={"status": "approved", "notes": "Payment verified"},
            )
            payment_approval = await _review(client, payment_request)
            assert payment_approval.status_code == 200, payment_approval.text

            async with SessionLocal() as db:
                tenant_state = (
                    (
                        await db.execute(
                            text(
                                """
                            SELECT t.marketplace_opt_in, b.brand_name_en, b.plan_tier,
                                   b.billing_status, p.status AS payment_status,
                                   p.reviewed_by
                            FROM tenants t
                            JOIN tenant_branding b ON b.tenant_id = t.id
                            JOIN saas_payments p ON p.tenant_slug = t.slug
                            WHERE t.slug = :slug AND p.id = :payment_id
                            """
                            ),
                            {"slug": slug, "payment_id": payment_id},
                        )
                    )
                    .mappings()
                    .one()
                )
            assert tenant_state["marketplace_opt_in"] is False
            assert tenant_state["brand_name_en"] == "Governance Approved Parts"
            assert tenant_state["plan_tier"] == "pro"
            assert tenant_state["billing_status"] == "active"
            assert tenant_state["payment_status"] == "approved"
            assert tenant_state["reviewed_by"] == "platform_admin"
    finally:
        await _remove_tenant(child_slug)
        await _remove_tenant(slug)


@pytest.mark.asyncio
async def test_b7_quota_block_is_atomic_and_audited() -> None:
    slug = f"b7-quota-{uuid.uuid4().hex[:8]}"
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(
            transport=transport, base_url="https://spareparts-ye.online"
        ) as client:
            await _create_tenant(client, slug, "starter")
            async with SessionLocal() as db:
                tenant_id = await db.scalar(
                    text("SELECT id FROM tenants WHERE slug = :slug"),
                    {"slug": slug},
                )
                await db.execute(
                    text(
                        """
                        INSERT INTO spare_parts (
                            id, tenant_id, sku, oem_part_number, name, vertical,
                            condition_grade, unit_label, currency, unit_price, is_published
                        )
                        VALUES (
                            :id, :tenant_id, :sku, :oem, :name,
                            'auto_vehicle'::part_vertical,
                            'aftermarket'::condition_grade, 'piece', 'YER', 1.00, TRUE
                        )
                        """
                    ),
                    [
                        {
                            "id": uuid.uuid4(),
                            "tenant_id": tenant_id,
                            "sku": f"B7-QUOTA-{index:03d}",
                            "oem": f"B7-QUOTA-OEM-{index:03d}",
                            "name": f"B7 quota test part {index}",
                        }
                        for index in range(500)
                    ],
                )
                await db.commit()

            request_id = await _submit_request(
                client,
                staff_headers,
                entity_type="part",
                requested_action="create",
                payload={
                    "sku": "B7-OVER-QUOTA",
                    "oem_part_number": "B7-OVER-QUOTA-OEM",
                    "name": "Quota blocked part",
                    "unit_price": "1.00",
                },
            )
            blocked = await _review(client, request_id)
            assert blocked.status_code == 403
            assert blocked.json()["detail"]["execution_status"] == "failed"
            async with SessionLocal() as db:
                count = await db.scalar(
                    text(
                        """
                        SELECT count(*) FROM spare_parts p
                        JOIN tenants t ON t.id = p.tenant_id
                        WHERE t.slug = :slug
                        """
                    ),
                    {"slug": slug},
                )
                request = (
                    (
                        await db.execute(
                            text(
                                """
                            SELECT status, execution_status, execution_result
                            FROM governance_requests WHERE id = :request_id
                            """
                            ),
                            {"request_id": uuid.UUID(request_id)},
                        )
                    )
                    .mappings()
                    .one()
                )
            assert count == 500
            assert request["status"] == "pending_approval"
            assert request["execution_status"] == "failed"
            assert request["execution_result"]["status"] == "failed"
    finally:
        await _remove_tenant(slug)
