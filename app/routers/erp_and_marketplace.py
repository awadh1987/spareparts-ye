from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.governance_audit import write_governance_audit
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
    currency: str | None = Field(default="YER", max_length=16)
    unit_price: Decimal = Field(
        ge=Decimal("0.00"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    warranty_notes: str | None = Field(default=None, max_length=2000)
    is_published: bool = True


class PartUpdateIn(BaseModel):
    oem_part_number: str | None = Field(default=None, min_length=2, max_length=96)
    brand: str | None = Field(default=None, max_length=96)
    name: str | None = Field(default=None, min_length=2, max_length=220)
    vertical: str | None = None
    condition_grade: str | None = None
    unit_label: str | None = Field(default=None, min_length=1, max_length=32)
    currency: str | None = Field(default=None, max_length=16)
    unit_price: Decimal | None = Field(
        default=None,
        ge=Decimal("0.00"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    warranty_notes: str | None = Field(default=None, max_length=2000)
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
    currency: str
    unit_price: str
    warranty_notes: str | None = None
    image_url: str | None = None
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
    row = (
        (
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
                     :unit_label, :currency, :unit_price, :warranty_notes, :is_published)
                RETURNING
                    id::text AS id, sku, oem_part_number, brand, name,
                    vertical::text AS vertical, condition_grade::text AS condition_grade,
                    unit_label, currency, unit_price::text AS unit_price,
                    warranty_notes, image_url, is_published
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
                    "currency": currency,
                    "unit_price": payload.unit_price.quantize(Decimal("0.01")),
                    "warranty_notes": payload.warranty_notes.strip()
                    if payload.warranty_notes
                    else None,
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
                (id, tenant_id, part_id, unit_label, base_unit_label, pack_multiplier, is_default)
            VALUES
                (:id, :tenant_id, :part_id, :unit_label, 'piece', 1.000, TRUE)
            """
        ),
        {
            "id": uuid.uuid4(),
            "tenant_id": tenant["id"],
            "part_id": part_id,
            "unit_label": payload.unit_label.strip(),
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
    next_warranty = (
        payload.warranty_notes.strip()
        if payload.warranty_notes is not None
        else existing["warranty_notes"]
    )
    next_published = (
        payload.is_published if payload.is_published is not None else bool(existing["is_published"])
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
                    currency = :currency,
                    unit_price = :unit_price,
                    warranty_notes = :warranty_notes,
                    is_published = :is_published,
                    updated_at = now()
                WHERE id = :id
                RETURNING
                    id::text AS id, sku, oem_part_number, brand, name,
                    vertical::text AS vertical, condition_grade::text AS condition_grade,
                    unit_label, currency, unit_price::text AS unit_price,
                    warranty_notes, image_url, is_published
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
                    "currency": next_currency,
                    "unit_price": next_price,
                    "warranty_notes": next_warranty,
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
            SET unit_label = :unit_label
            WHERE part_id = :part_id AND is_default = TRUE
            """
        ),
        {"unit_label": next_unit, "part_id": existing["id"]},
    )
    await db.commit()
    return PartDetailOut(tenant_slug=safe_tenant, **row)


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
                    SELECT part_id, quantity
                    FROM order_items
                    WHERE order_id = :oid
                    ORDER BY part_id ASC, id ASC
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
                              AND (s.qty_on_hand - s.qty_reserved - s.qty_staged) >= oi.quantity
                            GROUP BY w.id, w.code
                            HAVING COUNT(DISTINCT oi.part_id) = :distinct_parts
                            ORDER BY SUM(s.qty_on_hand - s.qty_reserved - s.qty_staged) DESC,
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
            qty = Decimal(str(item["quantity"])).quantize(Decimal("0.001"))
            if explicit_wh_id is not None:
                stock = (
                    (
                        await db.execute(
                            text(
                                """
                                SELECT s.id, s.warehouse_id, s.qty_on_hand, s.qty_reserved, s.qty_staged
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
                                SELECT s.id, s.warehouse_id, s.qty_on_hand, s.qty_reserved, s.qty_staged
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
                                SELECT s.id, s.warehouse_id, s.qty_on_hand, s.qty_reserved, s.qty_staged
                                FROM warehouse_stock s
                                JOIN warehouses w ON w.id = s.warehouse_id
                                WHERE s.tenant_id = :tid
                                  AND s.part_id = :pid
                                  AND w.is_active = TRUE
                                ORDER BY
                                    (s.qty_on_hand - s.qty_reserved - s.qty_staged) DESC,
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
                        delta_staged, qty_staged_after, reference, actor, reason
                    )
                    VALUES (
                        :id, :tid, :wid, :pid, :oid, 'reserve',
                        0.000, :d_res, :oh_after, :res_after,
                        0.000, :staged_after, :reference, :actor, :reason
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
                    "reference": f"order:{order_row['order_number']}",
                    "actor": auth.role,
                    "reason": f"order_confirm:{order_row['order_number']}",
                },
            )

    elif next_status == "fulfilled" and prev_status == "confirmed":
        for item in items:
            qty = Decimal(str(item["quantity"])).quantize(Decimal("0.001"))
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
                            SELECT s.id, s.warehouse_id, s.qty_on_hand, s.qty_reserved, s.qty_staged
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
            if not stock or Decimal(str(stock["qty_on_hand"])) < qty:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Insufficient on-hand stock to fulfill order",
                )

            cur_res = Decimal(str(stock["qty_reserved"])).quantize(Decimal("0.001"))
            released = min(cur_res, qty)
            new_on_hand = (Decimal(str(stock["qty_on_hand"])) - qty).quantize(Decimal("0.001"))
            new_res = max(Decimal("0.000"), cur_res - released).quantize(Decimal("0.001"))
            await db.execute(
                text(
                    """
                    UPDATE warehouse_stock
                    SET qty_on_hand = :oh, qty_reserved = :res, updated_at = now()
                    WHERE id = :id
                    """
                ),
                {"id": stock["id"], "oh": new_on_hand, "res": new_res},
            )
            if reserved_wh_id is None:
                reserved_wh_id = stock["warehouse_id"]

            await db.execute(
                text(
                    """
                    INSERT INTO stock_movements (
                        id, tenant_id, warehouse_id, part_id, order_id, movement_type,
                        delta_on_hand, delta_reserved, qty_on_hand_after, qty_reserved_after,
                        delta_staged, qty_staged_after, reference, actor, reason
                    )
                    VALUES (
                        :id, :tid, :wid, :pid, :oid, 'fulfill',
                        :d_oh, :d_res, :oh_after, :res_after,
                        0.000, :staged_after, :reference, :actor, :reason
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
                    "reference": f"order:{order_row['order_number']}",
                    "actor": auth.role,
                    "reason": f"order_fulfill:{order_row['order_number']}",
                },
            )

    elif next_status == "cancelled" and prev_status == "confirmed":
        for item in items:
            qty = Decimal(str(item["quantity"])).quantize(Decimal("0.001"))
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
                reserved_warehouse_id = :reserved_warehouse_id
            WHERE id = :id
            """
        ),
        {
            "id": order_row["id"],
            "next_status": next_status,
            "reserved_warehouse_id": reserved_wh_id,
        },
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
                                   s.qty_on_hand - s.qty_reserved - s.qty_staged AS available_qty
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
                        Decimal(str(stock_row["available_qty"])) + Decimal(str(item["quantity"]))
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
