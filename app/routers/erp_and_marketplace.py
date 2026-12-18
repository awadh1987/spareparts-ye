from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    PostingEngine,
    account_ids_by_code,
    convert_money,
    ensure_default_accounts,
    get_tenant_base_currency,
    provision_subledger_account,
)
from app.governance_audit import write_governance_audit
from app.inventory import apply_wac_receipt, compute_wac_issue_cost
from app.main import (
    ALLOWED_GRADES,
    ALLOWED_VERTICALS,
    AuthVerifyOut,
    get_db,
    require_staff_token,
    require_tenant_id,
    settings,
    validate_currency,
)
from app.media import (
    MAX_IMAGE_BYTES,
    build_storage_filename,
    is_safe_media_url,
    normalize_media_gallery,
    validate_and_detect_image,
    validate_tenant_slug,
)
from app.notifications import notify_low_stock, notify_order_status_changed
from app.plans import enforce_tenant_write_quota
from app.routers.orders_and_threads import MAX_MONEY_AMOUNT, ThreadMessageOut

router = APIRouter(prefix="/api/v1", tags=["erp-and-marketplace"])

ALLOWED_ORDER_STATUSES = {"draft", "submitted", "confirmed", "fulfilled", "cancelled"}
ALLOWED_ORDER_TRANSITIONS: dict[str, set[str]] = {
    "draft": {"confirmed", "cancelled"},
    "submitted": {"confirmed", "cancelled"},
    "confirmed": {"fulfilled", "cancelled"},
    "fulfilled": set(),
    "cancelled": set(),
}


class WarehouseCreateIn(BaseModel):
    code: str = Field(min_length=2, max_length=32)
    name: str = Field(min_length=2, max_length=160)
    city: str | None = Field(default=None, max_length=100)


class WarehouseOut(BaseModel):
    id: str
    tenant_slug: str
    code: str
    name: str
    city: str | None = None
    is_active: bool


class PartCreateIn(BaseModel):
    sku: str = Field(min_length=2, max_length=64)
    oem_part_number: str = Field(min_length=2, max_length=96)
    brand: str | None = Field(default=None, max_length=96)
    name: str = Field(min_length=2, max_length=220)
    vertical: str = Field(default="auto_vehicle")
    condition_grade: str = Field(default="aftermarket")
    unit_label: str = Field(default="piece", min_length=1, max_length=32)
    base_unit_label: str = Field(default="piece", min_length=1, max_length=32)
    pack_multiplier: Decimal = Field(
        default=Decimal("1.000"),
        gt=Decimal("0"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    currency: str | None = Field(default="YER", max_length=16)
    unit_price: Decimal = Field(
        ge=Decimal("0.00"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    unit_cost: Decimal = Field(
        default=Decimal("0.000000"),
        ge=Decimal("0"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    core_deposit_amount: Decimal = Field(
        default=Decimal("0.00"),
        ge=Decimal("0.00"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    core_return_window_days: int = Field(default=30, ge=1, le=3650)
    tax_code: str | None = Field(default=None, max_length=32)
    tax_exempt: bool = False
    warranty_notes: str | None = Field(default=None, max_length=2000)
    image_url: str | None = Field(default=None, max_length=600)
    media_gallery: list[dict[str, Any]] | None = None
    short_video_url: str | None = Field(default=None, max_length=600)
    video_poster_url: str | None = Field(default=None, max_length=600)
    video_duration_sec: float | None = Field(default=None, ge=0, le=15)
    is_published: bool = True


class PartUpdateIn(BaseModel):
    oem_part_number: str | None = Field(default=None, min_length=2, max_length=96)
    brand: str | None = Field(default=None, max_length=96)
    name: str | None = Field(default=None, min_length=2, max_length=220)
    vertical: str | None = None
    condition_grade: str | None = None
    unit_label: str | None = Field(default=None, min_length=1, max_length=32)
    base_unit_label: str | None = Field(default=None, min_length=1, max_length=32)
    pack_multiplier: Decimal | None = Field(
        default=None,
        gt=Decimal("0"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    currency: str | None = Field(default=None, max_length=16)
    unit_price: Decimal | None = Field(
        default=None,
        ge=Decimal("0.00"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    unit_cost: Decimal | None = Field(
        default=None,
        ge=Decimal("0"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    core_deposit_amount: Decimal | None = Field(
        default=None,
        ge=Decimal("0.00"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    core_return_window_days: int | None = Field(default=None, ge=1, le=3650)
    tax_code: str | None = Field(default=None, max_length=32)
    tax_exempt: bool | None = None
    warranty_notes: str | None = Field(default=None, max_length=2000)
    image_url: str | None = Field(default=None, max_length=600)
    media_gallery: list[dict[str, Any]] | None = None
    short_video_url: str | None = Field(default=None, max_length=600)
    video_poster_url: str | None = Field(default=None, max_length=600)
    video_duration_sec: float | None = Field(default=None, ge=0, le=15)
    is_published: bool | None = None


class PartDetailOut(BaseModel):
    id: str
    tenant_slug: str
    sku: str
    oem_part_number: str
    brand: str | None = None
    name: str
    vertical: str
    condition_grade: str
    unit_label: str
    base_unit_label: str = "piece"
    pack_multiplier: str = "1.000"
    currency: str
    unit_price: str
    unit_cost: str = "0.000000"
    core_deposit_amount: str = "0.00"
    core_return_window_days: int = 30
    tax_code: str | None = None
    tax_exempt: bool = False
    warranty_notes: str | None = None
    image_url: str | None = None
    media_gallery: list[dict[str, Any]] = Field(default_factory=list)
    short_video_url: str | None = None
    video_poster_url: str | None = None
    video_duration_sec: float | None = None
    is_published: bool


class OrderStatusIn(BaseModel):
    status: str


class OrderStatusOut(BaseModel):
    id: str
    tenant_slug: str
    order_number: str
    status: str
    currency: str
    total_amount: str
    customer_name: str | None = None
    customer_phone: str | None = None
    customer_city: str | None = None
    notes: str | None = None
    reserved_warehouse_id: str | None = None


@router.get("/warehouses", response_model=list[WarehouseOut])
async def list_warehouses(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[WarehouseOut]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT w.id::text AS id, t.slug AS tenant_slug, w.code, w.name, w.city, w.is_active
                FROM warehouses w
                JOIN tenants t ON t.id = w.tenant_id
                WHERE t.slug = :tenant_slug AND t.is_active = TRUE
                ORDER BY w.code ASC
                """
                ),
                {"tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .all()
    )
    return [WarehouseOut(**r) for r in rows]


@router.post(
    "/warehouses",
    response_model=WarehouseOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_staff_token)],
)
async def create_warehouse(
    payload: WarehouseCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WarehouseOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    tenant = (
        (
            await db.execute(
                text("SELECT id FROM tenants WHERE slug = :slug AND is_active = TRUE"),
                {"slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")
    await enforce_tenant_write_quota(db, tenant["id"], "warehouses")

    code = payload.code.strip().upper()
    existing = (
        (
            await db.execute(
                text("SELECT id FROM warehouses WHERE tenant_id = :tid AND code = :code"),
                {"tid": tenant["id"], "code": code},
            )
        )
        .mappings()
        .first()
    )
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Warehouse code already exists"
        )

    wid = uuid.uuid4()
    row = (
        (
            await db.execute(
                text(
                    """
                INSERT INTO warehouses (id, tenant_id, code, name, city, is_active)
                VALUES (:id, :tid, :code, :name, :city, TRUE)
                RETURNING id::text AS id, code, name, city, is_active
                """
                ),
                {
                    "id": wid,
                    "tid": tenant["id"],
                    "code": code,
                    "name": payload.name.strip(),
                    "city": payload.city.strip() if payload.city else None,
                },
            )
        )
        .mappings()
        .one()
    )
    await db.commit()
    return WarehouseOut(tenant_slug=safe_tenant, **row)


@router.post(
    "/parts",
    response_model=PartDetailOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_staff_token)],
)
async def create_part(
    payload: PartCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PartDetailOut:
    if payload.vertical not in ALLOWED_VERTICALS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid vertical")
    if payload.condition_grade not in ALLOWED_GRADES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid condition_grade"
        )

    safe_tenant = validate_tenant_slug(tenant_slug)
    tenant = (
        (
            await db.execute(
                text(
                    "SELECT id, default_currency FROM tenants WHERE slug = :slug AND is_active = TRUE"
                ),
                {"slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")
    await enforce_tenant_write_quota(db, tenant["id"], "parts")

    currency = validate_currency(
        payload.currency,
        fallback=tenant["default_currency"] or "YER",
    )

    sku = payload.sku.strip().upper()
    dup = (
        (
            await db.execute(
                text("SELECT id FROM spare_parts WHERE tenant_id = :tid AND sku = :sku"),
                {"tid": tenant["id"], "sku": sku},
            )
        )
        .mappings()
        .first()
    )
    if dup:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="SKU already exists for tenant"
        )

    part_id = uuid.uuid4()
    init_gallery = normalize_media_gallery(payload.media_gallery or [])
    init_image_url = is_safe_media_url(payload.image_url) or next(
        (m["url"] for m in init_gallery if m["type"] == "image" and m.get("isPrimary")),
        next((m["url"] for m in init_gallery if m["type"] == "image"), None),
    )
    init_short_video = is_safe_media_url(payload.short_video_url) or next(
        (m["url"] for m in init_gallery if m["type"] == "video"), None
    )
    init_poster = is_safe_media_url(payload.video_poster_url)
    init_duration = payload.video_duration_sec
    row = (
        (
            await db.execute(
                text(
                    """
                INSERT INTO spare_parts
                    (id, tenant_id, sku, oem_part_number, brand, name, vertical,
                     condition_grade, unit_label, base_unit_label, pack_multiplier,
                     currency, unit_price, unit_cost, core_deposit_amount,
                     core_return_window_days, tax_code, tax_exempt, warranty_notes,
                     image_url, media_gallery, short_video_url, video_poster_url, video_duration_sec,
                     is_published)
                VALUES
                    (:id, :tid, :sku, :oem, :brand, :name,
                     CAST(:vertical AS part_vertical),
                     CAST(:grade AS condition_grade),
                     :unit_label, :base_unit_label, :pack_multiplier,
                     :currency, :unit_price, :unit_cost, :core_deposit_amount,
                     :core_return_window_days, :tax_code, :tax_exempt, :warranty_notes,
                     :image_url, CAST(:media_gallery AS jsonb), :short_video_url, :video_poster_url, :video_duration_sec,
                     :is_published)
                RETURNING
                    id::text AS id, sku, oem_part_number, brand, name,
                    vertical::text AS vertical, condition_grade::text AS condition_grade,
                    unit_label, base_unit_label, pack_multiplier::text AS pack_multiplier,
                    currency, unit_price::text AS unit_price,
                    COALESCE(unit_cost, 0.000000)::text AS unit_cost,
                    COALESCE(core_deposit_amount, 0.00)::text AS core_deposit_amount,
                    COALESCE(core_return_window_days, 30) AS core_return_window_days,
                    tax_code, COALESCE(tax_exempt, FALSE) AS tax_exempt,
                    warranty_notes, image_url,
                    COALESCE(media_gallery, '[]'::jsonb) AS media_gallery,
                    short_video_url, video_poster_url, video_duration_sec,
                    is_published
                """
                ),
                {
                    "id": part_id,
                    "tid": tenant["id"],
                    "sku": sku,
                    "oem": payload.oem_part_number.strip().upper(),
                    "brand": payload.brand.strip() if payload.brand else None,
                    "name": payload.name.strip(),
                    "vertical": payload.vertical,
                    "grade": payload.condition_grade,
                    "unit_label": payload.unit_label.strip(),
                    "base_unit_label": payload.base_unit_label.strip(),
                    "pack_multiplier": payload.pack_multiplier.quantize(Decimal("0.001")),
                    "currency": currency,
                    "unit_price": payload.unit_price.quantize(Decimal("0.01")),
                    "unit_cost": payload.unit_cost.quantize(Decimal("0.000001")),
                    "core_deposit_amount": payload.core_deposit_amount.quantize(Decimal("0.01")),
                    "core_return_window_days": payload.core_return_window_days,
                    "tax_code": payload.tax_code.strip().upper() if payload.tax_code and payload.tax_code.strip() else None,
                    "tax_exempt": payload.tax_exempt,
                    "warranty_notes": payload.warranty_notes.strip()
                    if payload.warranty_notes
                    else None,
                    "image_url": init_image_url,
                    "media_gallery": json.dumps(init_gallery),
                    "short_video_url": init_short_video,
                    "video_poster_url": init_poster,
                    "video_duration_sec": init_duration,
                    "is_published": payload.is_published,
                },
            )
        )
        .mappings()
        .one()
    )
    await db.execute(
        text(
            """
            INSERT INTO part_unit_tiers
                (id, tenant_id, part_id, unit_label, base_unit_label, pack_multiplier, unit_price, is_default)
            VALUES
                (:id, :tenant_id, :part_id, :unit_label, :base_unit_label, :pack_multiplier, :unit_price, TRUE)
            """
        ),
        {
            "id": uuid.uuid4(),
            "tenant_id": tenant["id"],
            "part_id": part_id,
            "unit_label": payload.unit_label.strip(),
            "base_unit_label": payload.base_unit_label.strip(),
            "pack_multiplier": payload.pack_multiplier.quantize(Decimal("0.001")),
            "unit_price": payload.unit_price.quantize(Decimal("0.01")),
        },
    )
    await db.commit()
    return PartDetailOut(tenant_slug=safe_tenant, **row)


@router.patch(
    "/parts/{part_id}", response_model=PartDetailOut, dependencies=[Depends(require_staff_token)]
)
async def update_part(
    part_id: str,
    payload: PartUpdateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PartDetailOut:
    if payload.vertical is not None and payload.vertical not in ALLOWED_VERTICALS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid vertical")
    if payload.condition_grade is not None and payload.condition_grade not in ALLOWED_GRADES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid condition_grade"
        )
    if payload.currency is not None:
        validate_currency(payload.currency)

    safe_tenant = validate_tenant_slug(tenant_slug)
    existing = (
        (
            await db.execute(
                text(
                    """
                SELECT p.*
                FROM spare_parts p
                JOIN tenants t ON t.id = p.tenant_id
                WHERE p.id::text = :part_id AND t.slug = :slug AND t.is_active = TRUE
                """
                ),
                {"part_id": part_id, "slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Part not found")

    next_oem = (
        payload.oem_part_number.strip().upper()
        if payload.oem_part_number is not None
        else existing["oem_part_number"]
    )
    next_brand = payload.brand.strip() if payload.brand is not None else existing["brand"]
    next_name = payload.name.strip() if payload.name is not None else existing["name"]
    next_vertical = payload.vertical if payload.vertical is not None else str(existing["vertical"])
    next_grade = (
        payload.condition_grade
        if payload.condition_grade is not None
        else str(existing["condition_grade"])
    )
    next_unit = (
        payload.unit_label.strip() if payload.unit_label is not None else existing["unit_label"]
    )
    next_base_unit = (
        payload.base_unit_label.strip()
        if payload.base_unit_label is not None
        else str(existing.get("base_unit_label") or "piece")
    )
    next_pack_mult = (
        payload.pack_multiplier.quantize(Decimal("0.001"))
        if payload.pack_multiplier is not None
        else Decimal(str(existing.get("pack_multiplier") or "1.000"))
    )
    next_currency = (
        validate_currency(payload.currency)
        if payload.currency is not None
        else existing["currency"]
    )
    next_price = (
        payload.unit_price.quantize(Decimal("0.01"))
        if payload.unit_price is not None
        else Decimal(str(existing["unit_price"]))
    )
    next_cost = (
        payload.unit_cost.quantize(Decimal("0.000001"))
        if payload.unit_cost is not None
        else Decimal(str(existing.get("unit_cost") or "0.000000"))
    )
    next_core = (
        payload.core_deposit_amount.quantize(Decimal("0.01"))
        if payload.core_deposit_amount is not None
        else Decimal(str(existing.get("core_deposit_amount") or "0.00"))
    )
    next_core_window = (
        payload.core_return_window_days
        if payload.core_return_window_days is not None
        else int(existing.get("core_return_window_days") or 30)
    )
    next_tax_code = (
        (payload.tax_code.strip().upper() or None)
        if payload.tax_code is not None
        else existing.get("tax_code")
    )
    next_tax_exempt = (
        payload.tax_exempt
        if payload.tax_exempt is not None
        else bool(existing.get("tax_exempt", False))
    )
    next_warranty = (
        payload.warranty_notes.strip()
        if payload.warranty_notes is not None
        else existing["warranty_notes"]
    )
    next_published = (
        payload.is_published if payload.is_published is not None else bool(existing["is_published"])
    )
    next_gallery = (
        normalize_media_gallery(payload.media_gallery)
        if payload.media_gallery is not None
        else normalize_media_gallery(existing.get("media_gallery"))
    )
    next_image_url = (
        is_safe_media_url(payload.image_url)
        if payload.image_url is not None
        else existing.get("image_url")
    )
    next_short_video = (
        is_safe_media_url(payload.short_video_url)
        if payload.short_video_url is not None
        else existing.get("short_video_url")
    )
    next_poster = (
        is_safe_media_url(payload.video_poster_url)
        if payload.video_poster_url is not None
        else existing.get("video_poster_url")
    )
    next_duration = (
        payload.video_duration_sec
        if payload.video_duration_sec is not None
        else existing.get("video_duration_sec")
    )

    row = (
        (
            await db.execute(
                text(
                    """
                UPDATE spare_parts
                SET oem_part_number = :oem,
                    brand = :brand,
                    name = :name,
                    vertical = CAST(:vertical AS part_vertical),
                    condition_grade = CAST(:grade AS condition_grade),
                    unit_label = :unit_label,
                    base_unit_label = :base_unit_label,
                    pack_multiplier = :pack_multiplier,
                    currency = :currency,
                    unit_price = :unit_price,
                    unit_cost = :unit_cost,
                    core_deposit_amount = :core_deposit_amount,
                    core_return_window_days = :core_return_window_days,
                    tax_code = :tax_code,
                    tax_exempt = :tax_exempt,
                    warranty_notes = :warranty_notes,
                    image_url = :image_url,
                    media_gallery = CAST(:media_gallery AS jsonb),
                    short_video_url = :short_video_url,
                    video_poster_url = :video_poster_url,
                    video_duration_sec = :video_duration_sec,
                    is_published = :is_published,
                    updated_at = now()
                WHERE id = :id
                RETURNING
                    id::text AS id, sku, oem_part_number, brand, name,
                    vertical::text AS vertical, condition_grade::text AS condition_grade,
                    unit_label, base_unit_label, pack_multiplier::text AS pack_multiplier,
                    currency, unit_price::text AS unit_price,
                    COALESCE(unit_cost, 0.000000)::text AS unit_cost,
                    COALESCE(core_deposit_amount, 0.00)::text AS core_deposit_amount,
                    COALESCE(core_return_window_days, 30) AS core_return_window_days,
                    tax_code, COALESCE(tax_exempt, FALSE) AS tax_exempt,
                    warranty_notes, image_url,
                    COALESCE(media_gallery, '[]'::jsonb) AS media_gallery,
                    short_video_url, video_poster_url, video_duration_sec,
                    is_published
                """
                ),
                {
                    "id": existing["id"],
                    "oem": next_oem,
                    "brand": next_brand,
                    "name": next_name,
                    "vertical": next_vertical,
                    "grade": next_grade,
                    "unit_label": next_unit,
                    "base_unit_label": next_base_unit,
                    "pack_multiplier": next_pack_mult,
                    "currency": next_currency,
                    "unit_price": next_price,
                    "unit_cost": next_cost,
                    "core_deposit_amount": next_core,
                    "core_return_window_days": next_core_window,
                    "tax_code": next_tax_code,
                    "tax_exempt": next_tax_exempt,
                    "warranty_notes": next_warranty,
                    "image_url": next_image_url,
                    "media_gallery": json.dumps(next_gallery),
                    "short_video_url": next_short_video,
                    "video_poster_url": next_poster,
                    "video_duration_sec": next_duration,
                    "is_published": next_published,
                },
            )
        )
        .mappings()
        .one()
    )
    await db.execute(
        text(
            """
            UPDATE part_unit_tiers
            SET unit_label = :unit_label,
                base_unit_label = :base_unit_label,
                pack_multiplier = :pack_multiplier
            WHERE part_id = :part_id AND is_default = TRUE
            """
        ),
        {
            "unit_label": next_unit,
            "base_unit_label": next_base_unit,
            "pack_multiplier": next_pack_mult,
            "part_id": existing["id"],
        },
    )
    await db.commit()
    return PartDetailOut(tenant_slug=safe_tenant, **row)


async def _resolve_order_ar_account(
    db: AsyncSession,
    *,
    tenant_id: object,
    portal_client_id: object | None,
    customer_phone: str | None,
) -> tuple[uuid.UUID, str, str | None]:
    await ensure_default_accounts(db, tenant_id)
    counterparty_ref = customer_phone.strip() if customer_phone and customer_phone.strip() else None
    if portal_client_id:
        c_row = (
            (
                await db.execute(
                    text(
                        "SELECT id, client_code, workshop_name, coa_account_code, phone FROM portal_clients WHERE id = :cid"
                    ),
                    {"cid": portal_client_id},
                )
            )
            .mappings()
            .first()
        )
        if c_row:
            if not counterparty_ref:
                counterparty_ref = str(c_row["client_code"])
            code = c_row["coa_account_code"]
            if code:
                acc_map = await account_ids_by_code(db, tenant_id, [str(code)])
                if str(code) in acc_map:
                    return acc_map[str(code)], str(code), counterparty_ref
            sub = await provision_subledger_account(
                db,
                tenant_id=tenant_id,
                subledger_type="customer",
                partner_ref=str(c_row["id"]),
                name_en=str(c_row["workshop_name"]),
                name_ar=str(c_row["workshop_name"]),
            )
            await db.execute(
                text("UPDATE portal_clients SET coa_account_code = :c WHERE id = :cid"),
                {"c": str(sub["code"]), "cid": c_row["id"]},
            )
            return uuid.UUID(str(sub["id"])), str(sub["code"]), counterparty_ref
    acc_map = await account_ids_by_code(db, tenant_id, ["112100"])
    return acc_map["112100"], "112100", counterparty_ref


async def _transition_order_status(
    order_id: str,
    payload: OrderStatusIn,
    tenant_slug: str,
    auth: AuthVerifyOut,
    db: AsyncSession,
    *,
    commit: bool,
) -> OrderStatusOut:
    next_status = payload.status.strip().lower()
    if next_status not in ALLOWED_ORDER_STATUSES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid order status")

    safe_tenant = validate_tenant_slug(tenant_slug)
    order_row = (
        (
            await db.execute(
                text(
                    """
                SELECT o.id, o.tenant_id, o.status::text AS current_status,
                       o.order_number, o.currency, o.total_amount::text AS total_amount,
                       COALESCE(o.base_currency_code, t.default_currency, 'YER') AS base_currency_code,
                       COALESCE(o.fx_rate_to_base, 1.00000000) AS fx_rate_to_base,
                       COALESCE(o.base_total_amount, o.total_amount) AS base_total_amount,
                       COALESCE(o.tax_amount, 0.00) AS tax_amount,
                       COALESCE(o.core_deposit_total, 0.00) AS core_deposit_total,
                       o.portal_client_id, o.invoiced_at,
                       o.customer_name, o.customer_phone, o.customer_city, o.notes,
                       o.reserved_warehouse_id,
                       t.slug AS tenant_slug
                FROM orders o
                JOIN tenants t ON t.id = o.tenant_id
                WHERE o.id::text = :order_id AND t.slug = :slug AND t.is_active = TRUE
                FOR UPDATE OF o
                """
                ),
                {"order_id": order_id, "slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )

    if not order_row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order not found")

    prev_status = order_row["current_status"]
    if prev_status == next_status:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Order is already in '{prev_status}' status",
        )
    if next_status not in ALLOWED_ORDER_TRANSITIONS.get(prev_status, set()):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Invalid order status transition from '{prev_status}' to '{next_status}'",
        )

    explicit_wh_id: uuid.UUID | None = order_row["reserved_warehouse_id"]
    reserved_wh_id: uuid.UUID | None = explicit_wh_id

    items = (
        (
            await db.execute(
                text(
                    """
                    SELECT oi.id, oi.part_id, oi.quantity,
                           COALESCE(NULLIF(oi.base_quantity, 0), oi.quantity) AS base_quantity,
                           oi.unit_price, oi.line_total,
                           COALESCE(oi.unit_cost_snapshot, 0.000000) AS unit_cost_snapshot,
                           COALESCE(oi.core_deposit_unit, 0.00) AS core_deposit_unit,
                           COALESCE(oi.core_deposit_total, 0.00) AS core_deposit_total,
                           COALESCE(p.core_return_window_days, 30) AS core_return_window_days
                    FROM order_items oi
                    JOIN spare_parts p ON p.id = oi.part_id
                    WHERE oi.order_id = :oid
                    ORDER BY oi.part_id ASC, oi.id ASC
                    """
                ),
                {"oid": order_row["id"]},
            )
        )
        .mappings()
        .all()
    )

    if next_status == "confirmed" and prev_status in {"draft", "submitted"}:
        single_wh_candidate: uuid.UUID | None = explicit_wh_id
        if single_wh_candidate is None and items:
            distinct_parts = len({item["part_id"] for item in items})
            cand_row = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT w.id
                            FROM warehouses w
                            JOIN order_items oi ON oi.order_id = :oid
                            JOIN warehouse_stock s
                              ON s.warehouse_id = w.id
                             AND s.part_id = oi.part_id
                             AND s.tenant_id = :tid
                            WHERE w.tenant_id = :tid
                              AND w.is_active = TRUE
                              AND (s.qty_on_hand - s.qty_reserved - s.qty_staged - COALESCE(s.qty_damaged, 0.000))
                                  >= COALESCE(NULLIF(oi.base_quantity, 0), oi.quantity)
                            GROUP BY w.id, w.code
                            HAVING COUNT(DISTINCT oi.part_id) = :distinct_parts
                            ORDER BY SUM(s.qty_on_hand - s.qty_reserved - s.qty_staged - COALESCE(s.qty_damaged, 0.000)) DESC,
                                     w.code ASC, w.id ASC
                            LIMIT 1
                            """
                        ),
                        {
                            "oid": order_row["id"],
                            "tid": order_row["tenant_id"],
                            "distinct_parts": distinct_parts,
                        },
                    )
                )
                .mappings()
                .first()
            )
            if cand_row:
                single_wh_candidate = cand_row["id"]

        for item in items:
            qty = Decimal(str(item["base_quantity"])).quantize(Decimal("0.001"))
            if explicit_wh_id is not None:
                stock = (
                    (
                        await db.execute(
                            text(
                                """
                                SELECT s.id, s.warehouse_id, s.qty_on_hand, s.qty_reserved, s.qty_staged,
                                       COALESCE(s.qty_damaged, 0.000) AS qty_damaged
                                FROM warehouse_stock s
                                JOIN warehouses w ON w.id = s.warehouse_id
                                WHERE s.tenant_id = :tid
                                  AND s.warehouse_id = :wid
                                  AND s.part_id = :pid
                                  AND w.is_active = TRUE
                                FOR UPDATE OF s
                                """
                            ),
                            {
                                "tid": order_row["tenant_id"],
                                "wid": explicit_wh_id,
                                "pid": item["part_id"],
                            },
                        )
                    )
                    .mappings()
                    .first()
                )
            elif single_wh_candidate is not None:
                stock = (
                    (
                        await db.execute(
                            text(
                                """
                                SELECT s.id, s.warehouse_id, s.qty_on_hand, s.qty_reserved, s.qty_staged,
                                       COALESCE(s.qty_damaged, 0.000) AS qty_damaged
                                FROM warehouse_stock s
                                JOIN warehouses w ON w.id = s.warehouse_id
                                WHERE s.tenant_id = :tid
                                  AND s.warehouse_id = :wid
                                  AND s.part_id = :pid
                                  AND w.is_active = TRUE
                                FOR UPDATE OF s
                                """
                            ),
                            {
                                "tid": order_row["tenant_id"],
                                "wid": single_wh_candidate,
                                "pid": item["part_id"],
                            },
                        )
                    )
                    .mappings()
                    .first()
                )
            else:
                stock = (
                    (
                        await db.execute(
                            text(
                                """
                                SELECT s.id, s.warehouse_id, s.qty_on_hand, s.qty_reserved, s.qty_staged,
                                       COALESCE(s.qty_damaged, 0.000) AS qty_damaged
                                FROM warehouse_stock s
                                JOIN warehouses w ON w.id = s.warehouse_id
                                WHERE s.tenant_id = :tid
                                  AND s.part_id = :pid
                                  AND w.is_active = TRUE
                                ORDER BY
                                    (s.qty_on_hand - s.qty_reserved - s.qty_staged - COALESCE(s.qty_damaged, 0.000)) DESC,
                                    w.code ASC,
                                    w.id ASC
                                LIMIT 1
                                FOR UPDATE OF s
                                """
                            ),
                            {"tid": order_row["tenant_id"], "pid": item["part_id"]},
                        )
                    )
                    .mappings()
                    .first()
                )

            if (
                not stock
                or (
                    Decimal(str(stock["qty_on_hand"]))
                    - Decimal(str(stock["qty_reserved"]))
                    - Decimal(str(stock["qty_staged"]))
                    - Decimal(str(stock["qty_damaged"]))
                )
                < qty
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Insufficient available stock to confirm order",
                )

            cur_on_hand = Decimal(str(stock["qty_on_hand"])).quantize(Decimal("0.001"))
            new_res = (Decimal(str(stock["qty_reserved"])) + qty).quantize(Decimal("0.001"))
            await db.execute(
                text(
                    "UPDATE warehouse_stock SET qty_reserved = :res, updated_at = now() WHERE id = :id"
                ),
                {"id": stock["id"], "res": new_res},
            )
            if reserved_wh_id is None:
                reserved_wh_id = stock["warehouse_id"]

            await db.execute(
                text(
                    """
                    INSERT INTO stock_movements (
                        id, tenant_id, warehouse_id, part_id, order_id, movement_type,
                        delta_on_hand, delta_reserved, qty_on_hand_after, qty_reserved_after,
                        delta_staged, qty_staged_after, delta_damaged, qty_damaged_after,
                        reference, actor, reason
                    )
                    VALUES (
                        :id, :tid, :wid, :pid, :oid, 'reserve',
                        0.000, :d_res, :oh_after, :res_after,
                        0.000, :staged_after, 0.000, :damaged_after,
                        :reference, :actor, :reason
                    )
                    """
                ),
                {
                    "id": uuid.uuid4(),
                    "tid": order_row["tenant_id"],
                    "wid": stock["warehouse_id"],
                    "pid": item["part_id"],
                    "oid": order_row["id"],
                    "d_res": qty,
                    "oh_after": cur_on_hand,
                    "res_after": new_res,
                    "staged_after": stock["qty_staged"],
                    "damaged_after": stock["qty_damaged"],
                    "reference": f"order:{order_row['order_number']}",
                    "actor": auth.role,
                    "reason": f"order_confirm:{order_row['order_number']}",
                },
            )

    elif next_status == "fulfilled" and prev_status == "confirmed":
        undispatched_cogs_base = Decimal("0.00")
        for item in items:
            qty = Decimal(str(item["base_quantity"])).quantize(Decimal("0.001"))
            dispatched = Decimal(
                str(
                    await db.scalar(
                        text(
                            """
                            SELECT COALESCE(-SUM(delta_on_hand), 0)
                            FROM stock_movements
                            WHERE order_id = :oid AND part_id = :pid
                              AND movement_type = 'dispatch'
                            """
                        ),
                        {"oid": order_row["id"], "pid": item["part_id"]},
                    )
                    or 0
                )
            )
            staged_for_order = Decimal(
                str(
                    await db.scalar(
                        text(
                            """
                            SELECT COALESCE(SUM(delta_staged), 0)
                            FROM stock_movements
                            WHERE order_id = :oid AND part_id = :pid
                            """
                        ),
                        {"oid": order_row["id"], "pid": item["part_id"]},
                    )
                    or 0
                )
            )
            if dispatched > 0:
                if dispatched < qty:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="Dispatch the full order quantity before marking it fulfilled",
                    )
                continue
            if staged_for_order > 0:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Dispatch staged stock before marking the order fulfilled",
                )
            res_mv = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT warehouse_id
                            FROM stock_movements
                            WHERE order_id = :oid
                              AND part_id = :pid
                              AND movement_type = 'reserve'
                            ORDER BY created_at DESC
                            LIMIT 1
                            """
                        ),
                        {"oid": order_row["id"], "pid": item["part_id"]},
                    )
                )
                .mappings()
                .first()
            )
            pref_wh = res_mv["warehouse_id"] if res_mv else reserved_wh_id
            stock = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT s.id, s.warehouse_id, s.qty_on_hand, s.qty_reserved, s.qty_staged,
                                   COALESCE(s.qty_damaged, 0.000) AS qty_damaged,
                                   COALESCE(s.unit_cost_avg, 0.000000) AS unit_cost_avg,
                                   COALESCE(s.total_cost_value, 0.00) AS total_cost_value
                            FROM warehouse_stock s
                            JOIN warehouses w ON w.id = s.warehouse_id
                            WHERE s.tenant_id = :tid
                              AND s.part_id = :pid
                            ORDER BY
                                CASE WHEN s.warehouse_id = :pref_wh THEN 0 ELSE 1 END,
                                s.qty_on_hand DESC,
                                w.code ASC,
                                w.id ASC
                            LIMIT 1
                            FOR UPDATE OF s
                            """
                        ),
                        {
                            "tid": order_row["tenant_id"],
                            "pid": item["part_id"],
                            "pref_wh": pref_wh,
                        },
                    )
                )
                .mappings()
                .first()
            )
            if not stock or (
                Decimal(str(stock["qty_on_hand"])) - Decimal(str(stock["qty_damaged"]))
            ) < qty:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Insufficient sellable on-hand stock to fulfill order",
                )

            cur_res = Decimal(str(stock["qty_reserved"])).quantize(Decimal("0.001"))
            released = min(cur_res, qty)
            new_on_hand = (Decimal(str(stock["qty_on_hand"])) - qty).quantize(Decimal("0.001"))
            new_res = max(Decimal("0.000"), cur_res - released).quantize(Decimal("0.001"))
            if (new_res + Decimal(str(stock["qty_staged"])) + Decimal(str(stock["qty_damaged"]))) > new_on_hand:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Fulfillment would infringe staged or damaged stock allocations",
                )
            unit_cost_snap, issue_cost_base, new_total_val = compute_wac_issue_cost(
                stock_row=stock,
                issue_base_qty=qty,
                new_qty_on_hand=new_on_hand,
            )
            undispatched_cogs_base += issue_cost_base
            await db.execute(
                text(
                    """
                    UPDATE warehouse_stock
                    SET qty_on_hand = :oh,
                        qty_reserved = :res,
                        total_cost_value = :tval,
                        updated_at = now()
                    WHERE id = :id
                    """
                ),
                {"id": stock["id"], "oh": new_on_hand, "res": new_res, "tval": new_total_val},
            )
            if unit_cost_snap > Decimal("0.000000"):
                await db.execute(
                    text("UPDATE order_items SET unit_cost_snapshot = :ucs WHERE id = :oi_id"),
                    {"ucs": unit_cost_snap, "oi_id": item["id"]},
                )
            if reserved_wh_id is None:
                reserved_wh_id = stock["warehouse_id"]

            await db.execute(
                text(
                    """
                    INSERT INTO stock_movements (
                        id, tenant_id, warehouse_id, part_id, order_id, movement_type,
                        delta_on_hand, delta_reserved, qty_on_hand_after, qty_reserved_after,
                        delta_staged, qty_staged_after, delta_damaged, qty_damaged_after,
                        unit_cost_snapshot, total_cost_delta, reference, actor, reason
                    )
                    VALUES (
                        :id, :tid, :wid, :pid, :oid, 'fulfill',
                        :d_oh, :d_res, :oh_after, :res_after,
                        0.000, :staged_after, 0.000, :damaged_after,
                        :unit_cost_snapshot, :total_cost_delta, :reference, :actor, :reason
                    )
                    """
                ),
                {
                    "id": uuid.uuid4(),
                    "tid": order_row["tenant_id"],
                    "wid": stock["warehouse_id"],
                    "pid": item["part_id"],
                    "oid": order_row["id"],
                    "d_oh": -qty,
                    "d_res": -released,
                    "oh_after": new_on_hand,
                    "res_after": new_res,
                    "staged_after": stock["qty_staged"],
                    "damaged_after": stock["qty_damaged"],
                    "unit_cost_snapshot": unit_cost_snap,
                    "total_cost_delta": -issue_cost_base,
                    "reference": f"order:{order_row['order_number']}",
                    "actor": auth.role,
                    "reason": f"order_fulfill:{order_row['order_number']}",
                },
            )

    elif next_status == "cancelled" and prev_status == "confirmed":
        for item in items:
            qty = Decimal(str(item["base_quantity"])).quantize(Decimal("0.001"))
            dispatched = Decimal(
                str(
                    await db.scalar(
                        text(
                            """
                            SELECT COALESCE(-SUM(delta_on_hand), 0)
                            FROM stock_movements
                            WHERE order_id = :oid AND part_id = :pid
                              AND movement_type = 'dispatch'
                            """
                        ),
                        {"oid": order_row["id"], "pid": item["part_id"]},
                    )
                    or 0
                )
            )
            if dispatched > 0:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="An order with dispatched stock cannot be cancelled",
                )
            staged_for_order = Decimal(
                str(
                    await db.scalar(
                        text(
                            """
                            SELECT COALESCE(SUM(delta_staged), 0)
                            FROM stock_movements
                            WHERE order_id = :oid AND part_id = :pid
                            """
                        ),
                        {"oid": order_row["id"], "pid": item["part_id"]},
                    )
                    or 0
                )
            )
            res_mv = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT warehouse_id
                            FROM stock_movements
                            WHERE order_id = :oid
                              AND part_id = :pid
                              AND movement_type = 'reserve'
                            ORDER BY created_at DESC
                            LIMIT 1
                            """
                        ),
                        {"oid": order_row["id"], "pid": item["part_id"]},
                    )
                )
                .mappings()
                .first()
            )
            pref_wh = res_mv["warehouse_id"] if res_mv else reserved_wh_id
            stock = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT s.id, s.warehouse_id, s.qty_on_hand, s.qty_reserved, s.qty_staged
                            FROM warehouse_stock s
                            JOIN warehouses w ON w.id = s.warehouse_id
                            WHERE s.tenant_id = :tid
                              AND s.part_id = :pid
                            ORDER BY
                                CASE WHEN s.warehouse_id = :pref_wh THEN 0 ELSE 1 END,
                                s.qty_reserved DESC,
                                w.code ASC,
                                w.id ASC
                            LIMIT 1
                            FOR UPDATE OF s
                            """
                        ),
                        {
                            "tid": order_row["tenant_id"],
                            "pid": item["part_id"],
                            "pref_wh": pref_wh,
                        },
                    )
                )
                .mappings()
                .first()
            )
            if stock:
                cur_on_hand = Decimal(str(stock["qty_on_hand"])).quantize(Decimal("0.001"))
                cur_res = Decimal(str(stock["qty_reserved"])).quantize(Decimal("0.001"))
                released = min(cur_res, qty)
                cur_staged = Decimal(str(stock["qty_staged"])).quantize(Decimal("0.001"))
                released_staged = min(cur_staged, staged_for_order)
                new_res = max(Decimal("0.000"), cur_res - released).quantize(Decimal("0.001"))
                new_staged = max(Decimal("0.000"), cur_staged - released_staged).quantize(
                    Decimal("0.001")
                )
                await db.execute(
                    text(
                        """
                        UPDATE warehouse_stock
                        SET qty_reserved = :res, qty_staged = :staged, updated_at = now()
                        WHERE id = :id
                        """
                    ),
                    {"id": stock["id"], "res": new_res, "staged": new_staged},
                )
                await db.execute(
                    text(
                        """
                        INSERT INTO stock_movements (
                            id, tenant_id, warehouse_id, part_id, order_id, movement_type,
                            delta_on_hand, delta_reserved, qty_on_hand_after, qty_reserved_after,
                            delta_staged, qty_staged_after, reference, actor, reason
                        )
                        VALUES (
                            :id, :tid, :wid, :pid, :oid, 'release',
                            0.000, :d_res, :oh_after, :res_after,
                            :d_staged, :staged_after, :reference, :actor, :reason
                        )
                        """
                    ),
                    {
                        "id": uuid.uuid4(),
                        "tid": order_row["tenant_id"],
                        "wid": stock["warehouse_id"],
                        "pid": item["part_id"],
                        "oid": order_row["id"],
                        "d_res": -released,
                        "oh_after": cur_on_hand,
                        "res_after": new_res,
                        "d_staged": -released_staged,
                        "staged_after": new_staged,
                        "reference": f"order:{order_row['order_number']}",
                        "actor": auth.role,
                        "reason": f"order_cancel:{order_row['order_number']}",
                    },
                )

    await db.execute(
        text(
            """
            UPDATE orders
            SET status = CAST(:next_status AS order_status),
                reserved_warehouse_id = :reserved_warehouse_id,
                invoiced_at = CASE WHEN :next_status = 'fulfilled' THEN COALESCE(invoiced_at, now()) ELSE invoiced_at END
            WHERE id = :id
            """
        ),
        {
            "id": order_row["id"],
            "next_status": next_status,
            "reserved_warehouse_id": reserved_wh_id,
        },
    )

    if next_status == "fulfilled" and prev_status == "confirmed":
        await ensure_default_accounts(db, order_row["tenant_id"])
        ar_acc_id, ar_acc_code, counterparty_ref = await _resolve_order_ar_account(
            db,
            tenant_id=order_row["tenant_id"],
            portal_client_id=order_row["portal_client_id"],
            customer_phone=order_row["customer_phone"],
        )
        order_curr = str(order_row["currency"]).strip().upper()
        base_curr = str(order_row["base_currency_code"] or "YER").strip().upper()
        order_fx = Decimal(str(order_row["fx_rate_to_base"] or 1))
        order_total = Decimal(str(order_row["total_amount"])).quantize(Decimal("0.01"))
        order_tax = Decimal(str(order_row["tax_amount"] or 0)).quantize(Decimal("0.01"))
        core_total = Decimal(str(order_row["core_deposit_total"] or 0)).quantize(Decimal("0.01"))

        if order_total > Decimal("0.00") and order_row["invoiced_at"] is None:
            goods_rev = max(Decimal("0.00"), (order_total - core_total - order_tax).quantize(Decimal("0.01")))
            inv_lines: list[dict[str, object]] = [
                {
                    "account_id": str(ar_acc_id),
                    "debit": order_total,
                    "credit": Decimal("0.00"),
                    "description": f"AR Invoice {order_row['order_number']}",
                }
            ]
            if goods_rev > Decimal("0.00"):
                inv_lines.append(
                    {
                        "account_code": "411111",
                        "debit": Decimal("0.00"),
                        "credit": goods_rev,
                        "description": f"Sales Revenue {order_row['order_number']}",
                    }
                )
            if order_tax > Decimal("0.00"):
                inv_lines.append(
                    {
                        "account_code": "215111",
                        "debit": Decimal("0.00"),
                        "credit": order_tax,
                        "description": f"Output VAT Payable {order_row['order_number']}",
                    }
                )
            if core_total > Decimal("0.00"):
                inv_lines.append(
                    {
                        "account_code": "213000",
                        "debit": Decimal("0.00"),
                        "credit": core_total,
                        "description": f"Core Deposit Liability {order_row['order_number']}",
                    }
                )
            await PostingEngine.create_journal(
                db,
                tenant_id=order_row["tenant_id"],
                actor=auth.role,
                entry_date=datetime.now(UTC).date(),
                currency=order_curr,
                description=f"Sales Invoice for order {order_row['order_number']}",
                lines=inv_lines,
                status_target="posted",
                allow_control_accounts=True,
                source_type="sales_invoice",
                source_id=str(order_row["id"]),
                counterparty_type="client" if counterparty_ref else None,
                counterparty_ref=counterparty_ref,
                idempotency_key=f"order_invoice:{order_row['id']}",
                fx_rate_to_base=order_fx,
            )

        for item in items:
            unit_core = Decimal(str(item["core_deposit_unit"] or 0)).quantize(Decimal("0.01"))
            base_qty = Decimal(str(item["base_quantity"])).quantize(Decimal("0.001"))
            tot_core = (unit_core * base_qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if unit_core > Decimal("0.00") and tot_core > Decimal("0.00"):
                window_days = int(item["core_return_window_days"] or 30)
                await db.execute(
                    text(
                        """
                        INSERT INTO core_deposit_records (
                            tenant_id, order_id, order_item_id, part_id, customer_ref,
                            qty_cores, unit_core_amount, total_core_amount,
                            currency_code, base_currency_code, fx_rate_to_base,
                            base_unit_core_amount, base_total_core_amount,
                            core_status, return_due_at
                        )
                        VALUES (
                            :tid, :oid, :oi_id, :pid, :cref,
                            :qty_cores, :unit_core, :tot_core,
                            :curr, :base_curr, :fx,
                            :base_unit_core, :base_tot_core,
                            'AWAITING_CORE_RETURN', :due_at
                        )
                        ON CONFLICT (tenant_id, order_item_id) DO NOTHING
                        """
                    ),
                    {
                        "tid": order_row["tenant_id"],
                        "oid": order_row["id"],
                        "oi_id": item["id"],
                        "pid": item["part_id"],
                        "cref": counterparty_ref,
                        "qty_cores": base_qty,
                        "unit_core": unit_core,
                        "tot_core": tot_core,
                        "curr": order_curr,
                        "base_curr": base_curr,
                        "fx": order_fx,
                        "base_unit_core": convert_money(unit_core, order_fx),
                        "base_tot_core": convert_money(tot_core, order_fx),
                        "due_at": datetime.now(UTC) + timedelta(days=window_days),
                    },
                )

        if undispatched_cogs_base > Decimal("0.00"):
            await PostingEngine.create_journal(
                db,
                tenant_id=order_row["tenant_id"],
                actor=auth.role,
                entry_date=datetime.now(UTC).date(),
                currency=base_curr,
                description=f"COGS for fulfilled order {order_row['order_number']}",
                lines=(
                    {
                        "account_code": "511111",
                        "debit": undispatched_cogs_base.quantize(Decimal("0.01")),
                        "credit": Decimal("0.00"),
                        "description": f"COGS {order_row['order_number']}",
                    },
                    {
                        "account_code": "114100",
                        "debit": Decimal("0.00"),
                        "credit": undispatched_cogs_base.quantize(Decimal("0.01")),
                        "description": f"Inventory issued {order_row['order_number']}",
                    },
                ),
                status_target="posted",
                allow_control_accounts=True,
                source_type="order_fulfill_cogs",
                source_id=str(order_row["id"]),
                idempotency_key=f"order_cogs:{order_row['id']}",
            )

        # Clear any customer advance deposits (212000) settled for this order prior to invoicing.
        dep_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT
                            COALESCE(SUM(CASE WHEN e.source_type = 'payment_settlement' THEN l.credit - l.debit
                                              WHEN e.source_type = 'payment_refund' THEN -(l.debit - l.credit)
                                              ELSE 0 END), 0)::numeric(14,2) AS dep_doc,
                            COALESCE(SUM(CASE WHEN e.source_type = 'payment_settlement' THEN l.base_credit - l.base_debit
                                              WHEN e.source_type = 'payment_refund' THEN -(l.base_debit - l.base_credit)
                                              ELSE 0 END), 0)::numeric(14,2) AS dep_base
                        FROM payment_transactions pt
                        JOIN accounting_journal_entries e
                          ON e.tenant_id = pt.tenant_id
                         AND e.source_id = pt.id::text
                         AND e.source_type IN ('payment_settlement', 'payment_refund')
                         AND e.status = 'posted'
                        JOIN accounting_journal_lines l
                          ON l.tenant_id = e.tenant_id AND l.journal_entry_id = e.id
                        JOIN accounting_accounts a
                          ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                         AND a.code = '212000'
                        WHERE pt.tenant_id = :tid AND pt.order_id = :oid AND pt.status = 'settled'
                        """
                    ),
                    {"tid": order_row["tenant_id"], "oid": order_row["id"]},
                )
            )
            .mappings()
            .first()
        )
        dep_doc = Decimal(str(dep_row["dep_doc"] or 0)) if dep_row else Decimal("0.00")
        dep_base = Decimal(str(dep_row["dep_base"] or 0)) if dep_row else Decimal("0.00")
        if dep_doc > Decimal("0.00") and dep_base > Decimal("0.00"):
            dep_fx = (
                (dep_base / dep_doc).quantize(Decimal("0.00000001"), rounding=ROUND_HALF_UP)
                if order_curr != base_curr
                else Decimal("1.00000000")
            )
            await PostingEngine.create_journal(
                db,
                tenant_id=order_row["tenant_id"],
                actor=auth.role,
                entry_date=datetime.now(UTC).date(),
                currency=order_curr,
                description=f"Clear customer deposit against AR for {order_row['order_number']}",
                lines=(
                    {
                        "account_code": "212000",
                        "debit": dep_doc,
                        "credit": Decimal("0.00"),
                        "base_debit": dep_base,
                        "base_credit": Decimal("0.00"),
                        "description": f"Deposit cleared {order_row['order_number']}",
                    },
                    {
                        "account_id": str(ar_acc_id),
                        "debit": Decimal("0.00"),
                        "credit": dep_doc,
                        "base_debit": Decimal("0.00"),
                        "base_credit": dep_base,
                        "description": f"AR credited from deposit {order_row['order_number']}",
                    },
                ),
                status_target="posted",
                allow_control_accounts=True,
                source_type="order_deposit_clear",
                source_id=str(order_row["id"]),
                counterparty_type="client" if counterparty_ref else None,
                counterparty_ref=counterparty_ref,
                idempotency_key=f"order_deposit_clear:{order_row['id']}",
                fx_rate_to_base=dep_fx,
            )
            if order_curr != base_curr:
                hist_inv_base = convert_money(dep_doc, order_fx)
                if dep_base != hist_inv_base:
                    await PostingEngine.post_realized_fx_adjustment(
                        db,
                        tenant_id=order_row["tenant_id"],
                        partner_account_id=ar_acc_id,
                        source_type="order_deposit_clear_fx",
                        source_id=str(order_row["id"]),
                        entry_date=datetime.now(UTC).date(),
                        doc_currency=order_curr,
                        historical_base_amount=hist_inv_base,
                        settlement_base_amount=dep_base,
                        is_receivable=True,
                        counterparty_type="client" if counterparty_ref else None,
                        counterparty_ref=counterparty_ref,
                        actor=auth.role,
                    )
    await write_governance_audit(
        db,
        tenant_id=order_row["tenant_id"],
        entity_type="order",
        entity_id=str(order_row["id"]),
        action=f"order_status_{next_status}",
        actor=auth.role,
        notes=None,
        details={
            "order_number": order_row["order_number"],
            "previous_status": prev_status,
            "next_status": next_status,
        },
    )
    await notify_order_status_changed(
        db,
        tenant_id=order_row["tenant_id"],
        order_id=order_row["id"],
        order_number=str(order_row["order_number"]),
        status_value=next_status,
        portal_client_id=order_row.get("portal_client_id"),
    )
    if reserved_wh_id is not None and next_status in {"confirmed", "fulfilled"}:
        for item in items:
            if next_status == "fulfilled":
                dispatched_qty = Decimal(
                    str(
                        await db.scalar(
                            text(
                                """
                                SELECT COALESCE(-SUM(delta_on_hand), 0)
                                FROM stock_movements
                                WHERE order_id = :order_id AND part_id = :part_id
                                  AND movement_type = 'dispatch'
                                """
                            ),
                            {"order_id": order_row["id"], "part_id": item["part_id"]},
                        )
                        or 0
                    )
                )
                if dispatched_qty > 0:
                    continue
            stock_row = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT p.sku, p.reorder_qty,
                                   GREATEST(
                                       s.qty_on_hand - s.qty_reserved - s.qty_staged - COALESCE(s.qty_damaged, 0.000),
                                       0.000
                                   ) AS available_qty
                            FROM warehouse_stock s
                            JOIN spare_parts p ON p.id = s.part_id
                            WHERE s.tenant_id = :tenant_id
                              AND s.warehouse_id = :warehouse_id
                              AND s.part_id = :part_id
                            """
                        ),
                        {
                            "tenant_id": order_row["tenant_id"],
                            "warehouse_id": reserved_wh_id,
                            "part_id": item["part_id"],
                        },
                    )
                )
                .mappings()
                .first()
            )
            if stock_row:
                await notify_low_stock(
                    db,
                    tenant_id=order_row["tenant_id"],
                    part_id=item["part_id"],
                    sku=str(stock_row["sku"]),
                    available_qty=Decimal(str(stock_row["available_qty"])),
                    reorder_qty=Decimal(str(stock_row["reorder_qty"])),
                    previous_available_qty=(
                        Decimal(str(stock_row["available_qty"])) + Decimal(str(item["base_quantity"]))
                    ),
                )
    if commit:
        await db.commit()

    return OrderStatusOut(
        id=str(order_row["id"]),
        tenant_slug=order_row["tenant_slug"],
        order_number=order_row["order_number"],
        status=next_status,
        currency=order_row["currency"],
        total_amount=order_row["total_amount"],
        customer_name=order_row["customer_name"],
        customer_phone=order_row["customer_phone"],
        customer_city=order_row["customer_city"],
        notes=order_row["notes"],
        reserved_warehouse_id=str(reserved_wh_id) if reserved_wh_id else None,
    )


@router.patch(
    "/orders/{order_id}/status",
    response_model=OrderStatusOut,
    dependencies=[Depends(require_staff_token)],
)
async def transition_order_status(
    order_id: str,
    payload: OrderStatusIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> OrderStatusOut:
    return await _transition_order_status(order_id, payload, tenant_slug, auth, db, commit=True)


@router.post(
    "/orders/{order_id}/threads/attachment",
    response_model=ThreadMessageOut,
    status_code=status.HTTP_201_CREATED,
)
async def post_thread_with_attachment(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    file: Annotated[UploadFile, File(...)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    body: Annotated[str, Form()] = "Attached part photo",
) -> ThreadMessageOut:
    sender_role = "staff" if auth.role == "staff" else "seller"

    safe_tenant = validate_tenant_slug(tenant_slug)
    order_row = (
        (
            await db.execute(
                text(
                    """
                SELECT o.id, o.tenant_id
                FROM orders o
                JOIN tenants t ON t.id = o.tenant_id
                WHERE o.id::text = :order_id
                  AND t.slug = :tenant_slug
                  AND t.is_active = TRUE
                """
                ),
                {"order_id": order_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not order_row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order not found")

    payload = await file.read(MAX_IMAGE_BYTES + 1)
    _, ext = validate_and_detect_image(payload)

    tenant_dir = (settings.media_root / safe_tenant).resolve()
    tenant_dir.mkdir(parents=True, exist_ok=True)
    filename = build_storage_filename(ext)
    (tenant_dir / filename).write_bytes(payload)
    attachment_url = f"/api/v1/media/{safe_tenant}/{filename}"

    msg_id = uuid.uuid4()
    inserted = (
        (
            await db.execute(
                text(
                    """
                INSERT INTO order_thread_messages
                    (id, tenant_id, order_id, sender_role, body, attachment_url)
                VALUES
                    (:id, :tenant_id, :order_id, :sender_role, :body, :attachment_url)
                RETURNING
                    id::text AS id,
                    order_id::text AS order_id,
                    sender_role,
                    body,
                    attachment_url,
                    to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                """
                ),
                {
                    "id": msg_id,
                    "tenant_id": order_row["tenant_id"],
                    "order_id": order_row["id"],
                    "sender_role": sender_role,
                    "body": body.strip() or "Attached part photo",
                    "attachment_url": attachment_url,
                },
            )
        )
        .mappings()
        .one()
    )

    await db.commit()
    return ThreadMessageOut(**inserted)


class StagePickLineIn(BaseModel):
    part_id: str
    picked_qty: Decimal = Field(ge=Decimal("0"), allow_inf_nan=False)


class StagePickIn(BaseModel):
    warehouse_id: str | None = None
    pack_box_count: int | None = Field(default=None, ge=1, le=10000)
    short_pick_note: str | None = Field(default=None, max_length=1000)
    lines: list[StagePickLineIn] = Field(min_length=1)


class PodReturnLineIn(BaseModel):
    part_id: str
    returned_qty: Decimal = Field(gt=Decimal("0"), allow_inf_nan=False)
    restock_sellable: bool = True


class OrderPodIn(BaseModel):
    pod_status: Literal["delivered", "partial_return"]
    receiver_name: str = Field(min_length=1, max_length=160)
    note: str | None = Field(default=None, max_length=1000)
    warehouse_id: str | None = None
    returned_items: list[PodReturnLineIn] = Field(default_factory=list)


class OrderCreditMemoIn(BaseModel):
    amount: Decimal = Field(gt=Decimal("0"), le=MAX_MONEY_AMOUNT, allow_inf_nan=False)
    reason: str = Field(min_length=3, max_length=500)


@router.post("/orders/{order_id}/stage-pick", dependencies=[Depends(require_staff_token)])
async def stage_pick_order(
    order_id: str,
    payload: StagePickIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    order_row = (
        (
            await db.execute(
                text(
                    """
                    SELECT o.id, o.tenant_id, o.order_number, o.status::text AS status,
                           o.currency, COALESCE(o.fx_rate_to_base, 1.00000000) AS fx_rate_to_base,
                           o.reserved_warehouse_id, o.invoiced_at
                    FROM orders o
                    JOIN tenants t ON t.id = o.tenant_id
                    WHERE o.id::text = :oid AND t.slug = :slug AND t.is_active = TRUE
                    FOR UPDATE OF o
                    """
                ),
                {"oid": order_id, "slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not order_row:
        raise HTTPException(status_code=404, detail="Order not found")
    if order_row["status"] != "confirmed":
        raise HTTPException(status_code=409, detail="Only confirmed orders can be stage-picked")
    if order_row["invoiced_at"] is not None:
        raise HTTPException(status_code=409, detail="Order already invoiced; issue a credit memo instead")

    items = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, part_id, quantity,
                           COALESCE(NULLIF(base_quantity, 0), quantity) AS base_quantity,
                           COALESCE(pack_multiplier, 1.000) AS pack_multiplier,
                           unit_price, line_total,
                           COALESCE(tax_amount, 0.00) AS tax_amount,
                           COALESCE(core_deposit_unit, 0.00) AS core_deposit_unit,
                           COALESCE(core_deposit_total, 0.00) AS core_deposit_total
                    FROM order_items
                    WHERE order_id = :oid
                    """
                ),
                {"oid": order_row["id"]},
            )
        )
        .mappings()
        .all()
    )
    by_part = {str(it["part_id"]): it for it in items}
    picked_map: dict[str, Decimal] = {}
    for ln in payload.lines:
        pid = ln.part_id.strip()
        if pid not in by_part:
            raise HTTPException(status_code=404, detail=f"Part {pid} is not in order")
        picked_map[pid] = ln.picked_qty.quantize(Decimal("0.001"))

    short_picked = False
    new_subtotal = Decimal("0.00")
    new_tax_total = Decimal("0.00")
    new_core_total = Decimal("0.00")
    for it in items:
        pid_str = str(it["part_id"])
        orig_base = Decimal(str(it["base_quantity"])).quantize(Decimal("0.001"))
        picked = picked_map.get(pid_str, orig_base)
        if picked > orig_base:
            raise HTTPException(status_code=422, detail="picked_qty cannot exceed ordered base quantity")
        short_qty = (orig_base - picked).quantize(Decimal("0.001"))
        if short_qty > Decimal("0.000"):
            short_picked = True
            wh_id = payload.warehouse_id or order_row["reserved_warehouse_id"]
            stock = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT id, warehouse_id, qty_on_hand, qty_reserved, qty_staged,
                                   COALESCE(qty_damaged, 0.000) AS qty_damaged
                            FROM warehouse_stock
                            WHERE tenant_id = :tid AND part_id = :pid
                              AND (CAST(:wid AS VARCHAR) IS NULL OR warehouse_id::text = CAST(:wid AS VARCHAR))
                            ORDER BY qty_reserved DESC
                            LIMIT 1
                            FOR UPDATE
                            """
                        ),
                        {
                            "tid": order_row["tenant_id"],
                            "pid": it["part_id"],
                            "wid": str(wh_id) if wh_id else None,
                        },
                    )
                )
                .mappings()
                .first()
            )
            if stock:
                cur_res = Decimal(str(stock["qty_reserved"]))
                rel = min(cur_res, short_qty)
                new_res = max(Decimal("0.000"), cur_res - rel).quantize(Decimal("0.001"))
                await db.execute(
                    text("UPDATE warehouse_stock SET qty_reserved = :r, updated_at = now() WHERE id = :id"),
                    {"r": new_res, "id": stock["id"]},
                )
                await db.execute(
                    text(
                        """
                        INSERT INTO stock_movements (
                            id, tenant_id, warehouse_id, part_id, order_id, movement_type,
                            delta_on_hand, delta_reserved, qty_on_hand_after, qty_reserved_after,
                            delta_staged, qty_staged_after, delta_damaged, qty_damaged_after,
                            reference, actor, reason
                        )
                        VALUES (
                            :id, :tid, :wid, :pid, :oid, 'release',
                            0.000, :d_res, :oh, :r_after,
                            0.000, :st, 0.000, :dmg,
                            :ref, :actor, 'short_pick_release'
                        )
                        """
                    ),
                    {
                        "id": uuid.uuid4(),
                        "tid": order_row["tenant_id"],
                        "wid": stock["warehouse_id"],
                        "pid": it["part_id"],
                        "oid": order_row["id"],
                        "d_res": -rel,
                        "oh": stock["qty_on_hand"],
                        "r_after": new_res,
                        "st": stock["qty_staged"],
                        "dmg": stock["qty_damaged"],
                        "ref": f"order:{order_row['order_number']}",
                        "actor": auth.role,
                    },
                )
        pack_mult = Decimal(str(it["pack_multiplier"] or 1))
        new_qty = (picked / pack_mult).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)
        new_line_tot = (new_qty * Decimal(str(it["unit_price"]))).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
        orig_line_tax = Decimal(str(it["tax_amount"] or 0)).quantize(Decimal("0.01"))
        new_line_tax = (
            (orig_line_tax * (picked / orig_base)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if orig_base > 0 and orig_line_tax > 0
            else Decimal("0.00")
        )
        new_line_core = (picked * Decimal(str(it["core_deposit_unit"] or 0))).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
        new_subtotal += new_line_tot
        new_tax_total += new_line_tax
        new_core_total += new_line_core
        await db.execute(
            text(
                """
                UPDATE order_items
                SET picked_quantity = :pq,
                    quantity = :q,
                    base_quantity = :bq,
                    line_total = :lt,
                    tax_amount = :tax,
                    core_deposit_total = :ct
                WHERE id = :oi_id
                """
            ),
            {
                "pq": picked,
                "q": new_qty,
                "bq": picked,
                "lt": new_line_tot,
                "tax": new_line_tax,
                "ct": new_line_core,
                "oi_id": it["id"],
            },
        )

    order_fx = Decimal(str(order_row["fx_rate_to_base"] or 1))
    new_total = (new_subtotal + new_tax_total + new_core_total).quantize(Decimal("0.01"))
    new_base_tax = convert_money(new_tax_total, order_fx)
    new_base_total = convert_money(new_total, order_fx)
    await db.execute(
        text(
            """
            UPDATE orders
            SET subtotal_amount = :sub,
                tax_amount = :tax,
                base_tax_amount = :btax,
                total_amount = :tot,
                base_total_amount = :btot,
                core_deposit_total = :ctot,
                short_pick_flag = :sp,
                short_pick_note = COALESCE(:spn, short_pick_note),
                pack_box_count = COALESCE(:boxes, pack_box_count)
            WHERE id = :oid
            """
        ),
        {
            "sub": new_subtotal.quantize(Decimal("0.01")),
            "tax": new_tax_total.quantize(Decimal("0.01")),
            "btax": new_base_tax,
            "tot": new_total,
            "btot": new_base_total,
            "ctot": new_core_total.quantize(Decimal("0.01")),
            "sp": short_picked,
            "spn": payload.short_pick_note.strip() if payload.short_pick_note else None,
            "boxes": payload.pack_box_count,
            "oid": order_row["id"],
        },
    )
    await db.commit()
    return {
        "order_id": str(order_row["id"]),
        "order_number": order_row["order_number"],
        "short_pick_flag": short_picked,
        "total_amount": f"{new_total.quantize(Decimal('0.01'))}",
        "base_total_amount": f"{new_base_total}",
        "pack_box_count": payload.pack_box_count,
    }


@router.post("/orders/{order_id}/pod", dependencies=[Depends(require_staff_token)])
async def record_order_pod(
    order_id: str,
    payload: OrderPodIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    order_row = (
        (
            await db.execute(
                text(
                    """
                    SELECT o.id, o.tenant_id, o.order_number, o.status::text AS status,
                           o.currency, COALESCE(o.base_currency_code, t.default_currency, 'YER') AS base_currency_code,
                           COALESCE(o.fx_rate_to_base, 1.00000000) AS fx_rate_to_base,
                           o.portal_client_id, o.customer_phone, o.reserved_warehouse_id
                    FROM orders o
                    JOIN tenants t ON t.id = o.tenant_id
                    WHERE o.id::text = :oid AND t.slug = :slug AND t.is_active = TRUE
                    FOR UPDATE OF o
                    """
                ),
                {"oid": order_id, "slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not order_row:
        raise HTTPException(status_code=404, detail="Order not found")
    if order_row["status"] != "fulfilled":
        raise HTTPException(status_code=409, detail="POD requires an already fulfilled order")

    return_goods_credit_doc = Decimal("0.00")
    return_tax_credit_doc = Decimal("0.00")
    cogs_restore_base = Decimal("0.00")
    if payload.pod_status == "partial_return" and payload.returned_items:
        target_wh_id: uuid.UUID | None = None
        if payload.warehouse_id:
            wh_row = (
                await db.execute(
                    text("SELECT id FROM warehouses WHERE id::text = :wid AND tenant_id = :tid AND is_active = TRUE"),
                    {"wid": payload.warehouse_id.strip(), "tid": order_row["tenant_id"]},
                )
            ).mappings().first()
            if not wh_row:
                raise HTTPException(status_code=404, detail="Warehouse not found")
            target_wh_id = wh_row["id"]
        else:
            target_wh_id = order_row["reserved_warehouse_id"]
            if target_wh_id is None:
                target_wh_id = await db.scalar(
                    text("SELECT id FROM warehouses WHERE tenant_id = :tid AND is_active = TRUE ORDER BY code ASC LIMIT 1"),
                    {"tid": order_row["tenant_id"]},
                )

        items = (
            (
                await db.execute(
                    text(
                        """
                        SELECT oi.id, oi.part_id,
                               COALESCE(NULLIF(oi.base_quantity, 0), oi.quantity) AS base_quantity,
                               COALESCE(oi.delivered_quantity, COALESCE(NULLIF(oi.base_quantity, 0), oi.quantity)) AS deliverable_qty,
                               oi.line_total,
                               COALESCE(oi.tax_amount, 0.00) AS tax_amount,
                               COALESCE(oi.unit_cost_snapshot, p.unit_cost, 0.000000) AS unit_cost_snapshot
                        FROM order_items oi
                        JOIN spare_parts p ON p.id = oi.part_id
                        WHERE oi.order_id = :oid
                        """
                    ),
                    {"oid": order_row["id"]},
                )
            )
            .mappings()
            .all()
        )
        by_part = {str(it["part_id"]): it for it in items}
        for ret in payload.returned_items:
            it = by_part.get(ret.part_id.strip())
            if not it:
                raise HTTPException(status_code=404, detail=f"Part {ret.part_id} not in order")
            ret_qty = ret.returned_qty.quantize(Decimal("0.001"))
            orig_base = Decimal(str(it["base_quantity"]))
            deliverable = Decimal(str(it["deliverable_qty"]))
            if ret_qty > deliverable:
                raise HTTPException(status_code=409, detail="Return quantity exceeds delivered quantity")

            line_credit = (
                (Decimal(str(it["line_total"])) * (ret_qty / orig_base)).quantize(
                    Decimal("0.01"), rounding=ROUND_HALF_UP
                )
                if orig_base > 0
                else Decimal("0.00")
            )
            line_tax_credit = (
                (Decimal(str(it["tax_amount"] or 0)) * (ret_qty / orig_base)).quantize(
                    Decimal("0.01"), rounding=ROUND_HALF_UP
                )
                if orig_base > 0 and Decimal(str(it["tax_amount"] or 0)) > 0
                else Decimal("0.00")
            )
            return_goods_credit_doc += line_credit
            return_tax_credit_doc += line_tax_credit
            unit_cost_snap = Decimal(str(it["unit_cost_snapshot"] or 0))
            line_cost_base = (ret_qty * unit_cost_snap).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

            if target_wh_id is not None:
                await db.execute(
                    text(
                        """
                        INSERT INTO warehouse_stock (id, tenant_id, warehouse_id, part_id)
                        VALUES (:id, :tid, :wid, :pid)
                        ON CONFLICT (warehouse_id, part_id) DO NOTHING
                        """
                    ),
                    {
                        "id": uuid.uuid4(),
                        "tid": order_row["tenant_id"],
                        "wid": target_wh_id,
                        "pid": it["part_id"],
                    },
                )
                stock = (
                    (
                        await db.execute(
                            text(
                                """
                                SELECT id, qty_on_hand, qty_reserved, qty_staged,
                                       COALESCE(qty_damaged, 0.000) AS qty_damaged
                                FROM warehouse_stock
                                WHERE warehouse_id = :wid AND part_id = :pid
                                FOR UPDATE
                                """
                            ),
                            {"wid": target_wh_id, "pid": it["part_id"]},
                        )
                    )
                    .mappings()
                    .one()
                )
                if ret.restock_sellable:
                    await apply_wac_receipt(
                        db,
                        tenant_id=order_row["tenant_id"],
                        warehouse_id=target_wh_id,
                        part_id=it["part_id"],
                        accepted_base_qty=ret_qty,
                        added_cost_base=line_cost_base,
                    )
                    cogs_restore_base += line_cost_base
                    await db.execute(
                        text(
                            """
                            INSERT INTO stock_movements (
                                id, tenant_id, warehouse_id, part_id, order_id, movement_type,
                                delta_on_hand, delta_reserved, qty_on_hand_after, qty_reserved_after,
                                delta_staged, qty_staged_after, delta_damaged, qty_damaged_after,
                                unit_cost_snapshot, total_cost_delta, reference, actor, reason
                            )
                            VALUES (
                                :id, :tid, :wid, :pid, :oid, 'RETURN_IN',
                                :doh, 0.000, :oh_after, :res, 0.000, :st, 0.000, :dmg,
                                :ucs, :tcd, :ref, :actor, 'pod_partial_return_sellable'
                            )
                            """
                        ),
                        {
                            "id": uuid.uuid4(),
                            "tid": order_row["tenant_id"],
                            "wid": target_wh_id,
                            "pid": it["part_id"],
                            "oid": order_row["id"],
                            "doh": ret_qty,
                            "oh_after": Decimal(str(stock["qty_on_hand"])) + ret_qty,
                            "res": stock["qty_reserved"],
                            "st": stock["qty_staged"],
                            "dmg": stock["qty_damaged"],
                            "ucs": unit_cost_snap,
                            "tcd": line_cost_base,
                            "ref": f"pod:{order_row['order_number']}",
                            "actor": auth.role,
                        },
                    )
                else:
                    new_oh = (Decimal(str(stock["qty_on_hand"])) + ret_qty).quantize(Decimal("0.001"))
                    new_dmg = (Decimal(str(stock["qty_damaged"])) + ret_qty).quantize(Decimal("0.001"))
                    await db.execute(
                        text(
                            "UPDATE warehouse_stock SET qty_on_hand = :oh, qty_damaged = :dmg, updated_at = now() WHERE id = :id"
                        ),
                        {"oh": new_oh, "dmg": new_dmg, "id": stock["id"]},
                    )
                    await db.execute(
                        text(
                            """
                            INSERT INTO non_sellable_stock_items (
                                tenant_id, warehouse_id, part_id, bucket_state,
                                quantity, unit_cost_snapshot, notes
                            )
                            VALUES (:tid, :wid, :pid, 'QUARANTINE_INSPECT', :qty, :ucs, :notes)
                            """
                        ),
                        {
                            "tid": order_row["tenant_id"],
                            "wid": target_wh_id,
                            "pid": it["part_id"],
                            "qty": ret_qty,
                            "ucs": unit_cost_snap,
                            "notes": f"POD partial return ({order_row['order_number']})",
                        },
                    )
            await db.execute(
                text("UPDATE order_items SET delivered_quantity = :dq WHERE id = :oi_id"),
                {"dq": (deliverable - ret_qty).quantize(Decimal("0.001")), "oi_id": it["id"]},
            )

        order_curr = str(order_row["currency"]).strip().upper()
        base_curr = str(order_row["base_currency_code"] or "YER").strip().upper()
        order_fx = Decimal(str(order_row["fx_rate_to_base"] or 1))
        return_credit_doc = (return_goods_credit_doc + return_tax_credit_doc).quantize(Decimal("0.01"))
        if return_credit_doc > Decimal("0.00"):
            ar_acc_id, _ar_code, cref = await _resolve_order_ar_account(
                db,
                tenant_id=order_row["tenant_id"],
                portal_client_id=order_row["portal_client_id"],
                customer_phone=order_row["customer_phone"],
            )
            pod_lines: list[dict[str, object]] = []
            if return_goods_credit_doc > Decimal("0.00"):
                pod_lines.append(
                    {
                        "account_code": "412111",
                        "debit": return_goods_credit_doc,
                        "credit": Decimal("0.00"),
                        "description": f"Sales return {order_row['order_number']}",
                    }
                )
            if return_tax_credit_doc > Decimal("0.00"):
                pod_lines.append(
                    {
                        "account_code": "215111",
                        "debit": return_tax_credit_doc,
                        "credit": Decimal("0.00"),
                        "description": f"Output VAT return {order_row['order_number']}",
                    }
                )
            pod_lines.append(
                {
                    "account_id": str(ar_acc_id),
                    "debit": Decimal("0.00"),
                    "credit": return_credit_doc,
                    "description": f"AR credit {order_row['order_number']}",
                }
            )
            await PostingEngine.create_journal(
                db,
                tenant_id=order_row["tenant_id"],
                actor=auth.role,
                entry_date=datetime.now(UTC).date(),
                currency=order_curr,
                description=f"POD partial return credit for {order_row['order_number']}",
                lines=pod_lines,
                status_target="posted",
                allow_control_accounts=True,
                source_type="pod_partial_return",
                source_id=f"{order_row['id']}:{uuid.uuid4()}",
                counterparty_type="client" if cref else None,
                counterparty_ref=cref,
                fx_rate_to_base=order_fx,
            )
        if cogs_restore_base > Decimal("0.00"):
            await PostingEngine.create_journal(
                db,
                tenant_id=order_row["tenant_id"],
                actor=auth.role,
                entry_date=datetime.now(UTC).date(),
                currency=base_curr,
                description=f"Inventory restock on POD return {order_row['order_number']}",
                lines=(
                    {
                        "account_code": "114100",
                        "debit": cogs_restore_base,
                        "credit": Decimal("0.00"),
                        "description": f"Restock {order_row['order_number']}",
                    },
                    {
                        "account_code": "511111",
                        "debit": Decimal("0.00"),
                        "credit": cogs_restore_base,
                        "description": f"COGS reversal {order_row['order_number']}",
                    },
                ),
                status_target="posted",
                allow_control_accounts=True,
                source_type="pod_return_cogs",
                source_id=f"{order_row['id']}:{uuid.uuid4()}",
            )

    await db.execute(
        text(
            """
            UPDATE orders
            SET pod_status = :pod_status,
                pod_receiver_name = :receiver,
                pod_note = :note
            WHERE id = :oid
            """
        ),
        {
            "pod_status": payload.pod_status,
            "receiver": payload.receiver_name.strip(),
            "note": payload.note.strip() if payload.note else None,
            "oid": order_row["id"],
        },
    )
    await db.commit()
    return {
        "order_id": str(order_row["id"]),
        "pod_status": payload.pod_status,
        "pod_receiver_name": payload.receiver_name.strip(),
        "return_credit_amount": str(return_credit_doc),
        "cogs_restored_base": str(cogs_restore_base),
    }


@router.post("/orders/{order_id}/credit-memo", dependencies=[Depends(require_staff_token)])
async def create_order_credit_memo(
    order_id: str,
    payload: OrderCreditMemoIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    order_row = (
        (
            await db.execute(
                text(
                    """
                    SELECT o.id, o.tenant_id, o.order_number, o.status::text AS status,
                           o.currency, o.total_amount,
                           COALESCE(o.fx_rate_to_base, 1.00000000) AS fx_rate_to_base,
                           o.invoiced_at, o.portal_client_id, o.customer_phone
                    FROM orders o
                    JOIN tenants t ON t.id = o.tenant_id
                    WHERE o.id::text = :oid AND t.slug = :slug AND t.is_active = TRUE
                    FOR UPDATE OF o
                    """
                ),
                {"oid": order_id, "slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not order_row:
        raise HTTPException(status_code=404, detail="Order not found")
    if order_row["invoiced_at"] is None and order_row["status"] != "fulfilled":
        raise HTTPException(status_code=409, detail="Credit memo requires an invoiced/fulfilled order")

    amount = payload.amount.quantize(Decimal("0.01"))
    order_total = Decimal(str(order_row["total_amount"]))
    already_credited = Decimal(
        str(
            await db.scalar(
                text(
                    """
                    SELECT COALESCE(SUM(l.debit), 0)
                    FROM accounting_journal_entries e
                    JOIN accounting_journal_lines l ON l.tenant_id = e.tenant_id AND l.journal_entry_id = e.id
                    JOIN accounting_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE e.tenant_id = :tid
                      AND e.source_type IN ('order_credit_memo', 'pod_partial_return')
                      AND e.source_id LIKE :prefix
                      AND e.status = 'posted'
                      AND a.code = '412111'
                    """
                ),
                {"tid": order_row["tenant_id"], "prefix": f"{order_row['id']}%"},
            )
            or 0
        )
    )
    if already_credited + amount > order_total:
        raise HTTPException(status_code=409, detail="Credit memo exceeds remaining invoiced order total")

    ar_acc_id, _ar_code, cref = await _resolve_order_ar_account(
        db,
        tenant_id=order_row["tenant_id"],
        portal_client_id=order_row["portal_client_id"],
        customer_phone=order_row["customer_phone"],
    )
    order_fx = Decimal(str(order_row["fx_rate_to_base"] or 1))
    jid = await PostingEngine.create_journal(
        db,
        tenant_id=order_row["tenant_id"],
        actor=auth.role,
        entry_date=datetime.now(UTC).date(),
        currency=str(order_row["currency"]),
        description=f"Sales Credit Memo ({order_row['order_number']}): {payload.reason.strip()}",
        lines=(
            {
                "account_code": "412111",
                "debit": amount,
                "credit": Decimal("0.00"),
                "description": payload.reason.strip(),
            },
            {
                "account_id": str(ar_acc_id),
                "debit": Decimal("0.00"),
                "credit": amount,
                "description": f"AR credit memo {order_row['order_number']}",
            },
        ),
        status_target="posted",
        allow_control_accounts=True,
        source_type="order_credit_memo",
        source_id=f"{order_row['id']}:{uuid.uuid4()}",
        counterparty_type="client" if cref else None,
        counterparty_ref=cref,
        fx_rate_to_base=order_fx,
    )
    await db.commit()
    return {
        "order_id": str(order_row["id"]),
        "journal_entry_id": str(jid),
        "credit_amount": str(amount),
        "currency": str(order_row["currency"]),
    }
