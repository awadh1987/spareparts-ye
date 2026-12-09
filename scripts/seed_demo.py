from __future__ import annotations

import asyncio
import sys
import uuid
from decimal import Decimal
from pathlib import Path

from sqlalchemy import text

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.main import SessionLocal  # noqa: E402


async def seed() -> None:
    async with SessionLocal() as db:
        tenants = [
            ("sanaa-auto-parts", "Sanaa Auto & Genuine Parts", "YER", True),
            ("yemen-power-gen", "Yemen Industrial & Generator Parts", "USD", True),
        ]
        tenant_ids: dict[str, uuid.UUID] = {}

        for slug, name, currency, opt_in in tenants:
            row = (
                (
                    await db.execute(
                        text("SELECT id FROM tenants WHERE slug = :slug"),
                        {"slug": slug},
                    )
                )
                .mappings()
                .first()
            )

            if row:
                tid = row["id"]
                await db.execute(
                    text(
                        """
                        UPDATE tenants
                        SET name = :name, default_currency = :currency,
                            marketplace_opt_in = :opt_in, is_active = TRUE, updated_at = now()
                        WHERE id = :id
                        """
                    ),
                    {"id": tid, "name": name, "currency": currency, "opt_in": opt_in},
                )
            else:
                tid = uuid.uuid4()
                await db.execute(
                    text(
                        """
                        INSERT INTO tenants (id, slug, name, default_currency, marketplace_opt_in, is_active)
                        VALUES (:id, :slug, :name, :currency, :opt_in, TRUE)
                        """
                    ),
                    {"id": tid, "slug": slug, "name": name, "currency": currency, "opt_in": opt_in},
                )
            tenant_ids[slug] = tid

        branding_spec = [
            (
                "sanaa-auto-parts",
                "مؤسسة صنعاء لقطع الغيار الأصلية",
                "Sanaa Auto & Genuine Parts",
                "قطع غيار تويوتا وهيونداي الأصلية والبديلة مع التوصيل السريع",
                "Genuine & aftermarket Toyota and Hyundai parts with fast delivery",
                "صنعاء",
                "trading_emerald",
                "pro",
                "kuraimi",
            ),
            (
                "yemen-power-gen",
                "مؤسسة اليمن للطاقة والمولدات",
                "Yemen Industrial & Generator Parts",
                "قطع غيار بيركنز وكاتربيلر وفلاتر المولدات الصناعية",
                "Perkins & Caterpillar genset filters and industrial spare parts",
                "صنعاء / عدن",
                "slate_dark",
                "enterprise",
                "bank_transfer",
            ),
        ]
        for (
            slug,
            ar_name,
            en_name,
            tag_ar,
            tag_en,
            city,
            accent,
            tier,
            pay_method,
        ) in branding_spec:
            await db.execute(
                text(
                    """
                    INSERT INTO tenant_branding (
                        tenant_id, brand_name_ar, brand_name_en, tagline_ar, tagline_en,
                        city, accent_theme, plan_tier, billing_cycle, billing_status, payment_method
                    )
                    VALUES (
                        :tid, :ar_name, :en_name, :tag_ar, :tag_en,
                        :city, :accent, :tier, 'monthly', 'active', :pm
                    )
                    ON CONFLICT (tenant_id) DO NOTHING
                    """
                ),
                {
                    "tid": tenant_ids[slug],
                    "ar_name": ar_name,
                    "en_name": en_name,
                    "tag_ar": tag_ar,
                    "tag_en": tag_en,
                    "city": city,
                    "accent": accent,
                    "tier": tier,
                    "pm": pay_method,
                },
            )

        warehouses_spec = [
            ("sanaa-auto-parts", "WH-SAN-01", "مستودع حدة الرئيسي — صنعاء", "صنعاء"),
            ("sanaa-auto-parts", "WH-ADE-02", "مركز ميناء عدن للمستودعات", "عدن"),
            ("yemen-power-gen", "WH-GEN-01", "ساحة المولدات والمعدات الصناعية", "صنعاء"),
        ]
        wh_ids: dict[tuple[str, str], uuid.UUID] = {}

        for slug, code, wh_name, city in warehouses_spec:
            tid = tenant_ids[slug]
            row = (
                (
                    await db.execute(
                        text("SELECT id FROM warehouses WHERE tenant_id = :tid AND code = :code"),
                        {"tid": tid, "code": code},
                    )
                )
                .mappings()
                .first()
            )
            if row:
                wid = row["id"]
            else:
                wid = uuid.uuid4()
                await db.execute(
                    text(
                        """
                        INSERT INTO warehouses (id, tenant_id, code, name, city, is_active)
                        VALUES (:id, :tid, :code, :name, :city, TRUE)
                        """
                    ),
                    {"id": wid, "tid": tid, "code": code, "name": wh_name, "city": city},
                )
            wh_ids[(slug, code)] = wid

        parts_spec = [
            {
                "slug": "sanaa-auto-parts",
                "sku": "TOY-04465-0K350",
                "oem": "04465-0K350",
                "brand": "Toyota Genuine",
                "name": "طقم فحمات فرامل أمامية — هايلكس / فورتشنر",
                "vertical": "auto_vehicle",
                "grade": "oem",
                "unit": "set",
                "currency": "YER",
                "price": Decimal("42000.00"),
                "warranty": "Genuine factory spec; inspect rotors on installation",
                "wh": ("sanaa-auto-parts", "WH-SAN-01"),
                "qty": Decimal("45.000"),
                "cross_refs": [("044650K350", "Toyota"), ("GDB3428", "TRW")],
                "fitments": [
                    ("Toyota", "Hilux", 2016, 2024, "2.4L / 2.8L GD Engine"),
                    ("Toyota", "Fortuner", 2016, 2024, "Front Axle"),
                ],
            },
            {
                "slug": "sanaa-auto-parts",
                "sku": "HYU-26300-35505",
                "oem": "26300-35505",
                "brand": "Mann-Filter",
                "name": "فلتر زيت محرك خارجي — Spin-On",
                "vertical": "auto_vehicle",
                "grade": "aftermarket",
                "unit": "piece",
                "currency": "YER",
                "price": Decimal("6500.00"),
                "warranty": "10,000 km or next oil service interval",
                "wh": ("sanaa-auto-parts", "WH-ADE-02"),
                "qty": Decimal("180.000"),
                "cross_refs": [("W811/80", "MANN"), ("2630035505", "Hyundai/Kia")],
                "fitments": [
                    ("Hyundai", "Tucson", 2015, 2023, "2.0L Gasoline"),
                    ("Kia", "Sportage", 2016, 2023, "2.0L Gasoline"),
                ],
            },
            {
                "slug": "yemen-power-gen",
                "sku": "PER-26560145",
                "oem": "26560145",
                "brand": "Perkins",
                "name": "مجموعة فلتر فاصل ماء ووقود ديزل — بيركنز",
                "vertical": "industrial_generator_machinery",
                "grade": "oem",
                "unit": "piece",
                "currency": "USD",
                "price": Decimal("28.50"),
                "warranty": "OEM replacement for standby/prime diesel gensets",
                "wh": ("yemen-power-gen", "WH-GEN-01"),
                "qty": Decimal("64.000"),
                "cross_refs": [("2656F853", "Perkins"), ("32/925915", "JCB")],
                "fitments": [
                    ("Perkins", "1104D-44", 2012, 2026, "60 kVA - 100 kVA Diesel Generator"),
                    ("Perkins", "1106D-E66", 2014, 2026, "150 kVA - 200 kVA Diesel Generator"),
                ],
            },
            {
                "slug": "yemen-power-gen",
                "sku": "CAT-352-2714",
                "oem": "352-2714",
                "brand": "Caterpillar",
                "name": "24V Alternator / Charging Assembly (Heavy Duty)",
                "vertical": "industrial_generator_machinery",
                "grade": "refurbished",
                "unit": "piece",
                "currency": "USD",
                "price": Decimal("165.00"),
                "warranty": "3-month bench-tested replacement warranty",
                "wh": ("yemen-power-gen", "WH-GEN-01"),
                "qty": Decimal("12.000"),
                "cross_refs": [("3522714", "CAT"), ("190-2960", "Caterpillar")],
                "fitments": [
                    (
                        "Caterpillar",
                        "C7.1 / C9",
                        2010,
                        2026,
                        "مولد صناعي 250 ك.ف.أ وحفارة",
                    ),
                ],
            },
        ]

        first_part_by_tenant: dict[str, tuple[uuid.UUID, Decimal]] = {}

        for p in parts_spec:
            tid = tenant_ids[p["slug"]]
            existing = (
                (
                    await db.execute(
                        text("SELECT id FROM spare_parts WHERE tenant_id = :tid AND sku = :sku"),
                        {"tid": tid, "sku": p["sku"]},
                    )
                )
                .mappings()
                .first()
            )

            if existing:
                part_id = existing["id"]
                await db.execute(
                    text(
                        """
                        UPDATE spare_parts
                        SET oem_part_number = :oem, brand = :brand, name = :name,
                            vertical = CAST(:vertical AS part_vertical),
                            condition_grade = CAST(:grade AS condition_grade),
                            unit_label = :unit, currency = :currency, unit_price = :price,
                            warranty_notes = :warranty, is_published = TRUE, updated_at = now()
                        WHERE id = :id
                        """
                    ),
                    {
                        "id": part_id,
                        "oem": p["oem"],
                        "brand": p["brand"],
                        "name": p["name"],
                        "vertical": p["vertical"],
                        "grade": p["grade"],
                        "unit": p["unit"],
                        "currency": p["currency"],
                        "price": p["price"],
                        "warranty": p["warranty"],
                    },
                )
            else:
                part_id = uuid.uuid4()
                await db.execute(
                    text(
                        """
                        INSERT INTO spare_parts
                            (id, tenant_id, sku, oem_part_number, brand, name, vertical,
                             condition_grade, unit_label, currency, unit_price, warranty_notes, is_published)
                        VALUES
                            (:id, :tid, :sku, :oem, :brand, :name,
                             CAST(:vertical AS part_vertical),
                             CAST(:grade AS condition_grade),
                             :unit, :currency, :price, :warranty, TRUE)
                        """
                    ),
                    {
                        "id": part_id,
                        "tid": tid,
                        "sku": p["sku"],
                        "oem": p["oem"],
                        "brand": p["brand"],
                        "name": p["name"],
                        "vertical": p["vertical"],
                        "grade": p["grade"],
                        "unit": p["unit"],
                        "currency": p["currency"],
                        "price": p["price"],
                        "warranty": p["warranty"],
                    },
                )

            if p["slug"] not in first_part_by_tenant:
                first_part_by_tenant[p["slug"]] = (part_id, p["price"])

            wid = wh_ids[p["wh"]]
            stock_row = (
                (
                    await db.execute(
                        text(
                            "SELECT id FROM warehouse_stock WHERE warehouse_id = :wid AND part_id = :pid"
                        ),
                        {"wid": wid, "pid": part_id},
                    )
                )
                .mappings()
                .first()
            )
            if stock_row:
                await db.execute(
                    text(
                        "UPDATE warehouse_stock SET qty_on_hand = :qty, updated_at = now() WHERE id = :id"
                    ),
                    {"id": stock_row["id"], "qty": p["qty"]},
                )
            else:
                await db.execute(
                    text(
                        """
                        INSERT INTO warehouse_stock (id, tenant_id, warehouse_id, part_id, qty_on_hand, qty_reserved)
                        VALUES (:id, :tid, :wid, :pid, :qty, 0)
                        """
                    ),
                    {
                        "id": uuid.uuid4(),
                        "tid": tid,
                        "wid": wid,
                        "pid": part_id,
                        "qty": p["qty"],
                    },
                )

            for ref_num, src_brand in p["cross_refs"]:
                await db.execute(
                    text(
                        """
                        INSERT INTO part_cross_references (id, part_id, reference_number, source_brand)
                        VALUES (:id, :pid, :ref, :brand)
                        ON CONFLICT (part_id, reference_number) DO NOTHING
                        """
                    ),
                    {"id": uuid.uuid4(), "pid": part_id, "ref": ref_num, "brand": src_brand},
                )

            await db.execute(
                text("DELETE FROM part_fitments WHERE part_id = :pid"), {"pid": part_id}
            )
            for make, model, y_from, y_to, spec in p["fitments"]:
                await db.execute(
                    text(
                        """
                        INSERT INTO part_fitments
                            (id, part_id, make, model, year_from, year_to, equipment_spec)
                        VALUES
                            (:id, :pid, :make, :model, :y_from, :y_to, :spec)
                        """
                    ),
                    {
                        "id": uuid.uuid4(),
                        "pid": part_id,
                        "make": make,
                        "model": model,
                        "y_from": y_from,
                        "y_to": y_to,
                        "spec": spec,
                    },
                )

        sample_orders = [
            (
                "sanaa-auto-parts",
                "ORD-AUTO-1001",
                "YER",
                Decimal("2"),
                "Please confirm Hilux front pad availability in Sanaa.",
            ),
            (
                "yemen-power-gen",
                "ORD-GEN-2001",
                "USD",
                Decimal("3"),
                "Need fuel separator filters dispatched for 100 kVA genset service.",
            ),
        ]
        for slug, ord_num, curr, qty, msg_body in sample_orders:
            tid = tenant_ids[slug]
            part_id, unit_price = first_part_by_tenant[slug]
            ord_row = (
                (
                    await db.execute(
                        text(
                            "SELECT id FROM orders WHERE tenant_id = :tid AND order_number = :num"
                        ),
                        {"tid": tid, "num": ord_num},
                    )
                )
                .mappings()
                .first()
            )

            if not ord_row:
                oid = uuid.uuid4()
                line_total = (qty * unit_price).quantize(Decimal("0.01"))
                await db.execute(
                    text(
                        """
                        INSERT INTO orders (id, tenant_id, order_number, status, currency, total_amount)
                        VALUES (:id, :tid, :num, 'submitted', :curr, :total)
                        """
                    ),
                    {"id": oid, "tid": tid, "num": ord_num, "curr": curr, "total": line_total},
                )
                await db.execute(
                    text(
                        """
                        INSERT INTO order_items (id, order_id, part_id, quantity, unit_price, line_total)
                        VALUES (:id, :oid, :pid, :qty, :price, :total)
                        """
                    ),
                    {
                        "id": uuid.uuid4(),
                        "oid": oid,
                        "pid": part_id,
                        "qty": qty,
                        "price": unit_price,
                        "total": line_total,
                    },
                )
                await db.execute(
                    text(
                        """
                        INSERT INTO order_thread_messages (id, tenant_id, order_id, sender_role, body)
                        VALUES (:id, :tid, :oid, 'buyer', :body)
                        """
                    ),
                    {"id": uuid.uuid4(), "tid": tid, "oid": oid, "body": msg_body},
                )

        await db.commit()
        print(
            "Seeded tenants, warehouses, spare parts, cross-references, fitments, and sample orders."
        )


if __name__ == "__main__":
    asyncio.run(seed())
