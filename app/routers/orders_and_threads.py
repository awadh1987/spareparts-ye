from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import get_db, require_tenant_id
from app.media import validate_tenant_slug

router = APIRouter(prefix="/api/v1", tags=["orders-and-threads"])


class OrderLineIn(BaseModel):
    part_id: str
    quantity: Decimal = Field(gt=Decimal("0"))


class CreateOrderIn(BaseModel):
    currency: str = Field(default="YER", min_length=3, max_length=8)
    items: list[OrderLineIn] = Field(min_length=1)


class OrderOut(BaseModel):
    id: str
    tenant_slug: str
    order_number: str
    status: str
    currency: str
    total_amount: str


class ThreadMessageIn(BaseModel):
    sender_role: str = Field(default="buyer", pattern="^(buyer|staff|seller)$")
    body: str = Field(min_length=1, max_length=4000)
    attachment_url: str | None = Field(default=None, max_length=500)


class ThreadMessageOut(BaseModel):
    id: str
    order_id: str
    sender_role: str
    body: str
    attachment_url: str | None = None
    created_at: str


@router.get("/orders", response_model=list[OrderOut])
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
                    o.total_amount::text AS total_amount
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


@router.post("/orders", response_model=OrderOut, status_code=status.HTTP_201_CREATED)
async def create_order(
    payload: CreateOrderIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> OrderOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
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
    computed_total = Decimal("0.00")
    line_records: list[tuple[str, Decimal, Decimal, Decimal]] = []

    for line in payload.items:
        part = (
            (
                await db.execute(
                    text(
                        """
                    SELECT id, unit_price
                    FROM spare_parts
                    WHERE id::text = :part_id AND tenant_id = :tenant_id
                    """
                    ),
                    {"part_id": line.part_id, "tenant_id": tenant_uuid},
                )
            )
            .mappings()
            .first()
        )

        if not part:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Part {line.part_id} not found in tenant catalog",
            )

        unit_price = Decimal(str(part["unit_price"]))
        line_total = (line.quantity * unit_price).quantize(Decimal("0.01"))
        computed_total += line_total
        line_records.append((str(part["id"]), line.quantity, unit_price, line_total))

    order_id = uuid.uuid4()
    order_number = f"SP-{uuid.uuid4().hex[:8].upper()}"
    currency = (payload.currency or tenant_row["default_currency"] or "YER").upper()

    await db.execute(
        text(
            """
            INSERT INTO orders (id, tenant_id, order_number, status, currency, total_amount)
            VALUES (:id, :tenant_id, :order_number, 'submitted', :currency, :total_amount)
            """
        ),
        {
            "id": order_id,
            "tenant_id": tenant_uuid,
            "order_number": order_number,
            "currency": currency,
            "total_amount": computed_total.quantize(Decimal("0.01")),
        },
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

    await db.commit()
    return OrderOut(
        id=str(order_id),
        tenant_slug=safe_tenant,
        order_number=order_number,
        status="submitted",
        currency=currency,
        total_amount=f"{computed_total.quantize(Decimal('0.01'))}",
    )


@router.get("/orders/{order_id}/threads", response_model=list[ThreadMessageOut])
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
