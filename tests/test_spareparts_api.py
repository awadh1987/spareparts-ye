from __future__ import annotations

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
        assert staff_ok.json() == {
            "authenticated": True,
            "role": "staff",
            "is_admin": False,
            "auth_configured": True,
        }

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
        assert admin_ok.json() == {
            "authenticated": True,
            "role": "admin",
            "is_admin": True,
            "auth_configured": True,
        }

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
                    "proof_url": "/api/v1/media/proof.png",
                    "notes": "Annual enterprise upgrade",
                },
            )
            assert pay_res.status_code == 201
            pay_data = pay_res.json()
            assert pay_data["billing_cycle"] == "yearly"
            assert pay_data["payer_name"] == "مؤسسة الاختبار"
            assert pay_data["reviewed_at"] is not None

            # Verify tenant subscription_expires_at updated and GET routes work without DDL commits
            tenants_list = await client.get("/api/v1/tenants")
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
                headers=buyer_headers,
                data={"sender_role": "seller", "body": "Dispatched alternator photo"},
                files={"file": ("dispatch.png", TINY_PNG, "image/png")},
            )
            assert att_res.status_code == 201

        # Verify Alembic revision and stock_movements audit rows directly in DB
        async with SessionLocal() as db:
            ver = (await db.execute(text("SELECT version_num FROM alembic_version"))).scalar_one()
            assert ver == "20261209_0002"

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
