from __future__ import annotations

import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.main import SessionLocal, app
from app.notifications import emit_notification, notify_client_event
from tests.conftest import TEST_ADMIN_TOKEN, TEST_STAFF_TOKEN


async def _cleanup_tenant(slug: str) -> None:
    async with SessionLocal() as db:
        tid = await db.scalar(text("SELECT id FROM tenants WHERE slug = :slug"), {"slug": slug})
        if tid is not None:
            await db.execute(
                text("SELECT set_config('spmp.tenant_teardown', CAST(:tid AS TEXT), true)"),
                {"tid": str(tid)},
            )
            await db.execute(
                text("DELETE FROM notifications WHERE tenant_id = :tid"), {"tid": tid}
            )
            await db.execute(
                text("DELETE FROM portal_client_sessions WHERE store_slug = :slug"),
                {"slug": slug},
            )
            await db.execute(
                text("DELETE FROM portal_clients WHERE store_slug = :slug"),
                {"slug": slug},
            )
            await db.execute(
                text("DELETE FROM governance_audit_log WHERE tenant_id = :tid"),
                {"tid": tid},
            )
            await db.execute(text("DELETE FROM tenants WHERE id = :tid"), {"tid": tid})
            await db.commit()


@pytest.mark.asyncio
async def test_notification_v2_scopes_dedup_and_archive() -> None:
    slug_a = f"ntf-a-{uuid.uuid4().hex[:8]}"
    slug_b = f"ntf-b-{uuid.uuid4().hex[:8]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_a = {"X-Tenant-Slug": slug_a, "X-API-Key": TEST_STAFF_TOKEN}
    staff_b = {"X-Tenant-Slug": slug_b, "X-API-Key": TEST_STAFF_TOKEN}

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
    ) as client:
        try:
            for slug, name in ((slug_a, "متجر ألف"), (slug_b, "متجر باء")):
                resp = await client.post(
                    "/api/v1/tenants",
                    headers=admin_headers,
                    json={
                        "slug": slug,
                        "name": name,
                        "brand_name_ar": name,
                        "brand_name_en": slug,
                        "default_currency": "YER",
                        "plan_tier": "pro",
                        "marketplace_opt_in": True,
                    },
                )
                assert resp.status_code == 201

            # Register two separate portal clients on store A
            reg1 = await client.post(
                f"/api/v1/stores/{slug_a}/portal/register",
                json={
                    "name_ar": "ورشة الأمل",
                    "phone": "+967771000111",
                    "pin_code": "123456",
                },
            )
            assert reg1.status_code == 201
            c1_data = reg1.json()
            c1_id = uuid.UUID(c1_data["client"]["id"])
            c1_hdrs = {
                "Authorization": f"Bearer {c1_data['access_token']}",
                "X-Tenant-Slug": slug_a,
            }

            reg2 = await client.post(
                f"/api/v1/stores/{slug_a}/portal/register",
                json={
                    "name_ar": "ورشة النصر",
                    "phone": "+967771000222",
                    "pin_code": "567890",
                },
            )
            assert reg2.status_code == 201
            c2_data = reg2.json()
            c2_id = uuid.UUID(c2_data["client"]["id"])
            c2_hdrs = {
                "Authorization": f"Bearer {c2_data['access_token']}",
                "X-Tenant-Slug": slug_a,
            }

            async with SessionLocal() as db:
                tid_a = await db.scalar(
                    text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug_a}
                )
                tid_b = await db.scalar(
                    text("SELECT id FROM tenants WHERE slug = :s"), {"s": slug_b}
                )

                # 1) Dedup check: emit twice with same dedup_key -> single active row updated in place
                dedup_id_1 = await emit_notification(
                    db,
                    tenant_id=tid_a,
                    recipient_scope="staff",
                    category="stock",
                    title_en="Low stock alert",
                    title_ar="تنبيه انخفاض المخزون",
                    body_en="SKU-1 qty 4",
                    body_ar="الكمية 4",
                    severity="warning",
                    target_route="warehouse",
                    dedup_key=f"low_stock:{tid_a}:sku1",
                )
                dedup_id_2 = await emit_notification(
                    db,
                    tenant_id=tid_a,
                    recipient_scope="staff",
                    category="stock",
                    title_en="Low stock alert",
                    title_ar="تنبيه انخفاض المخزون",
                    body_en="SKU-1 qty 2",
                    body_ar="الكمية 2",
                    severity="critical",
                    target_route="warehouse",
                    dedup_key=f"low_stock:{tid_a}:sku1",
                )
                assert dedup_id_1 == dedup_id_2

                # 2) Store B staff notification (must not leak to Store A)
                await emit_notification(
                    db,
                    tenant_id=tid_b,
                    recipient_scope="staff",
                    category="procurement",
                    title_en="Store B GRN",
                    title_ar="استلام بضاعة باء",
                    body_en="B only",
                    body_ar="لباء فقط",
                )

                # 3) Client-scoped notifications for Client 1 and Client 2
                c1_notif_id = await notify_client_event(
                    db,
                    tenant_id=tid_a,
                    portal_client_id=c1_id,
                    category="rfq",
                    title_en="Quote ready",
                    title_ar="العرض جاهز",
                    body_en="Quoted 150 USD",
                    body_ar="تم التسعير 150 دولار",
                    severity="success",
                    target_route="rfqs",
                )
                await notify_client_event(
                    db,
                    tenant_id=tid_a,
                    portal_client_id=c2_id,
                    category="payments",
                    title_en="Client 2 receipt",
                    title_ar="إيصال العميل 2",
                    body_en="Only for C2",
                    body_ar="للعميل الثاني فقط",
                )

                # 4) Admin-scoped notification
                admin_notif_id = await emit_notification(
                    db,
                    tenant_id=tid_a,
                    recipient_scope="admin",
                    category="governance",
                    title_en="Trial started",
                    title_ar="بدء فترة تجريبية",
                    body_en="Admin visibility check",
                    body_ar="فحص رؤية المشرف",
                    severity="info",
                    target_route="all_stores",
                )
                await db.commit()

            # Verify staff A sees deduplicated updated row and NOT store B / client / admin rows
            r_staff_a = await client.get("/api/v1/notifications", headers=staff_a)
            assert r_staff_a.status_code == 200
            staff_a_rows = r_staff_a.json()
            assert len(staff_a_rows) == 1
            assert staff_a_rows[0]["id"] == dedup_id_1
            assert staff_a_rows[0]["body_en"] == "SKU-1 qty 2"
            assert staff_a_rows[0]["severity"] == "critical"
            assert staff_a_rows[0]["target_route"] == "warehouse"

            # Verify client 1 sees only client 1's notification (not client 2 or staff)
            r_c1 = await client.get("/api/v1/portal/notifications", headers=c1_hdrs)
            assert r_c1.status_code == 200
            c1_rows = r_c1.json()
            assert len(c1_rows) == 1
            assert c1_rows[0]["id"] == c1_notif_id
            assert c1_rows[0]["target_route"] == "rfqs"

            # Cross-client isolation: client 2 cannot mark client 1's notification read
            r_c2_cross = await client.patch(
                f"/api/v1/portal/notifications/{c1_notif_id}/read", headers=c2_hdrs
            )
            assert r_c2_cross.status_code == 404

            # Client 1 marks read -> unread count drops from 1 to 0
            assert (
                await client.get("/api/v1/portal/notifications/unread-count", headers=c1_hdrs)
            ).json()["unread_count"] == 1
            r_c1_read = await client.patch(
                f"/api/v1/portal/notifications/{c1_notif_id}/read", headers=c1_hdrs
            )
            assert r_c1_read.status_code == 200
            assert (
                await client.get("/api/v1/portal/notifications/unread-count", headers=c1_hdrs)
            ).json()["unread_count"] == 0

            # Staff A marks read + archives -> excluded from list and new dedup emit creates fresh row
            assert (
                await client.post("/api/v1/notifications/read-all", headers=staff_a)
            ).status_code == 200
            r_arch = await client.post("/api/v1/notifications/archive-read", headers=staff_a)
            assert r_arch.status_code == 200
            assert r_arch.json()["archived_count"] == 1
            assert (await client.get("/api/v1/notifications", headers=staff_a)).json() == []

            # Store B staff still has its unread item
            assert len((await client.get("/api/v1/notifications", headers=staff_b)).json()) == 1

            # Admin mark read + archive
            r_adm = await client.get(
                f"/api/v1/admin/notifications?tenant_slug={slug_a}", headers=admin_headers
            )
            assert r_adm.status_code == 200
            assert any(x["id"] == admin_notif_id for x in r_adm.json())
            assert (
                await client.patch(
                    f"/api/v1/admin/notifications/{admin_notif_id}/read", headers=admin_headers
                )
            ).status_code == 200
            r_adm_arch = await client.post(
                f"/api/v1/admin/notifications/archive-read?tenant_slug={slug_a}",
                headers=admin_headers,
            )
            assert r_adm_arch.status_code == 200
            assert r_adm_arch.json()["archived_count"] >= 1
            r_adm_after = await client.get(
                f"/api/v1/admin/notifications?tenant_slug={slug_a}", headers=admin_headers
            )
            assert all(x["id"] != admin_notif_id for x in r_adm_after.json())
        finally:
            await _cleanup_tenant(slug_a)
            await _cleanup_tenant(slug_b)
