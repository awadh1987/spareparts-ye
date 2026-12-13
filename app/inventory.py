"""Inventory unit conversions, 4-bucket availability, and IAS 2 perpetual Weighted Average Cost (WAC)."""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from decimal import Decimal, ROUND_HALF_UP

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

COST_QUANT = Decimal("0.000001")
MONEY_QUANT = Decimal("0.01")
QTY_QUANT = Decimal("0.001")


async def resolve_unit_conversion(
    db: AsyncSession,
    *,
    tenant_id: object,
    part_id: object,
    quantity: Decimal,
    unit_label: str | None,
) -> tuple[Decimal, str, Decimal, str, Decimal | None]:
    """Convert order/stock quantity to base units.

    Returns `(base_quantity, base_unit_label, pack_multiplier, resolved_unit_label, tier_unit_price)`.
    """
    part = (
        (
            await db.execute(
                text(
                    """
                    SELECT base_unit_label, unit_label, pack_multiplier
                    FROM spare_parts
                    WHERE id = :part_id AND tenant_id = :tenant_id
                    """
                ),
                {"part_id": part_id, "tenant_id": tenant_id},
            )
        )
        .mappings()
        .first()
    )
    if not part:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Part not found in tenant"
        )
    base_unit = str(part["base_unit_label"])
    target_unit = (unit_label or base_unit).strip()
    tier_unit_price: Decimal | None = None

    if target_unit == base_unit:
        multiplier = Decimal("1.000")
    else:
        tier = (
            (
                await db.execute(
                    text(
                        """
                        SELECT pack_multiplier, unit_price
                        FROM part_unit_tiers
                        WHERE tenant_id = :tenant_id AND part_id = :part_id
                          AND unit_label = :unit_label
                        """
                    ),
                    {
                        "tenant_id": tenant_id,
                        "part_id": part_id,
                        "unit_label": target_unit,
                    },
                )
            )
            .mappings()
            .first()
        )
        if not tier:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Unknown unit tier: {target_unit}",
            )
        multiplier = Decimal(str(tier["pack_multiplier"])).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
        if tier["unit_price"] is not None:
            tier_unit_price = Decimal(str(tier["unit_price"])).quantize(
                MONEY_QUANT, rounding=ROUND_HALF_UP
            )

    base_quantity = (quantity * multiplier).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    if base_quantity == Decimal("0.000"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Quantity must not round to zero after unit conversion",
        )
    return base_quantity, base_unit, multiplier, target_unit, tier_unit_price


async def quantity_in_base_units(
    db: AsyncSession,
    *,
    tenant_id: object,
    part_id: object,
    quantity: Decimal,
    unit_label: str | None,
) -> tuple[Decimal, str]:
    base_quantity, base_unit, _, _, _ = await resolve_unit_conversion(
        db,
        tenant_id=tenant_id,
        part_id=part_id,
        quantity=quantity,
        unit_label=unit_label,
    )
    return base_quantity, base_unit


async def refresh_part_global_wac(
    db: AsyncSession,
    *,
    tenant_id: object,
    part_id: object,
) -> Decimal:
    """Recompute weighted average unit cost across all warehouses for `part_id`."""
    agg = (
        (
            await db.execute(
                text(
                    """
                    SELECT COALESCE(SUM(GREATEST(qty_on_hand - COALESCE(qty_damaged, 0), 0)), 0) AS total_qty,
                           COALESCE(SUM(total_cost_value), 0) AS total_val
                    FROM warehouse_stock
                    WHERE tenant_id = :tenant_id AND part_id = :part_id
                    """
                ),
                {"tenant_id": tenant_id, "part_id": part_id},
            )
        )
        .mappings()
        .one()
    )
    total_qty = Decimal(str(agg["total_qty"]))
    total_val = Decimal(str(agg["total_val"]))
    if total_qty > 0 and total_val >= 0:
        wac = (total_val / total_qty).quantize(COST_QUANT, rounding=ROUND_HALF_UP)
        await db.execute(
            text(
                """
                UPDATE spare_parts
                SET unit_cost = :wac, updated_at = now()
                WHERE id = :part_id AND tenant_id = :tenant_id
                """
            ),
            {"wac": wac, "part_id": part_id, "tenant_id": tenant_id},
        )
        return wac
    existing_cost = await db.scalar(
        text("SELECT unit_cost FROM spare_parts WHERE id = :part_id AND tenant_id = :tenant_id"),
        {"part_id": part_id, "tenant_id": tenant_id},
    )
    return Decimal(str(existing_cost or 0)).quantize(COST_QUANT, rounding=ROUND_HALF_UP)


async def apply_wac_receipt(
    db: AsyncSession,
    *,
    tenant_id: object,
    warehouse_id: object,
    part_id: object,
    accepted_base_qty: Decimal,
    added_cost_base: Decimal,
) -> tuple[Decimal, Decimal, Decimal]:
    """Receive `accepted_base_qty` and `added_cost_base` into `warehouse_stock` under `FOR UPDATE` WAC math.

    Returns `(new_qty_on_hand, new_unit_cost_avg, new_total_cost_value)`.
    """
    qty_in = accepted_base_qty.quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    val_in = added_cost_base.quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    if qty_in <= 0:
        raise HTTPException(status_code=422, detail="Receipt quantity must be positive")
    if val_in < 0:
        raise HTTPException(status_code=422, detail="Receipt cost cannot be negative")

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
            "tenant_id": tenant_id,
            "warehouse_id": warehouse_id,
            "part_id": part_id,
        },
    )
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, qty_on_hand, COALESCE(qty_damaged, 0) AS qty_damaged,
                           unit_cost_avg, total_cost_value
                    FROM warehouse_stock
                    WHERE tenant_id = :tenant_id AND warehouse_id = :warehouse_id AND part_id = :part_id
                    FOR UPDATE
                    """
                ),
                {"tenant_id": tenant_id, "warehouse_id": warehouse_id, "part_id": part_id},
            )
        )
        .mappings()
        .one()
    )
    old_qty = Decimal(str(row["qty_on_hand"])).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    old_damaged = Decimal(str(row["qty_damaged"])).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    old_val = Decimal(str(row["total_cost_value"])).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    new_qty = (old_qty + qty_in).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    new_val = (old_val + val_in).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    good_qty = max(new_qty - old_damaged, Decimal("0.000"))
    new_wac = (
        (new_val / good_qty).quantize(COST_QUANT, rounding=ROUND_HALF_UP)
        if good_qty > 0
        else Decimal("0.000000")
    )
    await db.execute(
        text(
            """
            UPDATE warehouse_stock
            SET qty_on_hand = :qty,
                unit_cost_avg = :wac,
                total_cost_value = :val,
                updated_at = now()
            WHERE id = :id
            """
        ),
        {"id": row["id"], "qty": new_qty, "wac": new_wac, "val": new_val},
    )
    await refresh_part_global_wac(db, tenant_id=tenant_id, part_id=part_id)
    return new_qty, new_wac, new_val


async def apply_wac_capitalization_only(
    db: AsyncSession,
    *,
    tenant_id: object,
    warehouse_id: object,
    part_id: object,
    original_received_base_qty: Decimal,
    extra_cost_base: Decimal,
) -> tuple[Decimal, Decimal, Decimal]:
    """Capitalize landed cost onto remaining on-hand units; expense already-sold portion to COGS.

    Returns `(inventory_debit_base, cogs_debit_base, new_unit_cost_avg)`.
    """
    extra_val = extra_cost_base.quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    if extra_val <= 0:
        return Decimal("0.00"), Decimal("0.00"), Decimal("0.000000")

    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, qty_on_hand, COALESCE(qty_damaged, 0) AS qty_damaged,
                           unit_cost_avg, total_cost_value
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
        return Decimal("0.00"), extra_val, Decimal("0.000000")

    qty_on_hand = Decimal(str(row["qty_on_hand"])).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    qty_damaged = Decimal(str(row["qty_damaged"])).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    good_qty = max(qty_on_hand - qty_damaged, Decimal("0.000"))
    old_val = Decimal(str(row["total_cost_value"])).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    orig_qty = max(original_received_base_qty.quantize(QTY_QUANT, rounding=ROUND_HALF_UP), Decimal("0.001"))

    if good_qty <= 0:
        return Decimal("0.00"), extra_val, Decimal("0.000000")

    retained_ratio = min(Decimal("1"), good_qty / orig_qty)
    inv_delta = (extra_val * retained_ratio).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    cogs_delta = (extra_val - inv_delta).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)

    new_val = (old_val + inv_delta).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    new_wac = (new_val / good_qty).quantize(COST_QUANT, rounding=ROUND_HALF_UP)
    await db.execute(
        text(
            """
            UPDATE warehouse_stock
            SET unit_cost_avg = :wac,
                total_cost_value = :val,
                updated_at = now()
            WHERE id = :id
            """
        ),
        {"id": row["id"], "wac": new_wac, "val": new_val},
    )
    await refresh_part_global_wac(db, tenant_id=tenant_id, part_id=part_id)
    return inv_delta, cogs_delta, new_wac


def compute_wac_issue_cost(
    *,
    stock_row: Mapping[str, object],
    issue_base_qty: Decimal,
    new_qty_on_hand: Decimal,
) -> tuple[Decimal, Decimal, Decimal]:
    """Compute exact WAC issue cost and updated total_cost_value (without mutating DB).

    Returns `(unit_cost_snapshot, issue_cost_base, new_total_cost_value)`.
    """
    issue_qty = issue_base_qty.quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    damaged_qty = Decimal(str(stock_row.get("qty_damaged") or 0)).quantize(
        QTY_QUANT, rounding=ROUND_HALF_UP
    )
    old_val = Decimal(str(stock_row.get("total_cost_value") or 0)).quantize(
        MONEY_QUANT, rounding=ROUND_HALF_UP
    )
    old_wac = Decimal(str(stock_row.get("unit_cost_avg") or 0)).quantize(
        COST_QUANT, rounding=ROUND_HALF_UP
    )
    if issue_qty <= 0 or old_val <= 0:
        return old_wac, Decimal("0.00"), max(old_val, Decimal("0.00"))
    if (new_qty_on_hand - damaged_qty) <= Decimal("0.000"):
        issue_cost = old_val
        new_val = Decimal("0.00")
    else:
        raw_cost = (issue_qty * old_wac).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
        issue_cost = min(old_val, raw_cost)
        new_val = (old_val - issue_cost).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    return old_wac, issue_cost, new_val
