from __future__ import annotations

import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.main import SessionLocal, app


async def _cleanup_store(slug: str, username: str | None = None, email: str | None = None) -> None:
    async with SessionLocal() as db:
        tid = await db.scalar(text("SELECT id FROM tenants WHERE lower(slug) = :s"), {"s": slug})
        if tid is not None:
            await db.execute(
                text("SELECT set_config('spmp.tenant_teardown', CAST(:tid AS TEXT), true)"),
                {"tid": str(tid)},
            )
            await db.execute(text("DELETE FROM notifications WHERE tenant_id = :tid"), {"tid": tid})
            await db.execute(text("DELETE FROM governance_audit_log WHERE tenant_id = :tid"), {"tid": tid})
            await db.execute(text("DELETE FROM store_memberships WHERE store_id = :tid"), {"tid": tid})
            await db.execute(text("DELETE FROM warehouses WHERE tenant_id = :tid"), {"tid": tid})
            await db.execute(text("DELETE FROM stores WHERE store_id = :tid"), {"tid": tid})
            await db.execute(
                text("DELETE FROM merchant_registration_requests WHERE provisioned_tenant_id = :tid"),
                {"tid": tid},
            )
            await db.execute(text("DELETE FROM tenants WHERE id = :tid"), {"tid": tid})
        if username or email:
            await db.execute(
                text("DELETE FROM platform_user_sessions WHERE user_id IN (SELECT user_id FROM platform_users WHERE lower(username) = :u OR lower(email) = :e)"),
                {"u": (username or "").lower(), "e": (email or "").lower()},
            )
            await db.execute(
                text("DELETE FROM platform_users WHERE lower(username) = :u OR lower(email) = :e"),
                {"u": (username or "").lower(), "e": (email or "").lower()},
            )
        await db.commit()


@pytest.mark.asyncio
async def test_phase1_availability_check_and_instant_free_provisioning() -> None:
    slug = f"p1store-{uuid.uuid4().hex[:8]}"
    username = f"p1owner_{uuid.uuid4().hex[:8]}"
    email = f"{username}@example.com"
    password = "StrongPassword123"

    try:
        async with app.router.lifespan_context(app):
            async with AsyncClient(
                transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
            ) as client:
                # 1. Reserved slug/username rejected, candidate slug/username available
                reserved_res = await client.get(
                    "/api/v1/public/stores/check-availability",
                    params={"slug": "admin", "username": "admin"},
                )
                assert reserved_res.status_code == 200, reserved_res.text
                reserved_body = reserved_res.json()
                assert reserved_body["slug_available"] is False
                assert reserved_body["slug_reason"] == "reserved"
                assert reserved_body["username_available"] is False
                assert reserved_body["username_reason"] == "reserved"

                avail_res = await client.get(
                    "/api/v1/public/stores/check-availability",
                    params={"slug": slug, "username": username},
                )
                assert avail_res.status_code == 200, avail_res.text
                avail_body = avail_res.json()
                assert avail_body["slug_available"] is True
                assert avail_body["username_available"] is True

                # 2. Instant free registration without payment or plan fields
                reg_res = await client.post(
                    "/api/v1/public/stores/instant-provision",
                    json={
                        "slug": slug,
                        "brand_name_ar": "متجر النصر لقطع الغيار",
                        "brand_name_en": "Al-Nasr Auto Parts",
                        "owner_name": "ناصر الحميري",
                        "phone": "+967771234567",
                        "whatsapp": "+967771234567",
                        "email": email,
                        "city": "صنعاء",
                        "marketplace_opt_in": True,
                        "username": username,
                        "password": password,
                    },
                )
                assert reg_res.status_code == 201, reg_res.text
                body = reg_res.json()

                assert body["ok"] is True
                assert body["slug"] == slug
                assert body["status"] == "active"
                assert body["is_active"] is True
                assert body["subscription_status"] == "active"
                assert body["plan_tier"] == "free"
                assert body["billing_cycle"] == "free"
                assert body["payment_method"] == "none"
                assert body["payment_status"] == "not_required"
                assert body["workspace_url"] == f"/app/{slug}"
                assert body["storefront_url"] == f"https://{slug}.spareparts-ye.online"
                assert body["portal_url"] == f"/portal/{slug}"
                assert body["warehouse_code"] == "WH-MAIN"
                assert body["coa_accounts_seeded"] > 0
                assert isinstance(body["access_token"], str) and len(body["access_token"]) >= 20
                assert "password" not in body
                assert "password_hash" not in body.get("user", {})

                token = body["access_token"]
                auth_headers = {"Authorization": f"Bearer {token}"}

                # 3. Taken slug/username reflected immediately in availability check
                taken_res = await client.get(
                    "/api/v1/public/stores/check-availability",
                    params={"slug": slug, "username": username},
                )
                assert taken_res.status_code == 200
                assert taken_res.json()["slug_available"] is False
                assert taken_res.json()["slug_reason"] == "taken"
                assert taken_res.json()["username_available"] is False
                assert taken_res.json()["username_reason"] == "taken"

                # 4. Immediate authenticated access to /auth/me, /workspace/context, and /branding
                me_res = await client.get("/api/v1/auth/me", headers=auth_headers)
                assert me_res.status_code == 200, me_res.text
                me_body = me_res.json()
                assert me_body["authenticated"] is True
                assert me_body["username"] == username
                assert any(
                    m["slug"] == slug and m["role_code"] == "STORE_OWNER"
                    for m in me_body["memberships"]
                )

                ctx_res = await client.get(
                    f"/api/v1/stores/{slug}/workspace/context",
                    headers=auth_headers,
                )
                assert ctx_res.status_code == 200, ctx_res.text
                ctx_body = ctx_res.json()
                assert ctx_body["storeSlug"] == slug
                assert ctx_body["isWriteLocked"] is False

                brand_res = await client.get(
                    f"/api/v1/tenants/{slug}/branding",
                    headers={**auth_headers, "X-Tenant-Slug": slug},
                )
                assert brand_res.status_code == 200, brand_res.text
                brand_body = brand_res.json()
                assert brand_body["plan_tier"] == "free"
                assert brand_body["billing_cycle"] == "free"
                assert brand_body["payment_method"] == "none"
                assert brand_body["payment_status"] == "not_required"
                assert brand_body["status"] == "active"

        # 5. Verify persisted DB rows directly
        async with SessionLocal() as db:
            row = (
                await db.execute(
                    text("""
                        SELECT t.is_active, t.status, t.subscription_status, t.selected_plan,
                               t.payment_status AS t_payment_status, t.trial_ends_at, t.marketplace_opt_in,
                               b.plan_tier, b.billing_cycle, b.billing_status, b.payment_method,
                               b.payment_status AS b_payment_status,
                               s.status AS store_status,
                               u.username, u.phone, u.whatsapp, u.city, u.password_hash,
                               sm.role_code,
                               (SELECT COUNT(*) FROM warehouses w WHERE w.tenant_id = t.id AND w.code = 'WH-MAIN') AS wh_count,
                               (SELECT COUNT(*) FROM accounting_accounts a WHERE a.tenant_id = t.id) AS coa_count
                        FROM tenants t
                        JOIN tenant_branding b ON b.tenant_id = t.id
                        JOIN stores s ON s.store_id = t.id
                        JOIN store_memberships sm ON sm.store_id = t.id
                        JOIN platform_users u ON u.user_id = sm.user_id
                        WHERE t.slug = :slug
                    """),
                    {"slug": slug},
                )
            ).mappings().one()
            assert row["is_active"] is True
            assert row["status"] == "active"
            assert row["subscription_status"] == "active"
            assert row["selected_plan"] == "free"
            assert row["t_payment_status"] == "not_required"
            assert row["trial_ends_at"] is None
            assert row["marketplace_opt_in"] is True
            assert row["plan_tier"] == "free"
            assert row["billing_cycle"] == "free"
            assert row["billing_status"] == "active"
            assert row["payment_method"] == "none"
            assert row["b_payment_status"] == "not_required"
            assert row["store_status"] == "ACTIVE"
            assert row["username"] == username
            assert row["password_hash"] != password
            assert row["role_code"] == "STORE_OWNER"
            assert row["wh_count"] == 1
            assert row["coa_count"] > 0
    finally:
        await _cleanup_store(slug, username, email)


@pytest.mark.asyncio
async def test_phase1_legacy_merchant_registration_auto_activates_free() -> None:
    slug = f"p1leg-{uuid.uuid4().hex[:8]}"
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
        ) as client:
            res = await client.post(
                "/api/v1/public/merchant-registrations",
                json={
                    "slug": slug,
                    "name": "متجر الاختبار المباشر",
                    "contact_name": "تاجر تجريبي",
                    "contact_email": f"{slug}@example.com",
                    "phone": "+967770001122",
                    "city": "عدن",
                },
            )
            assert res.status_code == 201, res.text
            data = res.json()
            assert data["status"] == "approved"
            assert data["plan_tier"] == "free"
            assert data["billing_cycle"] == "free"
            assert data["payment_method"] == "none"
            assert data["provisioned_tenant_id"] is not None

        async with SessionLocal() as db:
            row = (
                await db.execute(
                    text("""
                        SELECT t.is_active, t.status, t.subscription_status, t.payment_status,
                               s.status AS store_status,
                               (SELECT COUNT(*) FROM warehouses w WHERE w.tenant_id = t.id AND w.code = 'WH-MAIN') AS wh_count,
                               (SELECT COUNT(*) FROM accounting_accounts a WHERE a.tenant_id = t.id) AS coa_count
                        FROM tenants t
                        JOIN stores s ON s.store_id = t.id
                        WHERE t.slug = :slug
                    """),
                    {"slug": slug},
                )
            ).mappings().one()
            assert row["is_active"] is True
            assert row["status"] == "active"
            assert row["subscription_status"] == "active"
            assert row["payment_status"] == "not_required"
            assert row["store_status"] == "ACTIVE"
            assert row["wh_count"] == 1
            assert row["coa_count"] > 0
    finally:
        await _cleanup_store(slug)


@pytest.mark.asyncio
async def test_phase2_login_resolves_store_membership_by_username_and_email() -> None:
    slug = f"p2login-{uuid.uuid4().hex[:8]}"
    username = f"p2owner_{uuid.uuid4().hex[:8]}"
    email = f"{username}@example.com"
    password = "StrongPassword123"

    try:
        async with app.router.lifespan_context(app):
            async with AsyncClient(
                transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
            ) as client:
                reg = await client.post(
                    "/api/v1/public/stores/instant-provision",
                    json={
                        "slug": slug,
                        "brand_name_ar": "متجر الدخول التلقائي",
                        "brand_name_en": "Auto Login Store",
                        "owner_name": "مالك التجربة",
                        "phone": "+967771112233",
                        "email": email,
                        "username": username,
                        "password": password,
                    },
                )
                assert reg.status_code == 201, reg.text

                for ident in (username, email):
                    login_res = await client.post(
                        "/api/v1/auth/login",
                        json={"identifier": ident, "password": password},
                    )
                    assert login_res.status_code == 200, login_res.text
                    payload = login_res.json()
                    assert isinstance(payload.get("access_token"), str)
                    assert any(
                        m["slug"] == slug and m["role_code"] == "STORE_OWNER" and m["is_active"] is True
                        for m in payload.get("memberships", [])
                    )
    finally:
        await _cleanup_store(slug, username, email)


@pytest.mark.asyncio
async def test_portal_me_and_single_portal_register_4digit_pin() -> None:
    slug = f"jlalchk-{uuid.uuid4().hex[:6]}"
    username = f"powner_{uuid.uuid4().hex[:6]}"
    email = f"{username}@example.com"
    password = "StrongPassword123"

    try:
        async with app.router.lifespan_context(app):
            async with AsyncClient(
                transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
            ) as client:
                prov = await client.post(
                    "/api/v1/public/stores/instant-provision",
                    json={
                        "slug": slug,
                        "brand_name_ar": "متجر فحص البوابة",
                        "brand_name_en": "Portal Probe Store",
                        "owner_name": "مالك الفحص",
                        "phone": "+967772223344",
                        "email": email,
                        "username": username,
                        "password": password,
                    },
                )
                assert prov.status_code == 201, prov.text

                # 1. /api/v1/portal/me without token or with invalid token must return 200 authenticated=False
                anon_me = await client.get("/api/v1/portal/me", headers={"X-Tenant-Slug": slug})
                assert anon_me.status_code == 200, anon_me.text
                assert anon_me.json() == {"authenticated": False, "client": None}

                bad_me = await client.get(
                    "/api/v1/portal/me",
                    headers={"Authorization": "Bearer spmp_portal_invalid", "X-Tenant-Slug": slug},
                )
                assert bad_me.status_code == 200, bad_me.text
                assert bad_me.json() == {"authenticated": False, "client": None}

                # 2. 4-digit PIN client self-registration succeeds with full_name alias
                reg_res = await client.post(
                    f"/api/v1/stores/{slug}/portal/register",
                    json={
                        "full_name": "ورشة الأمل الهندسية",
                        "contact_name": "م. جلال",
                        "phone": "+967771234567",
                        "pin": "1234",
                    },
                )
                assert reg_res.status_code == 201, reg_res.text
                reg_data = reg_res.json()
                token = reg_data.get("access_token")
                assert isinstance(token, str) and token.startswith("spmp_portal_")
                assert reg_data["client"]["workshop_name"] == "ورشة الأمل الهندسية"
                assert reg_data["client"]["contact_name"] == "م. جلال"
                assert reg_data["client"]["coa_account_code"]

                # 3. /api/v1/portal/me hydrates active session
                me_res = await client.get(
                    "/api/v1/portal/me",
                    headers={"Authorization": f"Bearer {token}", "X-Tenant-Slug": slug},
                )
                assert me_res.status_code == 200, me_res.text
                me_data = me_res.json()
                assert me_data["authenticated"] is True
                assert me_data["store_slug"] == slug
                assert me_data["client"]["id"] == reg_data["client"]["id"]
    finally:
        async with SessionLocal() as db:
            await db.execute(text("DELETE FROM portal_client_sessions WHERE store_slug = :s"), {"s": slug})
            await db.execute(text("DELETE FROM portal_clients WHERE store_slug = :s"), {"s": slug})
            await db.commit()
        await _cleanup_store(slug, username, email)


