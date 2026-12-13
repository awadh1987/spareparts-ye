from __future__ import annotations

import re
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


@pytest.mark.asyncio
async def test_b6_marketplace_portal_and_order_token_isolation() -> None:
    slug = f"b6-portal-{uuid.uuid4().hex[:8]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    buyer_headers = {"X-Tenant-Slug": slug}
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(
            transport=transport, base_url="https://spareparts-ye.online"
        ) as client:
            landing = await client.get("/")
            assert landing.status_code == 200
            assert 'data-surface="landing"' in landing.text
            assert '<div id="root"></div>' in landing.text
            script = re.search(r'<script[^>]+src="([^"]+\.js)"', landing.text)
            assert script
            bundle = await client.get(script.group(1))
            assert bundle.status_code == 200
            assert "Marketplace for Spare Parts - Yemen Platform" in bundle.text

            marketplace = await client.get("/marketplace")
            assert marketplace.status_code == 200
            assert 'data-surface="marketplace"' in marketplace.text
            assert '<div id="root"></div>' in marketplace.text

            for path in ("/store", "/store/", "/portal", "/portal/"):
                picker = await client.get(path, follow_redirects=False)
                assert picker.status_code == 302
                assert picker.headers["location"] == "/marketplace"

            tenant_created = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={
                    "slug": slug,
                    "name": "B6 Portal Test",
                    "brand_name_en": "B6 Portal Store",
                    "brand_name_ar": "متجر بوابة B6",
                },
            )
            assert tenant_created.status_code == 201

            portal = await client.get(f"/portal/{slug}")
            assert portal.status_code == 200
            assert 'data-surface="portal"' in portal.text
            assert f'data-initial-tenant="{slug}"' in portal.text
            assert "Store Client Portal" in bundle.text
            missing_portal = await client.get("/portal/not-a-real-store")
            assert missing_portal.status_code == 404
            assert missing_portal.headers["content-type"].startswith("text/html")
            assert 'href="/marketplace"' in missing_portal.text

            part_response = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "B6-PART-01",
                    "oem_part_number": "B6-OEM-01",
                    "name": "B6 Published Part",
                    "unit_price": "125.00",
                    "is_published": True,
                },
            )
            assert part_response.status_code == 201
            part = part_response.json()
            marketplace_parts = await client.get(
                "/api/v1/parts",
                headers=buyer_headers,
                params={"marketplace": "true", "filter_tenant_slug": slug},
            )
            assert marketplace_parts.status_code == 200
            assert all(row["tenant_slug"] == slug for row in marketplace_parts.json())

            unpublished_response = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "B6-PART-02",
                    "oem_part_number": "B6-OEM-02",
                    "name": "B6 Draft Part",
                    "unit_price": "40.00",
                    "is_published": False,
                },
            )
            assert unpublished_response.status_code == 201
            rejected_order = await client.post(
                "/api/v1/orders",
                headers=buyer_headers,
                json={"items": [{"part_id": unpublished_response.json()["id"], "quantity": "1"}]},
            )
            assert rejected_order.status_code == 400

            order_response = await client.post(
                "/api/v1/orders",
                headers=buyer_headers,
                json={"items": [{"part_id": part["id"], "quantity": "2"}]},
            )
            assert order_response.status_code == 201
            order = order_response.json()
            access_token = order["buyer_access_token"]
            assert len(access_token) >= 32

            assert (await client.get("/api/v1/orders", headers=buyer_headers)).status_code == 401
            assert (
                await client.get(f"/api/v1/orders/{order['id']}", headers=buyer_headers)
            ).status_code == 401

            verify_path = "/api/v1/public/verify-order"
            invalid_token = await client.get(
                verify_path,
                params={"ref": order["order_number"]},
                headers={**buyer_headers, "X-Portal-Access-Token": "invalid"},
            )
            assert invalid_token.status_code == 404
            verified = await client.get(
                verify_path,
                params={"ref": order["order_number"]},
                headers={**buyer_headers, "X-Portal-Access-Token": access_token},
            )
            assert verified.status_code == 200
            assert verified.json()["tenant_slug"] == slug
            assert verified.json()["order_id"] == order["id"]

            thread_path = f"/api/v1/public/portal/orders/{order['id']}/threads"
            no_token_threads = await client.get(thread_path, headers=buyer_headers)
            assert no_token_threads.status_code == 401
            token_headers = {**buyer_headers, "X-Portal-Access-Token": access_token}
            unsafe_attachment = await client.post(
                thread_path,
                headers=token_headers,
                json={"body": "See this", "attachment_url": "javascript:alert(1)"},
            )
            assert unsafe_attachment.status_code == 422
            posted_message = await client.post(
                thread_path,
                headers=token_headers,
                json={"body": "Buyer question", "sender_role": "staff"},
            )
            assert posted_message.status_code == 201
            assert posted_message.json()["sender_role"] == "buyer"
            assert len((await client.get(thread_path, headers=token_headers)).json()) == 1
    finally:
        await _remove_tenant(slug)


@pytest.mark.asyncio
async def test_b6_governance_draft_review_and_audit_scope() -> None:
    slug = f"b6-gov-{uuid.uuid4().hex[:8]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(
            transport=transport, base_url="https://spareparts-ye.online"
        ) as client:
            created = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={"slug": slug, "name": "B6 Governance Store"},
            )
            assert created.status_code == 201

            payload = {
                "entity_type": "part",
                "entity_id": "part-revision-1",
                "requested_action": "update",
                "payload": {"unit_price": "850.00", "is_published": False},
            }
            unauthenticated = await client.post(
                "/api/v1/governance/requests",
                headers={"X-Tenant-Slug": slug},
                json=payload,
            )
            assert unauthenticated.status_code == 401

            draft = await client.post(
                "/api/v1/governance/requests",
                headers=staff_headers,
                json={**payload, "status": "draft"},
            )
            assert draft.status_code == 201
            assert draft.json()["status"] == "draft"

            pending = await client.post(
                "/api/v1/governance/requests",
                headers=staff_headers,
                json=payload,
            )
            assert pending.status_code == 201
            request_id = pending.json()["id"]
            assert pending.json()["status"] == "pending_approval"

            tenant_queue = await client.get("/api/v1/governance/requests", headers=staff_headers)
            assert tenant_queue.status_code == 200
            assert {row["status"] for row in tenant_queue.json()} == {"draft", "pending_approval"}

            staff_admin_queue = await client.get(
                "/api/v1/admin/governance/requests",
                headers=staff_headers,
            )
            assert staff_admin_queue.status_code == 403
            platform_queue = await client.get(
                "/api/v1/admin/governance/requests",
                headers=admin_headers,
            )
            assert platform_queue.status_code == 200
            assert request_id in {row["id"] for row in platform_queue.json()}

            review_path = f"/api/v1/admin/governance/requests/{request_id}/review"
            missing_notes = await client.post(
                review_path,
                headers=admin_headers,
                json={"decision": "rejected", "notes": ""},
            )
            assert missing_notes.status_code == 422
            reviewed = await client.post(
                review_path,
                headers=admin_headers,
                json={"decision": "rejected", "notes": "Incorrect OEM reference"},
            )
            assert reviewed.status_code == 200
            assert reviewed.json()["status"] == "rejected"
            assert reviewed.json()["reviewed_at"]
            assert reviewed.json()["reviewed_by"] == "platform_admin"

            audit = await client.get(
                "/api/v1/governance/audit",
                headers=staff_headers,
                params={"entity_type": "part", "action": "rejected"},
            )
            assert audit.status_code == 200
            assert any(row["entity_id"] == "part-revision-1" for row in audit.json())

            cross_tenant_audit = await client.get(
                "/api/v1/governance/audit",
                headers={**staff_headers, "X-Tenant-Slug": "sanaa-auto-parts"},
                params={"entity_type": "part", "action": "rejected"},
            )
            assert cross_tenant_audit.status_code == 200
            assert all(row["tenant_slug"] != slug for row in cross_tenant_audit.json())
    finally:
        await _remove_tenant(slug)
