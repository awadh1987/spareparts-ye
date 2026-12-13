from __future__ import annotations

import hashlib
import secrets
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import convert_money, get_account_posted_base_balance, resolve_spot_fx_rate
from app.inventory import resolve_unit_conversion
from app.main import get_db, require_staff_token, require_tenant_id, validate_currency
from app.media import validate_tenant_slug
from app.notifications import notify_order_created
from app.tax_engine import compute_line_vat

router = APIRouter(prefix="/api/v1", tags=["orders-and-threads"])

MAX_MONEY_AMOUNT = Decimal("999999999999.99")
MAX_ORDER_QTY = Decimal("999999999.999")


class OrderLineIn(BaseModel):
    part_id: str
    quantity: Decimal = Field(gt=Decimal("0"), le=MAX_ORDER_QTY, allow_inf_nan=False)
    unit_label: str | None = Field(default=None, max_length=32)
    tax_code: str | None = Field(default=None, max_length=32)


class CreateOrderIn(BaseModel):
    currency: str | None = Field(default=None, max_length=16)
    customer_name: str | None = Field(default=None, max_length=160)
    customer_phone: str | None = Field(default=None, max_length=64)
    customer_city: str | None = Field(default=None, max_length=100)
    notes: str | None = Field(default=None, max_length=2000)
    reserved_warehouse_id: str | None = Field(default=None, max_length=64)
    portal_client_id: str | None = Field(default=None, max_length=64)
    tax_code: str | None = Field(default=None, max_length=32)
    items: list[OrderLineIn] = Field(min_length=1)


class OrderOut(BaseModel):
    id: str
    tenant_slug: str
    order_number: str
    status: str
    currency: str
    base_currency_code: str = "YER"
    fx_rate_to_base: str = "1.00000000"
    subtotal_amount: str = "0.00"
    tax_amount: str = "0.00"
    base_tax_amount: str = "0.00"
    tax_code: str | None = None
    total_amount: str
    base_total_amount: str = "0.00"
    core_deposit_total: str = "0.00"
    customer_name: str | None = None
    customer_phone: str | None = None
    customer_city: str | None = None
    portal_client_id: str | None = None
    notes: str | None = None
    reserved_warehouse_id: str | None = None
    invoiced_at: str | None = None
    short_pick_flag: bool = False
    short_pick_note: str | None = None
    pack_box_count: int | None = None
    pod_status: str | None = None
    pod_receiver_name: str | None = None
    pod_note: str | None = None
    item_count: int = 0
    created_at: str | None = None
    buyer_access_token: str | None = None


class OrderItemDetailOut(BaseModel):
    id: str
    part_id: str
    sku: str
    oem_part_number: str
    part_name: str
    unit_label: str
    pack_multiplier: str = "1.000"
    base_quantity: str = "0.000"
    picked_quantity: str | None = None
    delivered_quantity: str | None = None
    part_currency_code: str = "YER"
    fx_rate_part_to_order: str = "1.00000000"
    unit_cost_snapshot: str = "0.000000"
    core_deposit_unit: str = "0.00"
    core_deposit_total: str = "0.00"
    tax_code: str | None = None
    tax_rate_percent: str = "0.0000"
    tax_amount: str = "0.00"
    image_url: str | None = None
    quantity: str
    unit_price: str
    line_total: str


class OrderDetailOut(OrderOut):
    created_at: str
    reserved_warehouse_code: str | None = None
    items: list[OrderItemDetailOut] = Field(default_factory=list)


class PublicOrderVerifyOut(BaseModel):
    verified: bool = True
    order_id: str
    order_number: str
    tenant_slug: str
    tenant_name: str
    status: str
    currency: str
    total_amount: str
    item_count: int
    total_quantity: str
    created_at: str


class ThreadMessageIn(BaseModel):
    sender_role: str = Field(default="buyer", pattern="^(buyer|staff|seller)$")
    body: str = Field(min_length=1, max_length=4000)
    attachment_url: str | None = Field(default=None, max_length=500)


class PublicThreadMessageIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)
    attachment_url: str | None = Field(default=None, max_length=500)

    @field_validator("attachment_url")
    @classmethod
    def validate_attachment_url(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        cleaned = value.strip()
        parsed = urlsplit(cleaned)
        if (
            parsed.scheme == "https"
            and parsed.netloc
            or cleaned.startswith("/api/v1/media/")
            and not parsed.netloc
            and not parsed.scheme
        ):
            return cleaned
        raise ValueError("Attachment must use HTTPS or a local media URL")


class ThreadMessageOut(BaseModel):
    id: str
    order_id: str
    sender_role: str
    body: str
    attachment_url: str | None = None
    created_at: str


@router.get(
    "/orders",
    response_model=list[OrderOut],
    dependencies=[Depends(require_staff_token)],
)
async def list_orders(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = Query(default=50, ge=1, le=200),
) -> list[OrderOut]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT
                    o.id::text AS id,
                    t.slug AS tenant_slug,
                    o.order_number,
                    o.status::text AS status,
                    o.currency,
                    COALESCE(o.base_currency_code, t.default_currency, 'YER') AS base_currency_code,
                    COALESCE(o.fx_rate_to_base, 1.00000000)::numeric(18,8)::text AS fx_rate_to_base,
                    COALESCE(o.subtotal_amount, o.total_amount - COALESCE(o.core_deposit_total, 0.00))::numeric(14,2)::text AS subtotal_amount,
                    COALESCE(o.tax_amount, 0.00)::numeric(14,2)::text AS tax_amount,
                    COALESCE(o.base_tax_amount, 0.00)::numeric(14,2)::text AS base_tax_amount,
                    o.tax_code,
                    o.total_amount::text AS total_amount,
                    COALESCE(o.base_total_amount, o.total_amount)::numeric(14,2)::text AS base_total_amount,
                    COALESCE(o.core_deposit_total, 0.00)::numeric(14,2)::text AS core_deposit_total,
                    o.customer_name,
                    o.customer_phone,
                    o.customer_city,
                    o.portal_client_id::text AS portal_client_id,
                    o.notes,
                    o.reserved_warehouse_id::text AS reserved_warehouse_id,
                    CASE WHEN o.invoiced_at IS NOT NULL THEN
                        to_char(o.invoiced_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                    ELSE NULL END AS invoiced_at,
                    COALESCE(o.short_pick_flag, FALSE) AS short_pick_flag,
                    o.short_pick_note,
                    o.pack_box_count,
                    o.pod_status,
                    o.pod_receiver_name,
                    o.pod_note,
                    (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
                    to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                FROM orders o
                JOIN tenants t ON t.id = o.tenant_id
                WHERE t.slug = :tenant_slug AND t.is_active = TRUE
                ORDER BY o.created_at DESC
                LIMIT :limit
                """
                ),
                {"tenant_slug": safe_tenant, "limit": limit},
            )
        )
        .mappings()
        .all()
    )
    return [OrderOut(**row) for row in rows]


@router.get(
    "/orders/{order_id}",
    response_model=OrderDetailOut,
    dependencies=[Depends(require_staff_token)],
)
async def get_order_detail(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> OrderDetailOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    order_row = (
        (
            await db.execute(
                text(
                    """
                SELECT
                    o.id,
                    o.id::text AS id_str,
                    t.slug AS tenant_slug,
                    o.order_number,
                    o.status::text AS status,
                    o.currency,
                    COALESCE(o.base_currency_code, t.default_currency, 'YER') AS base_currency_code,
                    COALESCE(o.fx_rate_to_base, 1.00000000)::numeric(18,8)::text AS fx_rate_to_base,
                    COALESCE(o.subtotal_amount, o.total_amount - COALESCE(o.core_deposit_total, 0.00))::numeric(14,2)::text AS subtotal_amount,
                    COALESCE(o.tax_amount, 0.00)::numeric(14,2)::text AS tax_amount,
                    COALESCE(o.base_tax_amount, 0.00)::numeric(14,2)::text AS base_tax_amount,
                    o.tax_code,
                    o.total_amount::text AS total_amount,
                    COALESCE(o.base_total_amount, o.total_amount)::numeric(14,2)::text AS base_total_amount,
                    COALESCE(o.core_deposit_total, 0.00)::numeric(14,2)::text AS core_deposit_total,
                    o.customer_name,
                    o.customer_phone,
                    o.customer_city,
                    o.portal_client_id::text AS portal_client_id,
                    o.notes,
                    o.reserved_warehouse_id::text AS reserved_warehouse_id,
                    w.code AS reserved_warehouse_code,
                    CASE WHEN o.invoiced_at IS NOT NULL THEN
                        to_char(o.invoiced_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                    ELSE NULL END AS invoiced_at,
                    COALESCE(o.short_pick_flag, FALSE) AS short_pick_flag,
                    o.short_pick_note,
                    o.pack_box_count,
                    o.pod_status,
                    o.pod_receiver_name,
                    o.pod_note,
                    to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                FROM orders o
                JOIN tenants t ON t.id = o.tenant_id
                LEFT JOIN warehouses w ON w.id = o.reserved_warehouse_id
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
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Order not found for tenant",
        )

    item_rows = (
        (
            await db.execute(
                text(
                    """
                SELECT
                    oi.id::text AS id,
                    oi.part_id::text AS part_id,
                    p.sku,
                    p.oem_part_number,
                    p.name AS part_name,
                    COALESCE(NULLIF(oi.unit_label, ''), p.unit_label) AS unit_label,
                    COALESCE(oi.pack_multiplier, 1.000)::numeric(14,3)::text AS pack_multiplier,
                    COALESCE(NULLIF(oi.base_quantity, 0), oi.quantity)::numeric(14,3)::text AS base_quantity,
                    CASE WHEN oi.picked_quantity IS NOT NULL THEN oi.picked_quantity::numeric(14,3)::text ELSE NULL END AS picked_quantity,
                    CASE WHEN oi.delivered_quantity IS NOT NULL THEN oi.delivered_quantity::numeric(14,3)::text ELSE NULL END AS delivered_quantity,
                    COALESCE(oi.part_currency_code, p.currency) AS part_currency_code,
                    COALESCE(oi.fx_rate_part_to_order, 1.00000000)::numeric(18,8)::text AS fx_rate_part_to_order,
                    COALESCE(oi.unit_cost_snapshot, 0.000000)::numeric(18,6)::text AS unit_cost_snapshot,
                    COALESCE(oi.core_deposit_unit, 0.00)::numeric(14,2)::text AS core_deposit_unit,
                    COALESCE(oi.core_deposit_total, 0.00)::numeric(14,2)::text AS core_deposit_total,
                    oi.tax_code,
                    COALESCE(oi.tax_rate_percent, 0.0000)::numeric(8,4)::text AS tax_rate_percent,
                    COALESCE(oi.tax_amount, 0.00)::numeric(14,2)::text AS tax_amount,
                    p.image_url,
                    oi.quantity::numeric(14,3)::text AS quantity,
                    oi.unit_price::numeric(14,2)::text AS unit_price,
                    oi.line_total::numeric(14,2)::text AS line_total
                FROM order_items oi
                JOIN spare_parts p ON p.id = oi.part_id
                WHERE oi.order_id = :order_uuid
                ORDER BY p.sku ASC, oi.id ASC
                """
                ),
                {"order_uuid": order_row["id"]},
            )
        )
        .mappings()
        .all()
    )
    items = [OrderItemDetailOut(**r) for r in item_rows]
    return OrderDetailOut(
        id=order_row["id_str"],
        tenant_slug=order_row["tenant_slug"],
        order_number=order_row["order_number"],
        status=order_row["status"],
        currency=order_row["currency"],
        base_currency_code=order_row["base_currency_code"],
        fx_rate_to_base=order_row["fx_rate_to_base"],
        subtotal_amount=order_row["subtotal_amount"],
        tax_amount=order_row["tax_amount"],
        base_tax_amount=order_row["base_tax_amount"],
        tax_code=order_row["tax_code"],
        total_amount=order_row["total_amount"],
        base_total_amount=order_row["base_total_amount"],
        core_deposit_total=order_row["core_deposit_total"],
        customer_name=order_row["customer_name"],
        customer_phone=order_row["customer_phone"],
        customer_city=order_row["customer_city"],
        portal_client_id=order_row["portal_client_id"],
        notes=order_row["notes"],
        reserved_warehouse_id=order_row["reserved_warehouse_id"],
        reserved_warehouse_code=order_row["reserved_warehouse_code"],
        invoiced_at=order_row["invoiced_at"],
        short_pick_flag=order_row["short_pick_flag"],
        short_pick_note=order_row["short_pick_note"],
        pack_box_count=order_row["pack_box_count"],
        pod_status=order_row["pod_status"],
        pod_receiver_name=order_row["pod_receiver_name"],
        pod_note=order_row["pod_note"],
        item_count=len(items),
        created_at=order_row["created_at"],
        items=items,
    )


@router.get("/public/verify-order", response_model=PublicOrderVerifyOut)
async def public_verify_order(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    ref: str = Query(..., min_length=2, max_length=120),
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
) -> PublicOrderVerifyOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    if not x_portal_access_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Order access token required"
        )
    clean_ref = ref.strip()
    if not clean_ref:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Order reference is required",
        )

    row = (
        (
            await db.execute(
                text(
                    """
                SELECT
                    o.id::text AS order_id,
                    o.order_number,
                    t.slug AS tenant_slug,
                    COALESCE(b.brand_name_ar, t.name) AS tenant_name,
                    o.status::text AS status,
                    o.currency,
                    o.total_amount::numeric(14,2)::text AS total_amount,
                    (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
                    COALESCE(
                        (SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id),
                        0.000
                    )::numeric(14,3)::text AS total_quantity,
                    to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                FROM orders o
                JOIN tenants t ON t.id = o.tenant_id
                LEFT JOIN tenant_branding b ON b.tenant_id = t.id
                WHERE t.is_active = TRUE
                  AND (UPPER(o.order_number) = UPPER(:ref) OR o.id::text = :ref)
                  AND t.slug = :tenant_slug
                  AND o.buyer_access_token_hash = :token_hash
                ORDER BY o.created_at DESC
                LIMIT 1
                """
                ),
                {
                    "ref": clean_ref,
                    "tenant_slug": safe_tenant,
                    "token_hash": hashlib.sha256(x_portal_access_token.encode("utf-8")).hexdigest(),
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Order reference not found",
        )
    return PublicOrderVerifyOut(verified=True, **row)


@router.post("/orders", response_model=OrderOut, status_code=status.HTTP_201_CREATED)
async def create_order(
    payload: CreateOrderIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> OrderOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    access_token = secrets.token_urlsafe(32)
    access_token_hash = hashlib.sha256(access_token.encode("utf-8")).hexdigest()
    tenant_row = (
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

    if not tenant_row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")

    tenant_uuid = tenant_row["id"]
    currency = validate_currency(
        payload.currency,
        fallback=tenant_row["default_currency"] or "YER",
    )

    reserved_wh_uuid: uuid.UUID | None = None
    if payload.reserved_warehouse_id:
        wh_row = (
            (
                await db.execute(
                    text(
                        """
                    SELECT id
                    FROM warehouses
                    WHERE id::text = :wid AND tenant_id = :tid AND is_active = TRUE
                    """
                    ),
                    {"wid": payload.reserved_warehouse_id.strip(), "tid": tenant_uuid},
                )
            )
            .mappings()
            .first()
        )
        if not wh_row:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Warehouse not found for tenant",
            )
        reserved_wh_uuid = wh_row["id"]

    # Consolidate duplicate (part_id, unit_label) lines in cart while preserving order
    merged_lines: dict[tuple[str, str], tuple[str | None, Decimal, str | None]] = {}
    for line in payload.items:
        pid = line.part_id.strip()
        raw_ul = line.unit_label.strip() if line.unit_label and line.unit_label.strip() else None
        raw_tc = line.tax_code.strip().upper() if line.tax_code and line.tax_code.strip() else None
        key = (pid, (raw_ul or "").lower())
        qty = line.quantity.quantize(Decimal("0.001"))
        prev_ul, prev_qty, prev_tc = merged_lines.get(key, (raw_ul, Decimal("0.000"), raw_tc))
        next_qty = prev_qty + qty
        if next_qty > MAX_ORDER_QTY:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Line item quantity exceeds maximum supported quantity",
            )
        merged_lines[key] = (prev_ul or raw_ul, next_qty, prev_tc or raw_tc)

    portal_client_uuid: uuid.UUID | None = None
    client_row: Mapping[str, object] | None = None
    client_tax_exempt = False
    if payload.portal_client_id and payload.portal_client_id.strip():
        try:
            portal_client_uuid = uuid.UUID(payload.portal_client_id.strip())
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="Invalid portal_client_id") from exc
        client_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id, status, credit_status, credit_limit, currency,
                               coa_account_code, workshop_name, phone,
                               COALESCE(tax_exempt, FALSE) AS tax_exempt
                        FROM portal_clients
                        WHERE id = :cid AND store_slug = :slug
                        FOR UPDATE
                        """
                    ),
                    {"cid": portal_client_uuid, "slug": safe_tenant},
                )
            )
            .mappings()
            .first()
        )
        if not client_row:
            raise HTTPException(status_code=404, detail="Portal client not found in tenant")
        if str(client_row["status"]).upper() != "ACTIVE":
            raise HTTPException(status_code=409, detail="Portal client account is inactive")
        if str(client_row["credit_status"]).upper() != "APPROVED":
            raise HTTPException(status_code=409, detail="Portal client credit is not approved")
        client_tax_exempt = bool(client_row["tax_exempt"])

    default_sales_tax_code = await db.scalar(
        text("SELECT default_sales_tax_code FROM tenant_accounting_settings WHERE tenant_id = :tid"),
        {"tid": tenant_uuid},
    )

    base_curr = (tenant_row["default_currency"] or "YER").strip().upper()
    fx_order_to_base, fx_captured_at, _fx_src = await resolve_spot_fx_rate(
        db,
        tenant_id=tenant_uuid,
        from_currency=currency,
        to_currency=base_curr,
    )

    today_utc = datetime.now(UTC).date()
    computed_subtotal = Decimal("0.00")
    computed_tax = Decimal("0.00")
    total_core_deposit = Decimal("0.00")
    line_records: list[dict[str, object]] = []

    for (part_id_key, _ukey), (unit_lbl_in, qty, line_tax_in) in merged_lines.items():
        part = (
            (
                await db.execute(
                    text(
                        """
                    SELECT id, unit_price, currency,
                           COALESCE(core_deposit_amount, 0.00) AS core_deposit_amount,
                           tax_code, COALESCE(tax_exempt, FALSE) AS tax_exempt
                    FROM spare_parts
                    WHERE id::text = :part_id
                      AND tenant_id = :tenant_id
                      AND is_published = TRUE
                    """
                    ),
                    {"part_id": part_id_key, "tenant_id": tenant_uuid},
                )
            )
            .mappings()
            .first()
        )

        if not part:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Part {part_id_key} not found in tenant catalog",
            )

        base_qty, _base_unit, pack_mult, resolved_unit_lbl, tier_unit_price = (
            await resolve_unit_conversion(
                db,
                tenant_id=tenant_uuid,
                part_id=part["id"],
                quantity=qty,
                unit_label=unit_lbl_in,
            )
        )
        part_curr = str(part["currency"] or base_curr).strip().upper()
        fx_part_to_order, _p_cap, _p_src = await resolve_spot_fx_rate(
            db,
            tenant_id=tenant_uuid,
            from_currency=part_curr,
            to_currency=currency,
        )
        raw_part_unit_price = (
            Decimal(str(tier_unit_price))
            if tier_unit_price is not None
            else (Decimal(str(part["unit_price"])) * pack_mult).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
        )
        unit_price = convert_money(raw_part_unit_price, fx_part_to_order)
        line_total = (qty * unit_price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

        res_tax_code, tax_rate_pct, line_tax_amt = await compute_line_vat(
            db,
            tenant_id=tenant_uuid,
            line_subtotal=line_total,
            as_of_date=today_utc,
            line_tax_code=line_tax_in,
            doc_tax_code=payload.tax_code,
            part_tax_code=part["tax_code"],
            default_tax_code=default_sales_tax_code,
            is_exempt=client_tax_exempt or bool(part["tax_exempt"]),
        )

        raw_core_unit = Decimal(str(part["core_deposit_amount"] or 0))
        core_deposit_unit = (
            convert_money(raw_core_unit, fx_part_to_order)
            if raw_core_unit > 0
            else Decimal("0.00")
        )
        core_deposit_line = (
            (base_qty * core_deposit_unit).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if core_deposit_unit > 0
            else Decimal("0.00")
        )

        computed_subtotal += line_total
        computed_tax += line_tax_amt
        total_core_deposit += core_deposit_line
        computed_total = computed_subtotal + computed_tax + total_core_deposit
        if line_total > MAX_MONEY_AMOUNT or computed_total > MAX_MONEY_AMOUNT:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Order total exceeds maximum supported amount",
            )
        line_records.append(
            {
                "part_id": part["id"],
                "quantity": qty,
                "unit_price": unit_price,
                "line_total": line_total,
                "unit_label": resolved_unit_lbl,
                "pack_multiplier": pack_mult,
                "base_quantity": base_qty,
                "part_currency_code": part_curr,
                "fx_rate_part_to_order": fx_part_to_order,
                "core_deposit_unit": core_deposit_unit,
                "core_deposit_total": core_deposit_line,
                "tax_code": res_tax_code,
                "tax_rate_percent": tax_rate_pct,
                "tax_amount": line_tax_amt,
            }
        )

    computed_total = (computed_subtotal + computed_tax + total_core_deposit).quantize(Decimal("0.01"))
    base_tax_amount = convert_money(computed_tax, fx_order_to_base)
    base_total_amount = convert_money(computed_total, fx_order_to_base)
    doc_tax_code = (
        payload.tax_code.strip().upper()
        if payload.tax_code and payload.tax_code.strip()
        else (str(default_sales_tax_code).strip().upper() if default_sales_tax_code else None)
    )

    if portal_client_uuid is not None and client_row is not None:

        limit_raw = Decimal(str(client_row["credit_limit"] or 0))
        client_curr = str(client_row["currency"] or base_curr).strip().upper()
        fx_client_to_base, _c_cap, _c_src = await resolve_spot_fx_rate(
            db,
            tenant_id=tenant_uuid,
            from_currency=client_curr,
            to_currency=base_curr,
        )
        limit_base = convert_money(limit_raw, fx_client_to_base)
        ar_posted_base = Decimal("0.00")
        if client_row["coa_account_code"]:
            ar_acc_id = await db.scalar(
                text(
                    "SELECT id FROM accounting_accounts WHERE tenant_id = :tid AND code = :code"
                ),
                {"tid": tenant_uuid, "code": str(client_row["coa_account_code"])},
            )
            if ar_acc_id:
                ar_posted_base = await get_account_posted_base_balance(
                    db, tenant_id=tenant_uuid, account_id=ar_acc_id
                )
        uninvoiced_open_base = Decimal(
            str(
                await db.scalar(
                    text(
                        """
                        SELECT COALESCE(SUM(
                            CASE WHEN o.base_total_amount > 0 THEN o.base_total_amount
                                 ELSE ROUND(o.total_amount * COALESCE(o.fx_rate_to_base, 1), 2)
                            END
                        ), 0)
                        FROM orders o
                        WHERE o.tenant_id = :tid
                          AND o.portal_client_id = :cid
                          AND o.invoiced_at IS NULL
                          AND o.status::text IN ('draft', 'submitted', 'confirmed')
                        """
                    ),
                    {"tid": tenant_uuid, "cid": portal_client_uuid},
                )
                or 0
            )
        )
        exposure_base = max(Decimal("0.00"), ar_posted_base + uninvoiced_open_base)
        if exposure_base + base_total_amount > limit_base:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "credit_limit_exceeded",
                    "credit_limit_base": str(limit_base),
                    "current_exposure_base": str(exposure_base),
                    "order_base_amount": str(base_total_amount),
                },
            )

    order_id = uuid.uuid4()
    order_number = f"SP-{uuid.uuid4().hex[:8].upper()}"
    customer_name = payload.customer_name.strip() if payload.customer_name else None
    customer_phone = payload.customer_phone.strip() if payload.customer_phone else None
    customer_city = payload.customer_city.strip() if payload.customer_city else None
    notes = payload.notes.strip() if payload.notes else None
    created_ts = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")

    row_created = (
        (
            await db.execute(
                text(
                    """
                INSERT INTO orders (
                    id, tenant_id, order_number, status, currency, currency_code,
                    base_currency_code, fx_rate_to_base, fx_rate_captured_at,
                    subtotal_amount, tax_amount, base_tax_amount, tax_code,
                    total_amount, base_total_amount, core_deposit_total, portal_client_id,
                    customer_name, customer_phone, customer_city, notes, reserved_warehouse_id,
                    buyer_access_token_hash, accounting_date
                )
                VALUES (
                    :id, :tenant_id, :order_number, 'submitted', :currency, :currency_code,
                    :base_currency_code, :fx_rate_to_base, :fx_rate_captured_at,
                    :subtotal_amount, :tax_amount, :base_tax_amount, :tax_code,
                    :total_amount, :base_total_amount, :core_deposit_total, :portal_client_id,
                    :customer_name, :customer_phone, :customer_city, :notes, :reserved_warehouse_id,
                    :buyer_access_token_hash, :accounting_date
                )
                RETURNING to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                """
                ),
                {
                    "id": order_id,
                    "tenant_id": tenant_uuid,
                    "order_number": order_number,
                    "currency": currency,
                    "currency_code": currency,
                    "base_currency_code": base_curr,
                    "fx_rate_to_base": fx_order_to_base,
                    "fx_rate_captured_at": fx_captured_at,
                    "subtotal_amount": computed_subtotal.quantize(Decimal("0.01")),
                    "tax_amount": computed_tax.quantize(Decimal("0.01")),
                    "base_tax_amount": base_tax_amount,
                    "tax_code": doc_tax_code,
                    "total_amount": computed_total,
                    "base_total_amount": base_total_amount,
                    "core_deposit_total": total_core_deposit.quantize(Decimal("0.01")),
                    "portal_client_id": portal_client_uuid,
                    "customer_name": customer_name,
                    "customer_phone": customer_phone,
                    "customer_city": customer_city,
                    "notes": notes,
                    "reserved_warehouse_id": reserved_wh_uuid,
                    "buyer_access_token_hash": access_token_hash,
                    "accounting_date": today_utc,
                },
            )
        )
        .mappings()
        .one()
    )

    for rec in line_records:
        await db.execute(
            text(
                """
                INSERT INTO order_items (
                    id, order_id, part_id, quantity, unit_price, line_total,
                    unit_label, pack_multiplier, base_quantity,
                    part_currency_code, fx_rate_part_to_order,
                    core_deposit_unit, core_deposit_total,
                    tax_code, tax_rate_percent, tax_amount
                )
                VALUES (
                    :id, :order_id, :part_id, :quantity, :unit_price, :line_total,
                    :unit_label, :pack_multiplier, :base_quantity,
                    :part_currency_code, :fx_rate_part_to_order,
                    :core_deposit_unit, :core_deposit_total,
                    :tax_code, :tax_rate_percent, :tax_amount
                )
                """
            ),
            {
                "id": uuid.uuid4(),
                "order_id": order_id,
                **rec,
            },
        )

    await notify_order_created(
        db,
        tenant_id=tenant_uuid,
        order_id=order_id,
        order_number=order_number,
    )
    await db.commit()
    return OrderOut(
        id=str(order_id),
        tenant_slug=safe_tenant,
        order_number=order_number,
        status="submitted",
        currency=currency,
        base_currency_code=base_curr,
        fx_rate_to_base=f"{fx_order_to_base}",
        subtotal_amount=f"{computed_subtotal.quantize(Decimal('0.01'))}",
        tax_amount=f"{computed_tax.quantize(Decimal('0.01'))}",
        base_tax_amount=f"{base_tax_amount}",
        tax_code=doc_tax_code,
        total_amount=f"{computed_total}",
        base_total_amount=f"{base_total_amount}",
        core_deposit_total=f"{total_core_deposit.quantize(Decimal('0.01'))}",
        customer_name=customer_name,
        customer_phone=customer_phone,
        customer_city=customer_city,
        portal_client_id=str(portal_client_uuid) if portal_client_uuid else None,
        notes=notes,
        reserved_warehouse_id=str(reserved_wh_uuid) if reserved_wh_uuid else None,
        item_count=len(line_records),
        created_at=row_created["created_at"] or created_ts,
        buyer_access_token=access_token,
    )


@router.get(
    "/orders/{order_id}/threads",
    response_model=list[ThreadMessageOut],
    dependencies=[Depends(require_staff_token)],
)
async def list_order_threads(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[ThreadMessageOut]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT
                    m.id::text AS id,
                    m.order_id::text AS order_id,
                    m.sender_role,
                    m.body,
                    m.attachment_url,
                    to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                FROM order_thread_messages m
                JOIN orders o ON o.id = m.order_id
                JOIN tenants t ON t.id = o.tenant_id
                WHERE o.id::text = :order_id
                  AND t.slug = :tenant_slug
                ORDER BY m.created_at ASC
                """
                ),
                {"order_id": order_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .all()
    )
    return [ThreadMessageOut(**row) for row in rows]


@router.post(
    "/orders/{order_id}/threads",
    response_model=ThreadMessageOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_staff_token)],
)
async def post_order_thread_message(
    order_id: str,
    payload: ThreadMessageIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ThreadMessageOut:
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
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Order not found for tenant",
        )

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
                    "sender_role": payload.sender_role,
                    "body": payload.body.strip(),
                    "attachment_url": payload.attachment_url,
                },
            )
        )
        .mappings()
        .one()
    )

    await db.commit()
    return ThreadMessageOut(**inserted)


async def _public_order_for_token(
    order_id: str,
    tenant_slug: str,
    access_token: str | None,
    db: AsyncSession,
) -> Mapping[str, object]:
    if not access_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Order access token required",
        )
    safe_tenant = validate_tenant_slug(tenant_slug)
    row = (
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
                      AND o.buyer_access_token_hash = :token_hash
                    """
                ),
                {
                    "order_id": order_id,
                    "tenant_slug": safe_tenant,
                    "token_hash": hashlib.sha256(access_token.encode("utf-8")).hexdigest(),
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Order not found for tenant",
        )
    return row


@router.get(
    "/public/portal/orders/{order_id}/threads",
    response_model=list[ThreadMessageOut],
)
async def list_public_order_threads(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
) -> list[ThreadMessageOut]:
    await _public_order_for_token(order_id, tenant_slug, x_portal_access_token, db)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT
                        m.id::text AS id,
                        m.order_id::text AS order_id,
                        m.sender_role,
                        m.body,
                        m.attachment_url,
                        to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                    FROM order_thread_messages m
                    WHERE m.order_id::text = :order_id
                    ORDER BY m.created_at ASC
                    """
                ),
                {"order_id": order_id},
            )
        )
        .mappings()
        .all()
    )
    return [ThreadMessageOut(**row) for row in rows]


@router.post(
    "/public/portal/orders/{order_id}/threads",
    response_model=ThreadMessageOut,
    status_code=status.HTTP_201_CREATED,
)
async def post_public_order_thread_message(
    order_id: str,
    payload: PublicThreadMessageIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
) -> ThreadMessageOut:
    order_row = await _public_order_for_token(order_id, tenant_slug, x_portal_access_token, db)
    inserted = (
        (
            await db.execute(
                text(
                    """
                    INSERT INTO order_thread_messages
                        (id, tenant_id, order_id, sender_role, body, attachment_url)
                    VALUES
                        (:id, :tenant_id, :order_id, 'buyer', :body, :attachment_url)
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
                    "id": uuid.uuid4(),
                    "tenant_id": order_row["tenant_id"],
                    "order_id": order_row["id"],
                    "body": payload.body.strip(),
                    "attachment_url": payload.attachment_url,
                },
            )
        )
        .mappings()
        .one()
    )
    await db.commit()
    return ThreadMessageOut(**inserted)
