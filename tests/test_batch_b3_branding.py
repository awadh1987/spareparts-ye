from __future__ import annotations

import uuid
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.branding import (
    build_tenant_accent_vars,
    detect_asset_mime,
    format_currency,
    parse_hex_color,
)
from app.main import SessionLocal, app, settings
from tests.conftest import TEST_ADMIN_TOKEN, TEST_STAFF_TOKEN

TINY_PNG = (
    b"\x89PNG\r\n\x1a\n"
    b"\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
    b"\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0"
    b"\x00\x00\x00\x00IEND\xaeB`\x82"
)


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
async def test_b3_storefront_and_robots_routes_render_tenant_branding() -> None:
    slug = f"b3-store-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(
            transport=transport, base_url="https://spareparts-ye.online"
        ) as client:
            created = await client.post(
                "/api/v1/tenants",
                headers={"X-API-Key": TEST_ADMIN_TOKEN},
                json={
                    "slug": slug,
                    "name": "B3 Store Test",
                    "brand_name_ar": "متجر اختبار B3",
                    "brand_name_en": "B3 Test Store",
                    "brand_color": "#abc",
                    "default_currency": "SAR",
                    "logo_url": f"/api/v1/media/{slug}/missing.png",
                },
            )
            assert created.status_code == 201
            assert created.json()["logo_url"] == "/static/logo.webp"

            storefront = await client.get(f"/store/{slug}")
            assert storefront.status_code == 200
            assert 'data-surface="storefront"' in storefront.text
            assert (
                f'data-canonical-url="https://spareparts-ye.online/store/{slug}"' in storefront.text
            )
            assert '<body data-surface="storefront"' in storefront.text
            assert f'data-initial-tenant="{slug}"' in storefront.text
            assert 'data-tenant-accent="#aabbcc"' in storefront.text
            assert (
                f'<link rel="canonical" href="https://spareparts-ye.online/store/{slug}" />'
                in storefront.text
            )
            assert '<meta name="description" content="' in storefront.text
            assert (
                'id="faviconLink" rel="icon" type="image/webp" href="/static/logo.webp"'
                in storefront.text
            )
            assert "<title>متجر اختبار B3 (B3 Test Store)" in storefront.text

            missing = await client.get("/store/tenant-that-does-not-exist")
            assert missing.status_code == 404
            assert missing.headers["content-type"].startswith("text/html")
            assert 'href="/marketplace"' in missing.text

            robots = await client.get(
                "/robots.txt",
                headers={"x-forwarded-host": "store.example", "x-forwarded-proto": "https"},
            )
            assert robots.status_code == 200
            assert robots.headers["content-type"].startswith("text/plain")
            assert "Allow: /store/" in robots.text
            assert "Disallow: /admin" in robots.text
            assert "Disallow: /app" in robots.text
            assert "Disallow: /api/v1/orders" in robots.text
            assert "Sitemap: https://spareparts-ye.online/sitemap.xml" in robots.text
    finally:
        await _remove_tenant(slug)


@pytest.mark.asyncio
async def test_b5_surface_routes_and_host_resolution() -> None:
    slug = f"b5-host-{uuid.uuid4().hex[:8]}"
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(
            transport=transport, base_url="https://spareparts-ye.online"
        ) as client:
            created = await client.post(
                "/api/v1/tenants",
                headers={"X-API-Key": TEST_ADMIN_TOKEN},
                json={"slug": slug, "name": "B5 Host Test"},
            )
            assert created.status_code == 201
            public_tenants = await client.get("/api/v1/public/tenants")
            assert public_tenants.status_code == 200
            public_tenant = next(row for row in public_tenants.json() if row["tenant_slug"] == slug)
            assert "usage" not in public_tenant
            assert "billing_status" not in public_tenant
            private_tenants = await client.get("/api/v1/tenants")
            assert private_tenants.status_code == 401

            landing = await client.get("/")
            assert landing.status_code == 200
            assert 'data-surface="landing"' in landing.text
            assert '<div id="root"></div>' in landing.text
            assert "/assets/" in landing.text

            storefront = await client.get(f"/store/{slug}")
            assert storefront.status_code == 200
            assert 'data-surface="storefront"' in storefront.text

            workspace = await client.get("/app")
            assert workspace.status_code == 200
            assert 'data-surface="workspace"' in workspace.text
            assert '<div id="root"></div>' in workspace.text

            tenant_workspace = await client.get(f"/app/{slug}")
            assert tenant_workspace.status_code == 200
            assert 'data-surface="workspace"' in tenant_workspace.text
            assert f'data-initial-tenant="{slug}"' in tenant_workspace.text

            admin = await client.get("/admin")
            assert admin.status_code == 200
            assert 'data-surface="admin"' in admin.text
            admin_auth = await client.get(
                "/api/v1/auth/verify?require_admin=true",
                headers={"X-Admin-Token": TEST_ADMIN_TOKEN},
            )
            assert admin_auth.status_code == 200
            assert admin_auth.json()["is_admin"] is True

            admin_subdomain = await client.get(
                "/", headers={"host": "adminportal.spareparts-ye.online"}
            )
            assert admin_subdomain.status_code == 200
            assert 'data-surface="admin"' in admin_subdomain.text

            tenant_subdomain = await client.get(
                "/", headers={"host": f"{slug}.spareparts-ye.online"}
            )
            assert tenant_subdomain.status_code == 200
            assert 'data-surface="storefront"' in tenant_subdomain.text
            assert f'data-initial-tenant="{slug}"' in tenant_subdomain.text

            tenant_workspace_subdomain = await client.get(
                "/app", headers={"host": f"{slug}.spareparts-ye.online"}
            )
            assert tenant_workspace_subdomain.status_code == 200
            assert 'data-surface="workspace"' in tenant_workspace_subdomain.text
            assert f'data-initial-tenant="{slug}"' in tenant_workspace_subdomain.text
            unknown_workspace_subdomain = await client.get(
                "/app", headers={"host": "unknown-b5-store.spareparts-ye.online"}
            )
            assert unknown_workspace_subdomain.status_code == 404

            redirect = await client.get("/?tenant=" + slug, follow_redirects=False)
            assert redirect.status_code == 302
            assert redirect.headers["location"] == f"/store/{slug}"

            sitemap = await client.get("/sitemap.xml")
            assert sitemap.status_code == 200
            assert "https://spareparts-ye.online/" in sitemap.text
            assert f"https://spareparts-ye.online/store/{slug}" in sitemap.text
    finally:
        await _remove_tenant(slug)


@pytest.mark.asyncio
async def test_b3_tenant_logo_upload_and_missing_logo_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    slug = f"b3-logo-{uuid.uuid4().hex[:8]}"
    monkeypatch.setattr(settings, "media_root", tmp_path)
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
            created = await client.post(
                "/api/v1/tenants",
                headers={"X-API-Key": TEST_ADMIN_TOKEN},
                json={"slug": slug, "name": "B3 Logo Test"},
            )
            assert created.status_code == 201

            uploaded = await client.post(
                f"/api/v1/tenants/{slug}/logo",
                headers={"X-API-Key": TEST_STAFF_TOKEN},
                files={"file": ("store-logo.png", TINY_PNG, "image/png")},
            )
            assert uploaded.status_code == 200
            logo = uploaded.json()
            assert logo["tenant_slug"] == slug
            assert logo["content_type"] == "image/png"
            assert logo["logo_url"] == logo["favicon_url"]
            assert logo["size_bytes"] == len(TINY_PNG)
            assert (tmp_path / slug / logo["logo_url"].rsplit("/", 1)[-1]).is_file()

            invalid = await client.post(
                f"/api/v1/tenants/{slug}/logo",
                headers={"X-API-Key": TEST_STAFF_TOKEN},
                files={"file": ("not-image.png", b"not an image", "image/png")},
            )
            assert invalid.status_code == 415

            not_found = await client.post(
                "/api/v1/tenants/missing-b3-tenant/logo",
                headers={"X-API-Key": TEST_STAFF_TOKEN},
                files={"file": ("store-logo.png", TINY_PNG, "image/png")},
            )
            assert not_found.status_code == 404

            async with SessionLocal() as db:
                await db.execute(
                    text(
                        "UPDATE tenant_branding SET logo_url = :url, favicon_url = :url "
                        "WHERE tenant_id = (SELECT id FROM tenants WHERE slug = :slug)"
                    ),
                    {"url": f"/api/v1/media/{slug}/missing.png", "slug": slug},
                )
                await db.commit()

            fallback = await client.get(f"/store/{slug}")
            assert fallback.status_code == 200
            assert 'data-tenant-logo="/static/logo.webp"' in fallback.text
            assert (
                'id="faviconLink" rel="icon" type="image/webp" href="/static/logo.webp"'
                in fallback.text
            )
    finally:
        await _remove_tenant(slug)


def test_b3_branding_color_mime_and_currency_helpers() -> None:
    assert parse_hex_color("#09F") == (0, 153, 255, "#0099ff")
    assert parse_hex_color("#123456; color:red") is None
    assert build_tenant_accent_vars("#10b981")["--tenant-accent"] == "#10b981"
    assert build_tenant_accent_vars("red") == {}
    assert detect_asset_mime("/logo.webp?version=1") == "image/webp"
    assert detect_asset_mime("/logo.png#icon") == "image/png"
    assert format_currency("1234.5", "USD", "en") == "$1,234.50"
    assert format_currency(1250, "SAR", "en") == "1,250.00 SAR"
    assert format_currency(1200, "YER", "ar").endswith("ر.ي")
