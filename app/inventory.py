from __future__ import annotations

from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def quantity_in_base_units(
    db: AsyncSession,
    *,
    tenant_id: object,
    part_id: object,
    quantity: Decimal,
    unit_label: str | None,
) -> tuple[Decimal, str]:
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
    target_unit = (unit_label or str(part["base_unit_label"])).strip()
    if target_unit == str(part["base_unit_label"]):
        multiplier = Decimal("1")
    else:
        tier = (
            (
                await db.execute(
                    text(
                        """
                        SELECT pack_multiplier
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
        multiplier = Decimal(str(tier["pack_multiplier"]))
    base_quantity = (quantity * multiplier).quantize(Decimal("0.001"))
    if base_quantity == Decimal("0.000"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Quantity must not round to zero after unit conversion",
        )
    return base_quantity, str(part["base_unit_label"])
