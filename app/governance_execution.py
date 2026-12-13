from __future__ import annotations

import uuid
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    PostingEngine,
    get_tenant_base_currency,
    resolve_spot_fx_rate,
)
from app.branding import parse_hex_color
from app.governance_audit import write_governance_audit
from app.inventory import (
    apply_wac_receipt,
    compute_wac_issue_cost,
    resolve_unit_conversion,
)
from app.main import ALLOWED_GRADES, ALLOWED_VERTICALS, AuthVerifyOut, validate_currency
from app.media import validate_tenant_slug
from app.notifications import notify_low_stock, notify_payment_reviewed
from app.plans import (
    BILLING_CYCLE_DAYS,
    PLAN_CATALOG,
    enforce_tenant_write_quota,
    next_subscription_expiry,
    tenant_resource_usage,
)
from app.routers.erp_and_marketplace import (
    ALLOWED_ORDER_STATUSES,
    OrderStatusIn,
    PartCreateIn,
    PartUpdateIn,
    _transition_order_status,
)
from app.routers.stock_and_fitment import MAX_STOCK_QTY


class StrictPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")


class StockAdjustmentPayload(StrictPayload):
    warehouse_id: str
    part_id: str
    delta_qty: Decimal = Field(
        ge=-MAX_STOCK_QTY,
        le=MAX_STOCK_QTY,
        allow_inf_nan=False,
    )
    reason: str = Field(default="manual_adjustment", min_length=2, max_length=120)
    unit_label: str | None = Field(default=None, max_length=32)
    unit_cost: Decimal | None = Field(default=None, ge=0, allow_inf_nan=False)
    currency: str | None = Field(default=None, max_length=8)
    bucket: Literal["sellable", "damaged"] = "sellable"


class PlanChangePayload(StrictPayload):
    plan_tier: Literal["starter", "pro", "enterprise"] | None = None
    billing_cycle: Literal["monthly", "quarterly", "annual", "yearly"] | None = None
    billing_status: Literal["active", "trial", "past_due", "suspended", "cancelled"] | None = None
    subscription_expires_at: str | None = Field(default=None, max_length=64)
    payment_method: (
        Literal["kuraimi", "jawali", "onecash", "bank_transfer", "card_usd", "cash"] | None
    ) = None


class TenantChangePayload(StrictPayload):
    brand_name_ar: str | None = Field(default=None, min_length=2, max_length=160)
    brand_name_en: str | None = Field(default=None, min_length=2, max_length=160)
    tagline_ar: str | None = Field(default=None, max_length=240)
    tagline_en: str | None = Field(default=None, max_length=240)
    logo_url: str | None = Field(default=None, max_length=500)
    favicon_url: str | None = Field(default=None, max_length=500)
    city: str | None = Field(default=None, max_length=100)
    phone: str | None = Field(default=None, max_length=64)
    whatsapp: str | None = Field(default=None, max_length=64)
    brand_color: str | None = Field(default=None, max_length=32)
    accent_theme: (
        Literal[
            "trading_emerald", "light", "light_crisp", "dark", "slate_dark", "warm_sand", "royal"
        ]
        | None
    ) = None
    default_currency: Literal["YER", "USD", "SAR"] | None = None
    marketplace_opt_in: bool | None = None
    is_active: bool | None = None


class TenantCreatePayload(StrictPayload):
    slug: str = Field(min_length=2, max_length=63)
    name: str = Field(min_length=2, max_length=160)
    brand_name_ar: str | None = Field(default=None, max_length=160)
    brand_name_en: str | None = Field(default=None, max_length=160)
    tagline_ar: str | None = Field(default=None, max_length=240)
    tagline_en: str | None = Field(default=None, max_length=240)
    logo_url: str | None = Field(default=None, max_length=500)
    favicon_url: str | None = Field(default=None, max_length=500)
    city: str | None = Field(default="صنعاء", max_length=100)
    phone: str | None = Field(default=None, max_length=64)
    whatsapp: str | None = Field(default=None, max_length=64)
    brand_color: str | None = Field(default=None, max_length=32)
    accent_theme: Literal[
        "trading_emerald", "light", "light_crisp", "dark", "slate_dark", "warm_sand", "royal"
    ] = "trading_emerald"
    plan_tier: Literal["starter", "pro", "enterprise"] = "starter"
    billing_cycle: Literal["monthly", "quarterly", "annual", "yearly"] = "monthly"
    payment_method: Literal["kuraimi", "jawali", "onecash", "bank_transfer", "card_usd", "cash"] = (
        "kuraimi"
    )
    default_currency: Literal["YER", "USD", "SAR"] = "YER"
    marketplace_opt_in: bool = True


class PaymentReviewPayload(StrictPayload):
    status: Literal["approved", "rejected"]
    notes: str | None = Field(default=None, max_length=2000)


def _validate_payload(model: type[BaseModel], payload: dict[str, object]) -> BaseModel:
    try:
        return model.model_validate(payload)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=exc.errors(include_url=False),
        ) from exc


def _parse_entity_id(entity_id: str | None, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(entity_id or "")
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"A valid {label} entity_id is required",
        ) from exc


async def _tenant_row(db: AsyncSession, tenant_id: object, *, lock: bool = True):
    lock_clause = "FOR UPDATE OF t" if lock else ""
    row = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT t.id, t.slug, t.name, t.default_currency, t.marketplace_opt_in,
                           t.is_active,
                           COALESCE(b.brand_name_ar, t.name) AS brand_name_ar,
                           COALESCE(b.brand_name_en, t.name) AS brand_name_en,
                           b.tagline_ar, b.tagline_en, b.logo_url, b.favicon_url, b.city,
                           b.phone, b.whatsapp, b.brand_color,
                           COALESCE(b.accent_theme, 'trading_emerald') AS accent_theme,
                           COALESCE(b.plan_tier, 'pro') AS plan_tier,
                           COALESCE(b.billing_cycle, 'monthly') AS billing_cycle,
                           COALESCE(b.billing_status, 'active') AS billing_status,
                           COALESCE(b.payment_method, 'kuraimi') AS payment_method,
                           b.subscription_expires_at
                    FROM tenants t
                    LEFT JOIN tenant_branding b ON b.tenant_id = t.id
                    WHERE t.id = :tenant_id
                    {lock_clause}
                    """
                ),
                {"tenant_id": tenant_id},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")
    return row


async def _apply_part(
    db: AsyncSession,
    tenant_id: object,
    entity_id: str | None,
    action: str,
    raw_payload: dict[str, object],
) -> dict[str, object]:
    if action == "create":
        if entity_id is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Part create requests must not specify entity_id",
            )
        payload = _validate_payload(PartCreateIn, raw_payload)
        if set(raw_payload) - set(PartCreateIn.model_fields):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Unsupported part fields",
            )
        if payload.vertical not in ALLOWED_VERTICALS:
            raise HTTPException(status_code=400, detail="Invalid vertical")
        if payload.condition_grade not in ALLOWED_GRADES:
            raise HTTPException(status_code=400, detail="Invalid condition_grade")
        tenant = await _tenant_row(db, tenant_id)
        if not tenant["is_active"]:
            raise HTTPException(status_code=409, detail="Cannot add parts to an inactive tenant")
        await enforce_tenant_write_quota(db, tenant_id, "parts")
        sku = payload.sku.strip().upper()
        duplicate = await db.scalar(
            text("SELECT id FROM spare_parts WHERE tenant_id = :tenant_id AND sku = :sku"),
            {"tenant_id": tenant_id, "sku": sku},
        )
        if duplicate:
            raise HTTPException(status_code=409, detail="SKU already exists for tenant")
        part_id = uuid.uuid4()
        currency = validate_currency(payload.currency, fallback=tenant["default_currency"])
        await db.execute(
            text(
                """
                INSERT INTO spare_parts
                    (id, tenant_id, sku, oem_part_number, brand, name, vertical,
                     condition_grade, unit_label, currency, unit_price, warranty_notes,
                     is_published)
                VALUES
                    (:id, :tenant_id, :sku, :oem, :brand, :name,
                     CAST(:vertical AS part_vertical), CAST(:grade AS condition_grade),
                     :unit_label, :currency, :unit_price, :warranty_notes, :is_published)
                """
            ),
            {
                "id": part_id,
                "tenant_id": tenant_id,
                "sku": sku,
                "oem": payload.oem_part_number.strip().upper(),
                "brand": payload.brand.strip() if payload.brand else None,
                "name": payload.name.strip(),
                "vertical": payload.vertical,
                "grade": payload.condition_grade,
                "unit_label": payload.unit_label.strip(),
                "currency": currency,
                "unit_price": payload.unit_price.quantize(Decimal("0.01")),
                "warranty_notes": (
                    payload.warranty_notes.strip() if payload.warranty_notes else None
                ),
                "is_published": payload.is_published,
            },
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
                "tenant_id": tenant_id,
                "part_id": part_id,
                "unit_label": payload.unit_label.strip(),
            },
        )
        return {"part_id": str(part_id), "sku": sku, "unit_price": str(payload.unit_price)}

    if action != "update":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Unsupported part action",
        )

    part_id = _parse_entity_id(entity_id, "part")
    if set(raw_payload) - set(PartUpdateIn.model_fields):
        raise HTTPException(status_code=422, detail="Unsupported part fields")
    payload = _validate_payload(PartUpdateIn, raw_payload)
    fields = {
        key: value
        for key, value in payload.model_dump(exclude_unset=True).items()
        if value is not None
    }
    if not fields:
        raise HTTPException(status_code=422, detail="Part update payload cannot be empty")
    if payload.vertical is not None and payload.vertical not in ALLOWED_VERTICALS:
        raise HTTPException(status_code=400, detail="Invalid vertical")
    if payload.condition_grade is not None and payload.condition_grade not in ALLOWED_GRADES:
        raise HTTPException(status_code=400, detail="Invalid condition_grade")
    tenant = await _tenant_row(db, tenant_id)
    if not tenant["is_active"]:
        raise HTTPException(status_code=409, detail="Cannot update parts for an inactive tenant")
    existing = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, sku, tenant_id FROM spare_parts
                    WHERE id = :part_id AND tenant_id = :tenant_id
                    FOR UPDATE
                    """
                ),
                {"part_id": part_id, "tenant_id": tenant_id},
            )
        )
        .mappings()
        .first()
    )
    if not existing:
        raise HTTPException(status_code=404, detail="Part not found in tenant")

    assignments: list[str] = []
    values: dict[str, object] = {"part_id": part_id, "tenant_id": tenant_id}
    for field, value in fields.items():
        if field == "unit_price" and value is not None:
            value = value.quantize(Decimal("0.01"))
        elif field == "currency" and value is not None:
            value = validate_currency(value)
        elif field in {"oem_part_number"} and value is not None:
            value = value.strip().upper()
        elif isinstance(value, str):
            value = value.strip()
        if field == "vertical":
            assignments.append(f"{field} = CAST(:{field} AS part_vertical)")
        elif field == "condition_grade":
            assignments.append(f"{field} = CAST(:{field} AS condition_grade)")
        else:
            assignments.append(f"{field} = :{field}")
        values[field] = value
    assignments.append("updated_at = now()")
    await db.execute(
        text(
            f"""
            UPDATE spare_parts SET {", ".join(assignments)}
            WHERE id = :part_id AND tenant_id = :tenant_id
            """
        ),
        values,
    )
    return {
        "part_id": str(part_id),
        "sku": existing["sku"],
        "changed_fields": sorted(fields),
    }


async def _apply_stock_adjustment(
    db: AsyncSession,
    tenant_id: object,
    entity_id: str | None,
    raw_payload: dict[str, object],
    actor: str,
) -> dict[str, object]:
    payload = _validate_payload(StockAdjustmentPayload, raw_payload)
    delta = payload.delta_qty.quantize(Decimal("0.001"))
    if delta == Decimal("0.000"):
        raise HTTPException(status_code=400, detail="delta_qty must be non-zero")
    warehouse_id = _parse_entity_id(payload.warehouse_id, "warehouse")
    part_id = _parse_entity_id(payload.part_id, "part")
    if entity_id is not None and _parse_entity_id(entity_id, "stock part") != part_id:
        raise HTTPException(
            status_code=422,
            detail="Stock adjustment entity_id must match payload.part_id",
        )
    tenant = await _tenant_row(db, tenant_id)
    if not tenant["is_active"]:
        raise HTTPException(status_code=409, detail="Cannot adjust stock for an inactive tenant")

    warehouse = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, code, name FROM warehouses
                    WHERE id = :warehouse_id AND tenant_id = :tenant_id AND is_active = TRUE
                    FOR UPDATE
                    """
                ),
                {"warehouse_id": warehouse_id, "tenant_id": tenant_id},
            )
        )
        .mappings()
        .first()
    )
    if not warehouse:
        raise HTTPException(status_code=404, detail="Active warehouse not found in tenant")
    part = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, sku, reorder_qty FROM spare_parts
                    WHERE id = :part_id AND tenant_id = :tenant_id
                    FOR UPDATE
                    """
                ),
                {"part_id": part_id, "tenant_id": tenant_id},
            )
        )
        .mappings()
        .first()
    )
    if not part:
        raise HTTPException(status_code=404, detail="Part not found in tenant")

    raw_qty = delta
    delta, base_unit_label, _pack_mult, _u_lbl, _t_price = await resolve_unit_conversion(
        db,
        tenant_id=tenant_id,
        part_id=part_id,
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
                {"warehouse_id": warehouse_id, "part_id": part_id},
            )
        )
        .mappings()
        .first()
    )
    old_qty = Decimal(str(current["qty_on_hand"])) if current else Decimal("0.000")
    reserved_qty = Decimal(str(current["qty_reserved"])) if current else Decimal("0.000")
    staged_qty = Decimal(str(current["qty_staged"])) if current else Decimal("0.000")
    damaged_qty = Decimal(str(current["qty_damaged"])) if current else Decimal("0.000")
    delta_damaged = delta if payload.bucket == "damaged" else Decimal("0.000")
    new_damaged = (damaged_qty + delta_damaged).quantize(Decimal("0.001"))
    previous_available = (
        max(old_qty - reserved_qty - staged_qty - damaged_qty, Decimal("0.000"))
        if current is not None
        else None
    )
    new_qty = (old_qty + delta).quantize(Decimal("0.001"))
    if new_qty < 0 or new_damaged < 0:
        raise HTTPException(status_code=409, detail="Adjustment would result in negative stock")
    if reserved_qty + staged_qty + new_damaged > new_qty:
        raise HTTPException(
            status_code=409,
            detail="Adjustment would make stock lower than reserved, staged, and damaged quantities",
        )
    if new_qty > MAX_STOCK_QTY:
        raise HTTPException(status_code=400, detail="Resulting stock exceeds supported maximum")
    wac_handles_on_hand = delta > Decimal("0.000") and payload.unit_cost is not None
    if current:
        await db.execute(
            text(
                """
                UPDATE warehouse_stock
                SET qty_on_hand = CASE WHEN :wac_handles THEN qty_on_hand ELSE :qty END,
                    qty_damaged = :qty_damaged,
                    updated_at = now()
                WHERE id = :id
                """
            ),
            {
                "wac_handles": wac_handles_on_hand,
                "qty": new_qty,
                "qty_damaged": new_damaged,
                "id": current["id"],
            },
        )
    else:
        await db.execute(
            text(
                """
                INSERT INTO warehouse_stock
                    (id, tenant_id, warehouse_id, part_id, qty_on_hand, qty_reserved, qty_staged, qty_damaged)
                VALUES (:id, :tenant_id, :warehouse_id, :part_id, :qty, :reserved, :staged, :damaged)
                """
            ),
            {
                "id": uuid.uuid4(),
                "tenant_id": tenant_id,
                "warehouse_id": warehouse_id,
                "part_id": part_id,
                "qty": Decimal("0.000") if wac_handles_on_hand else new_qty,
                "reserved": reserved_qty,
                "staged": staged_qty,
                "damaged": new_damaged,
            },
        )
    unit_cost_snap = Decimal(str(current["unit_cost_avg"])) if current else Decimal("0.000000")
    cost_delta = Decimal("0.00")
    base_curr = await get_tenant_base_currency(db, tenant_id)
    if wac_handles_on_hand:
        raw_cost = (abs(raw_qty) * Decimal(str(payload.unit_cost))).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
        cost_curr = (payload.currency or base_curr).strip().upper()
        if cost_curr != base_curr:
            fx_rate, _cap, _src = await resolve_spot_fx_rate(
                db, tenant_id=tenant_id, from_currency=cost_curr, to_currency=base_curr
            )
            added_cost_base = (raw_cost * fx_rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        else:
            added_cost_base = raw_cost
        _q, unit_cost_avg, _tot = await apply_wac_receipt(
            db,
            tenant_id=tenant_id,
            warehouse_id=warehouse_id,
            part_id=part_id,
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
        unit_cost_snap, issue_cost_base, new_total_val = compute_wac_issue_cost(
            stock_row=current,
            issue_base_qty=abs(delta),
            new_qty_on_hand=new_qty,
        )
        await db.execute(
            text("UPDATE warehouse_stock SET total_cost_value = :val, updated_at = now() WHERE id = :id"),
            {"id": current["id"], "val": new_total_val},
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
                    "description": f"Governance stock increase ({part['sku']})",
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
                    "description": f"Governance stock deduction ({part['sku']})",
                },
            ]
        )
        await PostingEngine.create_journal(
            db,
            tenant_id=tenant_id,
            source_type="stock_adjustment",
            source_id=f"{warehouse_id}:{part_id}:{uuid.uuid4()}",
            entry_date=datetime.now(UTC).date(),
            currency=base_curr,
            description=f"Stock adjustment ({part['sku']}): {payload.reason.strip()}",
            lines=lines,
            actor=actor,
            status_target="posted",
            allow_control_accounts=True,
            idempotency_key=f"gov_stock_adj:{warehouse_id}:{part_id}:{uuid.uuid4()}",
        )

    reason = payload.reason.strip()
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
                :delta, 0.000, :qty_after, :reserved_after,
                0.000, :staged_after, :delta_damaged, :damaged_after,
                :unit_cost_snapshot, :total_cost_delta, :reference, :actor, :reason
            )
            """
        ),
        {
            "id": uuid.uuid4(),
            "tenant_id": tenant_id,
            "warehouse_id": warehouse_id,
            "part_id": part_id,
            "delta": delta,
            "qty_after": new_qty,
            "reserved_after": reserved_qty,
            "staged_after": staged_qty,
            "delta_damaged": delta_damaged,
            "damaged_after": new_damaged,
            "unit_cost_snapshot": unit_cost_snap,
            "total_cost_delta": cost_delta,
            "reference": reason,
            "actor": actor,
            "reason": reason,
        },
    )
    await write_governance_audit(
        db,
        tenant_id=tenant_id,
        entity_type="stock_adjustment",
        entity_id=str(part_id),
        action="stock_adjusted",
        actor=actor,
        notes=reason,
        details={
            "warehouse_id": str(warehouse_id),
            "part_id": str(part_id),
            "delta_qty": str(delta),
            "base_unit_label": base_unit_label,
            "bucket": payload.bucket,
            "qty_on_hand_after": str(new_qty),
            "cost_delta": str(cost_delta),
        },
    )
    await notify_low_stock(
        db,
        tenant_id=tenant_id,
        part_id=part_id,
        sku=str(part["sku"]),
        available_qty=max(new_qty - reserved_qty - staged_qty - new_damaged, Decimal("0.000")),
        reorder_qty=Decimal(str(part["reorder_qty"])),
        previous_available_qty=previous_available,
    )
    return {
        "warehouse_id": str(warehouse_id),
        "part_id": str(part_id),
        "sku": part["sku"],
        "delta_qty": str(delta),
        "qty_on_hand": str(new_qty),
        "qty_damaged": str(new_damaged),
    }


def _parse_expiry(value: str | None) -> datetime | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    try:
        parsed = datetime.fromisoformat(
            cleaned[:-1] + "+00:00" if cleaned.endswith("Z") else cleaned
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid ISO-8601 subscription expiry") from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    if parsed <= datetime.now(UTC):
        raise HTTPException(status_code=422, detail="Subscription expiry must be in the future")
    return parsed


async def _create_tenant(
    db: AsyncSession,
    raw_payload: dict[str, object],
    actor: str,
) -> dict[str, object]:
    payload = _validate_payload(TenantCreatePayload, raw_payload)
    slug = validate_tenant_slug(payload.slug)
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Tenant name cannot be blank")
    existing = await db.scalar(text("SELECT id FROM tenants WHERE slug = :slug"), {"slug": slug})
    if existing:
        raise HTTPException(status_code=409, detail="Tenant slug already exists")
    tenant_id = uuid.uuid4()
    brand_name_ar = (payload.brand_name_ar or name).strip() or name
    brand_name_en = (payload.brand_name_en or slug).strip() or slug
    brand_color = payload.brand_color
    if brand_color:
        parsed_color = parse_hex_color(brand_color)
        if not parsed_color:
            raise HTTPException(status_code=422, detail="Invalid brand_color")
        brand_color = parsed_color[3]
    city = payload.city.strip() if payload.city else None
    await db.execute(
        text(
            """
            INSERT INTO tenants (id, slug, name, default_currency, marketplace_opt_in, is_active)
            VALUES (:id, :slug, :name, :currency, :marketplace_opt_in, TRUE)
            """
        ),
        {
            "id": tenant_id,
            "slug": slug,
            "name": name,
            "currency": validate_currency(payload.default_currency),
            "marketplace_opt_in": payload.marketplace_opt_in,
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO tenant_branding (
                tenant_id, brand_name_ar, brand_name_en, tagline_ar, tagline_en,
                logo_url, favicon_url, city, phone, whatsapp, brand_color,
                accent_theme, plan_tier, billing_cycle, billing_status, payment_method
            )
            VALUES (
                :tenant_id, :brand_name_ar, :brand_name_en, :tagline_ar, :tagline_en,
                :logo_url, :favicon_url, :city, :phone, :whatsapp, :brand_color,
                :accent_theme, :plan_tier, :billing_cycle, 'active', :payment_method
            )
            """
        ),
        {
            "tenant_id": tenant_id,
            "brand_name_ar": brand_name_ar,
            "brand_name_en": brand_name_en,
            "tagline_ar": payload.tagline_ar.strip() if payload.tagline_ar else None,
            "tagline_en": payload.tagline_en.strip() if payload.tagline_en else None,
            "logo_url": payload.logo_url.strip() if payload.logo_url else None,
            "favicon_url": payload.favicon_url.strip() if payload.favicon_url else None,
            "city": city,
            "phone": payload.phone.strip() if payload.phone else None,
            "whatsapp": payload.whatsapp.strip() if payload.whatsapp else None,
            "brand_color": brand_color,
            "accent_theme": payload.accent_theme,
            "plan_tier": payload.plan_tier,
            "billing_cycle": payload.billing_cycle,
            "payment_method": payload.payment_method,
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO warehouses (id, tenant_id, code, name, city, is_active)
            VALUES (:id, :tenant_id, 'WH-MAIN', :name, :city, TRUE)
            """
        ),
        {
            "id": uuid.uuid4(),
            "tenant_id": tenant_id,
            "name": f"المستودع الرئيسي — {brand_name_ar}",
            "city": city,
        },
    )
    await write_governance_audit(
        db,
        tenant_id=tenant_id,
        entity_type="tenant",
        entity_id=slug,
        action="tenant_created",
        actor=actor,
        notes=None,
        details={
            "plan_tier": payload.plan_tier,
            "billing_cycle": payload.billing_cycle,
            "marketplace_opt_in": payload.marketplace_opt_in,
        },
    )
    return {
        "tenant_id": str(tenant_id),
        "tenant_slug": slug,
        "plan_tier": payload.plan_tier,
    }


async def _apply_tenant_or_plan(
    db: AsyncSession,
    tenant_id: object,
    entity_type: str,
    action: str,
    raw_payload: dict[str, object],
) -> dict[str, object]:
    model: type[BaseModel]
    if entity_type == "tenant" and action == "update":
        model = TenantChangePayload
    elif entity_type == "plan" and action == "plan_change":
        model = PlanChangePayload
    else:
        raise HTTPException(status_code=422, detail="Unsupported tenant or plan action")
    payload = _validate_payload(model, raw_payload)
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=422, detail="Governance payload cannot be empty")
    non_nullable_fields = {
        "plan_tier",
        "billing_cycle",
        "billing_status",
        "payment_method",
        "accent_theme",
        "default_currency",
        "marketplace_opt_in",
        "is_active",
    }
    if any(key in changes and changes[key] is None for key in non_nullable_fields):
        raise HTTPException(status_code=422, detail="Required setting values cannot be null")
    tenant = await _tenant_row(db, tenant_id)

    if entity_type == "plan":
        if "subscription_expires_at" in changes:
            changes["subscription_expires_at"] = _parse_expiry(changes["subscription_expires_at"])
        next_tier = str(changes.get("plan_tier", tenant["plan_tier"]))
        limits = PLAN_CATALOG[next_tier]["limits"]
        usage = await tenant_resource_usage(db, tenant_id)
        for resource, limit in limits.items():
            if limit is not None and usage[resource] > limit:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": "plan_downgrade_exceeds_usage",
                        "resource": resource,
                        "used": usage[resource],
                        "limit": limit,
                    },
                )
    else:
        for key, value in changes.items():
            if isinstance(value, str):
                changes[key] = value.strip() or None

    tenant_changes = {
        key: changes[key]
        for key in ("default_currency", "marketplace_opt_in", "is_active")
        if key in changes
    }
    if tenant_changes:
        if "default_currency" in tenant_changes:
            tenant_changes["default_currency"] = validate_currency(
                tenant_changes["default_currency"]
            )
        await db.execute(
            text(
                """
                UPDATE tenants
                SET default_currency = :currency,
                    marketplace_opt_in = :marketplace_opt_in,
                    is_active = :is_active,
                    updated_at = now()
                WHERE id = :tenant_id
                """
            ),
            {
                "tenant_id": tenant_id,
                "currency": tenant_changes.get("default_currency", tenant["default_currency"]),
                "marketplace_opt_in": tenant_changes.get(
                    "marketplace_opt_in", tenant["marketplace_opt_in"]
                ),
                "is_active": tenant_changes.get("is_active", tenant["is_active"]),
            },
        )
    branding_fields = {
        "brand_name_ar",
        "brand_name_en",
        "tagline_ar",
        "tagline_en",
        "logo_url",
        "favicon_url",
        "city",
        "phone",
        "whatsapp",
        "brand_color",
        "accent_theme",
        "plan_tier",
        "billing_cycle",
        "billing_status",
        "payment_method",
        "subscription_expires_at",
    }
    branding_changes = {key: value for key, value in changes.items() if key in branding_fields}
    if "brand_color" in branding_changes and branding_changes["brand_color"] is not None:
        parsed_color = parse_hex_color(str(branding_changes["brand_color"]))
        if not parsed_color:
            raise HTTPException(status_code=422, detail="Invalid brand_color")
        branding_changes["brand_color"] = parsed_color[3]
    current_branding = {
        key: tenant[key]
        for key in branding_fields
        if key in tenant and key not in {"subscription_expires_at"}
    }
    current_branding["subscription_expires_at"] = tenant["subscription_expires_at"]
    current_branding.update(branding_changes)
    current_branding["brand_name_ar"] = current_branding["brand_name_ar"] or tenant["name"]
    current_branding["brand_name_en"] = current_branding["brand_name_en"] or tenant["name"]
    columns = [
        "brand_name_ar",
        "brand_name_en",
        "tagline_ar",
        "tagline_en",
        "logo_url",
        "favicon_url",
        "city",
        "phone",
        "whatsapp",
        "brand_color",
        "accent_theme",
        "plan_tier",
        "billing_cycle",
        "billing_status",
        "payment_method",
        "subscription_expires_at",
    ]
    await db.execute(
        text(
            f"""
            INSERT INTO tenant_branding (tenant_id, {", ".join(columns)}, updated_at)
            VALUES (:tenant_id, {", ".join(f":{column}" for column in columns)}, now())
            ON CONFLICT (tenant_id) DO UPDATE SET
                {", ".join(f"{column} = EXCLUDED.{column}" for column in columns)},
                updated_at = now()
            """
        ),
        {"tenant_id": tenant_id, **current_branding},
    )
    return {
        "tenant_slug": tenant["slug"],
        "changed_fields": sorted(changes),
        "plan_tier": current_branding["plan_tier"],
        "is_active": tenant_changes.get("is_active", tenant["is_active"]),
        "marketplace_opt_in": tenant_changes.get(
            "marketplace_opt_in", tenant["marketplace_opt_in"]
        ),
    }


async def _apply_payment_review(
    db: AsyncSession,
    tenant_id: object,
    entity_id: str | None,
    raw_payload: dict[str, object],
) -> dict[str, object]:
    payment_id = _parse_entity_id(entity_id, "payment")
    payload = _validate_payload(PaymentReviewPayload, raw_payload)
    if payload.status == "rejected" and not (payload.notes and payload.notes.strip()):
        raise HTTPException(status_code=422, detail="Notes are required when rejecting a payment")
    tenant = await _tenant_row(db, tenant_id)
    payment = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, tenant_slug, plan_tier, billing_cycle, payment_method, status
                    FROM saas_payments
                    WHERE id = :payment_id AND tenant_slug = :tenant_slug
                    FOR UPDATE
                    """
                ),
                {"payment_id": payment_id, "tenant_slug": tenant["slug"]},
            )
        )
        .mappings()
        .first()
    )
    if not payment:
        raise HTTPException(status_code=404, detail="Payment not found in tenant")
    if payment["status"] != "pending":
        raise HTTPException(status_code=409, detail="Only pending payments can be reviewed")
    if payment["plan_tier"] not in PLAN_CATALOG:
        raise HTTPException(status_code=409, detail="Payment references an invalid plan")
    if payment["billing_cycle"] not in BILLING_CYCLE_DAYS:
        raise HTTPException(status_code=409, detail="Payment references an invalid billing cycle")
    limits = PLAN_CATALOG[str(payment["plan_tier"])]["limits"]
    usage = await tenant_resource_usage(db, tenant_id)
    for resource, limit in limits.items():
        if limit is not None and usage[resource] > limit:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "plan_downgrade_exceeds_usage",
                    "resource": resource,
                    "used": usage[resource],
                    "limit": limit,
                },
            )
    now = datetime.now(UTC)
    if payload.status == "approved":
        expiry = next_subscription_expiry(
            tenant["subscription_expires_at"], str(payment["billing_cycle"]), now=now
        )
        await db.execute(
            text(
                """
                INSERT INTO tenant_branding (
                    tenant_id, brand_name_ar, brand_name_en, plan_tier, billing_cycle,
                    billing_status, payment_method, subscription_expires_at, updated_at
                )
                SELECT t.id, t.name, t.name, :plan_tier, :billing_cycle,
                       'active', :payment_method, :expires_at, now()
                FROM tenants t WHERE t.id = :tenant_id
                ON CONFLICT (tenant_id) DO UPDATE
                SET plan_tier = EXCLUDED.plan_tier,
                    billing_cycle = EXCLUDED.billing_cycle,
                    billing_status = 'active',
                    payment_method = EXCLUDED.payment_method,
                    subscription_expires_at = EXCLUDED.subscription_expires_at,
                    updated_at = now()
                """
            ),
            {
                "plan_tier": payment["plan_tier"],
                "billing_cycle": payment["billing_cycle"],
                "payment_method": payment["payment_method"],
                "expires_at": expiry,
                "tenant_id": tenant_id,
            },
        )
    await db.execute(
        text(
            """
            UPDATE saas_payments
            SET status = :review_status, reviewed_at = :reviewed_at,
                reviewed_by = 'platform_admin', notes = COALESCE(:notes, notes)
            WHERE id = :payment_id
            """
        ),
        {
            "review_status": payload.status,
            "reviewed_at": now,
            "notes": payload.notes.strip() if payload.notes else None,
            "payment_id": payment_id,
        },
    )
    await notify_payment_reviewed(
        db,
        tenant_id=tenant_id,
        payment_id=payment_id,
        tenant_slug=str(tenant["slug"]),
        decision=payload.status,
    )
    return {
        "payment_id": str(payment_id),
        "status": payload.status,
        "tenant_slug": tenant["slug"],
    }


async def execute_governance_payload(
    db: AsyncSession,
    *,
    tenant_id: object,
    tenant_slug: str | None,
    entity_type: str,
    entity_id: str | None,
    requested_action: str,
    payload: dict[str, object],
    actor: str,
) -> dict[str, object]:
    if tenant_id is None:
        raise HTTPException(status_code=422, detail="Approved mutations require a tenant")
    if entity_type == "part":
        return await _apply_part(db, tenant_id, entity_id, requested_action, payload)
    if entity_type == "stock_adjustment" and requested_action == "adjust":
        return await _apply_stock_adjustment(db, tenant_id, entity_id, payload, actor)
    if entity_type == "order" and requested_action == "status_change":
        if tenant_slug is None:
            raise HTTPException(status_code=404, detail="Tenant not found")
        order_id = _parse_entity_id(entity_id, "order")
        order_payload = _validate_payload(OrderStatusIn, payload)
        if set(payload) - set(OrderStatusIn.model_fields):
            raise HTTPException(status_code=422, detail="Unsupported order status fields")
        if order_payload.status not in ALLOWED_ORDER_STATUSES:
            raise HTTPException(status_code=400, detail="Invalid order status")
        auth = AuthVerifyOut(
            authenticated=True,
            role=actor,
            is_admin=actor == "platform_admin",
            auth_configured=True,
        )
        result = await _transition_order_status(
            str(order_id), order_payload, tenant_slug, auth, db, commit=False
        )
        return {"order_id": result.id, "status": result.status}
    if entity_type == "tenant" and requested_action == "create":
        return await _create_tenant(db, payload, actor)
    if entity_type in {"tenant", "plan"}:
        if tenant_slug is None:
            raise HTTPException(status_code=404, detail="Tenant not found")
        return await _apply_tenant_or_plan(db, tenant_id, entity_type, requested_action, payload)
    if entity_type == "payment" and requested_action == "payment_review":
        return await _apply_payment_review(db, tenant_id, entity_id, payload)
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail=f"Unsupported governance action: {entity_type}/{requested_action}",
    )
