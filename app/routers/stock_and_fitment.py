from __future__ import annotations

import uuid
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    PostingEngine,
    get_tenant_base_currency,
    resolve_spot_fx_rate,
)
from app.governance_audit import write_governance_audit
from app.inventory import (
    apply_wac_receipt,
    compute_wac_issue_cost,
    resolve_unit_conversion,
)
from app.main import AuthVerifyOut, get_db, require_staff_token, require_tenant_id
from app.media import filter_public_media, validate_tenant_slug
from app.notifications import notify_low_stock

router = APIRouter(prefix="/api/v1", tags=["stock-and-fitment"])

MAX_STOCK_QTY = Decimal("99999999999.999")


class StockAdjustmentIn(BaseModel):
    warehouse_id: str
    part_id: str
    delta_qty: Decimal = Field(
        ge=-MAX_STOCK_QTY,
        le=MAX_STOCK_QTY,
        allow_inf_nan=False,
        description="Positive to receive/add stock, negative to issue/deduct",
    )
    reason: str = Field(default="manual_adjustment", min_length=2, max_length=120)
    unit_label: str | None = Field(default=None, max_length=32)
    unit_cost: Decimal | None = Field(default=None, ge=0, allow_inf_nan=False)
    currency: str | None = Field(default=None, max_length=8)
    bucket: Literal["sellable", "damaged"] = "sellable"


class StockLevelOut(BaseModel):
    warehouse_id: str
    warehouse_code: str
    warehouse_name: str
    part_id: str
    sku: str
    qty_on_hand: str
    qty_reserved: str
    qty_staged: str = "0.000"
    qty_damaged: str = "0.000"
    available_qty: str = "0.000"
    base_unit_label: str = "piece"
    unit_cost_avg: str = "0.000000"
    total_cost_value: str = "0.00"


class CrossReferenceIn(BaseModel):
    reference_number: str = Field(min_length=2, max_length=96)
    source_brand: str | None = Field(default=None, max_length=96)


class CrossReferenceOut(BaseModel):
    id: str
    part_id: str
    reference_number: str
    source_brand: str | None = None


class FitmentIn(BaseModel):
    make: str | None = Field(default=None, max_length=100)
    model: str | None = Field(default=None, max_length=120)
    year_from: int | None = Field(default=None, ge=1950, le=2035)
    year_to: int | None = Field(default=None, ge=1950, le=2035)
    equipment_spec: str | None = Field(default=None, max_length=180)


class FitmentOut(BaseModel):
    id: str
    part_id: str
    make: str | None = None
    model: str | None = None
    year_from: int | None = None
    year_to: int | None = None
    equipment_spec: str | None = None


class FitmentSearchOut(BaseModel):
    part_id: str
    id: str
    tenant_slug: str
    sku: str
    oem_part_number: str
    brand: str | None = None
    name: str
    vertical: str
    condition_grade: str
    unit_label: str = "piece"
    currency: str
    unit_price: str
    warranty_notes: str | None = None
    is_published: bool = True
    on_hand_qty: str
    qty_reserved: str = "0.000"
    available_qty: str = "0.000"
    image_url: str | None = None
    media_gallery: list[dict[str, Any]] = Field(default_factory=list)
    short_video_url: str | None = None
    video_poster_url: str | None = None
    video_duration_sec: float | None = None
    fitments_summary: str | None = None
    cross_refs: list[str] = Field(default_factory=list)


@router.post(
    "/stock/adjust", response_model=StockLevelOut, dependencies=[Depends(require_staff_token)]
)
async def adjust_warehouse_stock(
    payload: StockAdjustmentIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> StockLevelOut:
    delta = payload.delta_qty.quantize(Decimal("0.001"))
    if delta == Decimal("0.000"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="delta_qty must be non-zero",
        )

    safe_tenant = validate_tenant_slug(tenant_slug)

    wh = (
        (
            await db.execute(
                text(
                    """
                SELECT w.id, w.code, w.name, w.tenant_id
                FROM warehouses w
                JOIN tenants t ON t.id = w.tenant_id
                WHERE w.id::text = :warehouse_id
                  AND t.slug = :tenant_slug
                  AND t.is_active = TRUE
                  AND w.is_active = TRUE
                """
                ),
                {"warehouse_id": payload.warehouse_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )

    if not wh:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Warehouse not found")

    part = (
        (
            await db.execute(
                text(
                    """
                SELECT id, sku, reorder_qty, COALESCE(unit_cost, 0.000000) AS unit_cost
                FROM spare_parts
                WHERE id::text = :part_id AND tenant_id = :tenant_id
                """
                ),
                {"part_id": payload.part_id, "tenant_id": wh["tenant_id"]},
            )
        )
        .mappings()
        .first()
    )

    if not part:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Part not found in tenant"
        )
    raw_qty = payload.delta_qty.quantize(Decimal("0.001"))
    delta, base_unit_label, _pack_mult, _u_lbl, _t_price = await resolve_unit_conversion(
        db,
        tenant_id=wh["tenant_id"],
        part_id=part["id"],
        quantity=abs(raw_qty),
        unit_label=payload.unit_label,
    )
    if raw_qty < Decimal("0.000"):
        delta = -delta

    current = (
        (
            await db.execute(
                text(
                    """
                SELECT id, qty_on_hand, qty_reserved, qty_staged,
                       COALESCE(qty_damaged, 0.000) AS qty_damaged,
                       COALESCE(unit_cost_avg, 0.000000) AS unit_cost_avg,
                       COALESCE(total_cost_value, 0.00) AS total_cost_value
                FROM warehouse_stock
                WHERE warehouse_id = :warehouse_id AND part_id = :part_id
                FOR UPDATE
                """
                ),
                {"warehouse_id": wh["id"], "part_id": part["id"]},
            )
        )
        .mappings()
        .first()
    )

    current_qty = Decimal(str(current["qty_on_hand"])) if current else Decimal("0.000")
    new_qty = (current_qty + delta).quantize(Decimal("0.001"))
    reserved_qty = Decimal(str(current["qty_reserved"])) if current else Decimal("0.000")
    staged_qty = Decimal(str(current["qty_staged"])) if current else Decimal("0.000")
    damaged_qty = Decimal(str(current["qty_damaged"])) if current else Decimal("0.000")
    delta_damaged = delta if payload.bucket == "damaged" else Decimal("0.000")
    new_damaged = (damaged_qty + delta_damaged).quantize(Decimal("0.001"))
    previous_available = (
        max(current_qty - reserved_qty - staged_qty - damaged_qty, Decimal("0.000"))
        if current is not None
        else None
    )

    if new_qty < Decimal("0.000") or new_damaged < Decimal("0.000"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Adjustment would result in negative stock on hand or damaged bucket",
        )
    if reserved_qty + staged_qty + new_damaged > new_qty:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Adjustment would make on-hand stock lower than reserved, staged, and damaged stock",
        )
    if new_qty > MAX_STOCK_QTY:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Resulting stock exceeds maximum supported quantity",
        )

    unit_cost_avg = Decimal(str(current["unit_cost_avg"])) if current else Decimal("0.000000")
    total_cost_val = Decimal(str(current["total_cost_value"])) if current else Decimal("0.00")
    cost_delta = Decimal("0.00")
    unit_cost_snap = unit_cost_avg
    base_curr = await get_tenant_base_currency(db, wh["tenant_id"])

    wac_handles_on_hand = delta > Decimal("0.000") and payload.unit_cost is not None
    if current:
        await db.execute(
            text(
                """
                UPDATE warehouse_stock
                SET qty_on_hand = CASE WHEN :wac_handles THEN qty_on_hand ELSE :qty_on_hand END,
                    qty_damaged = :qty_damaged,
                    updated_at = now()
                WHERE id = :id
                """
            ),
            {
                "id": current["id"],
                "wac_handles": wac_handles_on_hand,
                "qty_on_hand": new_qty,
                "qty_damaged": new_damaged,
            },
        )
    else:
        await db.execute(
            text(
                """
                INSERT INTO warehouse_stock
                    (id, tenant_id, warehouse_id, part_id, qty_on_hand, qty_reserved, qty_staged, qty_damaged)
                VALUES
                    (:id, :tenant_id, :warehouse_id, :part_id, :qty_on_hand, :qty_reserved, :qty_staged, :qty_damaged)
                """
            ),
            {
                "id": uuid.uuid4(),
                "tenant_id": wh["tenant_id"],
                "warehouse_id": wh["id"],
                "part_id": part["id"],
                "qty_on_hand": Decimal("0.000") if wac_handles_on_hand else new_qty,
                "qty_reserved": reserved_qty,
                "qty_staged": staged_qty,
                "qty_damaged": new_damaged,
            },
        )

    if wac_handles_on_hand:
        raw_cost = (abs(raw_qty) * Decimal(str(payload.unit_cost))).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
        cost_curr = (payload.currency or base_curr).strip().upper()
        if cost_curr != base_curr:
            fx_rate, _cap, _src = await resolve_spot_fx_rate(
                db, tenant_id=wh["tenant_id"], from_currency=cost_curr, to_currency=base_curr
            )
            added_cost_base = (raw_cost * fx_rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        else:
            added_cost_base = raw_cost
        _post_qty, unit_cost_avg, total_cost_val = await apply_wac_receipt(
            db,
            tenant_id=wh["tenant_id"],
            warehouse_id=wh["id"],
            part_id=part["id"],
            accepted_base_qty=delta,
            added_cost_base=added_cost_base,
        )
        unit_cost_snap = (
            (added_cost_base / delta).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)
            if delta > 0
            else unit_cost_avg
        )
        cost_delta = added_cost_base
    elif delta < Decimal("0.000") and current is not None:
        unit_cost_snap, issue_cost_base, total_cost_val = compute_wac_issue_cost(
            stock_row=current,
            issue_base_qty=abs(delta),
            new_qty_on_hand=new_qty,
        )
        await db.execute(
            text(
                """
                UPDATE warehouse_stock
                SET total_cost_value = :total_cost_value,
                    updated_at = now()
                WHERE id = :id
                """
            ),
            {"id": current["id"], "total_cost_value": total_cost_val},
        )
        cost_delta = -issue_cost_base

    if cost_delta != Decimal("0.00"):
        abs_cost = abs(cost_delta).quantize(Decimal("0.01"))
        lines = (
            [
                {
                    "account_code": "114100",
                    "debit": abs_cost,
                    "credit": Decimal("0.00"),
                    "description": f"Inventory adjustment increase ({part['sku']})",
                },
                {
                    "account_code": "611111",
                    "debit": Decimal("0.00"),
                    "credit": abs_cost,
                    "description": payload.reason.strip(),
                },
            ]
            if cost_delta > 0
            else [
                {
                    "account_code": "611111",
                    "debit": abs_cost,
                    "credit": Decimal("0.00"),
                    "description": payload.reason.strip(),
                },
                {
                    "account_code": "114100",
                    "debit": Decimal("0.00"),
                    "credit": abs_cost,
                    "description": f"Inventory adjustment deduction ({part['sku']})",
                },
            ]
        )
        await PostingEngine.create_journal(
            db,
            tenant_id=wh["tenant_id"],
            source_type="stock_adjustment",
            source_id=f"{wh['id']}:{part['id']}:{uuid.uuid4()}",
            entry_date=datetime.now(UTC).date(),
            currency=base_curr,
            description=f"Stock adjustment ({part['sku']}): {payload.reason.strip()}",
            lines=lines,
            actor=auth.role,
            status_target="posted",
            allow_control_accounts=True,
            idempotency_key=f"stock_adj:{wh['id']}:{part['id']}:{uuid.uuid4()}",
        )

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
                :id, :tenant_id, :warehouse_id, :part_id, NULL, 'adjustment',
                :delta_on_hand, 0.000, :qty_on_hand_after, :qty_reserved_after,
                0.000, :qty_staged_after, :delta_damaged, :qty_damaged_after,
                :unit_cost_snapshot, :total_cost_delta, :reference, :actor, :reason
            )
            """
        ),
        {
            "id": uuid.uuid4(),
            "tenant_id": wh["tenant_id"],
            "warehouse_id": wh["id"],
            "part_id": part["id"],
            "delta_on_hand": delta,
            "qty_on_hand_after": new_qty,
            "qty_reserved_after": reserved_qty,
            "qty_staged_after": staged_qty,
            "delta_damaged": delta_damaged,
            "qty_damaged_after": new_damaged,
            "unit_cost_snapshot": unit_cost_snap,
            "total_cost_delta": cost_delta,
            "reference": payload.reason.strip(),
            "actor": auth.role,
            "reason": payload.reason.strip(),
        },
    )

    available_after = max(
        new_qty - reserved_qty - staged_qty - new_damaged, Decimal("0.000")
    )
    await notify_low_stock(
        db,
        tenant_id=wh["tenant_id"],
        part_id=part["id"],
        sku=str(part["sku"]),
        available_qty=available_after,
        reorder_qty=Decimal(str(part["reorder_qty"])),
        previous_available_qty=previous_available,
    )
    await write_governance_audit(
        db,
        tenant_id=wh["tenant_id"],
        entity_type="stock_adjustment",
        entity_id=str(part["id"]),
        action="stock_adjusted",
        actor=auth.role,
        notes=payload.reason.strip(),
        details={
            "warehouse_id": str(wh["id"]),
            "part_id": str(part["id"]),
            "delta_qty": str(delta),
            "base_unit_label": base_unit_label,
            "bucket": payload.bucket,
            "cost_delta": str(cost_delta),
        },
    )
    await db.commit()
    return StockLevelOut(
        warehouse_id=str(wh["id"]),
        warehouse_code=wh["code"],
        warehouse_name=wh["name"],
        part_id=str(part["id"]),
        sku=part["sku"],
        qty_on_hand=f"{new_qty}",
        qty_reserved=f"{reserved_qty}",
        qty_staged=f"{staged_qty}",
        qty_damaged=f"{new_damaged}",
        available_qty=f"{available_after}",
        base_unit_label=base_unit_label,
        unit_cost_avg=f"{unit_cost_avg}",
        total_cost_value=f"{total_cost_val}",
    )


@router.get("/parts/{part_id}/cross-references", response_model=list[CrossReferenceOut])
async def list_cross_references(
    part_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[CrossReferenceOut]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT cr.id::text AS id, cr.part_id::text AS part_id,
                       cr.reference_number, cr.source_brand
                FROM part_cross_references cr
                JOIN spare_parts p ON p.id = cr.part_id
                JOIN tenants t ON t.id = p.tenant_id
                WHERE p.id::text = :part_id AND t.slug = :tenant_slug
                ORDER BY cr.reference_number ASC
                """
                ),
                {"part_id": part_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .all()
    )
    return [CrossReferenceOut(**row) for row in rows]


@router.post(
    "/parts/{part_id}/cross-references",
    response_model=CrossReferenceOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_staff_token)],
)
async def add_cross_reference(
    part_id: str,
    payload: CrossReferenceIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> CrossReferenceOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    part = (
        (
            await db.execute(
                text(
                    """
                SELECT p.id
                FROM spare_parts p
                JOIN tenants t ON t.id = p.tenant_id
                WHERE p.id::text = :part_id AND t.slug = :tenant_slug
                """
                ),
                {"part_id": part_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )

    if not part:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Part not found")

    ref_id = uuid.uuid4()
    ref_num = payload.reference_number.strip().upper()
    brand = payload.source_brand.strip() if payload.source_brand else None

    await db.execute(
        text(
            """
            INSERT INTO part_cross_references (id, part_id, reference_number, source_brand)
            VALUES (:id, :part_id, :reference_number, :source_brand)
            ON CONFLICT (part_id, reference_number)
            DO UPDATE SET source_brand = COALESCE(EXCLUDED.source_brand, part_cross_references.source_brand)
            """
        ),
        {"id": ref_id, "part_id": part["id"], "reference_number": ref_num, "source_brand": brand},
    )
    await db.commit()

    row = (
        (
            await db.execute(
                text(
                    """
                SELECT id::text AS id, part_id::text AS part_id, reference_number, source_brand
                FROM part_cross_references
                WHERE part_id = :part_id AND reference_number = :reference_number
                """
                ),
                {"part_id": part["id"], "reference_number": ref_num},
            )
        )
        .mappings()
        .one()
    )
    return CrossReferenceOut(**row)


@router.delete(
    "/parts/{part_id}/cross-references/{ref_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_staff_token)],
)
async def delete_cross_reference(
    part_id: str,
    ref_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    safe_tenant = validate_tenant_slug(tenant_slug)
    deleted = (
        (
            await db.execute(
                text(
                    """
                DELETE FROM part_cross_references cr
                USING spare_parts p, tenants t
                WHERE cr.id::text = :ref_id
                  AND cr.part_id = p.id
                  AND p.id::text = :part_id
                  AND t.id = p.tenant_id
                  AND t.slug = :tenant_slug
                RETURNING cr.id
                """
                ),
                {"ref_id": ref_id, "part_id": part_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Cross-reference not found for tenant part",
        )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/parts/{part_id}/fitments", response_model=list[FitmentOut])
async def list_fitments(
    part_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[FitmentOut]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT f.id::text AS id, f.part_id::text AS part_id,
                       f.make, f.model, f.year_from, f.year_to, f.equipment_spec
                FROM part_fitments f
                JOIN spare_parts p ON p.id = f.part_id
                JOIN tenants t ON t.id = p.tenant_id
                WHERE p.id::text = :part_id AND t.slug = :tenant_slug
                ORDER BY f.make NULLS LAST, f.model NULLS LAST
                """
                ),
                {"part_id": part_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .all()
    )
    return [FitmentOut(**row) for row in rows]


@router.post(
    "/parts/{part_id}/fitments",
    response_model=FitmentOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_staff_token)],
)
async def add_fitment(
    part_id: str,
    payload: FitmentIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> FitmentOut:
    if (
        payload.year_from is not None
        and payload.year_to is not None
        and payload.year_from > payload.year_to
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="year_from cannot exceed year_to",
        )

    safe_tenant = validate_tenant_slug(tenant_slug)
    part = (
        (
            await db.execute(
                text(
                    """
                SELECT p.id
                FROM spare_parts p
                JOIN tenants t ON t.id = p.tenant_id
                WHERE p.id::text = :part_id AND t.slug = :tenant_slug
                """
                ),
                {"part_id": part_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )

    if not part:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Part not found")

    fitment_id = uuid.uuid4()
    inserted = (
        (
            await db.execute(
                text(
                    """
                INSERT INTO part_fitments
                    (id, part_id, make, model, year_from, year_to, equipment_spec)
                VALUES
                    (:id, :part_id, :make, :model, :year_from, :year_to, :equipment_spec)
                RETURNING
                    id::text AS id, part_id::text AS part_id,
                    make, model, year_from, year_to, equipment_spec
                """
                ),
                {
                    "id": fitment_id,
                    "part_id": part["id"],
                    "make": payload.make.strip() if payload.make else None,
                    "model": payload.model.strip() if payload.model else None,
                    "year_from": payload.year_from,
                    "year_to": payload.year_to,
                    "equipment_spec": payload.equipment_spec.strip()
                    if payload.equipment_spec
                    else None,
                },
            )
        )
        .mappings()
        .one()
    )
    await db.commit()
    return FitmentOut(**inserted)


@router.delete(
    "/parts/{part_id}/fitments/{fitment_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_staff_token)],
)
async def delete_fitment(
    part_id: str,
    fitment_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    safe_tenant = validate_tenant_slug(tenant_slug)
    deleted = (
        (
            await db.execute(
                text(
                    """
                DELETE FROM part_fitments f
                USING spare_parts p, tenants t
                WHERE f.id::text = :fitment_id
                  AND f.part_id = p.id
                  AND p.id::text = :part_id
                  AND t.id = p.tenant_id
                  AND t.slug = :tenant_slug
                RETURNING f.id
                """
                ),
                {"fitment_id": fitment_id, "part_id": part_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Fitment not found for tenant part",
        )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/fitment/search", response_model=list[FitmentSearchOut])
async def search_by_fitment_or_cross_ref(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    make: str | None = Query(default=None),
    model: str | None = Query(default=None),
    year: int | None = Query(default=None, ge=1950, le=2035),
    equipment: str | None = Query(default=None),
    ref: str | None = Query(default=None),
    marketplace: bool = Query(default=False),
    filter_tenant_slug: str | None = Query(default=None, min_length=2, max_length=63),
) -> list[FitmentSearchOut]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    safe_filter_slug = validate_tenant_slug(filter_tenant_slug) if filter_tenant_slug else None
    sql = """
        SELECT
            p.id::text AS part_id,
            p.id::text AS id,
            t.slug AS tenant_slug,
            p.sku,
            p.oem_part_number,
            p.brand,
            p.name,
            p.vertical::text AS vertical,
            p.condition_grade::text AS condition_grade,
            p.unit_label,
            p.currency,
            p.unit_price::text AS unit_price,
            p.warranty_notes,
            p.is_published,
            COALESCE(st.on_hand_qty, 0.000)::numeric(14,3)::text AS on_hand_qty,
            COALESCE(st.qty_reserved, 0.000)::numeric(14,3)::text AS qty_reserved,
            GREATEST(
                COALESCE(st.on_hand_qty, 0.000)
                - COALESCE(st.qty_reserved, 0.000)
                - COALESCE(st.qty_staged, 0.000)
                - COALESCE(st.qty_damaged, 0.000),
                0.000
            )::numeric(14,3)::text AS available_qty,
            p.image_url,
            COALESCE(p.media_gallery, '[]'::jsonb) AS media_gallery,
            p.short_video_url,
            p.video_poster_url,
            p.video_duration_sec,
            (
                SELECT STRING_AGG(
                    CONCAT_WS(
                        ' ',
                        NULLIF(CONCAT_WS(' ', f2.make, f2.model), ''),
                        CASE
                            WHEN f2.year_from IS NOT NULL OR f2.year_to IS NOT NULL
                            THEN '(' || COALESCE(f2.year_from::text, '') || '-' || COALESCE(f2.year_to::text, '') || ')'
                            ELSE NULL
                        END,
                        CASE
                            WHEN f2.equipment_spec IS NOT NULL AND f2.equipment_spec <> ''
                            THEN '[' || f2.equipment_spec || ']'
                            ELSE NULL
                        END
                    ),
                    ' · '
                    ORDER BY f2.make NULLS LAST, f2.model NULLS LAST, f2.year_from NULLS LAST
                )
                FROM part_fitments f2
                WHERE f2.part_id = p.id
            ) AS fitments_summary,
            COALESCE(
                ARRAY(
                    SELECT cr2.reference_number
                    FROM part_cross_references cr2
                    WHERE cr2.part_id = p.id
                    ORDER BY cr2.reference_number ASC
                ),
                ARRAY[]::text[]
            ) AS cross_refs
        FROM spare_parts p
        JOIN tenants t ON t.id = p.tenant_id
        LEFT JOIN (
            SELECT
                part_id,
                tenant_id,
                SUM(qty_on_hand) AS on_hand_qty,
                SUM(qty_reserved) AS qty_reserved,
                SUM(qty_staged) AS qty_staged,
                SUM(qty_damaged) AS qty_damaged
            FROM warehouse_stock
            GROUP BY part_id, tenant_id
        ) st ON st.part_id = p.id AND st.tenant_id = p.tenant_id
        WHERE t.is_active = TRUE
          AND p.is_published = TRUE
          AND (
              (:marketplace = TRUE AND t.marketplace_opt_in = TRUE)
              OR (:marketplace = FALSE AND t.slug = :tenant_slug)
          )
          AND (CAST(:filter_tenant_slug AS TEXT) IS NULL OR t.slug = :filter_tenant_slug)
    """
    params: dict[str, object] = {
        "tenant_slug": safe_tenant,
        "marketplace": marketplace,
        "filter_tenant_slug": safe_filter_slug,
    }

    fitment_clauses: list[str] = []
    if make:
        fitment_clauses.append("f.make ILIKE :make")
        params["make"] = f"%{make.strip()}%"
    if model:
        fitment_clauses.append("f.model ILIKE :model")
        params["model"] = f"%{model.strip()}%"
    if year is not None:
        fitment_clauses.append(
            "(f.year_from IS NULL OR f.year_from <= :year) AND (f.year_to IS NULL OR f.year_to >= :year)"
        )
        params["year"] = year
    if equipment:
        fitment_clauses.append("f.equipment_spec ILIKE :equipment")
        params["equipment"] = f"%{equipment.strip()}%"

    if fitment_clauses:
        sql += (
            " AND EXISTS (SELECT 1 FROM part_fitments f WHERE f.part_id = p.id AND "
            + " AND ".join(fitment_clauses)
            + ")"
        )

    if ref:
        sql += """
          AND (
              p.oem_part_number ILIKE :ref
              OR p.sku ILIKE :ref
              OR (
                  :normalized_ref <> ''
                  AND regexp_replace(lower(p.oem_part_number), '[[:space:].-]', '', 'g')
                      LIKE :normalized_ref
              )
              OR (
                  :normalized_ref <> ''
                  AND regexp_replace(lower(p.sku), '[[:space:].-]', '', 'g') LIKE :normalized_ref
              )
              OR EXISTS (
                  SELECT 1 FROM part_cross_references cr
                  WHERE cr.part_id = p.id AND (
                    cr.reference_number ILIKE :ref
                    OR (
                      :normalized_ref <> ''
                      AND regexp_replace(lower(cr.reference_number), '[[:space:].-]', '', 'g')
                          LIKE :normalized_ref
                    )
                  )
              )
          )
        """
        params["ref"] = f"%{ref.strip()}%"
        normalized_ref = "".join(
            character
            for character in ref.lower()
            if not character.isspace() and character not in ".-"
        )
        params["normalized_ref"] = f"%{normalized_ref}%" if normalized_ref else ""

    sql += " ORDER BY p.sku ASC, t.slug ASC LIMIT 100"
    rows = (await db.execute(text(sql), params)).mappings().all()
    out: list[FitmentSearchOut] = []
    for r in rows:
        rec = dict(r)
        rec.update(
            filter_public_media(
                rec.get("image_url"),
                rec.get("media_gallery"),
                rec.get("short_video_url"),
                rec.get("video_poster_url"),
                rec.get("video_duration_sec"),
            )
        )
        out.append(FitmentSearchOut(**rec))
    return out
