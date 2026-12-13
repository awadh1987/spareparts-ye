from __future__ import annotations

import re
import uuid
from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.main import SessionLocal, _token_matches, app, settings
from tests.conftest import TEST_ADMIN_TOKEN, TEST_STAFF_TOKEN

TINY_PNG = (
    b"\x89PNG\r\n\x1a\n"
    b"\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
    b"\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0"
    b"\x00\x00\x00\x00IEND\xaeB`\x82"
)


@pytest.mark.asyncio
async def test_healthz_and_tenant_header_required() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
        health = await client.get("/healthz")
        assert health.status_code == 200
        assert health.json()["service"] == "spareparts-ye"

        missing_tenant = await client.get("/api/v1/parts")
        assert missing_tenant.status_code == 400


@pytest.mark.asyncio
async def test_auth_verify_and_401_protections() -> None:
    fake_id = str(uuid.uuid4())
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
        # Missing API key -> 401
        no_key = await client.get("/api/v1/auth/verify")
        assert no_key.status_code == 401

        # Wrong ASCII and non-ASCII UTF-8 keys -> 401 (never 500 from compare_digest)
        bad_key = await client.get("/api/v1/auth/verify", headers={"X-API-Key": "wrong-token"})
        assert bad_key.status_code == 401

        latin1_bad_key = await client.get(
            "/api/v1/auth/verify", headers={"X-API-Key": b"\xff-invalid-key"}
        )
        assert latin1_bad_key.status_code == 401
        assert _token_matches("مفتاح-غير-صحيح", TEST_STAFF_TOKEN) is False
        assert _token_matches(TEST_STAFF_TOKEN, TEST_STAFF_TOKEN) is True

        # Staff key succeeds for staff scope, rejected for require_admin=true when admin token set
        staff_ok = await client.get("/api/v1/auth/verify", headers={"X-API-Key": TEST_STAFF_TOKEN})
        assert staff_ok.status_code == 200
        assert {
            "authenticated": True,
            "role": "staff",
            "is_admin": False,
            "auth_configured": True,
        }.items() <= staff_ok.json().items()

        staff_not_admin = await client.get(
            "/api/v1/auth/verify",
            params={"require_admin": "true"},
            headers={"X-API-Key": TEST_STAFF_TOKEN},
        )
        assert staff_not_admin.status_code == 403

        # Admin key succeeds for both staff and admin scopes (header & Bearer)
        admin_ok = await client.get(
            "/api/v1/auth/verify",
            params={"require_admin": "true"},
            headers={"Authorization": f"Bearer {TEST_ADMIN_TOKEN}"},
        )
        assert admin_ok.status_code == 200
        assert {
            "authenticated": True,
            "role": "admin",
            "is_admin": True,
            "auth_configured": True,
        }.items() <= admin_ok.json().items()

        # Single-token fallback: when api_admin_token is unset, api_write_token grants admin
        settings.api_admin_token = None
        single_ok = await client.get(
            "/api/v1/auth/verify",
            params={"require_admin": "true"},
            headers={"X-API-Key": TEST_STAFF_TOKEN},
        )
        assert single_ok.status_code == 200
        assert single_ok.json()["is_admin"] is True
        settings.api_admin_token = TEST_ADMIN_TOKEN

        # Protected write endpoints return 401 without X-API-Key (even under APP_ENV=test)
        tenant_headers = {"X-Tenant-Slug": "sanaa-auto-parts"}

        img_401 = await client.post(
            f"/api/v1/parts/{fake_id}/image",
            headers=tenant_headers,
            files={"file": ("part.png", TINY_PNG, "image/png")},
        )
        assert img_401.status_code == 401

        cr_post_401 = await client.post(
            f"/api/v1/parts/{fake_id}/cross-references",
            headers=tenant_headers,
            json={"reference_number": "OEM-123"},
        )
        assert cr_post_401.status_code == 401

        cr_del_401 = await client.delete(
            f"/api/v1/parts/{fake_id}/cross-references/{fake_id}",
            headers=tenant_headers,
        )
        assert cr_del_401.status_code == 401

        fit_post_401 = await client.post(
            f"/api/v1/parts/{fake_id}/fitments",
            headers=tenant_headers,
            json={"make": "Toyota", "model": "Hilux"},
        )
        assert fit_post_401.status_code == 401

        fit_del_401 = await client.delete(
            f"/api/v1/parts/{fake_id}/fitments/{fake_id}",
            headers=tenant_headers,
        )
        assert fit_del_401.status_code == 401

        stock_401 = await client.post(
            "/api/v1/stock/adjust",
            headers=tenant_headers,
            json={"warehouse_id": fake_id, "part_id": fake_id, "delta_qty": "1.000"},
        )
        assert stock_401.status_code == 401

        tenant_401 = await client.post(
            "/api/v1/tenants",
            json={"slug": "unauth-tenant", "name": "Unauth Co"},
        )
        assert tenant_401.status_code == 401

        tenant_403 = await client.post(
            "/api/v1/tenants",
            headers={"X-API-Key": TEST_STAFF_TOKEN},
            json={"slug": "staff-only-tenant", "name": "Staff Co"},
        )
        assert tenant_403.status_code == 403


@pytest.mark.asyncio
async def test_tenant_isolation_and_part_fitment_search() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
        auto_res = await client.get(
            "/api/v1/parts",
            headers={"X-Tenant-Slug": "sanaa-auto-parts"},
            params={"q": "04465"},
        )
        assert auto_res.status_code == 200
        auto_parts = auto_res.json()
        assert len(auto_parts) >= 1
        assert all(p["tenant_slug"] == "sanaa-auto-parts" for p in auto_parts)

        cross_tenant = await client.get(
            "/api/v1/parts",
            headers={"X-Tenant-Slug": "yemen-power-gen"},
            params={"q": "04465"},
        )
        assert cross_tenant.status_code == 200
        assert cross_tenant.json() == []

        fitment_res = await client.get(
            "/api/v1/fitment/search",
            headers={"X-Tenant-Slug": "yemen-power-gen"},
            params={"equipment": "100 kVA"},
        )
        assert fitment_res.status_code == 200
        assert len(fitment_res.json()) >= 1


@pytest.mark.asyncio
async def test_validation_accents_currencies_and_enum_filters() -> None:
    temp_slug = f"val-tenant-{uuid.uuid4().hex[:6]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": temp_slug, "X-API-Key": TEST_STAFF_TOKEN}

    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
            # Invalid enum filters on GET /parts return 400 instead of 500 cast errors
            bad_vert = await client.get(
                "/api/v1/parts",
                headers={"X-Tenant-Slug": "sanaa-auto-parts"},
                params={"vertical": "spaceship"},
            )
            assert bad_vert.status_code == 400

            bad_grade = await client.get(
                "/api/v1/parts",
                headers={"X-Tenant-Slug": "sanaa-auto-parts"},
                params={"condition_grade": "mint"},
            )
            assert bad_grade.status_code == 400

            # Invalid currency on tenant creation -> 400
            bad_curr_tenant = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={"slug": temp_slug, "name": "Validation Tenant", "default_currency": "EUR"},
            )
            assert bad_curr_tenant.status_code == 400

            # Create temp tenant with SAR + royal accent
            create_ten = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={
                    "slug": temp_slug,
                    "name": "Validation Tenant",
                    "default_currency": "SAR",
                    "accent_theme": "royal",
                    "billing_cycle": "yearly",
                },
            )
            assert create_ten.status_code == 201
            assert create_ten.json()["accent_theme"] == "royal"
            assert create_ten.json()["default_currency"] == "SAR"

            # Verify all 7 ALLOWED_ACCENTS succeed and unknown accent returns 400
            for accent in (
                "trading_emerald",
                "light",
                "light_crisp",
                "dark",
                "slate_dark",
                "warm_sand",
                "royal",
            ):
                upd = await client.patch(
                    f"/api/v1/tenants/{temp_slug}/branding",
                    headers=staff_headers,
                    json={
                        "brand_name_ar": "متجر التحقق",
                        "brand_name_en": "Validation Store",
                        "accent_theme": accent,
                        "default_currency": "USD",
                    },
                )
                assert upd.status_code == 200
                assert upd.json()["accent_theme"] == accent

            bad_accent = await client.patch(
                f"/api/v1/tenants/{temp_slug}/branding",
                headers=staff_headers,
                json={
                    "brand_name_ar": "متجر التحقق",
                    "brand_name_en": "Validation Store",
                    "accent_theme": "neon_purple",
                    "default_currency": "YER",
                },
            )
            assert bad_accent.status_code == 400

            # Invalid currency on part creation -> 400
            bad_part_curr = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "BAD-CURR-1",
                    "oem_part_number": "OEM-1",
                    "name": "Test Part",
                    "currency": "GBP",
                    "unit_price": "10.00",
                },
            )
            assert bad_part_curr.status_code == 400

            # Invalid payment amount & currency return 422/400 instead of 500 cast errors
            bad_pay_amt = await client.post(
                "/api/v1/saas/payments",
                headers=admin_headers,
                json={
                    "tenant_slug": temp_slug,
                    "amount": "not-a-decimal",
                    "currency": "YER",
                    "reference_no": "REF-BAD-1",
                },
            )
            assert bad_pay_amt.status_code in {400, 422}

            bad_pay_curr = await client.post(
                "/api/v1/saas/payments",
                headers=admin_headers,
                json={
                    "tenant_slug": temp_slug,
                    "amount": "100.00",
                    "currency": "AED",
                    "reference_no": "REF-BAD-2",
                },
            )
            assert bad_pay_curr.status_code in {400, 422}
    finally:
        async with SessionLocal() as db:
            await db.execute(
                text(
                    "DELETE FROM orders WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :slug)"
                ),
                {"slug": temp_slug},
            )
            await db.execute(
                text("DELETE FROM saas_payments WHERE tenant_slug = :slug"),
                {"slug": temp_slug},
            )
            await db.execute(
                text("DELETE FROM tenants WHERE slug = :slug"),
                {"slug": temp_slug},
            )
            await db.commit()


@pytest.mark.asyncio
async def test_full_b1_lifecycle_branding_payments_fitments_orders_and_movements() -> None:
    temp_slug = f"b1-erp-{uuid.uuid4().hex[:6]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": temp_slug, "X-API-Key": TEST_STAFF_TOKEN}
    buyer_headers = {"X-Tenant-Slug": temp_slug}
    uploaded_media_path = None

    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
            # 1. Marketplace cross-tenant search still finds Perkins fuel filter
            mkt_res = await client.get(
                "/api/v1/parts",
                headers={"X-Tenant-Slug": "sanaa-auto-parts"},
                params={"q": "26560145", "marketplace": "true"},
            )
            assert mkt_res.status_code == 200
            assert any(item["tenant_slug"] == "yemen-power-gen" for item in mkt_res.json())

            # 2. Create tenant with extended B1 branding fields
            t_res = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={
                    "slug": temp_slug,
                    "name": "B1 Auto & Gen Co",
                    "brand_name_ar": "شركة الدفعة الأولى لقطع الغيار",
                    "brand_name_en": "B1 Auto & Gen Co",
                    "tagline_ar": "اختبار شامل للترقية",
                    "tagline_en": "End-to-end B1 SaaS upgrade check",
                    "logo_url": "/static/logo.webp",
                    "favicon_url": "/static/logo.png",
                    "city": "عدن",
                    "phone": "+967770000001",
                    "whatsapp": "+967770000001",
                    "brand_color": "#10b981",
                    "accent_theme": "light_crisp",
                    "plan_tier": "pro",
                    "billing_cycle": "quarterly",
                    "payment_method": "kuraimi",
                    "default_currency": "SAR",
                },
            )
            assert t_res.status_code == 201
            t_body = t_res.json()
            assert t_body["tagline_en"] == "End-to-end B1 SaaS upgrade check"
            assert t_body["whatsapp"] == "+967770000001"
            assert t_body["brand_color"] == "#10b981"
            assert t_body["billing_cycle"] == "quarterly"

            # 3. Record SaaS payment with extended B1 payment columns
            pay_res = await client.post(
                "/api/v1/saas/payments",
                headers=admin_headers,
                json={
                    "tenant_slug": temp_slug,
                    "plan_tier": "enterprise",
                    "billing_cycle": "yearly",
                    "amount": "550.00",
                    "currency": "SAR",
                    "payment_method": "bank_transfer",
                    "reference_no": f"KRM-{uuid.uuid4().hex[:8].upper()}",
                    "payer_name": "مؤسسة الاختبار",
                    "proof_url": f"/api/v1/media/{temp_slug}/0123456789ab.png",
                    "notes": "Annual enterprise upgrade",
                },
            )
            assert pay_res.status_code == 201
            pay_data = pay_res.json()
            assert pay_data["billing_cycle"] == "yearly"
            assert pay_data["payer_name"] == "مؤسسة الاختبار"
            assert pay_data["status"] == "pending"
            assert pay_data["reviewed_at"] is None

            review_res = await client.post(
                f"/api/v1/saas/payments/{pay_data['id']}/review",
                headers=admin_headers,
                json={"status": "approved", "notes": "Proof verified"},
            )
            assert review_res.status_code == 200
            assert review_res.json()["status"] == "approved"
            assert review_res.json()["reviewed_at"] is not None
            assert review_res.json()["notes"] == "Proof verified"

            # Verify tenant subscription_expires_at updated and GET routes work without DDL commits
            tenants_list = await client.get("/api/v1/tenants", headers=admin_headers)
            assert tenants_list.status_code == 200
            matched_t = next(x for x in tenants_list.json() if x["tenant_slug"] == temp_slug)
            assert matched_t["plan_tier"] == "enterprise"
            assert matched_t["subscription_expires_at"] is not None

            summary_res = await client.get("/api/v1/platform/summary")
            assert summary_res.status_code == 200

            # 4. Warehouses + Parts + Cross-references + Fitments (POST + DELETE) + Image upload
            wh_list = await client.get("/api/v1/warehouses", headers=buyer_headers)
            assert wh_list.status_code == 200
            wh_id = wh_list.json()[0]["id"]

            part_create = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "B1-ALT-001",
                    "oem_part_number": "OEM-B1-001",
                    "brand": "Denso",
                    "name": "Alternator Assembly",
                    "vertical": "auto_vehicle",
                    "condition_grade": "oem",
                    "currency": "SAR",
                    "unit_price": "420.00",
                },
            )
            assert part_create.status_code == 201
            part_id = part_create.json()["id"]

            cr_create = await client.post(
                f"/api/v1/parts/{part_id}/cross-references",
                headers=staff_headers,
                json={"reference_number": "ALT-B1-XREF", "source_brand": "Bosch"},
            )
            assert cr_create.status_code == 201
            ref_id = cr_create.json()["id"]

            cr_del = await client.delete(
                f"/api/v1/parts/{part_id}/cross-references/{ref_id}",
                headers=staff_headers,
            )
            assert cr_del.status_code == 204

            fit_create = await client.post(
                f"/api/v1/parts/{part_id}/fitments",
                headers=staff_headers,
                json={
                    "make": "Toyota",
                    "model": "Land Cruiser",
                    "year_from": 2019,
                    "year_to": 2025,
                },
            )
            assert fit_create.status_code == 201
            fit_id = fit_create.json()["id"]

            fit_del = await client.delete(
                f"/api/v1/parts/{part_id}/fitments/{fit_id}",
                headers=staff_headers,
            )
            assert fit_del.status_code == 204

            bad_img = await client.post(
                f"/api/v1/parts/{part_id}/image",
                headers=staff_headers,
                files={"file": ("fake.png", b"not-an-image", "image/png")},
            )
            assert bad_img.status_code == 415

            good_img = await client.post(
                f"/api/v1/parts/{part_id}/image",
                headers=staff_headers,
                files={"file": ("part.png", TINY_PNG, "image/png")},
            )
            assert good_img.status_code == 200
            media_url = good_img.json()["image_url"]
            uploaded_media_path = settings.media_root / temp_slug / media_url.rsplit("/", 1)[-1]

            dl_res = await client.get(media_url, params={"download": "1"})
            assert dl_res.status_code == 200
            assert "attachment;" in dl_res.headers.get("content-disposition", "")

            # 5. Stock adjust + Orders with customer info + stock_movements audit verification
            stock_inc = await client.post(
                "/api/v1/stock/adjust",
                headers=staff_headers,
                json={
                    "warehouse_id": wh_id,
                    "part_id": part_id,
                    "delta_qty": "6.000",
                    "reason": "opening_balance",
                },
            )
            assert stock_inc.status_code == 200
            assert Decimal(stock_inc.json()["qty_on_hand"]) == Decimal("6.000")

            order_res = await client.post(
                "/api/v1/orders",
                headers=buyer_headers,
                json={
                    "currency": "SAR",
                    "customer_name": "أحمد العولقي",
                    "customer_phone": "+967771234567",
                    "customer_city": "عدن",
                    "notes": "توصيل سريع إلى الورشة",
                    "reserved_warehouse_id": wh_id,
                    "items": [{"part_id": part_id, "quantity": "2"}],
                },
            )
            assert order_res.status_code == 201
            order_body = order_res.json()
            order_id = order_body["id"]
            assert order_body["customer_name"] == "أحمد العولقي"
            assert order_body["reserved_warehouse_id"] == wh_id

            bad_order_curr = await client.post(
                "/api/v1/orders",
                headers=buyer_headers,
                json={
                    "currency": "EUR",
                    "items": [{"part_id": part_id, "quantity": "1"}],
                },
            )
            assert bad_order_curr.status_code == 400

            confirm_res = await client.patch(
                f"/api/v1/orders/{order_id}/status",
                headers=staff_headers,
                json={"status": "confirmed"},
            )
            assert confirm_res.status_code == 200
            assert confirm_res.json()["reserved_warehouse_id"] == wh_id

            fulfill_res = await client.patch(
                f"/api/v1/orders/{order_id}/status",
                headers=staff_headers,
                json={"status": "fulfilled"},
            )
            assert fulfill_res.status_code == 200

            att_res = await client.post(
                f"/api/v1/orders/{order_id}/threads/attachment",
                headers=staff_headers,
                data={"sender_role": "seller", "body": "Dispatched alternator photo"},
                files={"file": ("dispatch.png", TINY_PNG, "image/png")},
            )
            assert att_res.status_code == 201

        # Verify Alembic revision and stock_movements audit rows directly in DB
        async with SessionLocal() as db:
            ver = (await db.execute(text("SELECT version_num FROM alembic_version"))).scalar_one()
            assert ver == "20261223_0016"

            movements = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT movement_type, delta_on_hand, delta_reserved,
                                   qty_on_hand_after, qty_reserved_after
                            FROM stock_movements
                            WHERE part_id::text = :pid
                            ORDER BY created_at ASC
                            """
                        ),
                        {"pid": part_id},
                    )
                )
                .mappings()
                .all()
            )
            assert [m["movement_type"] for m in movements] == ["adjustment", "reserve", "fulfill"]
            assert Decimal(str(movements[-1]["qty_on_hand_after"])) == Decimal("4.000")
            assert Decimal(str(movements[-1]["qty_reserved_after"])) == Decimal("0.000")
    finally:
        if uploaded_media_path and uploaded_media_path.parent.exists():
            for child in uploaded_media_path.parent.glob("*"):
                child.unlink(missing_ok=True)
            uploaded_media_path.parent.rmdir()
        async with SessionLocal() as db:
            await db.execute(
                text(
                    "DELETE FROM orders WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :slug)"
                ),
                {"slug": temp_slug},
            )
            await db.execute(
                text("DELETE FROM saas_payments WHERE tenant_slug = :slug"),
                {"slug": temp_slug},
            )
            await db.execute(
                text("DELETE FROM tenants WHERE slug = :slug"),
                {"slug": temp_slug},
            )
            await db.commit()


@pytest.mark.asyncio
async def test_saas_plans_quotas_and_payment_review_workflow(monkeypatch) -> None:
    from app.plans import PLAN_LIMITS

    temp_slug = f"b4-billing-{uuid.uuid4().hex[:6]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": temp_slug, "X-API-Key": TEST_STAFF_TOKEN}
    monkeypatch.setitem(PLAN_LIMITS, "starter", {"parts": 0, "warehouses": 1})
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
            plans_res = await client.get("/api/v1/saas/plans")
            assert plans_res.status_code == 200
            plans = {plan["plan_tier"]: plan for plan in plans_res.json()}
            assert plans["starter"]["limits"] == {"parts": 500, "warehouses": 1}
            assert set(plans["pro"]["prices"]) == {"monthly", "annual"}

            create_tenant = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={"slug": temp_slug, "name": "B4 Billing Test", "plan_tier": "starter"},
            )
            assert create_tenant.status_code == 201
            assert create_tenant.json()["plan_limits"]["parts"] == 0
            assert create_tenant.json()["usage"]["warehouses"] == {
                "used": 1,
                "limit": 1,
                "remaining": 0,
            }

            quota_part = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "B4-OVER-LIMIT",
                    "oem_part_number": "OEM-B4-OVER-LIMIT",
                    "name": "Quota Test Part",
                    "unit_price": "1.00",
                },
            )
            assert quota_part.status_code == 403
            assert quota_part.json()["detail"]["code"] == "quota_exceeded"
            quota_warehouse = await client.post(
                "/api/v1/warehouses",
                headers=staff_headers,
                json={"code": "WH-OVER", "name": "Over quota warehouse"},
            )
            assert quota_warehouse.status_code == 403
            assert quota_warehouse.json()["detail"]["resource"] == "warehouses"

            forbidden_plan_change = await client.patch(
                f"/api/v1/tenants/{temp_slug}/branding",
                headers=staff_headers,
                json={
                    "brand_name_ar": "اختبار",
                    "brand_name_en": "Test",
                    "plan_tier": "pro",
                },
            )
            assert forbidden_plan_change.status_code == 403

            bad_proof = await client.post(
                "/api/v1/saas/payments",
                headers=staff_headers,
                json={
                    "tenant_slug": temp_slug,
                    "plan_tier": "pro",
                    "billing_cycle": "annual",
                    "reference_no": "B4-BAD-PROOF",
                    "proof_url": "javascript:alert(1)",
                },
            )
            assert bad_proof.status_code == 422
            malformed_proof = await client.post(
                "/api/v1/saas/payments",
                headers=staff_headers,
                json={
                    "tenant_slug": temp_slug,
                    "plan_tier": "pro",
                    "billing_cycle": "annual",
                    "reference_no": "B4-MALFORMED-PROOF",
                    "proof_url": "https://",
                },
            )
            assert malformed_proof.status_code == 422

            payment_payload = {
                "tenant_slug": temp_slug,
                "plan_tier": "pro",
                "billing_cycle": "annual",
                "amount": "420000.00",
                "currency": "YER",
                "payment_method": "bank_transfer",
                "reference_no": f"B4-{uuid.uuid4().hex[:8].upper()}",
                "payer_name": "Billing Test",
                "proof_url": f"/api/v1/media/{temp_slug}/0123456789ab.png",
                "notes": "Payment submitted",
            }
            unauth_payment = await client.post("/api/v1/saas/payments", json=payment_payload)
            assert unauth_payment.status_code == 401

            submitted = await client.post(
                "/api/v1/saas/payments",
                headers=staff_headers,
                json=payment_payload,
            )
            assert submitted.status_code == 201
            pending = submitted.json()
            assert pending["status"] == "pending"
            assert pending["reviewed_at"] is None

            unauth_list = await client.get("/api/v1/saas/payments")
            assert unauth_list.status_code == 401
            staff_without_scope = await client.get(
                "/api/v1/saas/payments",
                headers={"X-API-Key": TEST_STAFF_TOKEN},
            )
            assert staff_without_scope.status_code == 400
            staff_list = await client.get(
                "/api/v1/saas/payments",
                headers=staff_headers,
                params={"tenant_slug": temp_slug},
            )
            assert staff_list.status_code == 200
            assert any(row["id"] == pending["id"] for row in staff_list.json())
            cross_tenant_list = await client.get(
                "/api/v1/saas/payments",
                headers=staff_headers,
                params={"tenant_slug": "sanaa-auto-parts"},
            )
            assert cross_tenant_list.status_code == 403
            cross_tenant_submission = await client.post(
                "/api/v1/saas/payments",
                headers=staff_headers,
                json={**payment_payload, "tenant_slug": "sanaa-auto-parts"},
            )
            assert cross_tenant_submission.status_code == 403

            staff_review = await client.post(
                f"/api/v1/saas/payments/{pending['id']}/review",
                headers=staff_headers,
                json={"status": "approved"},
            )
            assert staff_review.status_code == 403
            approved = await client.post(
                f"/api/v1/saas/payments/{pending['id']}/review",
                headers=admin_headers,
                json={"status": "approved", "notes": "Verified by admin"},
            )
            assert approved.status_code == 200
            assert approved.json()["status"] == "approved"
            assert approved.json()["reviewed_at"] is not None
            assert approved.json()["notes"] == "Verified by admin"
            tenant_after_approval = next(
                row
                for row in (await client.get("/api/v1/tenants", headers=admin_headers)).json()
                if row["tenant_slug"] == temp_slug
            )
            assert tenant_after_approval["plan_tier"] == "pro"
            assert tenant_after_approval["billing_cycle"] == "annual"
            assert tenant_after_approval["subscription_expires_at"] is not None

            rejected_submission = await client.post(
                "/api/v1/saas/payments",
                headers=staff_headers,
                json={**payment_payload, "reference_no": f"B4-{uuid.uuid4().hex[:8].upper()}"},
            )
            assert rejected_submission.status_code == 201
            rejected = await client.post(
                f"/api/v1/saas/payments/{rejected_submission.json()['id']}/review",
                headers=admin_headers,
                json={"status": "rejected", "notes": "Proof not legible"},
            )
            assert rejected.status_code == 200
            assert rejected.json()["status"] == "rejected"
            assert rejected.json()["reviewed_at"] is not None
            assert rejected.json()["notes"] == "Proof not legible"
            tenant_after_rejection = next(
                row
                for row in (await client.get("/api/v1/tenants", headers=admin_headers)).json()
                if row["tenant_slug"] == temp_slug
            )
            assert (
                tenant_after_rejection["subscription_expires_at"]
                == tenant_after_approval["subscription_expires_at"]
            )
    finally:
        async with SessionLocal() as db:
            await db.execute(
                text("DELETE FROM saas_payments WHERE tenant_slug = :slug"),
                {"slug": temp_slug},
            )
            await db.execute(
                text("DELETE FROM tenants WHERE slug = :slug"),
                {"slug": temp_slug},
            )
            await db.commit()


@pytest.mark.asyncio
async def test_b2_rich_parts_unpublished_gate_and_deduplicated_fitment_marketplace() -> None:
    temp_slug = f"b2-fit-{uuid.uuid4().hex[:6]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": temp_slug, "X-API-Key": TEST_STAFF_TOKEN}
    buyer_headers = {"X-Tenant-Slug": temp_slug}
    tenant_media_dir = settings.media_root / temp_slug

    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
            t_res = await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={
                    "slug": temp_slug,
                    "name": "B2 Fitment & Genset Co",
                    "default_currency": "USD",
                    "marketplace_opt_in": True,
                },
            )
            assert t_res.status_code == 201

            wh_list = await client.get("/api/v1/warehouses", headers=buyer_headers)
            wh_id = wh_list.json()[0]["id"]

            pub_part = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "B2-GEN-FILTER",
                    "oem_part_number": "OEM-B2-7700",
                    "brand": "Perkins Genuine",
                    "name": "Heavy Duty Genset Oil Filter",
                    "vertical": "industrial_generator_machinery",
                    "condition_grade": "oem",
                    "unit_label": "piece",
                    "currency": "USD",
                    "unit_price": "34.50",
                    "warranty_notes": "500-hour prime generator interval",
                    "is_published": True,
                },
            )
            assert pub_part.status_code == 201
            part_id = pub_part.json()["id"]

            unpub_part = await client.post(
                "/api/v1/parts",
                headers=staff_headers,
                json={
                    "sku": "B2-DRAFT-INJ",
                    "oem_part_number": "OEM-B2-9900",
                    "brand": "Delphi",
                    "name": "Draft Fuel Injector",
                    "vertical": "industrial_generator_machinery",
                    "condition_grade": "oem",
                    "unit_label": "set",
                    "currency": "USD",
                    "unit_price": "210.00",
                    "is_published": False,
                },
            )
            assert unpub_part.status_code == 201

            # Upload image, stock, multiple cross-refs, and multiple overlapping fitments
            img_res = await client.post(
                f"/api/v1/parts/{part_id}/image",
                headers=staff_headers,
                files={"file": ("filter.png", TINY_PNG, "image/png")},
            )
            assert img_res.status_code == 200

            await client.post(
                "/api/v1/stock/adjust",
                headers=staff_headers,
                json={"warehouse_id": wh_id, "part_id": part_id, "delta_qty": "15.000"},
            )
            for xref in ("XREF-B2-A", "XREF-B2-B"):
                await client.post(
                    f"/api/v1/parts/{part_id}/cross-references",
                    headers=staff_headers,
                    json={"reference_number": xref, "source_brand": "Fleetguard"},
                )
            for model_name in ("1104D-44", "1106D-E66", "404D-22"):
                await client.post(
                    f"/api/v1/parts/{part_id}/fitments",
                    headers=staff_headers,
                    json={
                        "make": "Perkins",
                        "model": model_name,
                        "year_from": 2016,
                        "year_to": 2026,
                        "equipment_spec": "150 kVA Prime Genset",
                    },
                )

            # Public GET /parts returns enriched fields and hides unpublished
            public_list = await client.get("/api/v1/parts", headers=buyer_headers)
            assert public_list.status_code == 200
            pub_items = public_list.json()
            assert len(pub_items) == 1
            item = pub_items[0]
            assert item["brand"] == "Perkins Genuine"
            assert item["unit_label"] == "piece"
            assert item["warranty_notes"] == "500-hour prime generator interval"
            assert item["is_published"] is True
            assert Decimal(item["on_hand_qty"]) == Decimal("15.000")
            assert Decimal(item["qty_reserved"]) == Decimal("0.000")
            assert Decimal(item["available_qty"]) == Decimal("15.000")
            assert "1104D-44" in (item["fitments_summary"] or "")
            assert item["cross_refs"] == ["XREF-B2-A", "XREF-B2-B"]

            # include_unpublished=true requires staff auth
            unauth_unpub = await client.get(
                "/api/v1/parts",
                headers=buyer_headers,
                params={"include_unpublished": "true"},
            )
            assert unauth_unpub.status_code == 401

            staff_unpub = await client.get(
                "/api/v1/parts",
                headers=staff_headers,
                params={"include_unpublished": "true"},
            )
            assert staff_unpub.status_code == 200
            assert {p["sku"] for p in staff_unpub.json()} == {"B2-GEN-FILTER", "B2-DRAFT-INJ"}

            # Fitment search deduplicates 3 fitments x 2 cross-refs into 1 part row
            fit_tenant = await client.get(
                "/api/v1/fitment/search",
                headers=buyer_headers,
                params={"make": "Perkins", "equipment": "150 kVA"},
            )
            assert fit_tenant.status_code == 200
            fit_rows = fit_tenant.json()
            assert len(fit_rows) == 1
            assert fit_rows[0]["part_id"] == part_id
            assert fit_rows[0]["tenant_slug"] == temp_slug
            assert fit_rows[0]["image_url"] is not None
            assert Decimal(fit_rows[0]["on_hand_qty"]) == Decimal("15.000")

            # Fitment search honors marketplace=true across tenants
            fit_isolated = await client.get(
                "/api/v1/fitment/search",
                headers={"X-Tenant-Slug": "sanaa-auto-parts"},
                params={"equipment": "150 kVA", "marketplace": "false"},
            )
            assert fit_isolated.status_code == 200
            assert all(r["tenant_slug"] != temp_slug for r in fit_isolated.json())

            fit_mkt = await client.get(
                "/api/v1/fitment/search",
                headers={"X-Tenant-Slug": "sanaa-auto-parts"},
                params={"equipment": "150 kVA", "marketplace": "true"},
            )
            assert fit_mkt.status_code == 200
            mkt_rows = fit_mkt.json()
            assert any(r["part_id"] == part_id and r["tenant_slug"] == temp_slug for r in mkt_rows)
            mkt_ids = [r["part_id"] for r in mkt_rows]
            assert len(mkt_ids) == len(set(mkt_ids))
    finally:
        if tenant_media_dir.exists():
            for child in tenant_media_dir.glob("*"):
                child.unlink(missing_ok=True)
            tenant_media_dir.rmdir()
        async with SessionLocal() as db:
            await db.execute(
                text("DELETE FROM tenants WHERE slug = :slug"),
                {"slug": temp_slug},
            )
            await db.commit()


@pytest.mark.asyncio
async def test_b2_multi_item_order_detail_public_verify_and_strict_state_machine() -> None:
    temp_slug = f"b2-ord-{uuid.uuid4().hex[:6]}"
    admin_headers = {"X-API-Key": TEST_ADMIN_TOKEN}
    staff_headers = {"X-Tenant-Slug": temp_slug, "X-API-Key": TEST_STAFF_TOKEN}
    buyer_headers = {"X-Tenant-Slug": temp_slug}

    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
            await client.post(
                "/api/v1/tenants",
                headers=admin_headers,
                json={
                    "slug": temp_slug,
                    "name": "B2 Orders ERP",
                    "default_currency": "YER",
                    "plan_tier": "pro",
                },
            )
            wh_b_res = await client.post(
                "/api/v1/warehouses",
                headers=staff_headers,
                json={"code": "WH-BULK", "name": "Bulk Depot", "city": "Sanaa"},
            )
            assert wh_b_res.status_code == 201
            wh_bulk_id = wh_b_res.json()["id"]

            wh_list = await client.get("/api/v1/warehouses", headers=buyer_headers)
            wh_main_id = next(w["id"] for w in wh_list.json() if w["code"] == "WH-MAIN")

            p1 = (
                await client.post(
                    "/api/v1/parts",
                    headers=staff_headers,
                    json={
                        "sku": "B2-PAD-01",
                        "oem_part_number": "04465-B201",
                        "name": "Front Brake Pads",
                        "currency": "YER",
                        "unit_price": "20000.00",
                    },
                )
            ).json()
            p2 = (
                await client.post(
                    "/api/v1/parts",
                    headers=staff_headers,
                    json={
                        "sku": "B2-DISC-02",
                        "oem_part_number": "43512-B202",
                        "name": "Front Brake Rotor",
                        "currency": "YER",
                        "unit_price": "35000.00",
                    },
                )
            ).json()

            # Stock WH-MAIN lightly (2 each) and WH-BULK heavily (10 each)
            for wid, qty in ((wh_main_id, "2.000"), (wh_bulk_id, "10.000")):
                for pid in (p1["id"], p2["id"]):
                    await client.post(
                        "/api/v1/stock/adjust",
                        headers=staff_headers,
                        json={"warehouse_id": wid, "part_id": pid, "delta_qty": qty},
                    )

            # Multi-item cart checkout (including duplicate p1 lines consolidated to 3)
            ord_res = await client.post(
                "/api/v1/orders",
                headers=buyer_headers,
                json={
                    "currency": "YER",
                    "customer_name": "ورشة النخبة الهندسية",
                    "customer_phone": "+967777111222",
                    "customer_city": "صنعاء",
                    "notes": "تسليم مستعجل صباحاً",
                    "items": [
                        {"part_id": p1["id"], "quantity": "2"},
                        {"part_id": p1["id"], "quantity": "1"},
                        {"part_id": p2["id"], "quantity": "2"},
                    ],
                },
            )
            assert ord_res.status_code == 201
            ord_data = ord_res.json()
            oid = ord_data["id"]
            order_number = ord_data["order_number"]
            assert ord_data["item_count"] == 2
            assert ord_data["total_amount"] == "130000.00"

            # Order detail endpoint returns buyer fields, consolidated items, and timestamps
            detail_res = await client.get(f"/api/v1/orders/{oid}", headers=staff_headers)
            assert detail_res.status_code == 200
            detail = detail_res.json()
            assert detail["customer_name"] == "ورشة النخبة الهندسية"
            assert detail["customer_phone"] == "+967777111222"
            assert detail["created_at"].endswith("Z")
            assert len(detail["items"]) == 2

            # Public lookup is tenant- and access-token-scoped.
            unauthenticated_verify = await client.get(
                "/api/v1/public/verify-order",
                params={"ref": order_number.lower()},
                headers={"X-Tenant-Slug": temp_slug},
            )
            assert unauthenticated_verify.status_code == 401
            pub_ver = await client.get(
                "/api/v1/public/verify-order",
                params={"ref": order_number.lower()},
                headers={
                    "X-Tenant-Slug": temp_slug,
                    "X-Portal-Access-Token": ord_data["buyer_access_token"],
                },
            )
            assert pub_ver.status_code == 200
            ver_body = pub_ver.json()
            assert ver_body["verified"] is True
            assert ver_body["order_id"] == oid
            assert ver_body["item_count"] == 2
            assert Decimal(ver_body["total_quantity"]) == Decimal("5.000")

            missing_ver = await client.get(
                "/api/v1/public/verify-order",
                params={"ref": "SP-DOESNOTEXIST"},
                headers={
                    "X-Tenant-Slug": temp_slug,
                    "X-Portal-Access-Token": ord_data["buyer_access_token"],
                },
            )
            assert missing_ver.status_code == 404

            # Strict state machine: duplicate submitted & skipping confirmed -> 409
            dup_sub = await client.patch(
                f"/api/v1/orders/{oid}/status",
                headers=staff_headers,
                json={"status": "submitted"},
            )
            assert dup_sub.status_code == 409

            skip_confirm = await client.patch(
                f"/api/v1/orders/{oid}/status",
                headers=staff_headers,
                json={"status": "fulfilled"},
            )
            assert skip_confirm.status_code == 409

            # Confirm deterministically selects WH-BULK (only warehouse with >=3 of p1)
            confirm_ok = await client.patch(
                f"/api/v1/orders/{oid}/status",
                headers=staff_headers,
                json={"status": "confirmed"},
            )
            assert confirm_ok.status_code == 200
            assert confirm_ok.json()["reserved_warehouse_id"] == wh_bulk_id

            # Duplicate confirm and backwards submitted -> 409
            dup_confirm = await client.patch(
                f"/api/v1/orders/{oid}/status",
                headers=staff_headers,
                json={"status": "confirmed"},
            )
            assert dup_confirm.status_code == 409

            back_to_sub = await client.patch(
                f"/api/v1/orders/{oid}/status",
                headers=staff_headers,
                json={"status": "submitted"},
            )
            assert back_to_sub.status_code == 409

            # Fulfill succeeds once, then rejects duplicate fulfill & post-fulfill cancel
            fulfill_ok = await client.patch(
                f"/api/v1/orders/{oid}/status",
                headers=staff_headers,
                json={"status": "fulfilled"},
            )
            assert fulfill_ok.status_code == 200

            dup_fulfill = await client.patch(
                f"/api/v1/orders/{oid}/status",
                headers=staff_headers,
                json={"status": "fulfilled"},
            )
            assert dup_fulfill.status_code == 409

            cancel_after_fulfill = await client.patch(
                f"/api/v1/orders/{oid}/status",
                headers=staff_headers,
                json={"status": "cancelled"},
            )
            assert cancel_after_fulfill.status_code == 409

            # Second order tests confirmed -> cancelled stock release & terminal guard
            ord2 = (
                await client.post(
                    "/api/v1/orders",
                    headers=buyer_headers,
                    json={"items": [{"part_id": p1["id"], "quantity": "2"}]},
                )
            ).json()
            assert (
                await client.patch(
                    f"/api/v1/orders/{ord2['id']}/status",
                    headers=staff_headers,
                    json={"status": "confirmed"},
                )
            ).status_code == 200
            cancel_confirmed = await client.patch(
                f"/api/v1/orders/{ord2['id']}/status",
                headers=staff_headers,
                json={"status": "cancelled"},
            )
            assert cancel_confirmed.status_code == 200

            reconfirm_cancelled = await client.patch(
                f"/api/v1/orders/{ord2['id']}/status",
                headers=staff_headers,
                json={"status": "confirmed"},
            )
            assert reconfirm_cancelled.status_code == 409
    finally:
        async with SessionLocal() as db:
            await db.execute(
                text(
                    "DELETE FROM orders WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = :slug)"
                ),
                {"slug": temp_slug},
            )
            await db.execute(
                text("DELETE FROM tenants WHERE slug = :slug"),
                {"slug": temp_slug},
            )
            await db.commit()


@pytest.mark.asyncio
async def test_b2_portal_ui_controls_present() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
        res = await client.get("/")
        assert res.status_code == 200
        html = res.text
        assert '<div id="root"></div>' in html
        scripts = re.findall(r'<script[^>]+src="([^"]+\.js)"', html)
        styles = re.findall(r'<link[^>]+href="([^"]+\.css)"', html)
        assert scripts and styles
        script_response = await client.get(scripts[0])
        style_response = await client.get(styles[0])
        assert script_response.status_code == 200
        assert style_response.status_code == 200
