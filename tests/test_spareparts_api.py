from __future__ import annotations

import uuid
from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.main import SessionLocal, app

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
async def test_stock_adjust_orders_threads_and_image_media() -> None:
    async with SessionLocal() as db:
        row = (
            (
                await db.execute(
                    text(
                        """
                    SELECT p.id::text AS part_id, w.id::text AS warehouse_id
                    FROM spare_parts p
                    JOIN tenants t ON t.id = p.tenant_id
                    JOIN warehouses w ON w.tenant_id = t.id
                    WHERE t.slug = 'sanaa-auto-parts'
                    LIMIT 1
                    """
                    )
                )
            )
            .mappings()
            .first()
        )
    assert row is not None
    part_id = row["part_id"]
    warehouse_id = row["warehouse_id"]

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
        headers = {"X-Tenant-Slug": "sanaa-auto-parts"}

        cr_res = await client.post(
            f"/api/v1/parts/{part_id}/cross-references",
            headers=headers,
            json={
                "reference_number": f"ALT-{uuid.uuid4().hex[:6].upper()}",
                "source_brand": "Bosch",
            },
        )
        assert cr_res.status_code == 201

        fit_res = await client.post(
            f"/api/v1/parts/{part_id}/fitments",
            headers=headers,
            json={"make": "Toyota", "model": "Land Cruiser", "year_from": 2018, "year_to": 2024},
        )
        assert fit_res.status_code == 201

        inc_res = await client.post(
            "/api/v1/stock/adjust",
            headers=headers,
            json={
                "warehouse_id": warehouse_id,
                "part_id": part_id,
                "delta_qty": "2.000",
                "reason": "test_in",
            },
        )
        assert inc_res.status_code == 200
        after_inc = Decimal(inc_res.json()["qty_on_hand"])

        dec_res = await client.post(
            "/api/v1/stock/adjust",
            headers=headers,
            json={
                "warehouse_id": warehouse_id,
                "part_id": part_id,
                "delta_qty": "-2.000",
                "reason": "test_out",
            },
        )
        assert dec_res.status_code == 200
        assert Decimal(dec_res.json()["qty_on_hand"]) == after_inc - Decimal("2.000")

        order_res = await client.post(
            "/api/v1/orders",
            headers=headers,
            json={"currency": "YER", "items": [{"part_id": part_id, "quantity": "1"}]},
        )
        assert order_res.status_code == 201
        order_id = order_res.json()["id"]

        msg_res = await client.post(
            f"/api/v1/orders/{order_id}/threads",
            headers=headers,
            json={"sender_role": "buyer", "body": "Checking brake pad batch availability."},
        )
        assert msg_res.status_code == 201

        thread_list = await client.get(f"/api/v1/orders/{order_id}/threads", headers=headers)
        assert thread_list.status_code == 200
        assert len(thread_list.json()) == 1

        bad_img = await client.post(
            f"/api/v1/parts/{part_id}/image",
            headers=headers,
            files={"file": ("fake.png", b"not-an-image", "image/png")},
        )
        assert bad_img.status_code == 415

        good_img = await client.post(
            f"/api/v1/parts/{part_id}/image",
            headers=headers,
            files={"file": ("part.png", TINY_PNG, "image/png")},
        )
        assert good_img.status_code == 200
        media_url = good_img.json()["image_url"]

        dl_res = await client.get(media_url, params={"download": "1"})
        assert dl_res.status_code == 200
        assert "attachment;" in dl_res.headers.get("content-disposition", "")


@pytest.mark.asyncio
async def test_marketplace_search_warehouses_part_crud_order_status_and_attachment() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:8010") as client:
        headers = {"X-Tenant-Slug": "sanaa-auto-parts"}

        # Marketplace cross-tenant search finds Perkins fuel filter from yemen-power-gen
        mkt_res = await client.get(
            "/api/v1/parts",
            headers=headers,
            params={"q": "26560145", "marketplace": "true"},
        )
        assert mkt_res.status_code == 200
        assert any(item["tenant_slug"] == "yemen-power-gen" for item in mkt_res.json())

        # Warehouses list & create
        wh_list = await client.get("/api/v1/warehouses", headers=headers)
        assert wh_list.status_code == 200
        assert len(wh_list.json()) >= 1

        wh_code = f"WH-{uuid.uuid4().hex[:4].upper()}"
        wh_create = await client.post(
            "/api/v1/warehouses",
            headers=headers,
            json={"code": wh_code, "name": "Taiz Branch Depot", "city": "Taiz"},
        )
        assert wh_create.status_code == 201

        # Part POST + PATCH
        sku = f"TST-{uuid.uuid4().hex[:6].upper()}"
        part_create = await client.post(
            "/api/v1/parts",
            headers=headers,
            json={
                "sku": sku,
                "oem_part_number": "OEM-998877",
                "brand": "Denso",
                "name": "Alternator Pulley",
                "vertical": "auto_vehicle",
                "condition_grade": "oem",
                "currency": "YER",
                "unit_price": "18500.00",
            },
        )
        assert part_create.status_code == 201
        created_part = part_create.json()

        part_patch = await client.patch(
            f"/api/v1/parts/{created_part['id']}",
            headers=headers,
            json={"condition_grade": "refurbished", "unit_price": "14000.00"},
        )
        assert part_patch.status_code == 200
        assert part_patch.json()["condition_grade"] == "refurbished"

        # Order create + stock reservation on confirm + thread attachment
        wh_id = wh_create.json()["id"]
        stock_add = await client.post(
            "/api/v1/stock/adjust",
            headers=headers,
            json={
                "warehouse_id": wh_id,
                "part_id": created_part["id"],
                "delta_qty": "5.000",
                "reason": "initial_stock",
            },
        )
        assert stock_add.status_code == 200

        order_res = await client.post(
            "/api/v1/orders",
            headers=headers,
            json={"currency": "YER", "items": [{"part_id": created_part["id"], "quantity": "1"}]},
        )
        assert order_res.status_code == 201
        order_id = order_res.json()["id"]

        status_res = await client.patch(
            f"/api/v1/orders/{order_id}/status",
            headers=headers,
            json={"status": "confirmed"},
        )
        assert status_res.status_code == 200
        assert status_res.json()["status"] == "confirmed"

        att_res = await client.post(
            f"/api/v1/orders/{order_id}/threads/attachment",
            headers=headers,
            data={"sender_role": "seller", "body": "Photo of pulley spline"},
            files={"file": ("spline.png", TINY_PNG, "image/png")},
        )
        assert att_res.status_code == 201
        assert att_res.json()["attachment_url"].startswith("/api/v1/media/sanaa-auto-parts/")
