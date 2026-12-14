"""Procure-to-Pay (P2P): Vendors (2111xxxx), Multi-line POs, QC GRNs, Landed Cost, 3-Way Match Bills & AP Settlements."""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    FX_QUANT,
    PAYMENT_METHOD_ACCOUNT_CODES,
    POSTED_QUANT,
    PostingEngine,
    account_ids_by_code,
    check_accounting_period,
    convert_money,
    ensure_default_accounts,
    get_account_posted_base_balance,
    get_tenant_base_currency,
    provision_subledger_account,
    resolve_spot_fx_rate,
)
from app.governance_audit import write_governance_audit
from app.inventory import QTY_QUANT, apply_wac_capitalization_only, apply_wac_receipt, resolve_unit_conversion
from app.main import (
    AuthVerifyOut,
    get_db,
    require_staff_token,
    require_tenant_id,
    validate_currency,
)
from app.media import validate_tenant_slug
from app.notifications import emit_notification
from app.tax_engine import compute_line_vat, resolve_effective_tax_rate

router = APIRouter(prefix="/api/v1/procurement", tags=["procurement-p2p"])

MAX_AMOUNT = Decimal("999999999999.99")
MAX_QTY = Decimal("999999999.999")
COST_QUANT = Decimal("0.000001")


class VendorCreateIn(BaseModel):
    code: str = Field(min_length=2, max_length=32)
    name_ar: str = Field(min_length=2, max_length=160)
    name_en: str | None = Field(default=None, max_length=160)
    city_ar: str | None = Field(default=None, max_length=100)
    city_en: str | None = Field(default=None, max_length=100)
    phone: str | None = Field(default=None, max_length=64)
    email: str | None = Field(default=None, max_length=160)
    tax_number: str | None = Field(default=None, max_length=64)
    currency: str = Field(default="YER", max_length=8)
    payment_terms_ar: str | None = Field(default="آجل 30 يوماً", max_length=120)
    payment_terms_en: str | None = Field(default="Net 30 Days", max_length=120)
    specialty_vertical: str | None = Field(default="auto_vehicle", max_length=64)
    default_wht_code: str | None = Field(default=None, max_length=32)
    tax_exempt: bool = False


class VendorOut(BaseModel):
    id: str
    tenant_slug: str
    code: str
    name_ar: str
    name_en: str
    city_ar: str | None = None
    city_en: str | None = None
    phone: str | None = None
    email: str | None = None
    tax_number: str | None = None
    currency: str
    payment_terms_ar: str | None = None
    payment_terms_en: str | None = None
    specialty_vertical: str | None = None
    default_wht_code: str | None = None
    tax_exempt: bool = False
    coa_account_code: str | None = None
    is_active: bool
    created_at: str


class PoLineIn(BaseModel):
    part_id: str
    unit_label: str | None = Field(default=None, max_length=32)
    ordered_qty: Decimal = Field(gt=Decimal("0"), le=MAX_QTY, allow_inf_nan=False)
    unit_cost: Decimal = Field(gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    tax_code: str | None = Field(default=None, max_length=32)


class PoCreateIn(BaseModel):
    vendor_id: str
    warehouse_id: str
    currency: str | None = Field(default=None, max_length=8)
    expected_date: date | None = None
    tax_code: str | None = Field(default=None, max_length=32)
    notes: str | None = Field(default=None, max_length=2000)
    lines: list[PoLineIn] = Field(min_length=1, max_length=100)


class PoStatusIn(BaseModel):
    status: Literal["po_draft", "po_sent", "grn_receiving", "grn_posted", "cancelled"]


class LandedCostLineIn(BaseModel):
    charge_type: str = Field(min_length=2, max_length=32)
    allocation_method: Literal["value", "quantity"] = "value"
    currency: str | None = Field(default=None, max_length=8)
    amount: Decimal = Field(gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    credit_account_code: str = Field(default="214113", max_length=24)
    vendor_id: str | None = None
    reference: str | None = Field(default=None, max_length=120)


class GrnLineReceiveIn(BaseModel):
    po_line_id: str | None = None
    part_id: str
    unit_label: str | None = Field(default=None, max_length=32)
    received_qty: Decimal = Field(gt=Decimal("0"), le=MAX_QTY, allow_inf_nan=False)
    rejected_qc_qty: Decimal = Field(default=Decimal("0"), ge=Decimal("0"), le=MAX_QTY, allow_inf_nan=False)
    unit_cost: Decimal | None = Field(default=None, gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)

    @model_validator(mode="after")
    def check_accepted_positive(self) -> GrnLineReceiveIn:
        if self.rejected_qc_qty >= self.received_qty:
            raise ValueError("Accepted quantity (received_qty - rejected_qc_qty) must be positive")
        return self


class GrnCreateIn(BaseModel):
    po_id: str | None = None
    vendor_id: str | None = None
    warehouse_id: str
    receipt_date: date | None = None
    currency: str | None = Field(default=None, max_length=8)
    variance_note: str | None = Field(default=None, max_length=2000)
    supplier_invoice_number: str | None = Field(default=None, max_length=120)
    landed_costs: list[LandedCostLineIn] = Field(default_factory=list)
    lines: list[GrnLineReceiveIn] = Field(min_length=1, max_length=100)


class VendorBillLineIn(BaseModel):
    grn_line_id: str
    billed_qty: Decimal = Field(gt=Decimal("0"), le=MAX_QTY, allow_inf_nan=False)
    unit_cost: Decimal = Field(gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    tax_code: str | None = Field(default=None, max_length=32)


class VendorBillCreateIn(BaseModel):
    vendor_id: str
    grn_id: str
    supplier_invoice_number: str = Field(min_length=1, max_length=120)
    bill_date: date | None = None
    due_date: date | None = None
    currency: str | None = Field(default=None, max_length=8)
    tax_code: str | None = Field(default=None, max_length=32)
    approve_price_variance: bool = False
    variance_tolerance_pct: Decimal = Field(default=Decimal("5.0"), ge=Decimal("0"), le=Decimal("100"))
    lines: list[VendorBillLineIn] = Field(min_length=1, max_length=100)


class VendorMemoCreateIn(BaseModel):
    memo_type: Literal["debit_memo", "credit_memo"]
    memo_date: date | None = None
    amount: Decimal = Field(gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    offset_account_code: str = Field(default="511112", max_length=24)
    reason: str = Field(min_length=2, max_length=300)


class VendorPaymentCreateIn(BaseModel):
    amount: Decimal = Field(gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    payment_method: str = Field(default="bank_transfer", max_length=32)
    payment_date: date | None = None
    reference: str | None = Field(default=None, max_length=120)
    currency: str | None = Field(default=None, max_length=8)
    wht_code: str | None = Field(default=None, max_length=32)


def _uuid(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(raw).strip())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"Invalid {label}") from exc


async def _tenant(db: AsyncSession, slug: str) -> Mapping[str, object]:
    safe = validate_tenant_slug(slug)
    row = (
        (
            await db.execute(
                text("SELECT id, slug, default_currency FROM tenants WHERE slug = :s AND is_active = TRUE"),
                {"s": safe},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return row


async def _vendor_ap_account_id(
    db: AsyncSession, *, tenant_id: object, vendor: Mapping[str, object]
) -> uuid.UUID:
    await ensure_default_accounts(db, tenant_id)
    code = str(vendor["coa_account_code"] or "").strip()
    if code:
        acct_map = await account_ids_by_code(db, tenant_id, (code,))
        if code in acct_map:
            return acct_map[code]
    sub = await provision_subledger_account(
        db,
        tenant_id=tenant_id,
        subledger_type="vendor",
        partner_ref=str(vendor["id"]),
        name_en=f"Vendor AP: {vendor['name_en']}",
        name_ar=f"ذمة المورد: {vendor['name_ar']}",
    )
    await db.execute(
        text("UPDATE vendors SET coa_account_code = :c WHERE id = :id"),
        {"c": str(sub["code"]), "id": vendor["id"]},
    )
    return uuid.UUID(str(sub["id"]))


@router.get("/vendors", response_model=list[VendorOut])
async def list_vendors(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[VendorOut]:
    tenant = await _tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, :slug AS tenant_slug, code, name_ar, name_en,
                           city_ar, city_en, phone, email, tax_number, currency,
                           payment_terms_ar, payment_terms_en, specialty_vertical,
                           default_wht_code, COALESCE(tax_exempt, FALSE) AS tax_exempt,
                           coa_account_code, is_active,
                           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                    FROM vendors
                    WHERE tenant_id = :tid
                    ORDER BY created_at DESC, code ASC
                    """
                ),
                {"tid": tenant["id"], "slug": tenant["slug"]},
            )
        )
        .mappings()
        .all()
    )
    return [VendorOut(**r) for r in rows]


@router.post("/vendors", response_model=VendorOut, status_code=status.HTTP_201_CREATED)
async def create_vendor(
    payload: VendorCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> VendorOut:
    tenant = await _tenant(db, tenant_slug)
    currency = validate_currency(payload.currency, fallback=str(tenant["default_currency"] or "YER"))
    vid = uuid.uuid4()
    code = payload.code.strip().upper()
    name_ar = payload.name_ar.strip()
    name_en = (payload.name_en or name_ar).strip()
    try:
        row = (
            (
                await db.execute(
                    text(
                        """
                        INSERT INTO vendors (
                            id, tenant_id, code, name_ar, name_en, city_ar, city_en,
                            phone, email, tax_number, currency, payment_terms_ar,
                            payment_terms_en, specialty_vertical, default_wht_code, tax_exempt
                        )
                        VALUES (
                            :id, :tid, :code, :name_ar, :name_en, :city_ar, :city_en,
                            :phone, :email, :tax_number, :currency, :terms_ar, :terms_en, :vert,
                            :wht, :tex
                        )
                        RETURNING id
                        """
                    ),
                    {
                        "id": vid,
                        "tid": tenant["id"],
                        "code": code,
                        "name_ar": name_ar,
                        "name_en": name_en,
                        "city_ar": (payload.city_ar or "").strip() or None,
                        "city_en": (payload.city_en or "").strip() or None,
                        "phone": (payload.phone or "").strip() or None,
                        "email": (payload.email or "").strip().lower() or None,
                        "tax_number": (payload.tax_number or "").strip() or None,
                        "currency": currency,
                        "terms_ar": (payload.payment_terms_ar or "").strip() or None,
                        "terms_en": (payload.payment_terms_en or "").strip() or None,
                        "vert": (payload.specialty_vertical or "").strip() or None,
                        "wht": (payload.default_wht_code or "").strip().upper() or None,
                        "tex": payload.tax_exempt,
                    },
                )
            )
            .mappings()
            .one()
        )
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Vendor code already exists in tenant") from exc

    sub = await provision_subledger_account(
        db,
        tenant_id=tenant["id"],
        subledger_type="vendor",
        partner_ref=str(row["id"]),
        name_en=f"Vendor AP: {name_en}",
        name_ar=f"ذمة المورد: {name_ar}",
    )
    out = (
        (
            await db.execute(
                text(
                    """
                    UPDATE vendors
                    SET coa_account_code = :coa, updated_at = NOW()
                    WHERE id = :id
                    RETURNING id::text AS id, :slug AS tenant_slug, code, name_ar, name_en,
                              city_ar, city_en, phone, email, tax_number, currency,
                              payment_terms_ar, payment_terms_en, specialty_vertical,
                              coa_account_code, is_active,
                              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                    """
                ),
                {"coa": str(sub["code"]), "id": vid, "slug": tenant["slug"]},
            )
        )
        .mappings()
        .one()
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="vendor",
        entity_id=str(vid),
        action="vendor_created",
        actor=auth.actor_id,
        notes=code,
        details={"coa_account_code": str(sub["code"]), "currency": currency},
    )
    await db.commit()
    return VendorOut(**out)


async def _fetch_po_dict(db: AsyncSession, tenant_id: object, slug: str, po_id: uuid.UUID) -> dict[str, object]:
    po = (
        (
            await db.execute(
                text(
                    """
                    SELECT po.id::text AS id, :slug AS tenant_slug, po.po_number,
                           po.vendor_id::text AS vendor_id, v.name_ar AS vendor_name_ar, v.name_en AS vendor_name_en,
                           po.warehouse_id::text AS warehouse_id, po.status,
                           po.currency_code AS currency, po.base_currency_code,
                           po.fx_rate_to_base::text AS fx_rate_to_base,
                           po.total_amount::text AS total_amount,
                           po.base_total_amount::text AS base_total_amount,
                           po.expected_date::text AS expected_date, po.notes, po.created_by,
                           to_char(po.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                    FROM purchase_orders po
                    JOIN vendors v ON v.id = po.vendor_id
                    WHERE po.tenant_id = :tid AND po.id = :po_id
                    """
                ),
                {"tid": tenant_id, "slug": slug, "po_id": po_id},
            )
        )
        .mappings()
        .first()
    )
    if not po:
        raise HTTPException(status_code=404, detail="Purchase order not found")
    lines = (
        (
            await db.execute(
                text(
                    """
                    SELECT l.id::text AS id, l.part_id::text AS part_id, p.sku,
                           p.name AS part_name, l.unit_label, l.pack_multiplier::text AS pack_multiplier,
                           l.ordered_qty::text AS ordered_qty, l.ordered_base_qty::text AS ordered_base_qty,
                           l.received_qty::text AS received_qty, l.rejected_qc_qty::text AS rejected_qc_qty,
                           l.billed_qty::text AS billed_qty, l.unit_cost::text AS unit_cost,
                           l.line_total::text AS line_total
                    FROM purchase_order_lines l
                    JOIN spare_parts p ON p.id = l.part_id
                    WHERE l.tenant_id = :tid AND l.po_id = :po_id
                    ORDER BY p.sku, l.id
                    """
                ),
                {"tid": tenant_id, "po_id": po_id},
            )
        )
        .mappings()
        .all()
    )
    return {**dict(po), "lines": [dict(ln) for ln in lines]}


@router.get("/purchase-orders")
async def list_purchase_orders(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = Query(default=100, ge=1, le=500),
) -> list[dict[str, object]]:
    tenant = await _tenant(db, tenant_slug)
    po_ids = (
        await db.execute(
            text("SELECT id FROM purchase_orders WHERE tenant_id = :tid ORDER BY created_at DESC LIMIT :lim"),
            {"tid": tenant["id"], "lim": limit},
        )
    ).scalars().all()
    return [await _fetch_po_dict(db, tenant["id"], str(tenant["slug"]), pid) for pid in po_ids]


@router.post("/purchase-orders", status_code=status.HTTP_201_CREATED)
async def create_purchase_order(
    payload: PoCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    vendor_id = _uuid(payload.vendor_id, "vendor_id")
    warehouse_id = _uuid(payload.warehouse_id, "warehouse_id")

    vendor = (
        (
            await db.execute(
                text("SELECT id, currency, name_ar, name_en, COALESCE(tax_exempt, FALSE) AS tax_exempt FROM vendors WHERE id = :vid AND tenant_id = :tid"),
                {"vid": vendor_id, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not vendor:
        raise HTTPException(status_code=404, detail="Vendor not found in tenant")
    wh = await db.scalar(
        text("SELECT id FROM warehouses WHERE id = :wid AND tenant_id = :tid AND is_active = TRUE"),
        {"wid": warehouse_id, "tid": tenant["id"]},
    )
    if not wh:
        raise HTTPException(status_code=404, detail="Warehouse not found in tenant")

    currency = validate_currency(payload.currency, fallback=str(vendor["currency"]))
    base_currency = await get_tenant_base_currency(db, tenant["id"])
    fx_rate, fx_at, _ = await resolve_spot_fx_rate(
        db, tenant_id=tenant["id"], from_currency=currency, to_currency=base_currency
    )
    default_purch_tax = await db.scalar(
        text("SELECT default_purchase_tax_code FROM tenant_accounting_settings WHERE tenant_id = :tid"),
        {"tid": tenant["id"]},
    )
    po_date = payload.expected_date or date.today()

    po_id = uuid.uuid4()
    po_number = f"PO-{str(tenant['slug'])[:3].upper()}-{uuid.uuid4().hex[:6].upper()}"
    line_rows: list[dict[str, object]] = []
    subtotal_amount = Decimal("0.00")
    tax_amount_total = Decimal("0.00")

    for ln in payload.lines:
        part_id = _uuid(ln.part_id, "part_id")
        part_meta = (
            (
                await db.execute(
                    text("SELECT tax_code, COALESCE(tax_exempt, FALSE) AS tax_exempt FROM spare_parts WHERE id = :pid AND tenant_id = :tid"),
                    {"pid": part_id, "tid": tenant["id"]},
                )
            )
            .mappings()
            .first()
        )
        base_qty, _, pack_mult, resolved_unit, _ = await resolve_unit_conversion(
            db,
            tenant_id=tenant["id"],
            part_id=part_id,
            quantity=ln.ordered_qty,
            unit_label=ln.unit_label,
        )
        qty = ln.ordered_qty.quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
        unit_cost = ln.unit_cost.quantize(COST_QUANT, rounding=ROUND_HALF_UP)
        line_total = (qty * unit_cost).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        res_tcode, tax_pct, line_tax = await compute_line_vat(
            db,
            tenant_id=tenant["id"],
            line_subtotal=line_total,
            as_of_date=po_date,
            line_tax_code=ln.tax_code,
            doc_tax_code=payload.tax_code,
            part_tax_code=part_meta["tax_code"] if part_meta else None,
            default_tax_code=default_purch_tax,
            is_exempt=bool(vendor["tax_exempt"]) or bool(part_meta and part_meta["tax_exempt"]),
        )
        subtotal_amount += line_total
        tax_amount_total += line_tax
        line_rows.append(
            {
                "id": uuid.uuid4(),
                "tid": tenant["id"],
                "po_id": po_id,
                "part_id": part_id,
                "unit_label": resolved_unit,
                "pack_multiplier": pack_mult,
                "ordered_qty": qty,
                "ordered_base_qty": base_qty,
                "unit_cost": unit_cost,
                "line_total": line_total,
                "tax_code": res_tcode,
                "tax_rate_percent": tax_pct,
                "tax_amount": line_tax,
            }
        )

    subtotal_amount = subtotal_amount.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    tax_amount_total = tax_amount_total.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    total_amount = (subtotal_amount + tax_amount_total).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    base_tax_total = convert_money(tax_amount_total, fx_rate)
    base_total = convert_money(total_amount, fx_rate)
    doc_tax_code = (
        payload.tax_code.strip().upper()
        if payload.tax_code and payload.tax_code.strip()
        else (str(default_purch_tax).strip().upper() if default_purch_tax else None)
    )

    await db.execute(
        text(
            """
            INSERT INTO purchase_orders (
                id, tenant_id, po_number, vendor_id, warehouse_id, status,
                currency_code, base_currency_code, fx_rate_to_base, fx_rate_captured_at,
                subtotal_amount, tax_amount, base_tax_amount, tax_code,
                total_amount, base_total_amount, expected_date, notes, created_by
            )
            VALUES (
                :id, :tid, :po_number, :vid, :wid, 'po_draft',
                :curr, :base_curr, :fx, :fx_at,
                :sub, :tax, :btax, :tcode,
                :total, :base_total, :expected_date, :notes, :actor
            )
            """
        ),
        {
            "id": po_id,
            "tid": tenant["id"],
            "po_number": po_number,
            "vid": vendor_id,
            "wid": warehouse_id,
            "curr": currency,
            "base_curr": base_currency,
            "fx": fx_rate,
            "fx_at": fx_at,
            "sub": subtotal_amount,
            "tax": tax_amount_total,
            "btax": base_tax_total,
            "tcode": doc_tax_code,
            "total": total_amount,
            "base_total": base_total,
            "expected_date": po_date,
            "notes": (payload.notes or "").strip() or None,
            "actor": auth.actor_id,
        },
    )
    for row in line_rows:
        await db.execute(
            text(
                """
                INSERT INTO purchase_order_lines (
                    id, tenant_id, po_id, part_id, unit_label, pack_multiplier,
                    ordered_qty, ordered_base_qty, unit_cost, line_total,
                    tax_code, tax_rate_percent, tax_amount
                )
                VALUES (
                    :id, :tid, :po_id, :part_id, :unit_label, :pack_multiplier,
                    :ordered_qty, :ordered_base_qty, :unit_cost, :line_total,
                    :tax_code, :tax_rate_percent, :tax_amount
                )
                """
            ),
            row,
        )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="purchase_order",
        entity_id=str(po_id),
        action="po_created",
        actor=auth.actor_id,
        notes=po_number,
        details={"line_count": len(line_rows), "total_amount": str(total_amount), "currency": currency},
    )
    await db.commit()
    return await _fetch_po_dict(db, tenant["id"], str(tenant["slug"]), po_id)


@router.patch("/purchase-orders/{po_id}/status")
async def update_po_status(
    po_id: str,
    payload: PoStatusIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    pid = _uuid(po_id, "po_id")
    updated = (
        await db.execute(
            text(
                """
                UPDATE purchase_orders
                SET status = :st, updated_at = NOW()
                WHERE tenant_id = :tid AND id = :id
                RETURNING id
                """
            ),
            {"st": payload.status, "tid": tenant["id"], "id": pid},
        )
    ).first()
    if not updated:
        raise HTTPException(status_code=404, detail="Purchase order not found")
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="purchase_order",
        entity_id=po_id,
        action=f"po_status_{payload.status}",
        actor=auth.actor_id,
        notes=None,
        details={"status": payload.status},
    )
    await db.commit()
    return await _fetch_po_dict(db, tenant["id"], str(tenant["slug"]), pid)


async def _allocate_landed_cost_on_grn(
    db: AsyncSession,
    *,
    tenant_id: object,
    grn: Mapping[str, object],
    charge: LandedCostLineIn,
    actor: str,
) -> dict[str, object]:
    base_currency = str(grn["base_currency_code"])
    charge_currency = validate_currency(charge.currency, fallback=str(grn["currency_code"]))
    fx_rate, _, _ = await resolve_spot_fx_rate(
        db, tenant_id=tenant_id, from_currency=charge_currency, to_currency=base_currency
    )
    charge_amount = charge.amount.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    charge_base = convert_money(charge_amount, fx_rate)

    grn_lines = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, part_id, accepted_base_qty, line_goods_base_total, allocated_landed_cost_base
                    FROM goods_receipt_lines
                    WHERE tenant_id = :tid AND grn_id = :gid
                    ORDER BY id
                    """
                ),
                {"tid": tenant_id, "gid": grn["id"]},
            )
        )
        .mappings()
        .all()
    )
    if not grn_lines:
        raise HTTPException(status_code=404, detail="GRN has no lines")

    weights = [
        Decimal(str(ln["line_goods_base_total"])) if charge.allocation_method == "value" else Decimal(str(ln["accepted_base_qty"]))
        for ln in grn_lines
    ]
    total_weight = sum(weights, Decimal("0"))
    if total_weight <= 0:
        raise HTTPException(status_code=422, detail="Cannot allocate landed cost across zero-weight lines")

    allocated_per_line: list[Decimal] = []
    running_alloc = Decimal("0.00")
    for idx, w in enumerate(weights):
        if idx == len(weights) - 1:
            alloc = (charge_base - running_alloc).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        else:
            alloc = (charge_base * w / total_weight).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
            running_alloc += alloc
        allocated_per_line.append(alloc)

    total_inv_debit = Decimal("0.00")
    total_cogs_debit = Decimal("0.00")

    for ln, alloc_base in zip(grn_lines, allocated_per_line, strict=True):
        if alloc_base <= 0:
            continue
        inv_delta, cogs_delta, new_wac = await apply_wac_capitalization_only(
            db,
            tenant_id=tenant_id,
            warehouse_id=grn["warehouse_id"],
            part_id=ln["part_id"],
            original_received_base_qty=Decimal(str(ln["accepted_base_qty"])),
            extra_cost_base=alloc_base,
        )
        total_inv_debit += inv_delta
        total_cogs_debit += cogs_delta
        await db.execute(
            text(
                """
                UPDATE goods_receipt_lines
                SET allocated_landed_cost_base = allocated_landed_cost_base + :alloc,
                    wac_after_base = CASE WHEN :wac > 0 THEN :wac ELSE wac_after_base END
                WHERE id = :id
                """
            ),
            {"alloc": alloc_base, "wac": new_wac, "id": ln["id"]},
        )

    await db.execute(
        text(
            "UPDATE goods_receipt_notes SET total_landed_cost_base = total_landed_cost_base + :amt WHERE id = :id"
        ),
        {"amt": charge_base, "id": grn["id"]},
    )

    await ensure_default_accounts(db, tenant_id)
    credit_code = charge.credit_account_code.strip()
    if charge.vendor_id:
        v_row = (
            (
                await db.execute(
                    text("SELECT id, name_ar, name_en, coa_account_code FROM vendors WHERE id = :vid AND tenant_id = :tid"),
                    {"vid": _uuid(charge.vendor_id, "landed vendor_id"), "tid": tenant_id},
                )
            )
            .mappings()
            .first()
        )
        if v_row:
            credit_acct_id = await _vendor_ap_account_id(db, tenant_id=tenant_id, vendor=v_row)
            counterparty_type: str | None = "vendor"
            counterparty_ref: str | None = str(v_row["id"])
        else:
            credit_acct_id = (await account_ids_by_code(db, tenant_id, (credit_code,))).get(credit_code)
            counterparty_type, counterparty_ref = None, None
    else:
        credit_acct_id = (await account_ids_by_code(db, tenant_id, (credit_code,))).get(credit_code)
        counterparty_type, counterparty_ref = None, None

    accts = await account_ids_by_code(db, tenant_id, ("114100", "511111"))
    if credit_acct_id is None or "114100" not in accts or "511111" not in accts:
        raise HTTPException(status_code=422, detail="Invalid landed cost credit account")

    j_lines: list[dict[str, object]] = []
    if total_inv_debit > 0:
        j_lines.append({"account_id": accts["114100"], "debit": total_inv_debit, "credit": Decimal("0.00")})
    if total_cogs_debit > 0:
        j_lines.append({"account_id": accts["511111"], "debit": total_cogs_debit, "credit": Decimal("0.00")})
    j_lines.append({"account_id": credit_acct_id, "debit": Decimal("0.00"), "credit": charge_base})

    lc_id = uuid.uuid4()
    entry_date = grn["receipt_date"] if isinstance(grn["receipt_date"], date) else date.today()
    jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant_id,
        actor=actor,
        entry_date=entry_date,
        currency=base_currency,
        description=f"Landed cost ({charge.charge_type}) capitalized on {grn['grn_number']}",
        lines=j_lines,
        status_target="posted",
        allow_control_accounts=True,
        source_type="grn_landed_cost",
        source_id=str(lc_id),
        counterparty_type=counterparty_type,
        counterparty_ref=counterparty_ref,
        idempotency_key=f"landed-cost:{lc_id}",
    )

    await db.execute(
        text(
            """
            INSERT INTO grn_landed_costs (
                id, tenant_id, grn_id, charge_type, allocation_method,
                currency_code, base_currency_code, fx_rate_to_base,
                amount, base_amount, credit_account_code, vendor_id, reference,
                journal_entry_id, created_by
            )
            VALUES (
                :id, :tid, :gid, :ct, :meth,
                :curr, :base_curr, :fx,
                :amt, :base_amt, :cred, :vid, :ref,
                :jid, :actor
            )
            """
        ),
        {
            "id": lc_id,
            "tid": tenant_id,
            "gid": grn["id"],
            "ct": charge.charge_type.strip(),
            "meth": charge.allocation_method,
            "curr": charge_currency,
            "base_curr": base_currency,
            "fx": fx_rate,
            "amt": charge_amount,
            "base_amt": charge_base,
            "cred": credit_code,
            "vid": _uuid(charge.vendor_id, "vendor_id") if charge.vendor_id else None,
            "ref": (charge.reference or "").strip() or None,
            "jid": jid,
            "actor": actor,
        },
    )
    return {
        "landed_cost_id": str(lc_id),
        "charge_type": charge.charge_type,
        "base_amount": str(charge_base),
        "inventory_capitalized_base": str(total_inv_debit),
        "cogs_expensed_base": str(total_cogs_debit),
        "journal_entry_id": str(jid),
    }


@router.get("/grns")
async def list_grns(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = Query(default=100, ge=1, le=500),
) -> list[dict[str, object]]:
    tenant = await _tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT g.id::text AS id, g.grn_number, g.po_id::text AS po_id,
                           po.po_number, g.vendor_id::text AS vendor_id,
                           v.name_ar AS vendor_name_ar, g.warehouse_id::text AS warehouse_id,
                           g.receipt_date::text AS receipt_date, g.currency_code AS currency,
                           g.base_currency_code, g.fx_rate_to_base::text AS fx_rate_to_base,
                           g.qc_status, g.variance_note,
                           g.total_goods_amount::text AS total_goods_amount,
                           g.total_goods_base_amount::text AS total_goods_base_amount,
                           g.total_landed_cost_base::text AS total_landed_cost_base,
                           g.journal_entry_id::text AS journal_entry_id,
                           g.received_by,
                           to_char(g.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
                           COALESCE(SUM(gl.accepted_base_qty), 0)::text AS received_accepted_qty,
                           COALESCE(SUM(gl.rejected_qc_qty), 0)::text AS rejected_qc_qty
                    FROM goods_receipt_notes g
                    LEFT JOIN purchase_orders po ON po.id = g.po_id
                    LEFT JOIN vendors v ON v.id = g.vendor_id
                    LEFT JOIN goods_receipt_lines gl ON gl.grn_id = g.id
                    WHERE g.tenant_id = :tid
                    GROUP BY g.id, po.po_number, v.name_ar
                    ORDER BY g.created_at DESC
                    LIMIT :lim
                    """
                ),
                {"tid": tenant["id"], "lim": limit},
            )
        )
        .mappings()
        .all()
    )
    out = []
    for r in rows:
        lines = (
            (
                await db.execute(
                    text(
                        """
                        SELECT gl.id::text AS id, gl.po_line_id::text AS po_line_id,
                               gl.part_id::text AS part_id, p.sku, gl.unit_label,
                               gl.pack_multiplier::text AS pack_multiplier,
                               gl.received_qty::text AS received_qty,
                               gl.rejected_qc_qty::text AS rejected_qc_qty,
                               gl.accepted_qty::text AS accepted_qty,
                               gl.accepted_base_qty::text AS accepted_base_qty,
                               gl.unit_cost::text AS unit_cost,
                               gl.line_goods_total::text AS line_goods_total,
                               gl.line_goods_base_total::text AS line_goods_base_total,
                               gl.allocated_landed_cost_base::text AS allocated_landed_cost_base,
                               gl.billed_qty::text AS billed_qty,
                               gl.wac_after_base::text AS wac_after_base
                        FROM goods_receipt_lines gl
                        JOIN spare_parts p ON p.id = gl.part_id
                        WHERE gl.grn_id = :gid
                        ORDER BY gl.id
                        """
                    ),
                    {"gid": uuid.UUID(str(r["id"]))},
                )
            )
            .mappings()
            .all()
        )
        out.append({**dict(r), "lines": [dict(ln) for ln in lines]})
    return out


@router.post("/grns", status_code=status.HTTP_201_CREATED)
async def create_grn_receipt(
    payload: GrnCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    """Receive multi-line PO or direct stock into warehouse WAC, posting DR 114100 Inventory / CR 214112 GRNI Control."""
    tenant = await _tenant(db, tenant_slug)
    receipt_date = payload.receipt_date or date.today()
    await check_accounting_period(db, tenant["id"], receipt_date)

    warehouse_id = _uuid(payload.warehouse_id, "warehouse_id")
    wh = await db.scalar(
        text("SELECT id FROM warehouses WHERE id = :wid AND tenant_id = :tid AND is_active = TRUE"),
        {"wid": warehouse_id, "tid": tenant["id"]},
    )
    if not wh:
        raise HTTPException(status_code=404, detail="Warehouse not found")

    po_row: Mapping[str, object] | None = None
    po_id: uuid.UUID | None = None
    if payload.po_id:
        po_id = _uuid(payload.po_id, "po_id")
        po_row = (
            (
                await db.execute(
                    text("SELECT * FROM purchase_orders WHERE id = :id AND tenant_id = :tid FOR UPDATE"),
                    {"id": po_id, "tid": tenant["id"]},
                )
            )
            .mappings()
            .first()
        )
        if not po_row:
            raise HTTPException(status_code=404, detail="Purchase order not found")
        if po_row["status"] == "cancelled":
            raise HTTPException(status_code=409, detail="Cannot receive against a cancelled PO")

    vendor_id: uuid.UUID | None = None
    if payload.vendor_id:
        vendor_id = _uuid(payload.vendor_id, "vendor_id")
    elif po_row:
        vendor_id = po_row["vendor_id"]

    vendor_row = None
    if vendor_id:
        vendor_row = (
            (
                await db.execute(
                    text("SELECT * FROM vendors WHERE id = :vid AND tenant_id = :tid"),
                    {"vid": vendor_id, "tid": tenant["id"]},
                )
            )
            .mappings()
            .first()
        )
        if not vendor_row:
            raise HTTPException(status_code=404, detail="Vendor not found in tenant")

    currency = validate_currency(
        payload.currency or (str(po_row["currency_code"]) if po_row else None) or (str(vendor_row["currency"]) if vendor_row else None),
        fallback=str(tenant["default_currency"] or "YER"),
    )
    base_currency = await get_tenant_base_currency(db, tenant["id"])
    fx_rate, fx_at, _ = await resolve_spot_fx_rate(
        db, tenant_id=tenant["id"], from_currency=currency, to_currency=base_currency
    )

    grn_id = uuid.uuid4()
    grn_number = f"GRN-{str(tenant['slug'])[:3].upper()}-{uuid.uuid4().hex[:6].upper()}"
    has_variance = False
    total_goods_amount = Decimal("0.00")
    total_goods_base_amount = Decimal("0.00")
    processed_lines: list[dict[str, object]] = []

    for ln in payload.lines:
        part_id = _uuid(ln.part_id, "part_id")
        po_line_row = None
        if ln.po_line_id:
            po_line_id = _uuid(ln.po_line_id, "po_line_id")
            po_line_row = (
                (
                    await db.execute(
                        text(
                            "SELECT * FROM purchase_order_lines WHERE id = :id AND tenant_id = :tid FOR UPDATE"
                        ),
                        {"id": po_line_id, "tid": tenant["id"]},
                    )
                )
                .mappings()
                .first()
            )
            if not po_line_row or (po_id and po_line_row["po_id"] != po_id):
                raise HTTPException(status_code=404, detail="PO line not found")
            if po_line_row["part_id"] != part_id:
                raise HTTPException(status_code=422, detail="PO line does not match supplied part_id")
            if Decimal(str(po_line_row["received_qty"])) + ln.received_qty > Decimal(str(po_line_row["ordered_qty"])):
                raise HTTPException(
                    status_code=409,
                    detail="Received quantity exceeds remaining open quantity on PO line",
                )
        elif po_id:
            po_line_row = (
                (
                    await db.execute(
                        text(
                            "SELECT * FROM purchase_order_lines WHERE po_id = :po_id AND part_id = :pid AND tenant_id = :tid FOR UPDATE"
                        ),
                        {"po_id": po_id, "pid": part_id, "tid": tenant["id"]},
                    )
                )
                .mappings()
                .first()
            )

        effective_unit_label = ln.unit_label or (str(po_line_row["unit_label"]) if po_line_row else None)
        accepted_qty = (ln.received_qty - ln.rejected_qc_qty).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
        accepted_base_qty, _, pack_mult, resolved_unit, _ = await resolve_unit_conversion(
            db,
            tenant_id=tenant["id"],
            part_id=part_id,
            quantity=accepted_qty,
            unit_label=effective_unit_label,
        )
        effective_cost = ln.unit_cost or (
            Decimal(str(po_line_row["unit_cost"])) if po_line_row else None
        )
        if effective_cost is None or effective_cost <= 0:
            raise HTTPException(status_code=422, detail="Positive unit_cost is required for GRN receipt")
        effective_cost = effective_cost.quantize(COST_QUANT, rounding=ROUND_HALF_UP)

        line_goods_total = (accepted_qty * effective_cost).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        line_goods_base_total = convert_money(line_goods_total, fx_rate)
        if line_goods_base_total <= 0:
            raise HTTPException(status_code=422, detail="GRN line base value must be positive")

        if ln.rejected_qc_qty > 0 or (
            po_line_row and ln.received_qty != Decimal(str(po_line_row["ordered_qty"]))
        ):
            has_variance = True

        new_on_hand, new_wac, _ = await apply_wac_receipt(
            db,
            tenant_id=tenant["id"],
            warehouse_id=warehouse_id,
            part_id=part_id,
            accepted_base_qty=accepted_base_qty,
            added_cost_base=line_goods_base_total,
        )

        stock_after = (
            (
                await db.execute(
                    text(
                        "SELECT qty_reserved, qty_staged, qty_damaged FROM warehouse_stock "
                        "WHERE tenant_id = :tid AND warehouse_id = :wid AND part_id = :pid"
                    ),
                    {"tid": tenant["id"], "wid": warehouse_id, "pid": part_id},
                )
            )
            .mappings()
            .one()
        )
        unit_cost_delta = (line_goods_base_total / accepted_base_qty).quantize(
            COST_QUANT, rounding=ROUND_HALF_UP
        )
        await db.execute(
            text(
                """
                INSERT INTO stock_movements (
                    id, tenant_id, warehouse_id, part_id, order_id, movement_type,
                    delta_on_hand, delta_reserved, delta_staged, delta_damaged,
                    qty_on_hand_after, qty_reserved_after, qty_staged_after, qty_damaged_after,
                    unit_cost_snapshot, total_cost_delta, reference, actor, reason
                )
                VALUES (
                    :id, :tid, :wid, :pid, NULL, 'grn_receipt',
                    :d_oh, 0.000, 0.000, 0.000,
                    :oh_after, :res_after, :stg_after, :dmg_after,
                    :uc_snap, :cost_delta, :ref, :actor, :reason
                )
                """
            ),
            {
                "id": uuid.uuid4(),
                "tid": tenant["id"],
                "wid": warehouse_id,
                "pid": part_id,
                "d_oh": accepted_base_qty,
                "oh_after": new_on_hand,
                "res_after": stock_after["qty_reserved"],
                "stg_after": stock_after["qty_staged"],
                "dmg_after": stock_after["qty_damaged"],
                "uc_snap": unit_cost_delta,
                "cost_delta": line_goods_base_total,
                "ref": grn_number,
                "actor": auth.actor_id,
                "reason": "grn_receipt",
            },
        )

        if po_line_row:
            await db.execute(
                text(
                    """
                    UPDATE purchase_order_lines
                    SET received_qty = received_qty + :rec,
                        rejected_qc_qty = rejected_qc_qty + :rej
                    WHERE id = :id
                    """
                ),
                {"rec": ln.received_qty, "rej": ln.rejected_qc_qty, "id": po_line_row["id"]},
            )

        total_goods_amount += line_goods_total
        total_goods_base_amount += line_goods_base_total
        processed_lines.append(
            {
                "id": uuid.uuid4(),
                "tid": tenant["id"],
                "grn_id": grn_id,
                "po_line_id": po_line_row["id"] if po_line_row else None,
                "part_id": part_id,
                "unit_label": resolved_unit,
                "pack_multiplier": pack_mult,
                "received_qty": ln.received_qty.quantize(QTY_QUANT, rounding=ROUND_HALF_UP),
                "rejected_qc_qty": ln.rejected_qc_qty.quantize(QTY_QUANT, rounding=ROUND_HALF_UP),
                "accepted_qty": accepted_qty,
                "accepted_base_qty": accepted_base_qty,
                "unit_cost": effective_cost,
                "line_goods_total": line_goods_total,
                "line_goods_base_total": line_goods_base_total,
                "wac_after_base": new_wac,
            }
        )

    await ensure_default_accounts(db, tenant["id"])
    accts = await account_ids_by_code(db, tenant["id"], ("114100", "214112"))
    jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=receipt_date,
        currency=currency,
        description=f"GRN Stock Receipt {grn_number} -> Inventory / GRNI Control",
        lines=(
            {
                "account_id": accts["114100"],
                "debit": total_goods_amount.quantize(POSTED_QUANT),
                "credit": Decimal("0.00"),
                "base_debit": total_goods_base_amount.quantize(POSTED_QUANT),
                "base_credit": Decimal("0.00"),
            },
            {
                "account_id": accts["214112"],
                "debit": Decimal("0.00"),
                "credit": total_goods_amount.quantize(POSTED_QUANT),
                "base_debit": Decimal("0.00"),
                "base_credit": total_goods_base_amount.quantize(POSTED_QUANT),
            },
        ),
        status_target="posted",
        allow_control_accounts=True,
        source_type="grn_receipt",
        source_id=str(grn_id),
        counterparty_type="vendor" if vendor_id else None,
        counterparty_ref=str(vendor_id) if vendor_id else None,
        idempotency_key=f"grn:{grn_id}",
        fx_rate_to_base=fx_rate,
        fx_rate_captured_at=fx_at,
    )

    qc_status = "variance_noted" if has_variance else "passed"
    await db.execute(
        text(
            """
            INSERT INTO goods_receipt_notes (
                id, tenant_id, grn_number, po_id, vendor_id, warehouse_id, receipt_date,
                currency_code, base_currency_code, fx_rate_to_base, fx_rate_captured_at,
                qc_status, variance_note, total_goods_amount, total_goods_base_amount,
                journal_entry_id, received_by
            )
            VALUES (
                :id, :tid, :num, :po_id, :vid, :wid, :rdate,
                :curr, :base_curr, :fx, :fx_at,
                :qc, :note, :tot, :base_tot,
                :jid, :actor
            )
            """
        ),
        {
            "id": grn_id,
            "tid": tenant["id"],
            "num": grn_number,
            "po_id": po_id,
            "vid": vendor_id,
            "wid": warehouse_id,
            "rdate": receipt_date,
            "curr": currency,
            "base_curr": base_currency,
            "fx": fx_rate,
            "fx_at": fx_at,
            "qc": qc_status,
            "note": (payload.variance_note or "").strip() or None,
            "tot": total_goods_amount.quantize(POSTED_QUANT),
            "base_tot": total_goods_base_amount.quantize(POSTED_QUANT),
            "jid": jid,
            "actor": auth.actor_id,
        },
    )
    for gl in processed_lines:
        await db.execute(
            text(
                """
                INSERT INTO goods_receipt_lines (
                    id, tenant_id, grn_id, po_line_id, part_id, unit_label, pack_multiplier,
                    received_qty, rejected_qc_qty, accepted_qty, accepted_base_qty, unit_cost,
                    line_goods_total, line_goods_base_total, wac_after_base
                )
                VALUES (
                    :id, :tid, :grn_id, :po_line_id, :part_id, :unit_label, :pack_multiplier,
                    :received_qty, :rejected_qc_qty, :accepted_qty, :accepted_base_qty, :unit_cost,
                    :line_goods_total, :line_goods_base_total, :wac_after_base
                )
                """
            ),
            gl,
        )

    if po_id:
        all_done = await db.scalar(
            text(
                "SELECT NOT EXISTS(SELECT 1 FROM purchase_order_lines WHERE po_id = :po_id AND received_qty < ordered_qty)"
            ),
            {"po_id": po_id},
        )
        await db.execute(
            text("UPDATE purchase_orders SET status = :st, updated_at = NOW() WHERE id = :id"),
            {"st": "grn_posted" if all_done else "grn_receiving", "id": po_id},
        )

    grn_row = (
        (
            await db.execute(
                text("SELECT * FROM goods_receipt_notes WHERE id = :id"),
                {"id": grn_id},
            )
        )
        .mappings()
        .one()
    )
    landed_results: list[dict[str, object]] = []
    for lc in payload.landed_costs:
        landed_results.append(
            await _allocate_landed_cost_on_grn(
                db, tenant_id=tenant["id"], grn=grn_row, charge=lc, actor=auth.actor_id
            )
        )

    created_bill = None
    if payload.supplier_invoice_number and vendor_row:
        bill_lines = [
            VendorBillLineIn(
                grn_line_id=str(gl["id"]),
                billed_qty=Decimal(str(gl["accepted_qty"])),
                unit_cost=Decimal(str(gl["unit_cost"])),
            )
            for gl in processed_lines
        ]
        created_bill = await _create_three_way_bill_internal(
            db,
            tenant=tenant,
            payload=VendorBillCreateIn(
                vendor_id=str(vendor_row["id"]),
                grn_id=str(grn_id),
                supplier_invoice_number=payload.supplier_invoice_number,
                bill_date=receipt_date,
                currency=currency,
                approve_price_variance=True,
                lines=bill_lines,
            ),
            actor=auth.actor_id,
        )

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="grn",
        entity_id=str(grn_id),
        action="grn_posted",
        actor=auth.actor_id,
        notes=grn_number,
        details={"total_goods_base_amount": str(total_goods_base_amount), "lines": len(processed_lines)},
    )
    await emit_notification(
        db,
        tenant_id=tenant["id"],
        recipient_scope="staff",
        category="procurement",
        title_en=f"GRN posted with variance: {grn_number}" if has_variance else f"GRN posted: {grn_number}",
        title_ar=f"استلام بضاعة بفروقات: {grn_number}" if has_variance else f"ترحيل سند استلام بضاعة: {grn_number}",
        body_en=f"Received {len(processed_lines)} line(s) totaling {total_goods_amount} {currency}.",
        body_ar=f"تم استلام {len(processed_lines)} بنداً بقيمة {total_goods_amount} {currency}.",
        entity_type="grn",
        entity_id=str(grn_id),
        severity="warning" if has_variance else "success",
        target_route="procurement",
    )
    await db.commit()
    return {
        "id": str(grn_id),
        "grn_id": str(grn_id),
        "grn_number": grn_number,
        "qc_status": qc_status,
        "currency": currency,
        "base_currency_code": base_currency,
        "fx_rate_to_base": str(fx_rate),
        "total_goods_amount": str(total_goods_amount),
        "total_goods_base_amount": str(total_goods_base_amount),
        "journal_entry_id": str(jid),
        "lines": [
            {
                "id": str(gl["id"]),
                "part_id": str(gl["part_id"]),
                "po_line_id": str(gl["po_line_id"]) if gl["po_line_id"] else None,
                "accepted_qty": str(gl["accepted_qty"]),
                "accepted_base_qty": str(gl["accepted_base_qty"]),
                "unit_cost": str(gl["unit_cost"]),
            }
            for gl in processed_lines
        ],
        "landed_costs": landed_results,
        "vendor_bill": created_bill,
    }


@router.post("/grns/{grn_id}/landed-costs", status_code=status.HTTP_201_CREATED)
async def add_landed_cost_to_grn(
    grn_id: str,
    payload: LandedCostLineIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    gid = _uuid(grn_id, "grn_id")
    grn_row = (
        (
            await db.execute(
                text("SELECT * FROM goods_receipt_notes WHERE id = :id AND tenant_id = :tid FOR UPDATE"),
                {"id": gid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not grn_row:
        raise HTTPException(status_code=404, detail="GRN not found")
    res = await _allocate_landed_cost_on_grn(
        db, tenant_id=tenant["id"], grn=grn_row, charge=payload, actor=auth.actor_id
    )
    await db.commit()
    return res


async def _create_three_way_bill_internal(
    db: AsyncSession,
    *,
    tenant: Mapping[str, object],
    payload: VendorBillCreateIn,
    actor: str,
) -> dict[str, object]:
    vendor_id = _uuid(payload.vendor_id, "vendor_id")
    grn_id = _uuid(payload.grn_id, "grn_id")
    bill_date = payload.bill_date or date.today()
    await check_accounting_period(db, tenant["id"], bill_date)

    vendor = (
        (
            await db.execute(
                text("SELECT * FROM vendors WHERE id = :vid AND tenant_id = :tid"),
                {"vid": vendor_id, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not vendor:
        raise HTTPException(status_code=404, detail="Vendor not found")
    grn = (
        (
            await db.execute(
                text("SELECT * FROM goods_receipt_notes WHERE id = :gid AND tenant_id = :tid FOR UPDATE"),
                {"gid": grn_id, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not grn:
        raise HTTPException(status_code=404, detail="GRN not found")
    if grn["vendor_id"] and grn["vendor_id"] != vendor_id:
        raise HTTPException(status_code=409, detail="Supplier bill vendor does not match GRN vendor")

    supplier_inv = payload.supplier_invoice_number.strip()
    dup = await db.scalar(
        text(
            "SELECT id FROM vendor_bills WHERE tenant_id = :tid AND vendor_id = :vid AND supplier_invoice_number = :sinv"
        ),
        {"tid": tenant["id"], "vid": vendor_id, "sinv": supplier_inv},
    )
    if dup:
        raise HTTPException(status_code=409, detail="Duplicate supplier invoice number for this vendor")

    currency = validate_currency(payload.currency, fallback=str(grn["currency_code"]))
    base_currency = await get_tenant_base_currency(db, tenant["id"])
    fx_rate, fx_at, _ = await resolve_spot_fx_rate(
        db, tenant_id=tenant["id"], from_currency=currency, to_currency=base_currency
    )

    default_purch_tax = await db.scalar(
        text("SELECT default_purchase_tax_code FROM tenant_accounting_settings WHERE tenant_id = :tid"),
        {"tid": tenant["id"]},
    )

    bill_id = uuid.uuid4()
    bill_number = f"BILL-{str(tenant['slug'])[:3].upper()}-{uuid.uuid4().hex[:6].upper()}"
    total_bill_subtotal = Decimal("0.00")
    total_bill_tax = Decimal("0.00")
    total_bill_sub_base = Decimal("0.00")
    total_grni_base = Decimal("0.00")
    total_ppv_base = Decimal("0.00")
    inserted_lines: list[dict[str, object]] = []

    for ln in payload.lines:
        grn_line_id = _uuid(ln.grn_line_id, "grn_line_id")
        gl = (
            (
                await db.execute(
                    text(
                        """
                        SELECT gl.*, pol.unit_cost AS po_unit_cost, pol.tax_code AS po_tax_code,
                               p.tax_code AS part_tax_code, COALESCE(p.tax_exempt, FALSE) AS part_tax_exempt
                        FROM goods_receipt_lines gl
                        JOIN spare_parts p ON p.id = gl.part_id
                        LEFT JOIN purchase_order_lines pol ON pol.id = gl.po_line_id
                        WHERE gl.id = :id AND gl.grn_id = :gid AND gl.tenant_id = :tid
                        FOR UPDATE OF gl
                        """
                    ),
                    {"id": grn_line_id, "gid": grn_id, "tid": tenant["id"]},
                )
            )
            .mappings()
            .first()
        )
        if not gl:
            raise HTTPException(status_code=404, detail="GRN line not found")

        remaining_unbilled = (
            Decimal(str(gl["accepted_qty"])) - Decimal(str(gl["billed_qty"]))
        ).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
        billed_qty = ln.billed_qty.quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
        if billed_qty > remaining_unbilled:
            raise HTTPException(
                status_code=409,
                detail=f"3-Way Match blocked: billed qty {billed_qty} exceeds unbilled GRN accepted qty {remaining_unbilled}",
            )

        ref_unit_cost = Decimal(str(gl["po_unit_cost"] or gl["unit_cost"]))
        if ref_unit_cost > 0 and not payload.approve_price_variance:
            pct_diff = abs(ln.unit_cost - ref_unit_cost) / ref_unit_cost * Decimal("100")
            if pct_diff > payload.variance_tolerance_pct:
                raise HTTPException(
                    status_code=409,
                    detail="3-Way Match blocked: supplier invoice price variance exceeds tolerance; set approve_price_variance=true to post to PPV",
                )

        line_total = (billed_qty * ln.unit_cost).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        line_base_total = convert_money(line_total, fx_rate)

        res_tcode, tax_pct, line_tax = await compute_line_vat(
            db,
            tenant_id=tenant["id"],
            line_subtotal=line_total,
            as_of_date=bill_date,
            line_tax_code=ln.tax_code,
            doc_tax_code=payload.tax_code,
            part_tax_code=gl["po_tax_code"] or gl["part_tax_code"],
            default_tax_code=default_purch_tax,
            is_exempt=bool(vendor.get("tax_exempt", False)) or bool(gl["part_tax_exempt"]),
        )

        proportion = billed_qty / Decimal(str(gl["accepted_qty"]))
        grni_base = (Decimal(str(gl["line_goods_base_total"])) * proportion).quantize(
            POSTED_QUANT, rounding=ROUND_HALF_UP
        )
        variance_base = (line_base_total - grni_base).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

        await db.execute(
            text("UPDATE goods_receipt_lines SET billed_qty = billed_qty + :q WHERE id = :id"),
            {"q": billed_qty, "id": gl["id"]},
        )
        if gl["po_line_id"]:
            await db.execute(
                text("UPDATE purchase_order_lines SET billed_qty = billed_qty + :q WHERE id = :id"),
                {"q": billed_qty, "id": gl["po_line_id"]},
            )

        total_bill_subtotal += line_total
        total_bill_tax += line_tax
        total_bill_sub_base += line_base_total
        total_grni_base += grni_base
        total_ppv_base += variance_base
        inserted_lines.append(
            {
                "id": uuid.uuid4(),
                "tid": tenant["id"],
                "bill_id": bill_id,
                "grn_line_id": gl["id"],
                "part_id": gl["part_id"],
                "billed_qty": billed_qty,
                "unit_cost": ln.unit_cost.quantize(COST_QUANT, rounding=ROUND_HALF_UP),
                "line_total": line_total,
                "tax_code": res_tcode,
                "tax_rate_percent": tax_pct,
                "tax_amount": line_tax,
                "grni_base_amount": grni_base,
                "variance_base_amount": variance_base,
            }
        )

    total_bill_subtotal = total_bill_subtotal.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    total_bill_tax = total_bill_tax.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    total_bill_amount = (total_bill_subtotal + total_bill_tax).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    total_tax_base = convert_money(total_bill_tax, fx_rate)
    total_bill_base = (total_bill_sub_base + total_tax_base).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    doc_tax_code = (
        payload.tax_code.strip().upper()
        if payload.tax_code and payload.tax_code.strip()
        else (str(default_purch_tax).strip().upper() if default_purch_tax else None)
    )

    vendor_ap_id = await _vendor_ap_account_id(db, tenant_id=tenant["id"], vendor=vendor)
    accts = await account_ids_by_code(db, tenant["id"], ("214112", "511112", "115111"))

    # Post in base currency when clearing GRNI + PPV so GRNI clears exactly at historical base cost,
    # or post bill in transaction currency when currency == base_currency or fx equals.
    # For clean AP FX tracking, post Vendor AP in bill currency with base = total_bill_base,
    # and if total_ppv_base == 0 at same rate, DR 214112 / CR AP in bill currency (or post base entry + FX).
    # Posting DR 214112 (GRNI) + DR/CR 511112 (PPV) / CR Vendor AP in base currency guarantees GRNI clears to 0.00!
    # We also preserve bill.currency_code & bill.fx_rate_to_base for Realized FX Gain/Loss on vendor payment.
    # To let IAS 21 period-end revaluation see foreign AP bills in foreign currency too:
    # Step A: Clear GRNI -> AP at GRN rate/amount if same currency, OR post GRNI clearing in bill currency when PPV=0 and fx matches,
    # Better yet: DR 214112 (GRNI) = total_bill_amount (if total_ppv_base==0) OR post in base_currency?
    # Look at run_period_end_fx_revaluation: it filters `COALESCE(e.revalued_currency, e.currency_code) <> base_currency`!
    # Wait: if we post the Vendor Bill journal in `currency` when `total_ppv_base == 0` and with `fx_rate_to_base = grn.fx_rate_to_base` -> wait: GRN posted `214112` in `base_currency` at `total_goods_base_amount`. If Bill clears `214112` in `currency` with `revalued_currency = None`, `214112` would look like open FC!
    # Therefore: post `214112 GRNI` clearing (`DR 214112 / CR 2111xxxx`) in `base_currency` with `revalued_currency = currency if currency != base_currency else None` AND wait — `open_fc_net` in `run_period_end_fx_revaluation` sums `CASE WHEN revalued_currency IS NULL`!
    # SO if Bill posts `DR 214112` in `currency` ONLY for `AP`, wait: `DR 214112 (base) / CR AP (currency)` is impossible in single-currency journal header.
    # Look how clean the standard dual-journal pattern is:
    # 1) Bill Clearing in `currency` (at bill `fx_rate_to_base`): `DR 214112 GRNI Control (bill_amount -> total_bill_base) / CR Vendor AP (bill_amount -> total_bill_base)`.
    # Notice `214112` has `+total_goods_base_amount` (base_currency) minus `total_grni_base` (via bill), AND if `currency != base_currency`, setting `e.revalued_currency` NULL means `214112` would show FC net `-bill_amount` unless GRN also tagged or we post a PPV entry for `variance_base`!
    # Even simpler & cleaner: in `run_period_end_fx_revaluation`, GRN Control (`214112`) is a temporary non-monetary clearing account (or we post GRN in `currency` too!).
    # Wait: why didn't GRN post `DR 114100 Inventory / CR 214112 GRNI` in `currency`? Inventory (`114100`) is non-monetary (not in FX reval list!), and `214112` clears against Bill (`DR 214112 / CR 2111xxxx`) in the SAME `currency` -> net `214112` in BOTH `currency` AND `base_currency` is `0.00`!
    # Let's check: if GRN was in `USD` ($100 @ 535 = 53,500 YER) and Bill is in `USD` ($100 @ 535 = 53,500 YER):
    # - GRN: `DR 114100 Inventory` ($100 -> 53,500 YER), `CR 214112 GRNI` ($100 -> 53,500 YER).
    # - Bill: `DR 214112 GRNI` ($100 -> 53,500 YER), `CR 2111xxxx Vendor AP` ($100 -> 53,500 YER).
    # Look at the balances:
    # - `214112 GRNI`: `$100 - $100 = $0.00`, `53,500 - 53,500 = 0.00 YER`!
    # - `2111xxxx Vendor AP`: `CR $100` (`53,500 YER` base) -> true open FC liability for `IAS 21` revaluation & Realized FX Gain/Loss!
    # - And if `total_ppv_base != 0` (price variance between GRN and Bill): post the variance line in `511112 PPV` (`revalued_currency = currency` adjustment or `DR 511112 PPV / CR AP` for `bill_total - grn_billed_total`)!
    grn_currency = str(grn["currency_code"])
    grn_fx = Decimal(str(grn["fx_rate_to_base"]))
    grni_doc_amount = (
        (total_grni_base / grn_fx).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        if grn_fx > 0
        else total_bill_amount
    )
    if total_bill_sub_base == total_grni_base and currency == grn_currency:
        grni_doc_amount = total_bill_subtotal

    jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=actor,
        entry_date=bill_date,
        currency=grn_currency,
        description=f"3-Way Match Vendor Bill {bill_number} (Inv {supplier_inv}) -> GRNI Clearing / AP",
        lines=(
            {
                "account_id": accts["214112"],
                "debit": grni_doc_amount,
                "credit": Decimal("0.00"),
                "base_debit": total_grni_base,
                "base_credit": Decimal("0.00"),
            },
            {
                "account_id": vendor_ap_id,
                "debit": Decimal("0.00"),
                "credit": total_bill_subtotal if (total_bill_sub_base == total_grni_base and currency == grn_currency) else grni_doc_amount,
                "base_debit": Decimal("0.00"),
                "base_credit": total_grni_base,
            },
        ),
        status_target="posted",
        allow_control_accounts=True,
        source_type="vendor_bill",
        source_id=str(bill_id),
        counterparty_type="vendor",
        counterparty_ref=str(vendor_id),
        idempotency_key=f"vendor-bill:{bill_id}",
        fx_rate_to_base=grn_fx,
        fx_rate_captured_at=grn["fx_rate_captured_at"],
    )

    if total_bill_tax > Decimal("0.00"):
        await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=actor,
            entry_date=bill_date,
            currency=currency,
            description=f"Input VAT Recoverable on Vendor Bill {bill_number} ({supplier_inv})",
            lines=(
                {
                    "account_id": accts["115111"],
                    "debit": total_bill_tax,
                    "credit": Decimal("0.00"),
                    "base_debit": total_tax_base,
                    "base_credit": Decimal("0.00"),
                },
                {
                    "account_id": vendor_ap_id,
                    "debit": Decimal("0.00"),
                    "credit": total_bill_tax,
                    "base_debit": Decimal("0.00"),
                    "base_credit": total_tax_base,
                },
            ),
            status_target="posted",
            allow_control_accounts=True,
            source_type="vendor_bill_tax",
            source_id=str(bill_id),
            counterparty_type="vendor",
            counterparty_ref=str(vendor_id),
            idempotency_key=f"vendor-bill-tax:{bill_id}",
            fx_rate_to_base=fx_rate,
            fx_rate_captured_at=fx_at,
        )

    base_variance = (total_bill_sub_base - total_grni_base).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    if base_variance != Decimal("0.00"):
        abs_var = abs(base_variance)
        var_lines = (
            (
                {"account_id": accts["511112"], "debit": abs_var, "credit": Decimal("0.00")},
                {"account_id": vendor_ap_id, "debit": Decimal("0.00"), "credit": abs_var},
            )
            if base_variance > 0
            else (
                {"account_id": vendor_ap_id, "debit": abs_var, "credit": Decimal("0.00")},
                {"account_id": accts["511112"], "debit": Decimal("0.00"), "credit": abs_var},
            )
        )
        await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=actor,
            entry_date=bill_date,
            currency=base_currency,
            description=f"3-Way Match Price/FX Variance on {bill_number} ({supplier_inv})",
            lines=var_lines,
            status_target="posted",
            allow_control_accounts=True,
            source_type="vendor_bill_ppv",
            source_id=str(bill_id),
            counterparty_type="vendor",
            counterparty_ref=str(vendor_id),
            idempotency_key=f"vendor-bill-ppv:{bill_id}",
            revalued_currency=currency if currency != base_currency else None,
        )

    await db.execute(
        text(
            """
            INSERT INTO vendor_bills (
                id, tenant_id, bill_number, supplier_invoice_number, vendor_id, po_id, grn_id,
                bill_date, due_date, currency_code, base_currency_code, fx_rate_to_base, fx_rate_captured_at,
                subtotal_amount, tax_amount, base_tax_amount, tax_code,
                total_amount, base_total_amount, price_variance_base, journal_entry_id, created_by
            )
            VALUES (
                :id, :tid, :num, :sinv, :vid, :po_id, :grn_id,
                :bdate, :ddate, :curr, :base_curr, :fx, :fx_at,
                :sub, :tax, :btax, :tcode,
                :tot, :base_tot, :ppv, :jid, :actor
            )
            """
        ),
        {
            "id": bill_id,
            "tid": tenant["id"],
            "num": bill_number,
            "sinv": supplier_inv,
            "vid": vendor_id,
            "po_id": grn["po_id"],
            "grn_id": grn_id,
            "bdate": bill_date,
            "ddate": payload.due_date or bill_date,
            "curr": currency,
            "base_curr": base_currency,
            "fx": fx_rate,
            "fx_at": fx_at,
            "sub": total_bill_subtotal,
            "tax": total_bill_tax,
            "btax": total_tax_base,
            "tcode": doc_tax_code,
            "tot": total_bill_amount,
            "base_tot": total_bill_base,
            "ppv": total_ppv_base.quantize(POSTED_QUANT),
            "jid": jid,
            "actor": actor,
        },
    )
    for bl in inserted_lines:
        await db.execute(
            text(
                """
                INSERT INTO vendor_bill_lines (
                    id, tenant_id, bill_id, grn_line_id, part_id, billed_qty,
                    unit_cost, line_total, tax_code, tax_rate_percent, tax_amount,
                    grni_base_amount, variance_base_amount
                )
                VALUES (
                    :id, :tid, :bill_id, :grn_line_id, :part_id, :billed_qty,
                    :unit_cost, :line_total, :tax_code, :tax_rate_percent, :tax_amount,
                    :grni_base_amount, :variance_base_amount
                )
                """
            ),
            bl,
        )
    if total_ppv_base != Decimal("0.00"):
        await emit_notification(
            db,
            tenant_id=tenant["id"],
            recipient_scope="staff",
            category="procurement",
            title_en=f"3-Way Match variance on bill {bill_number}",
            title_ar=f"فرق تسعير بالمطابقة الثلاثية للفاتورة {bill_number}",
            body_en=f"Purchase price variance posted to PPV: {total_ppv_base} {base_currency}.",
            body_ar=f"تم تسجيل فرق سعر الشراء بقيمة {total_ppv_base} {base_currency}.",
            entity_type="vendor_bill",
            entity_id=str(bill_id),
            severity="warning",
            target_route="procurement",
            dedup_key=f"bill_ppv:{bill_id}",
        )
    return {
        "id": str(bill_id),
        "bill_number": bill_number,
        "supplier_invoice_number": supplier_inv,
        "vendor_id": str(vendor_id),
        "grn_id": str(grn_id),
        "currency": currency,
        "base_currency_code": base_currency,
        "fx_rate_to_base": str(fx_rate),
        "subtotal_amount": str(total_bill_subtotal),
        "tax_amount": str(total_bill_tax),
        "base_tax_amount": str(total_tax_base),
        "tax_code": doc_tax_code,
        "total_amount": str(total_bill_amount),
        "base_total_amount": str(total_bill_base),
        "price_variance_base": str(total_ppv_base),
        "status": "unpaid",
        "journal_entry_id": str(jid),
    }


@router.get("/bills")
async def list_vendor_bills(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = Query(default=100, ge=1, le=500),
) -> list[dict[str, object]]:
    tenant = await _tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT b.id::text AS id, b.bill_number, b.supplier_invoice_number,
                           b.vendor_id::text AS vendor_id, v.name_ar AS vendor_name_ar, v.name_en AS vendor_name_en,
                           b.po_id::text AS po_id, po.po_number, b.grn_id::text AS grn_id, g.grn_number,
                           b.bill_date::text AS bill_date, b.due_date::text AS due_date,
                           b.currency_code AS currency, b.base_currency_code,
                           b.fx_rate_to_base::text AS fx_rate_to_base,
                           COALESCE(b.subtotal_amount, b.total_amount)::text AS subtotal_amount,
                           COALESCE(b.tax_amount, 0.00)::text AS tax_amount,
                           COALESCE(b.base_tax_amount, 0.00)::text AS base_tax_amount,
                           b.tax_code,
                           COALESCE(b.wht_withheld_amount, 0.00)::text AS wht_withheld_amount,
                           b.total_amount::text AS total_amount,
                           b.base_total_amount::text AS base_total_amount,
                           b.price_variance_base::text AS price_variance_base,
                           b.paid_amount::text AS paid_amount,
                           b.credited_amount::text AS credited_amount,
                           b.status, b.journal_entry_id::text AS journal_entry_id,
                           to_char(b.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                    FROM vendor_bills b
                    JOIN vendors v ON v.id = b.vendor_id
                    LEFT JOIN purchase_orders po ON po.id = b.po_id
                    LEFT JOIN goods_receipt_notes g ON g.id = b.grn_id
                    WHERE b.tenant_id = :tid
                    ORDER BY b.created_at DESC
                    LIMIT :lim
                    """
                ),
                {"tid": tenant["id"], "lim": limit},
            )
        )
        .mappings()
        .all()
    )
    return [dict(r) for r in rows]


@router.post("/bills", status_code=status.HTTP_201_CREATED)
async def create_vendor_bill(
    payload: VendorBillCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    res = await _create_three_way_bill_internal(db, tenant=tenant, payload=payload, actor=auth.actor_id)
    await db.commit()
    return res


@router.post("/bills/{bill_id}/memos", status_code=status.HTTP_201_CREATED)
async def create_vendor_memo(
    bill_id: str,
    payload: VendorMemoCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    bid = _uuid(bill_id, "bill_id")
    memo_date = payload.memo_date or date.today()
    await check_accounting_period(db, tenant["id"], memo_date)

    bill = (
        (
            await db.execute(
                text("SELECT * FROM vendor_bills WHERE id = :id AND tenant_id = :tid FOR UPDATE"),
                {"id": bid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not bill:
        raise HTTPException(status_code=404, detail="Vendor bill not found")

    amount = payload.amount.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    remaining = Decimal(str(bill["total_amount"])) - Decimal(str(bill["paid_amount"])) - Decimal(str(bill["credited_amount"]))
    if payload.memo_type == "debit_memo" and amount > remaining:
        raise HTTPException(status_code=409, detail="Debit memo amount exceeds unpaid vendor bill balance")

    vendor = (
        (await db.execute(text("SELECT * FROM vendors WHERE id = :vid"), {"vid": bill["vendor_id"]}))
        .mappings()
        .one()
    )
    vendor_ap_id = await _vendor_ap_account_id(db, tenant_id=tenant["id"], vendor=vendor)
    offset_code = payload.offset_account_code.strip()
    offset_map = await account_ids_by_code(db, tenant["id"], (offset_code,))
    if offset_code not in offset_map:
        raise HTTPException(status_code=422, detail=f"Offset account {offset_code} not found")

    fx_rate = Decimal(str(bill["fx_rate_to_base"]))
    base_amount = convert_money(amount, fx_rate)
    memo_id = uuid.uuid4()
    memo_number = f"VM-{uuid.uuid4().hex[:8].upper()}"

    if payload.memo_type == "debit_memo":
        lines = (
            {"account_id": vendor_ap_id, "debit": amount, "credit": Decimal("0.00"), "base_debit": base_amount, "base_credit": Decimal("0.00")},
            {"account_id": offset_map[offset_code], "debit": Decimal("0.00"), "credit": amount, "base_debit": Decimal("0.00"), "base_credit": base_amount},
        )
    else:
        lines = (
            {"account_id": offset_map[offset_code], "debit": amount, "credit": Decimal("0.00"), "base_debit": base_amount, "base_credit": Decimal("0.00")},
            {"account_id": vendor_ap_id, "debit": Decimal("0.00"), "credit": amount, "base_debit": Decimal("0.00"), "base_credit": base_amount},
        )

    jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=memo_date,
        currency=str(bill["currency_code"]),
        description=f"Vendor {payload.memo_type} {memo_number} on {bill['bill_number']}: {payload.reason.strip()}",
        lines=lines,
        status_target="posted",
        allow_control_accounts=True,
        source_type="vendor_memo",
        source_id=str(memo_id),
        counterparty_type="vendor",
        counterparty_ref=str(vendor["id"]),
        idempotency_key=f"vendor-memo:{memo_id}",
        fx_rate_to_base=fx_rate,
    )

    await db.execute(
        text(
            """
            INSERT INTO vendor_memos (
                id, tenant_id, memo_number, memo_type, vendor_id, bill_id, memo_date,
                currency_code, base_currency_code, fx_rate_to_base, amount, base_amount,
                offset_account_code, reason, journal_entry_id, created_by
            )
            VALUES (
                :id, :tid, :num, :mtype, :vid, :bid, :mdate,
                :curr, :base_curr, :fx, :amt, :base_amt,
                :off, :reason, :jid, :actor
            )
            """
        ),
        {
            "id": memo_id,
            "tid": tenant["id"],
            "num": memo_number,
            "mtype": payload.memo_type,
            "vid": vendor["id"],
            "bid": bid,
            "mdate": memo_date,
            "curr": bill["currency_code"],
            "base_curr": bill["base_currency_code"],
            "fx": fx_rate,
            "amt": amount,
            "base_amt": base_amount,
            "off": offset_code,
            "reason": payload.reason.strip(),
            "jid": jid,
            "actor": auth.actor_id,
        },
    )
    if payload.memo_type == "debit_memo":
        new_credited = Decimal(str(bill["credited_amount"])) + amount
        new_status = (
            "paid"
            if Decimal(str(bill["paid_amount"])) + new_credited >= Decimal(str(bill["total_amount"]))
            else bill["status"]
        )
        await db.execute(
            text(
                "UPDATE vendor_bills SET credited_amount = :cr, status = :st, updated_at = NOW() WHERE id = :id"
            ),
            {"cr": new_credited, "st": new_status, "id": bid},
        )
    else:
        await db.execute(
            text(
                "UPDATE vendor_bills SET total_amount = total_amount + :amt, base_total_amount = base_total_amount + :bamt, status = 'partially_paid', updated_at = NOW() WHERE id = :id"
            ),
            {"amt": amount, "bamt": base_amount, "id": bid},
        )

    await db.commit()
    return {
        "id": str(memo_id),
        "memo_number": memo_number,
        "memo_type": payload.memo_type,
        "amount": str(amount),
        "base_amount": str(base_amount),
        "journal_entry_id": str(jid),
    }


@router.post("/bills/{bill_id}/payments", status_code=status.HTTP_201_CREATED)
async def pay_vendor_bill(
    bill_id: str,
    payload: VendorPaymentCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    bid = _uuid(bill_id, "bill_id")
    pay_date = payload.payment_date or date.today()
    await check_accounting_period(db, tenant["id"], pay_date)

    bill = (
        (
            await db.execute(
                text("SELECT * FROM vendor_bills WHERE id = :id AND tenant_id = :tid FOR UPDATE"),
                {"id": bid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not bill:
        raise HTTPException(status_code=404, detail="Vendor bill not found")

    remaining = (
        Decimal(str(bill["total_amount"]))
        - Decimal(str(bill["paid_amount"]))
        - Decimal(str(bill["credited_amount"]))
    ).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    pay_amount = payload.amount.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    if pay_amount > remaining:
        raise HTTPException(
            status_code=409,
            detail=f"Vendor payment {pay_amount} exceeds remaining bill balance {remaining}",
        )

    method = payload.payment_method.strip().lower()
    if method not in PAYMENT_METHOD_ACCOUNT_CODES:
        raise HTTPException(status_code=422, detail="Unsupported treasury payment_method")
    treasury_code = PAYMENT_METHOD_ACCOUNT_CODES[method]
    await ensure_default_accounts(db, tenant["id"])
    treasury_map = await account_ids_by_code(db, tenant["id"], (treasury_code,))
    treasury_id = treasury_map[treasury_code]

    bill_currency = str(bill["currency_code"])
    base_currency = str(bill["base_currency_code"])
    fx_rate, _, _ = await resolve_spot_fx_rate(
        db, tenant_id=tenant["id"], from_currency=bill_currency, to_currency=base_currency
    )
    settlement_base = convert_money(pay_amount, fx_rate)

    vendor = (
        (await db.execute(text("SELECT * FROM vendors WHERE id = :vid"), {"vid": bill["vendor_id"]}))
        .mappings()
        .one()
    )
    requested_wht = (
        payload.wht_code.strip().upper()
        if payload.wht_code and payload.wht_code.strip()
        else (str(vendor["default_wht_code"]).strip().upper() if vendor.get("default_wht_code") else None)
    )
    wht_code_res: str | None = None
    wht_rate_pct = Decimal("0.0000")
    wht_amount = Decimal("0.00")
    if requested_wht and not bool(vendor.get("tax_exempt", False)):
        wht_code_res, wht_rate_pct, _ = await resolve_effective_tax_rate(
            db,
            tenant_id=tenant["id"],
            tax_code=requested_wht,
            as_of_date=pay_date,
            expected_type="WHT",
        )
        if wht_rate_pct > 0:
            bill_tot = Decimal(str(bill["total_amount"]))
            bill_sub = Decimal(str(bill.get("subtotal_amount") or bill_tot))
            taxable_share = (bill_sub / bill_tot) if bill_tot > 0 else Decimal("1")
            wht_amount = (
                pay_amount * taxable_share * wht_rate_pct / Decimal("100")
            ).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

    net_cash_amount = (pay_amount - wht_amount).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    wht_base_amount = convert_money(wht_amount, fx_rate)
    net_cash_base = (settlement_base - wht_base_amount).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

    avail_base = await get_account_posted_base_balance(
        db, tenant_id=tenant["id"], account_id=treasury_id
    )
    if avail_base < net_cash_base:
        raise HTTPException(
            status_code=409,
            detail=f"Insufficient funds in treasury account {treasury_code} ({avail_base} < {net_cash_base} {base_currency})",
        )

    vendor_ap_id = await _vendor_ap_account_id(db, tenant_id=tenant["id"], vendor=vendor)
    wht_acct_map = await account_ids_by_code(db, tenant["id"], ("215112",))

    pay_id = uuid.uuid4()
    pay_number = f"VPAY-{uuid.uuid4().hex[:8].upper()}"
    ref = (payload.reference or pay_number).strip()

    pay_lines: list[dict[str, object]] = [
        {"account_id": vendor_ap_id, "debit": pay_amount, "credit": Decimal("0.00")},
        {"account_id": treasury_id, "debit": Decimal("0.00"), "credit": net_cash_amount},
    ]
    if wht_amount > Decimal("0.00"):
        pay_lines.append(
            {
                "account_id": wht_acct_map["215112"],
                "debit": Decimal("0.00"),
                "credit": wht_amount,
                "description": f"WHT ({wht_code_res} {wht_rate_pct}%) withheld on {bill['bill_number']}",
            }
        )

    jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=pay_date,
        currency=bill_currency,
        description=f"Vendor Payment {pay_number} ({bill['bill_number']}) via {method}",
        lines=pay_lines,
        status_target="posted",
        allow_control_accounts=True,
        source_type="vendor_payment",
        source_id=str(pay_id),
        counterparty_type="vendor",
        counterparty_ref=str(vendor["id"]),
        idempotency_key=f"vendor-payment:{pay_id}",
        fx_rate_to_base=fx_rate,
    )

    historical_rate = Decimal(str(bill["fx_rate_to_base"]))
    historical_base = convert_money(pay_amount, historical_rate)
    fx_jid, realized_gl = await PostingEngine.post_realized_fx_adjustment(
        db,
        tenant_id=tenant["id"],
        partner_account_id=vendor_ap_id,
        source_type="realized_fx_ap",
        source_id=str(pay_id),
        entry_date=pay_date,
        doc_currency=bill_currency,
        historical_base_amount=historical_base,
        settlement_base_amount=settlement_base,
        is_receivable=False,
        counterparty_type="vendor",
        counterparty_ref=str(vendor["id"]),
        actor=auth.actor_id,
    )

    try:
        await db.execute(
            text(
                """
                INSERT INTO vendor_payments (
                    id, tenant_id, payment_number, bill_id, vendor_id, payment_date,
                    payment_method, reference, currency_code, base_currency_code, fx_rate_to_base,
                    amount, base_amount, wht_code, wht_rate_percent, wht_amount, base_wht_amount,
                    net_cash_amount, realized_fx_gain_loss_base, journal_entry_id, created_by
                )
                VALUES (
                    :id, :tid, :num, :bid, :vid, :pdate,
                    :meth, :ref, :curr, :base_curr, :fx,
                    :amt, :base_amt, :wcode, :wrate, :wamt, :wbamt,
                    :netcash, :rgl, :jid, :actor
                )
                """
            ),
            {
                "id": pay_id,
                "tid": tenant["id"],
                "num": pay_number,
                "bid": bid,
                "vid": vendor["id"],
                "pdate": pay_date,
                "meth": method,
                "ref": ref,
                "curr": bill_currency,
                "base_curr": base_currency,
                "fx": fx_rate,
                "amt": pay_amount,
                "base_amt": settlement_base,
                "wcode": wht_code_res,
                "wrate": wht_rate_pct,
                "wamt": wht_amount,
                "wbamt": wht_base_amount,
                "netcash": net_cash_amount,
                "rgl": realized_gl,
                "jid": jid,
                "actor": auth.actor_id,
            },
        )
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Duplicate vendor payment reference") from exc

    new_paid = (Decimal(str(bill["paid_amount"])) + pay_amount).quantize(POSTED_QUANT)
    new_wht_tot = (Decimal(str(bill.get("wht_withheld_amount") or 0)) + wht_amount).quantize(POSTED_QUANT)
    settled_total = new_paid + Decimal(str(bill["credited_amount"]))
    next_status = "paid" if settled_total >= Decimal(str(bill["total_amount"])) else "partially_paid"
    await db.execute(
        text(
            "UPDATE vendor_bills SET paid_amount = :paid, wht_withheld_amount = :wht, status = :st, updated_at = NOW() WHERE id = :id"
        ),
        {"paid": new_paid, "wht": new_wht_tot, "st": next_status, "id": bid},
    )
    await db.commit()
    return {
        "payment_id": str(pay_id),
        "payment_number": pay_number,
        "bill_id": str(bid),
        "bill_status": next_status,
        "amount": str(pay_amount),
        "base_amount": str(settlement_base),
        "wht_code": wht_code_res,
        "wht_rate_percent": str(wht_rate_pct),
        "wht_amount": str(wht_amount),
        "net_cash_amount": str(net_cash_amount),
        "realized_fx_gain_loss_base": str(realized_gl),
        "journal_entry_id": str(jid),
        "fx_journal_entry_id": str(fx_jid) if fx_jid else None,
    }
