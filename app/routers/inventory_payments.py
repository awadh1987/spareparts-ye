from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    PostingEngine,
    account_ids_by_code,
    convert_money,
    ensure_default_accounts,
    get_tenant_base_currency,
    post_payment_journal,
    provision_subledger_account,
    resolve_spot_fx_rate,
)
from app.governance_audit import write_governance_audit
from app.inventory import (
    apply_wac_receipt,
    compute_wac_issue_cost,
    quantity_in_base_units,
)
from app.main import (
    AuthVerifyOut,
    get_db,
    require_staff_token,
    require_tenant_id,
    validate_currency,
)
from app.media import validate_tenant_slug
from app.notifications import notify_low_stock, notify_payment_event
from app.routers.orders_and_threads import _public_order_for_token

router = APIRouter(prefix="/api/v1", tags=["inventory-and-payments"])

MAX_STOCK_QTY = Decimal("99999999999.999")
MAX_PAYMENT_AMOUNT = Decimal("999999999999.99")
PAYMENT_METHODS = {
    "kuraimi",
    "jawali",
    "onecash",
    "jeeb",
    "bank_transfer",
    "cash",
    "wallet_other",
}


class InventoryBucketOut(BaseModel):
    tenant_slug: str
    warehouse_id: str
    warehouse_code: str
    warehouse_name: str
    part_id: str
    sku: str
    part_name: str
    unit_label: str
    base_unit_label: str
    pack_multiplier: str
    reorder_qty: str
    on_hand_qty: str
    reserved_qty: str
    staged_qty: str
    damaged_qty: str = "0.000"
    available_qty: str
    unit_cost_avg: str = "0.000000"
    total_cost_value: str = "0.00"


class UnitTierIn(BaseModel):
    unit_label: str = Field(min_length=1, max_length=32)
    base_unit_label: str = Field(min_length=1, max_length=32)
    pack_multiplier: Decimal = Field(gt=Decimal("0"), le=MAX_STOCK_QTY, allow_inf_nan=False)
    unit_price: Decimal | None = Field(default=None, ge=Decimal("0"), le=MAX_PAYMENT_AMOUNT, allow_inf_nan=False)


class UnitTierOut(BaseModel):
    id: str
    part_id: str
    unit_label: str
    base_unit_label: str
    pack_multiplier: str
    unit_price: str | None = None
    is_default: bool


class StockTransferIn(BaseModel):
    part_id: str
    source_warehouse_id: str
    destination_warehouse_id: str
    quantity: Decimal = Field(gt=Decimal("0"), le=MAX_STOCK_QTY, allow_inf_nan=False)
    unit_label: str | None = Field(default=None, max_length=32)
    source_bin: str | None = Field(default=None, max_length=64)
    destination_bin: str | None = Field(default=None, max_length=64)
    reference: str | None = Field(default=None, max_length=128)


class OrderStockActionIn(BaseModel):
    order_id: str
    part_id: str
    warehouse_id: str
    quantity: Decimal = Field(gt=Decimal("0"), le=MAX_STOCK_QTY, allow_inf_nan=False)
    unit_label: str | None = Field(default=None, max_length=32)
    bin_code: str | None = Field(default=None, max_length=64)
    reference: str | None = Field(default=None, max_length=128)


class StockMovementOut(BaseModel):
    id: str
    tenant_slug: str
    warehouse_id: str
    warehouse_code: str
    part_id: str
    sku: str
    order_id: str | None
    movement_type: str
    delta_on_hand: str
    delta_reserved: str
    delta_staged: str
    delta_damaged: str = "0.000"
    qty_on_hand_after: str
    qty_reserved_after: str
    qty_staged_after: str
    qty_damaged_after: str = "0.000"
    unit_cost_snapshot: str = "0.000000"
    total_cost_delta: str = "0.00"
    from_bin: str | None
    to_bin: str | None
    reference: str | None
    actor: str | None
    reason: str | None
    created_at: str


class PaymentCreateIn(BaseModel):
    order_id: str | None = None
    invoice_ref: str | None = Field(default=None, min_length=1, max_length=120)
    subscription_ref: str | None = Field(default=None, min_length=1, max_length=120)
    amount: Decimal = Field(gt=Decimal("0"), le=MAX_PAYMENT_AMOUNT, allow_inf_nan=False)
    currency: str = Field(default="YER", max_length=8)
    payment_method: str = Field(min_length=2, max_length=32)
    transaction_ref: str = Field(min_length=2, max_length=120)
    proof_url: str | None = Field(default=None, max_length=500)
    notes: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def require_single_reference(self) -> PaymentCreateIn:
        if (
            sum(
                value is not None
                for value in (self.order_id, self.invoice_ref, self.subscription_ref)
            )
            != 1
        ):
            raise ValueError("Provide exactly one of order_id, invoice_ref, or subscription_ref")
        return self


class PortalPaymentIn(BaseModel):
    amount: Decimal = Field(gt=Decimal("0"), le=MAX_PAYMENT_AMOUNT, allow_inf_nan=False)
    currency: str = Field(max_length=8)
    payment_method: str = Field(min_length=2, max_length=32)
    transaction_ref: str = Field(min_length=2, max_length=120)
    proof_url: str | None = Field(default=None, max_length=500)
    notes: str | None = Field(default=None, max_length=2000)


class PaymentSettleIn(BaseModel):
    notes: str | None = Field(default=None, max_length=2000)


class PaymentRefundIn(BaseModel):
    amount: Decimal = Field(gt=Decimal("0"), le=MAX_PAYMENT_AMOUNT, allow_inf_nan=False)
    transaction_ref: str = Field(min_length=2, max_length=120)
    notes: str = Field(min_length=2, max_length=2000)


class PaymentOut(BaseModel):
    id: str
    tenant_slug: str
    order_id: str | None
    order_number: str | None
    parent_payment_id: str | None
    kind: str
    invoice_ref: str | None
    subscription_ref: str | None
    amount: str
    currency: str
    base_currency_code: str = "YER"
    fx_rate_to_base: str = "1.00000000"
    base_amount: str = "0.00"
    realized_fx_gain_loss_base: str = "0.00"
    payment_method: str
    transaction_ref: str
    proof_url: str | None
    status: str
    notes: str | None
    created_by: str
    created_at: str
    settled_by: str | None
    settled_at: str | None


class PortalPaymentOut(BaseModel):
    id: str
    order_id: str | None
    kind: str
    amount: str
    currency: str
    payment_method: str
    transaction_ref: str
    status: str
    created_at: str
    settled_at: str | None


class PaymentSummaryOut(BaseModel):
    order_id: str
    currency: str
    total_amount: str
    settled_amount: str
    balance_due: str
    payments: list[PaymentOut]


def _uuid(value: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Invalid {label}",
        ) from exc


async def _tenant(db: AsyncSession, slug: str) -> Mapping[str, object]:
    safe_slug = validate_tenant_slug(slug)
    row = (
        (
            await db.execute(
                text("SELECT id, slug FROM tenants WHERE slug = :slug AND is_active = TRUE"),
                {"slug": safe_slug},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return row


async def _part(db: AsyncSession, tenant_id: object, part_id: str) -> Mapping[str, object]:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, sku, name, unit_label, base_unit_label, pack_multiplier, reorder_qty
                    FROM spare_parts
                    WHERE id::text = :part_id AND tenant_id = :tenant_id
                    """
                ),
                {"part_id": part_id, "tenant_id": tenant_id},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Part not found in tenant")
    return row


async def _warehouse(
    db: AsyncSession, tenant_id: object, warehouse_id: str
) -> Mapping[str, object]:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, code, name FROM warehouses
                    WHERE id::text = :warehouse_id AND tenant_id = :tenant_id AND is_active = TRUE
                    """
                ),
                {"warehouse_id": warehouse_id, "tenant_id": tenant_id},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Active warehouse not found in tenant")
    return row


async def _locked_stock(
    db: AsyncSession, *, tenant_id: object, warehouse_id: object, part_id: object
) -> Mapping[str, object]:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, qty_on_hand, qty_reserved, qty_staged,
                           COALESCE(qty_damaged, 0.000) AS qty_damaged,
                           COALESCE(unit_cost_avg, 0.000000) AS unit_cost_avg,
                           COALESCE(total_cost_value, 0.00) AS total_cost_value
                    FROM warehouse_stock
                    WHERE tenant_id = :tenant_id AND warehouse_id = :warehouse_id AND part_id = :part_id
                    FOR UPDATE
                    """
                ),
                {"tenant_id": tenant_id, "warehouse_id": warehouse_id, "part_id": part_id},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(
            status_code=404, detail="No stock bucket exists for this part and warehouse"
        )
    return row


async def _insert_movement(
    db: AsyncSession,
    *,
    tenant_id: object,
    warehouse_id: object,
    part_id: object,
    movement_type: str,
    on_hand: Decimal,
    reserved: Decimal,
    staged: Decimal,
    after_on_hand: Decimal,
    after_reserved: Decimal,
    after_staged: Decimal,
    actor: str,
    damaged: Decimal = Decimal("0.000"),
    after_damaged: Decimal = Decimal("0.000"),
    unit_cost_snapshot: Decimal = Decimal("0.000000"),
    total_cost_delta: Decimal = Decimal("0.00"),
    order_id: object | None = None,
    from_bin: str | None = None,
    to_bin: str | None = None,
    reference: str | None = None,
    reason: str | None = None,
) -> uuid.UUID:
    mv_id = uuid.uuid4()
    await db.execute(
        text(
            """
            INSERT INTO stock_movements (
                id, tenant_id, warehouse_id, part_id, order_id, movement_type,
                delta_on_hand, delta_reserved, qty_on_hand_after, qty_reserved_after,
                delta_staged, qty_staged_after, delta_damaged, qty_damaged_after,
                unit_cost_snapshot, total_cost_delta, from_bin, to_bin, reference, actor, reason
            )
            VALUES (
                :id, :tenant_id, :warehouse_id, :part_id, :order_id, :movement_type,
                :on_hand, :reserved, :after_on_hand, :after_reserved,
                :staged, :after_staged, :damaged, :after_damaged,
                :unit_cost_snapshot, :total_cost_delta, :from_bin, :to_bin, :reference, :actor, :reason
            )
            """
        ),
        {
            "id": mv_id,
            "tenant_id": tenant_id,
            "warehouse_id": warehouse_id,
            "part_id": part_id,
            "order_id": order_id,
            "movement_type": movement_type,
            "on_hand": on_hand,
            "reserved": reserved,
            "after_on_hand": after_on_hand,
            "after_reserved": after_reserved,
            "staged": staged,
            "after_staged": after_staged,
            "damaged": damaged,
            "after_damaged": after_damaged,
            "unit_cost_snapshot": unit_cost_snapshot,
            "total_cost_delta": total_cost_delta,
            "from_bin": from_bin,
            "to_bin": to_bin,
            "reference": reference,
            "actor": actor,
            "reason": reason,
        },
    )
    return mv_id


async def _emit_stock_alert(
    db: AsyncSession,
    *,
    tenant_id: object,
    part: Mapping[str, object],
    before: Decimal,
    after: Decimal,
) -> None:
    threshold = Decimal(str(part["reorder_qty"]))
    if before > threshold >= after:
        await notify_low_stock(
            db,
            tenant_id=tenant_id,
            part_id=part["id"],
            sku=str(part["sku"]),
            available_qty=after,
            reorder_qty=threshold,
        )


@router.get("/inventory", response_model=list[InventoryBucketOut])
async def list_inventory(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    warehouse_id: str | None = Query(default=None),
    part_id: str | None = Query(default=None),
) -> list[InventoryBucketOut]:
    tenant = await _tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT t.slug AS tenant_slug, w.id::text AS warehouse_id,
                           w.code AS warehouse_code, w.name AS warehouse_name,
                           p.id::text AS part_id, p.sku, p.name AS part_name, p.unit_label,
                           p.base_unit_label, p.pack_multiplier::text AS pack_multiplier,
                           p.reorder_qty::text AS reorder_qty,
                           s.qty_on_hand::text AS on_hand_qty,
                           s.qty_reserved::text AS reserved_qty,
                           s.qty_staged::text AS staged_qty,
                           COALESCE(s.qty_damaged, 0.000)::text AS damaged_qty,
                           GREATEST(
                               s.qty_on_hand - s.qty_reserved - s.qty_staged - COALESCE(s.qty_damaged, 0.000),
                               0.000
                           )::text AS available_qty,
                           COALESCE(s.unit_cost_avg, 0.000000)::text AS unit_cost_avg,
                           COALESCE(s.total_cost_value, 0.00)::text AS total_cost_value
                    FROM warehouse_stock s
                    JOIN warehouses w ON w.id = s.warehouse_id
                    JOIN spare_parts p ON p.id = s.part_id
                    JOIN tenants t ON t.id = s.tenant_id
                    WHERE s.tenant_id = :tenant_id
                      AND (CAST(:warehouse_id AS VARCHAR) IS NULL OR w.id::text = :warehouse_id)
                      AND (CAST(:part_id AS VARCHAR) IS NULL OR p.id::text = :part_id)
                    ORDER BY w.code, p.sku
                    """
                ),
                {
                    "tenant_id": tenant["id"],
                    "warehouse_id": warehouse_id,
                    "part_id": part_id,
                },
            )
        )
        .mappings()
        .all()
    )
    return [InventoryBucketOut(**row) for row in rows]


@router.get("/parts/{part_id}/unit-tiers", response_model=list[UnitTierOut])
async def list_part_unit_tiers(
    part_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[UnitTierOut]:
    tenant = await _tenant(db, tenant_slug)
    await _part(db, tenant["id"], part_id)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, part_id::text AS part_id, unit_label,
                           base_unit_label, pack_multiplier::text AS pack_multiplier,
                           CASE WHEN unit_price IS NOT NULL THEN unit_price::text ELSE NULL END AS unit_price,
                           is_default
                    FROM part_unit_tiers WHERE tenant_id = :tenant_id AND part_id::text = :part_id
                    ORDER BY is_default DESC, pack_multiplier, unit_label
                    """
                ),
                {"tenant_id": tenant["id"], "part_id": part_id},
            )
        )
        .mappings()
        .all()
    )
    return [UnitTierOut(**row) for row in rows]


@router.post(
    "/parts/{part_id}/unit-tiers",
    response_model=UnitTierOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_part_unit_tier(
    part_id: str,
    payload: UnitTierIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> UnitTierOut:
    tenant = await _tenant(db, tenant_slug)
    part = await _part(db, tenant["id"], part_id)
    if payload.base_unit_label.strip() != str(part["base_unit_label"]):
        raise HTTPException(status_code=422, detail="Tier base unit must match the part base unit")
    multiplier = payload.pack_multiplier.quantize(Decimal("0.001"))
    if multiplier < Decimal("0.001"):
        raise HTTPException(status_code=422, detail="Pack multiplier rounds to zero")
    tier_id = uuid.uuid4()
    row = (
        (
            await db.execute(
                text(
                    """
                    INSERT INTO part_unit_tiers
                        (id, tenant_id, part_id, unit_label, base_unit_label, pack_multiplier, unit_price)
                    VALUES
                        (:id, :tenant_id, :part_id, :unit_label, :base_unit_label, :multiplier, :unit_price)
                    ON CONFLICT (part_id, unit_label) DO NOTHING
                    RETURNING id::text AS id, part_id::text AS part_id, unit_label,
                              base_unit_label, pack_multiplier::text AS pack_multiplier,
                              CASE WHEN unit_price IS NOT NULL THEN unit_price::text ELSE NULL END AS unit_price,
                              is_default
                    """
                ),
                {
                    "id": tier_id,
                    "tenant_id": tenant["id"],
                    "part_id": _uuid(part_id, "part ID"),
                    "unit_label": payload.unit_label.strip(),
                    "base_unit_label": payload.base_unit_label.strip(),
                    "multiplier": multiplier,
                    "unit_price": payload.unit_price.quantize(Decimal("0.01"))
                    if payload.unit_price is not None
                    else None,
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=409, detail="Unit tier already exists")
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="part_unit_tier",
        entity_id=str(tier_id),
        action="unit_tier_created",
        actor=auth.role,
        notes=None,
        details={
            "part_id": part_id,
            "unit_label": payload.unit_label,
            "multiplier": str(multiplier),
        },
    )
    await db.commit()
    return UnitTierOut(**row)


@router.get("/stock/movements", response_model=list[StockMovementOut])
async def list_stock_movements(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    warehouse_id: str | None = None,
    part_id: str | None = None,
    limit: int = Query(default=100, ge=1, le=500),
) -> list[StockMovementOut]:
    tenant = await _tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT m.id::text AS id, t.slug AS tenant_slug,
                           m.warehouse_id::text AS warehouse_id, w.code AS warehouse_code,
                           m.part_id::text AS part_id, p.sku, m.order_id::text AS order_id,
                           m.movement_type, m.delta_on_hand::text AS delta_on_hand,
                           m.delta_reserved::text AS delta_reserved,
                           m.delta_staged::text AS delta_staged,
                           COALESCE(m.delta_damaged, 0.000)::text AS delta_damaged,
                           m.qty_on_hand_after::text AS qty_on_hand_after,
                           m.qty_reserved_after::text AS qty_reserved_after,
                           m.qty_staged_after::text AS qty_staged_after,
                           COALESCE(m.qty_damaged_after, 0.000)::text AS qty_damaged_after,
                           COALESCE(m.unit_cost_snapshot, 0.000000)::text AS unit_cost_snapshot,
                           COALESCE(m.total_cost_delta, 0.00)::text AS total_cost_delta,
                           m.from_bin, m.to_bin, m.reference, m.actor, m.reason,
                           to_char(m.created_at AT TIME ZONE 'UTC',
                                   'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                    FROM stock_movements m
                    JOIN tenants t ON t.id = m.tenant_id
                    JOIN warehouses w ON w.id = m.warehouse_id
                    JOIN spare_parts p ON p.id = m.part_id
                    WHERE m.tenant_id = :tenant_id
                      AND (CAST(:warehouse_id AS VARCHAR) IS NULL OR m.warehouse_id::text = :warehouse_id)
                      AND (CAST(:part_id AS VARCHAR) IS NULL OR m.part_id::text = :part_id)
                    ORDER BY m.created_at DESC, m.id DESC
                    LIMIT :limit
                    """
                ),
                {
                    "tenant_id": tenant["id"],
                    "warehouse_id": warehouse_id,
                    "part_id": part_id,
                    "limit": limit,
                },
            )
        )
        .mappings()
        .all()
    )
    return [StockMovementOut(**row) for row in rows]


@router.post("/stock/transfers", status_code=status.HTTP_201_CREATED)
async def transfer_stock(
    payload: StockTransferIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, str]:
    tenant = await _tenant(db, tenant_slug)
    if payload.source_warehouse_id == payload.destination_warehouse_id:
        raise HTTPException(status_code=422, detail="Source and destination warehouses must differ")
    part = await _part(db, tenant["id"], payload.part_id)
    source = await _warehouse(db, tenant["id"], payload.source_warehouse_id)
    destination = await _warehouse(db, tenant["id"], payload.destination_warehouse_id)
    quantity, base_unit = await quantity_in_base_units(
        db,
        tenant_id=tenant["id"],
        part_id=part["id"],
        quantity=payload.quantity,
        unit_label=payload.unit_label,
    )
    for warehouse in sorted((source, destination), key=lambda row: str(row["id"])):
        await db.execute(
            text(
                """
                INSERT INTO warehouse_stock (id, tenant_id, warehouse_id, part_id)
                VALUES (:id, :tenant_id, :warehouse_id, :part_id)
                ON CONFLICT (warehouse_id, part_id) DO NOTHING
                """
            ),
            {
                "id": uuid.uuid4(),
                "tenant_id": tenant["id"],
                "warehouse_id": warehouse["id"],
                "part_id": part["id"],
            },
        )
    buckets = {}
    for warehouse in sorted((source, destination), key=lambda row: str(row["id"])):
        buckets[warehouse["id"]] = await _locked_stock(
            db, tenant_id=tenant["id"], warehouse_id=warehouse["id"], part_id=part["id"]
        )
    source_stock = buckets[source["id"]]
    source_on_hand = Decimal(str(source_stock["qty_on_hand"]))
    source_reserved = Decimal(str(source_stock["qty_reserved"]))
    source_staged = Decimal(str(source_stock["qty_staged"]))
    source_damaged = Decimal(str(source_stock["qty_damaged"] or 0))
    source_available = source_on_hand - source_reserved - source_staged - source_damaged
    if quantity > source_available:
        raise HTTPException(status_code=409, detail="Insufficient available stock to transfer")
    destination_stock = buckets[destination["id"]]
    destination_on_hand = Decimal(str(destination_stock["qty_on_hand"]))
    destination_reserved = Decimal(str(destination_stock["qty_reserved"]))
    destination_staged = Decimal(str(destination_stock["qty_staged"]))
    destination_damaged = Decimal(str(destination_stock["qty_damaged"] or 0))
    new_source = source_on_hand - quantity
    new_destination = destination_on_hand + quantity
    if new_destination > MAX_STOCK_QTY:
        raise HTTPException(status_code=422, detail="Destination stock exceeds supported maximum")
    unit_cost_snap, transfer_cost_base, new_source_val = compute_wac_issue_cost(
        stock_row=source_stock,
        issue_base_qty=quantity,
        new_qty_on_hand=new_source,
    )
    await db.execute(
        text(
            "UPDATE warehouse_stock SET qty_on_hand = :qty, total_cost_value = :val, updated_at = now() WHERE id = :id"
        ),
        {"qty": new_source, "val": new_source_val, "id": source_stock["id"]},
    )
    if transfer_cost_base > Decimal("0.00"):
        await db.execute(
            text("UPDATE warehouse_stock SET qty_on_hand = qty_on_hand, updated_at = now() WHERE id = :id"),
            {"id": destination_stock["id"]},
        )
        await apply_wac_receipt(
            db,
            tenant_id=tenant["id"],
            warehouse_id=destination["id"],
            part_id=part["id"],
            accepted_base_qty=quantity,
            added_cost_base=transfer_cost_base,
        )
    else:
        await db.execute(
            text("UPDATE warehouse_stock SET qty_on_hand = :qty, updated_at = now() WHERE id = :id"),
            {"qty": new_destination, "id": destination_stock["id"]},
        )
    reference = (payload.reference or f"transfer:{uuid.uuid4().hex[:12]}").strip()
    common = {
        "tenant_id": tenant["id"],
        "part_id": part["id"],
        "actor": auth.role,
        "from_bin": payload.source_bin,
        "to_bin": payload.destination_bin,
        "reference": reference,
        "reason": "warehouse_transfer",
    }
    await _insert_movement(
        db,
        warehouse_id=source["id"],
        movement_type="transfer_out",
        on_hand=-quantity,
        reserved=Decimal("0"),
        staged=Decimal("0"),
        after_on_hand=new_source,
        after_reserved=source_reserved,
        after_staged=source_staged,
        after_damaged=source_damaged,
        unit_cost_snapshot=unit_cost_snap,
        total_cost_delta=-transfer_cost_base,
        **common,
    )
    await _insert_movement(
        db,
        warehouse_id=destination["id"],
        movement_type="transfer_in",
        on_hand=quantity,
        reserved=Decimal("0"),
        staged=Decimal("0"),
        after_on_hand=new_destination,
        after_reserved=destination_reserved,
        after_staged=destination_staged,
        after_damaged=destination_damaged,
        unit_cost_snapshot=unit_cost_snap,
        total_cost_delta=transfer_cost_base,
        **common,
    )
    await _emit_stock_alert(
        db,
        tenant_id=tenant["id"],
        part=part,
        before=source_available,
        after=new_source - source_reserved - source_staged - source_damaged,
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="stock_transfer",
        entity_id=reference,
        action="stock_transferred",
        actor=auth.role,
        notes=reference,
        details={
            "part_id": payload.part_id,
            "quantity": str(quantity),
            "base_unit_label": base_unit,
            "source_warehouse_id": str(source["id"]),
            "destination_warehouse_id": str(destination["id"]),
        },
    )
    await db.commit()
    return {
        "reference": reference,
        "quantity": str(quantity),
        "base_unit_label": base_unit,
        "source_available_qty": str(new_source - source_reserved - source_staged),
        "destination_on_hand_qty": str(new_destination),
    }


async def _order_stock_movement(
    *,
    payload: OrderStockActionIn,
    tenant_slug: str,
    auth: AuthVerifyOut,
    db: AsyncSession,
    dispatch: bool,
) -> dict[str, str]:
    tenant = await _tenant(db, tenant_slug)
    order_id = _uuid(payload.order_id, "order ID")
    part_id = _uuid(payload.part_id, "part ID")
    warehouse = await _warehouse(db, tenant["id"], payload.warehouse_id)
    quantity, base_unit = await quantity_in_base_units(
        db,
        tenant_id=tenant["id"],
        part_id=part_id,
        quantity=payload.quantity,
        unit_label=payload.unit_label,
    )
    order = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, status::text AS status, order_number
                    FROM orders
                    WHERE id = :order_id AND tenant_id = :tenant_id
                    FOR UPDATE
                    """
                ),
                {"order_id": order_id, "tenant_id": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="Order not found in tenant")
    if order["status"] != "confirmed":
        raise HTTPException(
            status_code=409, detail="Only confirmed orders may be staged or dispatched"
        )
    line = await db.scalar(
        text("SELECT quantity FROM order_items WHERE order_id = :order_id AND part_id = :part_id"),
        {"order_id": order_id, "part_id": part_id},
    )
    if line is None:
        raise HTTPException(status_code=404, detail="Part is not included in this order")
    stock = await _locked_stock(
        db, tenant_id=tenant["id"], warehouse_id=warehouse["id"], part_id=part_id
    )
    on_hand = Decimal(str(stock["qty_on_hand"]))
    reserved = Decimal(str(stock["qty_reserved"]))
    staged = Decimal(str(stock["qty_staged"]))
    reserved_for_order = await db.scalar(
        text(
            """
            SELECT COALESCE(SUM(delta_reserved), 0)
            FROM stock_movements
            WHERE order_id = :order_id AND warehouse_id = :warehouse_id
              AND part_id = :part_id
            """
        ),
        {"order_id": order_id, "warehouse_id": warehouse["id"], "part_id": part_id},
    )
    staged_for_order = await db.scalar(
        text(
            """
            SELECT COALESCE(SUM(delta_staged), 0)
            FROM stock_movements
            WHERE order_id = :order_id AND warehouse_id = :warehouse_id
              AND part_id = :part_id
            """
        ),
        {"order_id": order_id, "warehouse_id": warehouse["id"], "part_id": part_id},
    )
    order_reserved = Decimal(str(reserved_for_order or 0))
    order_staged = Decimal(str(staged_for_order or 0))
    damaged = Decimal(str(stock["qty_damaged"] or 0))
    reference = (payload.reference or f"{order['order_number']}").strip()
    unit_cost_snap = Decimal(str(stock["unit_cost_avg"] or 0))
    issue_cost_base = Decimal("0.00")
    if dispatch:
        if quantity > order_staged or quantity > staged or (on_hand - quantity) < (reserved + damaged):
            raise HTTPException(status_code=409, detail="Dispatch quantity exceeds staged stock")
        new_on_hand = on_hand - quantity
        new_staged = staged - quantity
        unit_cost_snap, issue_cost_base, new_total_val = compute_wac_issue_cost(
            stock_row=stock,
            issue_base_qty=quantity,
            new_qty_on_hand=new_on_hand,
        )
        await db.execute(
            text(
                """
                UPDATE warehouse_stock
                SET qty_on_hand = :on_hand,
                    qty_staged = :staged,
                    total_cost_value = :total_val,
                    updated_at = now()
                WHERE id = :id
                """
            ),
            {"on_hand": new_on_hand, "staged": new_staged, "total_val": new_total_val, "id": stock["id"]},
        )
        if unit_cost_snap > Decimal("0.000000"):
            await db.execute(
                text(
                    """
                    UPDATE order_items
                    SET unit_cost_snapshot = :ucs
                    WHERE order_id = :order_id AND part_id = :part_id
                    """
                ),
                {"ucs": unit_cost_snap, "order_id": order_id, "part_id": part_id},
            )
        movement_type = "dispatch"
        delta_on_hand, delta_reserved, delta_staged = -quantity, Decimal("0"), -quantity
    else:
        if quantity > order_reserved or quantity > reserved:
            raise HTTPException(status_code=409, detail="Stage quantity exceeds order reservations")
        new_reserved = reserved - quantity
        new_staged = staged + quantity
        await db.execute(
            text(
                """
                UPDATE warehouse_stock
                SET qty_reserved = :reserved, qty_staged = :staged, updated_at = now()
                WHERE id = :id
                """
            ),
            {"reserved": new_reserved, "staged": new_staged, "id": stock["id"]},
        )
        new_on_hand = on_hand
        movement_type = "stage"
        delta_on_hand, delta_reserved, delta_staged = (
            Decimal("0"),
            -quantity,
            quantity,
        )
    mv_id = await _insert_movement(
        db,
        tenant_id=tenant["id"],
        warehouse_id=warehouse["id"],
        part_id=part_id,
        order_id=order_id,
        movement_type=movement_type,
        on_hand=delta_on_hand,
        reserved=delta_reserved,
        staged=delta_staged,
        after_on_hand=new_on_hand,
        after_reserved=reserved - quantity if not dispatch else reserved,
        after_staged=new_staged,
        after_damaged=damaged,
        unit_cost_snapshot=unit_cost_snap,
        total_cost_delta=-issue_cost_base if dispatch else Decimal("0.00"),
        from_bin=payload.bin_code if dispatch else None,
        to_bin=payload.bin_code if not dispatch else None,
        reference=reference,
        actor=auth.role,
        reason="outbound_dispatch" if dispatch else "outbound_stage",
    )
    if dispatch and issue_cost_base > Decimal("0.00"):
        base_curr = await get_tenant_base_currency(db, tenant["id"])
        await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=auth.role,
            entry_date=datetime.now(UTC).date(),
            currency=base_curr,
            description=f"COGS dispatch for {order['order_number']}",
            lines=(
                {
                    "account_code": "511111",
                    "debit": issue_cost_base,
                    "credit": Decimal("0.00"),
                    "description": f"COGS for order {order['order_number']}",
                },
                {
                    "account_code": "114100",
                    "debit": Decimal("0.00"),
                    "credit": issue_cost_base,
                    "description": f"Inventory issued for {order['order_number']}",
                },
            ),
            status_target="posted",
            allow_control_accounts=True,
            source_type="stock_dispatch",
            source_id=f"{order_id}:{part_id}:{mv_id}",
            idempotency_key=f"dispatch_cogs:{order_id}:{part_id}:{mv_id}",
        )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="stock_dispatch" if dispatch else "stock_stage",
        entity_id=str(order_id),
        action="stock_dispatched" if dispatch else "stock_staged",
        actor=auth.role,
        notes=reference,
        details={"part_id": payload.part_id, "quantity": str(quantity), "unit": base_unit},
    )
    await db.commit()
    return {
        "order_id": str(order_id),
        "movement_type": movement_type,
        "quantity": str(quantity),
        "base_unit_label": base_unit,
        "on_hand_qty": str(new_on_hand),
        "reserved_qty": str(reserved - quantity if not dispatch else reserved),
        "staged_qty": str(new_staged),
    }


@router.post("/stock/stage")
async def stage_order_stock(
    payload: OrderStockActionIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, str]:
    return await _order_stock_movement(
        payload=payload, tenant_slug=tenant_slug, auth=auth, db=db, dispatch=False
    )


@router.post("/stock/dispatch")
async def dispatch_order_stock(
    payload: OrderStockActionIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, str]:
    return await _order_stock_movement(
        payload=payload, tenant_slug=tenant_slug, auth=auth, db=db, dispatch=True
    )


def _validate_payment_method(method: str) -> str:
    cleaned = method.strip().lower()
    if cleaned not in PAYMENT_METHODS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "invalid_payment_method", "allowed": sorted(PAYMENT_METHODS)},
        )
    return cleaned


def _validate_proof_url(proof_url: str | None, tenant_slug: str) -> str | None:
    if proof_url is None or not proof_url.strip():
        return None
    cleaned = proof_url.strip()
    parsed = urlsplit(cleaned)
    if (
        parsed.scheme == "https"
        and parsed.hostname
        and not parsed.username
        and not parsed.password
        and not any(character.isspace() for character in cleaned)
    ):
        return cleaned
    prefix = f"/api/v1/media/{tenant_slug}/"
    if (
        cleaned.startswith(prefix)
        and not parsed.scheme
        and not parsed.netloc
        and ".." not in cleaned
    ):
        return cleaned
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail="Proof URL must be HTTPS or a media URL owned by this tenant",
    )


async def _order_for_payment(
    db: AsyncSession, tenant_id: object, order_id: str, *, lock: bool = False
) -> Mapping[str, object]:
    lock_clause = "FOR UPDATE" if lock else ""
    row = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT id, order_number, currency, total_amount, customer_phone,
                           portal_client_id, invoiced_at,
                           COALESCE(fx_rate_to_base, 1.00000000) AS fx_rate_to_base,
                           COALESCE(base_currency_code, 'YER') AS base_currency_code,
                           COALESCE(base_total_amount, total_amount) AS base_total_amount,
                           status::text AS status
                    FROM orders WHERE id::text = :order_id AND tenant_id = :tenant_id
                    {lock_clause}
                    """
                ),
                {"order_id": order_id, "tenant_id": tenant_id},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Order not found in tenant")
    return row


async def _order_payment_net(
    db: AsyncSession, *, order_id: object, include_pending: bool
) -> Decimal:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT COALESCE(SUM(
                        CASE WHEN kind = 'refund' THEN -amount ELSE amount END
                    ), 0) AS net_paid
                    FROM payment_transactions
                    WHERE order_id = :order_id
                      AND (status = 'settled' OR (:include_pending AND status = 'pending'))
                    """
                ),
                {"order_id": order_id, "include_pending": include_pending},
            )
        )
        .mappings()
        .one()
    )
    return Decimal(str(row["net_paid"]))


async def _insert_payment_event(
    db: AsyncSession,
    *,
    tenant_id: object,
    payment_id: object,
    event_type: str,
    actor: str,
    notes: str | None,
) -> None:
    await db.execute(
        text(
            """
            INSERT INTO payment_events (id, tenant_id, payment_id, event_type, actor, notes)
            VALUES (:id, :tenant_id, :payment_id, :event_type, :actor, :notes)
            """
        ),
        {
            "id": uuid.uuid4(),
            "tenant_id": tenant_id,
            "payment_id": payment_id,
            "event_type": event_type,
            "actor": actor,
            "notes": notes,
        },
    )


async def _payment_out(db: AsyncSession, payment_id: object) -> PaymentOut:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT p.id::text AS id, t.slug AS tenant_slug,
                           p.order_id::text AS order_id, o.order_number,
                           p.parent_payment_id::text AS parent_payment_id, p.kind,
                           p.invoice_ref, p.subscription_ref, p.amount::text AS amount,
                           p.currency,
                           COALESCE(p.base_currency_code, t.default_currency, 'YER') AS base_currency_code,
                           COALESCE(p.fx_rate_to_base, 1.00000000)::numeric(18,8)::text AS fx_rate_to_base,
                           COALESCE(p.base_amount, p.amount)::numeric(14,2)::text AS base_amount,
                           COALESCE(p.realized_fx_gain_loss_base, 0.00)::numeric(14,2)::text AS realized_fx_gain_loss_base,
                           p.payment_method, p.transaction_ref, p.proof_url,
                           p.status, p.notes, p.created_by,
                           to_char(p.created_at AT TIME ZONE 'UTC',
                                   'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
                           p.settled_by,
                           CASE WHEN p.settled_at IS NOT NULL THEN
                             to_char(p.settled_at AT TIME ZONE 'UTC',
                                     'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                           ELSE NULL END AS settled_at
                    FROM payment_transactions p
                    JOIN tenants t ON t.id = p.tenant_id
                    LEFT JOIN orders o ON o.id = p.order_id
                    WHERE p.id = :payment_id
                    """
                ),
                {"payment_id": payment_id},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Payment not found")
    return PaymentOut(**row)


async def _portal_payment_out(db: AsyncSession, payment_id: object) -> PortalPaymentOut:
    payment = await _payment_out(db, payment_id)
    return PortalPaymentOut(
        id=payment.id,
        order_id=payment.order_id,
        kind=payment.kind,
        amount=payment.amount,
        currency=payment.currency,
        payment_method=payment.payment_method,
        transaction_ref=payment.transaction_ref,
        status=payment.status,
        created_at=payment.created_at,
        settled_at=payment.settled_at,
    )


async def _record_payment(
    db: AsyncSession,
    *,
    tenant: Mapping[str, object],
    payload: PaymentCreateIn | PortalPaymentIn,
    actor: str,
    order_id: str | None,
    invoice_ref: str | None = None,
    subscription_ref: str | None = None,
    portal: bool = False,
) -> PaymentOut:
    amount = payload.amount.quantize(Decimal("0.01"))
    if amount <= 0:
        raise HTTPException(status_code=422, detail="Payment amount must be positive")
    transaction_ref = payload.transaction_ref.strip()
    if not transaction_ref:
        raise HTTPException(status_code=422, detail="Transaction reference must not be blank")
    if invoice_ref is not None and not invoice_ref.strip():
        raise HTTPException(status_code=422, detail="Invoice reference must not be blank")
    if subscription_ref is not None and not subscription_ref.strip():
        raise HTTPException(status_code=422, detail="Subscription reference must not be blank")
    currency = validate_currency(payload.currency)
    method = _validate_payment_method(payload.payment_method)
    proof_url = _validate_proof_url(payload.proof_url, str(tenant["slug"]))
    order: Mapping[str, object] | None = None
    order_uuid: uuid.UUID | None = None
    if order_id is not None:
        order_uuid = _uuid(order_id, "order ID")
        order = await _order_for_payment(db, tenant["id"], order_id, lock=True)
        if order["status"] == "cancelled":
            raise HTTPException(
                status_code=409, detail="Cannot record payment for a cancelled order"
            )
        if currency != str(order["currency"]):
            raise HTTPException(
                status_code=422,
                detail=f"Order payment currency must match {order['currency']}",
            )
        net = await _order_payment_net(db, order_id=order_uuid, include_pending=True)
        due = Decimal(str(order["total_amount"])) - net
        if amount > due:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "payment_exceeds_balance",
                    "balance_due": str(max(due, Decimal("0"))),
                },
            )
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    fx_rate, fx_captured_at, _fx_src = await resolve_spot_fx_rate(
        db, tenant_id=tenant["id"], from_currency=currency, to_currency=base_curr
    )
    base_amount = convert_money(amount, fx_rate)
    payment_id = uuid.uuid4()
    actor_value = "portal_buyer" if portal else actor
    row = (
        (
            await db.execute(
                text(
                    """
                    INSERT INTO payment_transactions (
                        id, tenant_id, order_id, kind, invoice_ref, subscription_ref,
                        amount, currency, base_currency_code, fx_rate_to_base,
                        fx_rate_captured_at, base_amount,
                        payment_method, transaction_ref, proof_url,
                        status, notes, created_by
                    )
                    VALUES (
                        :id, :tenant_id, :order_id, 'payment', :invoice_ref, :subscription_ref,
                        :amount, :currency, :base_currency_code, :fx_rate_to_base,
                        :fx_rate_captured_at, :base_amount,
                        :payment_method, :transaction_ref, :proof_url,
                        'pending', :notes, :created_by
                    )
                    ON CONFLICT (tenant_id, transaction_ref) DO NOTHING
                    RETURNING id
                    """
                ),
                {
                    "id": payment_id,
                    "tenant_id": tenant["id"],
                    "order_id": order_uuid,
                    "invoice_ref": invoice_ref.strip() if invoice_ref else None,
                    "subscription_ref": subscription_ref.strip() if subscription_ref else None,
                    "amount": amount,
                    "currency": currency,
                    "base_currency_code": base_curr,
                    "fx_rate_to_base": fx_rate,
                    "fx_rate_captured_at": fx_captured_at,
                    "base_amount": base_amount,
                    "payment_method": method,
                    "transaction_ref": transaction_ref,
                    "proof_url": proof_url,
                    "notes": payload.notes.strip() if payload.notes else None,
                    "created_by": actor_value,
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(
            status_code=409, detail="Transaction reference already exists in this tenant"
        )
    await _insert_payment_event(
        db,
        tenant_id=tenant["id"],
        payment_id=payment_id,
        event_type="recorded",
        actor=actor_value,
        notes=payload.notes.strip() if payload.notes else None,
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="payment_transaction",
        entity_id=str(payment_id),
        action="payment_recorded",
        actor=actor_value,
        notes=payload.notes.strip() if payload.notes else None,
        details={
            "order_id": order_id,
            "invoice_ref": invoice_ref,
            "subscription_ref": subscription_ref,
            "amount": str(amount),
            "currency": currency,
            "payment_method": method,
            "transaction_ref": transaction_ref,
        },
    )
    await notify_payment_event(
        db,
        tenant_id=tenant["id"],
        payment_id=payment_id,
        order_id=order_uuid,
        event="recorded",
        amount=str(amount),
        currency=currency,
        transaction_ref=transaction_ref,
    )
    await db.commit()
    return await _payment_out(db, row["id"])


@router.post("/payments", response_model=PaymentOut, status_code=status.HTTP_201_CREATED)
async def create_payment(
    payload: PaymentCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PaymentOut:
    tenant = await _tenant(db, tenant_slug)
    return await _record_payment(
        db,
        tenant=tenant,
        payload=payload,
        actor=auth.role,
        order_id=payload.order_id,
        invoice_ref=payload.invoice_ref,
        subscription_ref=payload.subscription_ref,
    )


@router.get("/payments", response_model=list[PaymentOut])
async def list_payments(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    order_id: str | None = None,
    limit: int = Query(default=100, ge=1, le=500),
) -> list[PaymentOut]:
    tenant = await _tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    "SELECT id FROM payment_transactions WHERE tenant_id = :tenant_id AND (CAST(:order_id AS VARCHAR) IS NULL OR order_id::text = :order_id) ORDER BY created_at DESC LIMIT :limit"
                ),
                {"tenant_id": tenant["id"], "order_id": order_id, "limit": limit},
            )
        )
        .mappings()
        .all()
    )
    return [await _payment_out(db, row["id"]) for row in rows]


@router.get("/orders/{order_id}/payment-summary", response_model=PaymentSummaryOut)
async def order_payment_summary(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PaymentSummaryOut:
    tenant = await _tenant(db, tenant_slug)
    order = await _order_for_payment(db, tenant["id"], order_id)
    rows = (
        (
            await db.execute(
                text(
                    "SELECT id, kind, amount FROM payment_transactions "
                    "WHERE tenant_id = :tenant_id AND order_id = :order_id AND status = 'settled'"
                ),
                {"tenant_id": tenant["id"], "order_id": _uuid(order_id, "order ID")},
            )
        )
        .mappings()
        .all()
    )
    settled = sum(
        (
            -Decimal(str(row["amount"])) if row["kind"] == "refund" else Decimal(str(row["amount"]))
            for row in rows
        ),
        Decimal("0"),
    )
    ids = (
        (
            await db.execute(
                text(
                    "SELECT id FROM payment_transactions "
                    "WHERE tenant_id = :tenant_id AND order_id = :order_id ORDER BY created_at"
                ),
                {"tenant_id": tenant["id"], "order_id": _uuid(order_id, "order ID")},
            )
        )
        .mappings()
        .all()
    )
    total = Decimal(str(order["total_amount"]))
    return PaymentSummaryOut(
        order_id=order_id,
        currency=str(order["currency"]),
        total_amount=str(total),
        settled_amount=str(settled),
        balance_due=str(total - settled),
        payments=[await _payment_out(db, row["id"]) for row in ids],
    )


@router.post("/payments/{payment_id}/settle", response_model=PaymentOut)
async def settle_payment(
    payment_id: str,
    payload: PaymentSettleIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PaymentOut:
    tenant = await _tenant(db, tenant_slug)
    parsed_id = _uuid(payment_id, "payment ID")
    payment = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, order_id, kind, amount, currency, payment_method, status, transaction_ref
                    FROM payment_transactions
                    WHERE id = :payment_id AND tenant_id = :tenant_id
                    FOR UPDATE
                    """
                ),
                {"payment_id": parsed_id, "tenant_id": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not payment:
        raise HTTPException(status_code=404, detail="Payment not found in tenant")
    if payment["kind"] != "payment" or payment["status"] != "pending":
        raise HTTPException(status_code=409, detail="Only pending payment records can be settled")
    order = None
    if payment["order_id"] is not None:
        order = await _order_for_payment(db, tenant["id"], str(payment["order_id"]), lock=True)
        net_settled = await _order_payment_net(
            db, order_id=payment["order_id"], include_pending=False
        )
        if net_settled + Decimal(str(payment["amount"])) > Decimal(str(order["total_amount"])):
            raise HTTPException(
                status_code=409, detail="Settling this payment would overpay the order"
            )
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    pay_curr = str(payment["currency"]).strip().upper()
    settle_fx, settle_fx_at, _fx_src = await resolve_spot_fx_rate(
        db, tenant_id=tenant["id"], from_currency=pay_curr, to_currency=base_curr
    )
    pay_amount = Decimal(str(payment["amount"]))
    settle_base_amount = convert_money(pay_amount, settle_fx)

    row = (
        (
            await db.execute(
                text(
                    """
                    UPDATE payment_transactions
                    SET status = 'settled',
                        settled_by = :actor,
                        settled_at = now(),
                        base_currency_code = :base_curr,
                        fx_rate_to_base = :fx_rate,
                        fx_rate_captured_at = :fx_at,
                        base_amount = :base_amt
                    WHERE id = :payment_id AND tenant_id = :tenant_id AND status = 'pending'
                    RETURNING id
                    """
                ),
                {
                    "actor": auth.role,
                    "payment_id": parsed_id,
                    "tenant_id": tenant["id"],
                    "base_curr": base_curr,
                    "fx_rate": settle_fx,
                    "fx_at": settle_fx_at,
                    "base_amt": settle_base_amount,
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=409, detail="Payment is no longer pending")
    notes = payload.notes.strip() if payload.notes else None
    await _insert_payment_event(
        db,
        tenant_id=tenant["id"],
        payment_id=parsed_id,
        event_type="settled",
        actor=auth.role,
        notes=notes,
    )

    target_code = "212000"
    target_account_id: uuid.UUID | None = None
    counterparty_ref = (
        str(order["customer_phone"]) if order and order["customer_phone"] else None
    )
    is_order_invoiced = bool(
        order is not None
        and (order["invoiced_at"] is not None or order["status"] == "fulfilled")
    )
    if is_order_invoiced:
        target_code = "112100"
        if order["portal_client_id"]:
            c_row = (
                (
                    await db.execute(
                        text(
                            "SELECT id, workshop_name, client_code, coa_account_code FROM portal_clients WHERE id = :cid"
                        ),
                        {"cid": order["portal_client_id"]},
                    )
                )
                .mappings()
                .first()
            )
            if c_row:
                if c_row["coa_account_code"]:
                    found_acc = await account_ids_by_code(
                        db, tenant["id"], [str(c_row["coa_account_code"])]
                    )
                    if str(c_row["coa_account_code"]) in found_acc:
                        target_account_id = found_acc[str(c_row["coa_account_code"])]
                if target_account_id is None:
                    sub = await provision_subledger_account(
                        db,
                        tenant_id=tenant["id"],
                        subledger_type="customer",
                        partner_ref=str(c_row["id"]),
                        name_en=str(c_row["workshop_name"]),
                        name_ar=str(c_row["workshop_name"]),
                    )
                    target_account_id = uuid.UUID(str(sub["id"]))
                    await db.execute(
                        text("UPDATE portal_clients SET coa_account_code = :c WHERE id = :cid"),
                        {"c": str(sub["code"]), "cid": c_row["id"]},
                    )
                if not counterparty_ref:
                    counterparty_ref = str(c_row["client_code"])

    await post_payment_journal(
        db,
        tenant_id=tenant["id"],
        payment_id=parsed_id,
        amount=pay_amount,
        currency=pay_curr,
        payment_method=str(payment["payment_method"]),
        actor=auth.role,
        counterparty_ref=counterparty_ref,
        target_account_code=target_code,
        target_account_id=target_account_id,
        fx_rate_to_base=settle_fx,
        entry_date=datetime.now(UTC).date(),
    )

    if is_order_invoiced and pay_curr != base_curr:
        order_fx = Decimal(str(order["fx_rate_to_base"] or 1))
        hist_base = convert_money(pay_amount, order_fx)
        if settle_base_amount != hist_base:
            partner_acc_uuid = target_account_id
            if partner_acc_uuid is None:
                await ensure_default_accounts(db, tenant["id"])
                ar_map = await account_ids_by_code(db, tenant["id"], ["112100"])
                partner_acc_uuid = ar_map["112100"]
            _rfx_jid, signed_fx = await PostingEngine.post_realized_fx_adjustment(
                db,
                tenant_id=tenant["id"],
                partner_account_id=partner_acc_uuid,
                source_type="payment_settlement_fx",
                source_id=str(parsed_id),
                entry_date=datetime.now(UTC).date(),
                doc_currency=pay_curr,
                historical_base_amount=hist_base,
                settlement_base_amount=settle_base_amount,
                is_receivable=True,
                counterparty_type="client" if counterparty_ref else None,
                counterparty_ref=counterparty_ref,
                actor=auth.role,
            )
            await db.execute(
                text(
                    "UPDATE payment_transactions SET realized_fx_gain_loss_base = :rfx WHERE id = :pid"
                ),
                {"rfx": signed_fx, "pid": parsed_id},
            )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="payment_transaction",
        entity_id=payment_id,
        action="payment_settled",
        actor=auth.role,
        notes=notes,
        details={"order_id": str(payment["order_id"]) if payment["order_id"] else None},
    )
    await notify_payment_event(
        db,
        tenant_id=tenant["id"],
        payment_id=parsed_id,
        order_id=payment["order_id"],
        event="settled",
        amount=str(payment["amount"]),
        currency=str(payment["currency"]),
        transaction_ref=str(payment["transaction_ref"]),
    )
    await db.commit()
    return await _payment_out(db, row["id"])


@router.post(
    "/payments/{payment_id}/refund",
    response_model=PaymentOut,
    status_code=status.HTTP_201_CREATED,
)
async def refund_payment(
    payment_id: str,
    payload: PaymentRefundIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PaymentOut:
    tenant = await _tenant(db, tenant_slug)
    original_id = _uuid(payment_id, "payment ID")
    original = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, order_id, kind, amount, currency,
                           COALESCE(base_currency_code, 'YER') AS base_currency_code,
                           COALESCE(fx_rate_to_base, 1.00000000) AS fx_rate_to_base,
                           fx_rate_captured_at,
                           payment_method, invoice_ref, subscription_ref, status
                    FROM payment_transactions
                    WHERE id = :payment_id AND tenant_id = :tenant_id
                    FOR UPDATE
                    """
                ),
                {"payment_id": original_id, "tenant_id": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not original or original["kind"] != "payment" or original["status"] != "settled":
        raise HTTPException(status_code=409, detail="Only settled payments can be refunded")
    amount = payload.amount.quantize(Decimal("0.01"))
    transaction_ref = payload.transaction_ref.strip()
    notes = payload.notes.strip()
    if not transaction_ref or not notes:
        raise HTTPException(status_code=422, detail="Refund reference and notes must not be blank")
    refunded = Decimal(
        str(
            await db.scalar(
                text(
                    """
                    SELECT COALESCE(SUM(amount), 0)
                    FROM payment_transactions
                    WHERE parent_payment_id = :payment_id AND kind = 'refund' AND status = 'settled'
                    """
                ),
                {"payment_id": original_id},
            )
            or 0
        )
    )
    remaining = Decimal(str(original["amount"])) - refunded
    if amount > remaining:
        raise HTTPException(
            status_code=409,
            detail={"code": "refund_exceeds_remaining", "remaining_refundable": str(remaining)},
        )
    orig_fx = Decimal(str(original["fx_rate_to_base"] or 1))
    refund_base_amount = convert_money(amount, orig_fx)
    refund_id = uuid.uuid4()
    refund_row = (
        (
            await db.execute(
                text(
                    """
                    INSERT INTO payment_transactions (
                        id, tenant_id, order_id, parent_payment_id, kind, invoice_ref,
                        subscription_ref, amount, currency, base_currency_code, fx_rate_to_base,
                        fx_rate_captured_at, base_amount,
                        payment_method, transaction_ref,
                        status, notes, created_by, settled_by, settled_at
                    )
                    VALUES (
                        :id, :tenant_id, :order_id, :parent_id, 'refund', :invoice_ref,
                        :subscription_ref, :amount, :currency, :base_curr, :fx_rate,
                        COALESCE(:fx_at, now()), :base_amt,
                        :payment_method, :transaction_ref,
                        'settled', :notes, :actor, :actor, now()
                    )
                    ON CONFLICT (tenant_id, transaction_ref) DO NOTHING
                    RETURNING id
                    """
                ),
                {
                    "id": refund_id,
                    "tenant_id": tenant["id"],
                    "order_id": original["order_id"],
                    "parent_id": original_id,
                    "invoice_ref": original["invoice_ref"],
                    "subscription_ref": original["subscription_ref"],
                    "amount": amount,
                    "currency": original["currency"],
                    "base_curr": original["base_currency_code"],
                    "fx_rate": orig_fx,
                    "fx_at": original["fx_rate_captured_at"],
                    "base_amt": refund_base_amount,
                    "payment_method": original["payment_method"],
                    "transaction_ref": transaction_ref,
                    "notes": notes,
                    "actor": auth.role,
                },
            )
        )
        .mappings()
        .first()
    )
    if not refund_row:
        raise HTTPException(
            status_code=409, detail="Transaction reference already exists in this tenant"
        )
    await _insert_payment_event(
        db,
        tenant_id=tenant["id"],
        payment_id=refund_id,
        event_type="refund",
        actor=auth.role,
        notes=notes,
    )
    refund_order = None
    refund_target_code = "212000"
    refund_target_id: uuid.UUID | None = None
    if original["order_id"] is not None:
        refund_order = await _order_for_payment(db, tenant["id"], str(original["order_id"]))
        if refund_order["invoiced_at"] is not None or refund_order["status"] == "fulfilled":
            refund_target_code = "112100"
            if refund_order["portal_client_id"]:
                c_acc = await db.scalar(
                    text("SELECT coa_account_code FROM portal_clients WHERE id = :cid"),
                    {"cid": refund_order["portal_client_id"]},
                )
                if c_acc:
                    found_acc = await account_ids_by_code(db, tenant["id"], [str(c_acc)])
                    refund_target_id = found_acc.get(str(c_acc))
    await post_payment_journal(
        db,
        tenant_id=tenant["id"],
        payment_id=refund_id,
        amount=amount,
        currency=str(original["currency"]),
        payment_method=str(original["payment_method"]),
        actor=auth.role,
        refund=True,
        target_account_code=refund_target_code,
        target_account_id=refund_target_id,
        fx_rate_to_base=orig_fx,
        entry_date=datetime.now(UTC).date(),
        counterparty_ref=(
            str(refund_order["customer_phone"])
            if refund_order and refund_order["customer_phone"]
            else None
        ),
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="payment_transaction",
        entity_id=str(refund_id),
        action="payment_refunded",
        actor=auth.role,
        notes=notes,
        details={
            "parent_payment_id": payment_id,
            "amount": str(amount),
            "transaction_ref": transaction_ref,
        },
    )
    await notify_payment_event(
        db,
        tenant_id=tenant["id"],
        payment_id=refund_id,
        order_id=original["order_id"],
        event="refund",
        amount=str(amount),
        currency=str(original["currency"]),
        transaction_ref=transaction_ref,
    )
    await db.commit()
    return await _payment_out(db, refund_row["id"])


@router.get(
    "/public/portal/orders/{order_id}/payments",
    response_model=list[PortalPaymentOut],
)
async def list_portal_order_payments(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
) -> list[PortalPaymentOut]:
    order = await _public_order_for_token(order_id, tenant_slug, x_portal_access_token, db)
    rows = (
        (
            await db.execute(
                text(
                    "SELECT id FROM payment_transactions WHERE tenant_id = :tenant_id "
                    "AND order_id = :order_id ORDER BY created_at"
                ),
                {"tenant_id": order["tenant_id"], "order_id": order["id"]},
            )
        )
        .mappings()
        .all()
    )
    return [await _portal_payment_out(db, row["id"]) for row in rows]


@router.post(
    "/public/portal/orders/{order_id}/payments",
    response_model=PortalPaymentOut,
    status_code=status.HTTP_201_CREATED,
)
async def submit_portal_order_payment(
    order_id: str,
    payload: PortalPaymentIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
) -> PortalPaymentOut:
    await _public_order_for_token(order_id, tenant_slug, x_portal_access_token, db)
    tenant = await _tenant(db, tenant_slug)
    payment = await _record_payment(
        db,
        tenant=tenant,
        payload=payload,
        actor="portal_buyer",
        order_id=order_id,
        portal=True,
    )
    return PortalPaymentOut(
        id=payment.id,
        order_id=payment.order_id,
        kind=payment.kind,
        amount=payment.amount,
        currency=payment.currency,
        payment_method=payment.payment_method,
        transaction_ref=payment.transaction_ref,
        status=payment.status,
        created_at=payment.created_at,
        settled_at=payment.settled_at,
    )
