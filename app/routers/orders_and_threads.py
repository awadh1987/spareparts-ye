from __future__ import annotations

import hashlib
import secrets
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import get_db, require_staff_token, require_tenant_id, validate_currency
from app.media import validate_tenant_slug
from app.notifications import notify_order_created

router = APIRouter(prefix="/api/v1", tags=["orders-and-threads"])

MAX_MONEY_AMOUNT = Decimal("999999999999.99")
MAX_ORDER_QTY = Decimal("999999999.999")


class OrderLineIn(BaseModel):
    part_id: str
    quantity: Decimal = Field(gt=Decimal("0"), le=MAX_ORDER_QTY, allow_inf_nan=False)


class CreateOrderIn(BaseModel):
    currency: str | None = Field(default=None, max_length=16)
    customer_name: str | None = Field(default=None, max_length=160)
    customer_phone: str | None = Field(default=None, max_length=64)
    customer_city: str | None = Field(default=None, max_length=100)
    notes: str | None = Field(default=None, max_length=2000)
    reserved_warehouse_id: str | None = Field(default=None, max_length=64)
    items: list[OrderLineIn] = Field(min_length=1)


class OrderOut(BaseModel):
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
                    o.total_amount::text AS total_amount,
                    o.customer_name,
                    o.customer_phone,
                    o.customer_city,
                    o.notes,
                    o.reserved_warehouse_id::text AS reserved_warehouse_id,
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
                    o.total_amount::text AS total_amount,
                    o.customer_name,
                    o.customer_phone,
                    o.customer_city,
                    o.notes,
                    o.reserved_warehouse_id::text AS reserved_warehouse_id,
                    w.code AS reserved_warehouse_code,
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
                    p.unit_label,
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
        total_amount=order_row["total_amount"],
        customer_name=order_row["customer_name"],
        customer_phone=order_row["customer_phone"],
        customer_city=order_row["customer_city"],
        notes=order_row["notes"],
        reserved_warehouse_id=order_row["reserved_warehouse_id"],
        reserved_warehouse_code=order_row["reserved_warehouse_code"],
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

    # Consolidate duplicate part_ids in cart while preserving order
    merged_quantities: dict[str, Decimal] = {}
    for line in payload.items:
        pid = line.part_id.strip()
        qty = line.quantity.quantize(Decimal("0.001"))
        next_qty = merged_quantities.get(pid, Decimal("0.000")) + qty
        if next_qty > MAX_ORDER_QTY:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Line item quantity exceeds maximum supported quantity",
            )
        merged_quantities[pid] = next_qty

    computed_total = Decimal("0.00")
    line_records: list[tuple[str, Decimal, Decimal, Decimal]] = []

    for part_id_key, qty in merged_quantities.items():
        part = (
            (
                await db.execute(
                    text(
                        """
                    SELECT id, unit_price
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

        unit_price = Decimal(str(part["unit_price"]))
        line_total = (qty * unit_price).quantize(Decimal("0.01"))
        computed_total += line_total
        if line_total > MAX_MONEY_AMOUNT or computed_total > MAX_MONEY_AMOUNT:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Order total exceeds maximum supported amount",
            )
        line_records.append((str(part["id"]), qty, unit_price, line_total))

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
                    id, tenant_id, order_number, status, currency, total_amount,
                    customer_name, customer_phone, customer_city, notes, reserved_warehouse_id,
                    buyer_access_token_hash
                )
                VALUES (
                    :id, :tenant_id, :order_number, 'submitted', :currency, :total_amount,
                    :customer_name, :customer_phone, :customer_city, :notes, :reserved_warehouse_id,
                    :buyer_access_token_hash
                )
                RETURNING to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                """
                ),
                {
                    "id": order_id,
                    "tenant_id": tenant_uuid,
                    "order_number": order_number,
                    "currency": currency,
                    "total_amount": computed_total.quantize(Decimal("0.01")),
                    "customer_name": customer_name,
                    "customer_phone": customer_phone,
                    "customer_city": customer_city,
                    "notes": notes,
                    "reserved_warehouse_id": reserved_wh_uuid,
                    "buyer_access_token_hash": access_token_hash,
                },
            )
        )
        .mappings()
        .one()
    )

    for part_uuid_str, qty, price, line_total in line_records:
        await db.execute(
            text(
                """
                INSERT INTO order_items (id, order_id, part_id, quantity, unit_price, line_total)
                VALUES (:id, :order_id, :part_id, :quantity, :unit_price, :line_total)
                """
            ),
            {
                "id": uuid.uuid4(),
                "order_id": order_id,
                "part_id": uuid.UUID(part_uuid_str),
                "quantity": qty,
                "unit_price": price,
                "line_total": line_total,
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
        total_amount=f"{computed_total.quantize(Decimal('0.01'))}",
        customer_name=customer_name,
        customer_phone=customer_phone,
        customer_city=customer_city,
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
