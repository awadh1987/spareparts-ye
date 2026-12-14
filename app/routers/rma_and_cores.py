"""RMA Returns/Warranty Inspection & Qty-Scaled Core Deposit Lifecycle."""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    PAYMENT_METHOD_ACCOUNT_CODES,
    POSTED_QUANT,
    PostingEngine,
    account_ids_by_code,
    check_accounting_period,
    convert_money,
    ensure_default_accounts,
)
from app.governance_audit import write_governance_audit
from app.inventory import COST_QUANT, QTY_QUANT, apply_wac_receipt
from app.main import AuthVerifyOut, get_db, require_staff_token, require_tenant_id
from app.media import validate_tenant_slug
from app.notifications import emit_notification, notify_client_event

router = APIRouter(prefix="/api/v1", tags=["rma-and-core-deposits"])

MAX_AMOUNT = Decimal("999999999999.99")
MAX_QTY = Decimal("999999999.999")


class RmaCreateIn(BaseModel):
    order_item_id: str
    warehouse_id: str | None = None
    reason_code: Literal[
        "WRONG_FITMENT",
        "DEFECTIVE_WARRANTY",
        "DAMAGED_IN_TRANSIT",
        "NO_LONGER_NEEDED",
    ]
    resolution_type: Literal["REFUND", "CREDIT_MEMO", "REPLACEMENT"] = "REFUND"
    qty_requested: Decimal = Field(gt=Decimal("0"), le=MAX_QTY, allow_inf_nan=False)
    idempotency_key: str | None = Field(default=None, min_length=4, max_length=128)
    inspection_notes: str | None = Field(default=None, max_length=2000)


class RmaResolveIn(BaseModel):
    disposition: Literal["RESTOCK_SELLABLE", "SCRAP_DAMAGED", "SUPPLIER_WARRANTY", "REJECTED"]
    qty_accepted: Decimal = Field(ge=Decimal("0"), le=MAX_QTY, allow_inf_nan=False)
    refund_amount: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    payment_method: str = Field(default="cash", max_length=32)
    resolution_date: date | None = None
    quarantine_bin: str | None = Field(default=None, max_length=64)
    supplier_claim_ref: str | None = Field(default=None, max_length=80)
    inspection_notes: str | None = Field(default=None, max_length=2000)
    rejection_reason: str | None = Field(default=None, max_length=500)


class CoreActionIn(BaseModel):
    qty_to_process: Decimal | None = Field(default=None, gt=Decimal("0"), le=MAX_QTY, allow_inf_nan=False)
    disposition: Literal["REBUILDABLE", "NON_REBUILDABLE"] = "REBUILDABLE"
    refund_mode: Literal["treasury", "ar_credit"] = "treasury"
    payment_method: str = Field(default="cash", max_length=32)
    action_date: date | None = None
    notes: str | None = Field(default=None, max_length=500)


class CoreForfeitBatchIn(BaseModel):
    as_of: datetime | None = None
    entry_date: date | None = None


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


async def _order_ar_account_id(db: AsyncSession, tenant_id: object, order: Mapping[str, object]) -> uuid.UUID:
    await ensure_default_accounts(db, tenant_id)
    if order.get("portal_client_id"):
        coa_code = await db.scalar(
            text("SELECT coa_account_code FROM portal_clients WHERE id = :cid"),
            {"cid": order["portal_client_id"]},
        )
        if coa_code:
            acct = await account_ids_by_code(db, tenant_id, (str(coa_code),))
            if str(coa_code) in acct:
                return acct[str(coa_code)]
    accts = await account_ids_by_code(db, tenant_id, ("112100",))
    return accts["112100"]


@router.get("/rmas")
async def list_rmas(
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
                    SELECT r.id::text AS id, r.rma_number, r.order_id::text AS order_id,
                           o.order_number, r.order_item_id::text AS order_item_id,
                           r.part_id::text AS part_id, p.sku, r.warehouse_id::text AS warehouse_id,
                           r.reason_code, r.disposition, r.resolution_type,
                           r.qty_requested::text AS qty_requested,
                           r.qty_accepted::text AS qty_accepted,
                           r.unit_price_snapshot::text AS unit_price_snapshot,
                           r.unit_cost_snapshot::text AS unit_cost_snapshot,
                           r.refund_amount::text AS refund_amount,
                           r.currency_code, r.base_currency_code,
                           r.fx_rate_to_base::text AS fx_rate_to_base,
                           r.base_refund_amount::text AS base_refund_amount,
                           r.status, r.quarantine_bin, r.inspection_notes,
                           r.refund_journal_entry_id::text AS refund_journal_entry_id,
                           r.cost_journal_entry_id::text AS cost_journal_entry_id,
                           to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                    FROM rma_cases r
                    JOIN orders o ON o.id = r.order_id
                    JOIN spare_parts p ON p.id = r.part_id
                    WHERE r.tenant_id = :tid
                    ORDER BY r.created_at DESC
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


@router.post("/orders/{order_id}/rmas", status_code=status.HTTP_201_CREATED)
async def create_rma_case(
    order_id: str,
    payload: RmaCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    oid = _uuid(order_id, "order_id")
    item_id = _uuid(payload.order_item_id, "order_item_id")
    idem_key = (x_idempotency_key or payload.idempotency_key or f"rma:{item_id}:{uuid.uuid4().hex[:8]}").strip()

    existing_idem = (
        (
            await db.execute(
                text(
                    "SELECT id::text AS id, rma_number, status FROM rma_cases WHERE tenant_id = :tid AND idempotency_key = :k"
                ),
                {"tid": tenant["id"], "k": idem_key},
            )
        )
        .mappings()
        .first()
    )
    if existing_idem:
        return dict(existing_idem)

    order = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, order_number, status::text AS status, currency,
                           COALESCE(currency_code, currency) AS currency_code,
                           base_currency_code, fx_rate_to_base, fx_rate_captured_at,
                           reserved_warehouse_id
                    FROM orders
                    WHERE id = :oid AND tenant_id = :tid
                    FOR UPDATE
                    """
                ),
                {"oid": oid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="Order not found in tenant")
    if order["status"] != "fulfilled":
        raise HTTPException(status_code=409, detail="RMA requests require a fulfilled/delivered order")

    item = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, part_id, quantity, pack_multiplier, base_quantity,
                           delivered_quantity, unit_price, unit_cost_snapshot
                    FROM order_items
                    WHERE id = :iid AND order_id = :oid
                    FOR UPDATE
                    """
                ),
                {"iid": item_id, "oid": oid},
            )
        )
        .mappings()
        .first()
    )
    if not item:
        raise HTTPException(status_code=404, detail="Order line item not found")

    base_qty = Decimal(str(item["base_quantity"] or 0))
    if base_qty <= 0:
        base_qty = Decimal(str(item["quantity"])) * Decimal(str(item["pack_multiplier"] or 1))
    delivered_qty = Decimal(str(item["delivered_quantity"] if item["delivered_quantity"] is not None else base_qty)).quantize(
        QTY_QUANT, rounding=ROUND_HALF_UP
    )
    already_requested = Decimal(
        str(
            await db.scalar(
                text(
                    """
                    SELECT COALESCE(SUM(qty_requested), 0)
                    FROM rma_cases
                    WHERE tenant_id = :tid AND order_item_id = :iid AND status <> 'REJECTED'
                    """
                ),
                {"tid": tenant["id"], "iid": item_id},
            )
            or 0
        )
    )
    qty_req = payload.qty_requested.quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    if already_requested + qty_req > delivered_qty:
        raise HTTPException(
            status_code=409,
            detail=f"Cumulative RMA quantity ({already_requested + qty_req}) exceeds delivered quantity ({delivered_qty})",
        )

    wh_id = _uuid(payload.warehouse_id, "warehouse_id") if payload.warehouse_id else order["reserved_warehouse_id"]
    if not wh_id:
        wh_id = await db.scalar(
            text("SELECT id FROM warehouses WHERE tenant_id = :tid AND is_active = TRUE ORDER BY code LIMIT 1"),
            {"tid": tenant["id"]},
        )
    if not wh_id:
        raise HTTPException(status_code=404, detail="Warehouse not found for RMA")

    pack_mult = max(Decimal("1.000"), Decimal(str(item["pack_multiplier"] or 1)))
    per_base_price = (Decimal(str(item["unit_price"])) / pack_mult).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

    rma_id = uuid.uuid4()
    rma_number = f"RMA-{uuid.uuid4().hex[:8].upper()}"
    await db.execute(
        text(
            """
            INSERT INTO rma_cases (
                id, tenant_id, rma_number, idempotency_key, order_id, order_item_id,
                part_id, warehouse_id, reason_code, disposition, resolution_type,
                qty_requested, qty_accepted, unit_price_snapshot, unit_cost_snapshot,
                refund_amount, currency_code, base_currency_code, fx_rate_to_base,
                fx_rate_captured_at, base_refund_amount, status, inspection_notes, created_by
            )
            VALUES (
                :id, :tid, :num, :idem, :oid, :iid,
                :pid, :wid, :reason, 'PENDING_INSPECTION', :res_type,
                :qty_req, 0.000, :up_snap, :uc_snap,
                0.00, :curr, :base_curr, :fx,
                :fx_at, 0.00, 'REQUESTED', :notes, :actor
            )
            """
        ),
        {
            "id": rma_id,
            "tid": tenant["id"],
            "num": rma_number,
            "idem": idem_key,
            "oid": oid,
            "iid": item_id,
            "pid": item["part_id"],
            "wid": wh_id,
            "reason": payload.reason_code,
            "res_type": payload.resolution_type,
            "qty_req": qty_req,
            "up_snap": per_base_price,
            "uc_snap": Decimal(str(item["unit_cost_snapshot"] or 0)).quantize(COST_QUANT, rounding=ROUND_HALF_UP),
            "curr": order["currency_code"],
            "base_curr": order["base_currency_code"],
            "fx": order["fx_rate_to_base"],
            "fx_at": order["fx_rate_captured_at"],
            "notes": (payload.inspection_notes or "").strip() or None,
            "actor": auth.actor_id,
        },
    )
    await emit_notification(
        db,
        tenant_id=tenant["id"],
        recipient_scope="staff",
        category="orders",
        title_en=f"New RMA request: {rma_number}",
        title_ar=f"طلب مرتجع وضمان جديد: {rma_number}",
        body_en=f"RMA ({payload.reason_code}) requested for qty {qty_req}.",
        body_ar=f"تم تسجيل طلب مرتجع ({payload.reason_code}) بكمية {qty_req}.",
        entity_type="rma",
        entity_id=str(rma_id),
    )
    await db.commit()
    return {
        "id": str(rma_id),
        "rma_number": rma_number,
        "status": "REQUESTED",
        "qty_requested": str(qty_req),
        "currency_code": order["currency_code"],
        "fx_rate_to_base": str(order["fx_rate_to_base"]),
    }


@router.post("/rmas/{rma_id}/resolve")
async def resolve_rma_case(
    rma_id: str,
    payload: RmaResolveIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    rid = _uuid(rma_id, "rma_id")
    res_date = payload.resolution_date or date.today()
    await check_accounting_period(db, tenant["id"], res_date)

    rma = (
        (
            await db.execute(
                text(
                    """
                    SELECT r.*, o.order_number, o.portal_client_id, o.customer_phone,
                           oi.line_total AS order_item_line_total,
                           COALESCE(oi.tax_amount, 0.00) AS order_item_tax_amount,
                           COALESCE(NULLIF(oi.base_quantity, 0), oi.quantity) AS order_item_base_qty
                    FROM rma_cases r
                    JOIN orders o ON o.id = r.order_id
                    JOIN order_items oi ON oi.id = r.order_item_id
                    WHERE r.id = :id AND r.tenant_id = :tid
                    FOR UPDATE OF r
                    """
                ),
                {"id": rid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not rma:
        raise HTTPException(status_code=404, detail="RMA case not found")
    if rma["status"] != "REQUESTED":
        raise HTTPException(status_code=409, detail=f"RMA case already finalized ({rma['status']})")

    refund_amt = payload.refund_amount.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    if refund_amt > 0 and not (
        auth.is_admin
        or "treasury:post" in auth.permissions
        or "store:manage" in auth.permissions
    ):
        raise HTTPException(
            status_code=403,
            detail="Segregation of Duties: financial RMA refund requires treasury:post or store:manage permission",
        )

    if payload.disposition == "REJECTED":
        await db.execute(
            text(
                """
                UPDATE rma_cases
                SET status = 'REJECTED',
                    qty_accepted = 0.000,
                    refund_amount = 0.00,
                    base_refund_amount = 0.00,
                    rejection_reason = :reason,
                    inspection_notes = :notes,
                    inspected_by = :actor,
                    inspected_at = NOW(),
                    resolved_at = NOW(),
                    updated_at = NOW()
                WHERE id = :id
                """
            ),
            {
                "reason": (payload.rejection_reason or "Rejected at QC inspection").strip(),
                "notes": (payload.inspection_notes or "").strip() or None,
                "actor": auth.actor_id,
                "id": rid,
            },
        )
        await notify_client_event(
            db,
            tenant_id=tenant["id"],
            portal_client_id=rma["portal_client_id"],
            category="orders",
            title_en=f"RMA {rma['rma_number']} rejected",
            title_ar=f"تم رفض طلب المرتجع {rma['rma_number']}",
            body_en=(payload.rejection_reason or "Rejected at QC inspection").strip(),
            body_ar=(payload.rejection_reason or "تم الرفض أثناء الفحص الفني").strip(),
            entity_type="rma",
            entity_id=str(rid),
            severity="warning",
            target_route="orders",
        )
        await db.commit()
        return {"id": str(rid), "status": "REJECTED", "disposition": "REJECTED"}

    qty_accepted = min(payload.qty_accepted.quantize(QTY_QUANT, rounding=ROUND_HALF_UP), Decimal(str(rma["qty_requested"])))
    if qty_accepted <= 0:
        raise HTTPException(status_code=422, detail="qty_accepted must be positive unless rejecting the RMA")

    orig_base = Decimal(str(rma["order_item_base_qty"] or 1))
    oi_tax = Decimal(str(rma["order_item_tax_amount"] or 0)).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    oi_line_tot = Decimal(str(rma["order_item_line_total"] or 0)).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    prop_tax_cap = (
        (oi_tax * (qty_accepted / orig_base)).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        if oi_tax > 0 and orig_base > 0
        else Decimal("0.00")
    )
    max_refund = ((qty_accepted * Decimal(str(rma["unit_price_snapshot"]))) + prop_tax_cap).quantize(
        POSTED_QUANT, rounding=ROUND_HALF_UP
    )
    if refund_amt > max_refund:
        raise HTTPException(
            status_code=422,
            detail=f"refund_amount ({refund_amt}) exceeds accepted return value ({max_refund})",
        )

    fx_rate = Decimal(str(rma["fx_rate_to_base"]))
    base_refund = convert_money(refund_amt, fx_rate)

    await ensure_default_accounts(db, tenant["id"])
    accts = await account_ids_by_code(
        db,
        tenant["id"],
        ("412111", "215111", "114100", "511111", "611112", "112211"),
    )

    refund_jid: uuid.UUID | None = None
    if refund_amt > 0:
        if rma["resolution_type"] == "CREDIT_MEMO":
            credit_target_id = await _order_ar_account_id(db, tenant["id"], rma)
        else:
            treasury_code = PAYMENT_METHOD_ACCOUNT_CODES.get(payload.payment_method.strip().lower(), "111111")
            t_map = await account_ids_by_code(db, tenant["id"], (treasury_code,))
            credit_target_id = t_map[treasury_code]

        vat_refund = (
            min(
                prop_tax_cap,
                (refund_amt * oi_tax / (oi_line_tot + oi_tax)).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP),
            )
            if oi_tax > 0 and (oi_line_tot + oi_tax) > 0
            else Decimal("0.00")
        )
        goods_refund = (refund_amt - vat_refund).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        base_goods_refund = convert_money(goods_refund, fx_rate)
        base_vat_refund = (base_refund - base_goods_refund).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

        refund_lines: list[dict[str, object]] = []
        if goods_refund > 0:
            refund_lines.append(
                {
                    "account_id": accts["412111"],
                    "debit": goods_refund,
                    "credit": Decimal("0.00"),
                    "base_debit": base_goods_refund,
                    "base_credit": Decimal("0.00"),
                }
            )
        if vat_refund > 0:
            refund_lines.append(
                {
                    "account_id": accts["215111"],
                    "debit": vat_refund,
                    "credit": Decimal("0.00"),
                    "base_debit": base_vat_refund,
                    "base_credit": Decimal("0.00"),
                    "description": f"Output VAT reversal on {rma['rma_number']}",
                }
            )
        refund_lines.append(
            {
                "account_id": credit_target_id,
                "debit": Decimal("0.00"),
                "credit": refund_amt,
                "base_debit": Decimal("0.00"),
                "base_credit": base_refund,
            }
        )

        refund_jid = await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=auth.actor_id,
            entry_date=res_date,
            currency=str(rma["currency_code"]),
            description=f"RMA Sales Return & Refund {rma['rma_number']} ({payload.disposition})",
            lines=refund_lines,
            status_target="posted",
            allow_control_accounts=True,
            source_type="rma_refund",
            source_id=str(rid),
            counterparty_type="client",
            counterparty_ref=str(rma["portal_client_id"] or rma["customer_phone"] or rma["order_number"]),
            idempotency_key=f"rma-refund:{rid}",
            fx_rate_to_base=fx_rate,
            fx_rate_captured_at=rma["fx_rate_captured_at"],
        )

    unit_cost = Decimal(str(rma["unit_cost_snapshot"] or 0)).quantize(COST_QUANT, rounding=ROUND_HALF_UP)
    restock_cost_base = (qty_accepted * unit_cost).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    cost_jid: uuid.UUID | None = None

    if payload.disposition == "RESTOCK_SELLABLE":
        if restock_cost_base > 0:
            new_oh, _, _ = await apply_wac_receipt(
                db,
                tenant_id=tenant["id"],
                warehouse_id=rma["warehouse_id"],
                part_id=rma["part_id"],
                accepted_base_qty=qty_accepted,
                added_cost_base=restock_cost_base,
            )
            cost_jid = await PostingEngine.create_journal(
                db,
                tenant_id=tenant["id"],
                actor=auth.actor_id,
                entry_date=res_date,
                currency=str(rma["base_currency_code"]),
                description=f"RMA Sellable Restock {rma['rma_number']} -> Inventory / COGS reversal",
                lines=(
                    {"account_id": accts["114100"], "debit": restock_cost_base, "credit": Decimal("0.00")},
                    {"account_id": accts["511111"], "debit": Decimal("0.00"), "credit": restock_cost_base},
                ),
                status_target="posted",
                allow_control_accounts=True,
                source_type="rma_cost",
                source_id=str(rid),
                idempotency_key=f"rma-cost:{rid}",
            )
        else:
            await db.execute(
                text(
                    """
                    INSERT INTO warehouse_stock (id, tenant_id, warehouse_id, part_id, qty_on_hand)
                    VALUES (:id, :tid, :wid, :pid, :q)
                    ON CONFLICT (warehouse_id, part_id) DO UPDATE
                    SET qty_on_hand = warehouse_stock.qty_on_hand + EXCLUDED.qty_on_hand, updated_at = NOW()
                    """
                ),
                {"id": uuid.uuid4(), "tid": tenant["id"], "wid": rma["warehouse_id"], "pid": rma["part_id"], "q": qty_accepted},
            )
            new_oh = Decimal(
                str(
                    await db.scalar(
                        text("SELECT qty_on_hand FROM warehouse_stock WHERE warehouse_id = :w AND part_id = :p"),
                        {"w": rma["warehouse_id"], "p": rma["part_id"]},
                    )
                )
            )
        stock_after = (
            (
                await db.execute(
                    text(
                        "SELECT qty_reserved, qty_staged, qty_damaged FROM warehouse_stock "
                        "WHERE tenant_id = :tid AND warehouse_id = :wid AND part_id = :pid"
                    ),
                    {"tid": tenant["id"], "wid": rma["warehouse_id"], "pid": rma["part_id"]},
                )
            )
            .mappings()
            .one()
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
                    :id, :tid, :wid, :pid, :oid, 'RETURN_IN',
                    :d_oh, 0.000, 0.000, 0.000,
                    :oh, :res, :stg, :dmg,
                    :uc, :cd, :ref, :actor, :reason
                )
                """
            ),
            {
                "id": uuid.uuid4(),
                "tid": tenant["id"],
                "wid": rma["warehouse_id"],
                "pid": rma["part_id"],
                "oid": rma["order_id"],
                "d_oh": qty_accepted,
                "oh": new_oh,
                "res": stock_after["qty_reserved"],
                "stg": stock_after["qty_staged"],
                "dmg": stock_after["qty_damaged"],
                "uc": unit_cost,
                "cd": restock_cost_base,
                "ref": rma["rma_number"],
                "actor": auth.actor_id,
                "reason": "rma_restock_sellable",
            },
        )
    else:
        bucket_state = (
            "AWAITING_SUPPLIER" if payload.disposition == "SUPPLIER_WARRANTY" else "DAMAGED_SCRAP"
        )
        await db.execute(
            text(
                """
                INSERT INTO non_sellable_stock_items (
                    id, tenant_id, rma_id, warehouse_id, part_id, bucket_state,
                    quantity, unit_cost_snapshot, quarantine_bin, supplier_claim_ref,
                    supplier_claim_status, notes
                )
                VALUES (
                    :id, :tid, :rid, :wid, :pid, :bstate,
                    :qty, :uc, :bin, :cref, :cstatus, :notes
                )
                """
            ),
            {
                "id": uuid.uuid4(),
                "tid": tenant["id"],
                "rid": rid,
                "wid": rma["warehouse_id"],
                "pid": rma["part_id"],
                "bstate": bucket_state,
                "qty": qty_accepted,
                "uc": unit_cost,
                "bin": (payload.quarantine_bin or "").strip() or None,
                "cref": (payload.supplier_claim_ref or "").strip() or None,
                "cstatus": "OPEN" if payload.disposition == "SUPPLIER_WARRANTY" else None,
                "notes": (payload.inspection_notes or "").strip() or None,
            },
        )
        await db.execute(
            text(
                """
                INSERT INTO warehouse_stock (id, tenant_id, warehouse_id, part_id, qty_on_hand, qty_damaged)
                VALUES (:id, :tid, :wid, :pid, :q, :q)
                ON CONFLICT (warehouse_id, part_id) DO UPDATE
                SET qty_on_hand = warehouse_stock.qty_on_hand + EXCLUDED.qty_on_hand,
                    qty_damaged = warehouse_stock.qty_damaged + EXCLUDED.qty_damaged,
                    updated_at = NOW()
                """
            ),
            {"id": uuid.uuid4(), "tid": tenant["id"], "wid": rma["warehouse_id"], "pid": rma["part_id"], "q": qty_accepted},
        )
        cur_stock = (
            (
                await db.execute(
                    text(
                        "SELECT qty_on_hand, qty_reserved, qty_staged, qty_damaged FROM warehouse_stock "
                        "WHERE tenant_id = :tid AND warehouse_id = :wid AND part_id = :pid"
                    ),
                    {"tid": tenant["id"], "wid": rma["warehouse_id"], "pid": rma["part_id"]},
                )
            )
            .mappings()
            .one()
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
                    :id, :tid, :wid, :pid, :oid, 'WARRANTY_SCRAP',
                    :d_oh, 0.000, 0.000, :d_dmg,
                    :oh, :res, :stg, :dmg,
                    :uc, 0.00, :ref, :actor, :reason
                )
                """
            ),
            {
                "id": uuid.uuid4(),
                "tid": tenant["id"],
                "wid": rma["warehouse_id"],
                "pid": rma["part_id"],
                "oid": rma["order_id"],
                "d_oh": qty_accepted,
                "d_dmg": qty_accepted,
                "oh": cur_stock["qty_on_hand"],
                "res": cur_stock["qty_reserved"],
                "stg": cur_stock["qty_staged"],
                "dmg": cur_stock["qty_damaged"],
                "uc": unit_cost,
                "ref": rma["rma_number"],
                "actor": auth.actor_id,
                "reason": payload.disposition.lower(),
            },
        )
        if restock_cost_base > 0:
            dr_acct = accts["112211"] if payload.disposition == "SUPPLIER_WARRANTY" else accts["611112"]
            cost_jid = await PostingEngine.create_journal(
                db,
                tenant_id=tenant["id"],
                actor=auth.actor_id,
                entry_date=res_date,
                currency=str(rma["base_currency_code"]),
                description=f"RMA Non-Sellable Disposition {rma['rma_number']} ({payload.disposition})",
                lines=(
                    {"account_id": dr_acct, "debit": restock_cost_base, "credit": Decimal("0.00")},
                    {"account_id": accts["511111"], "debit": Decimal("0.00"), "credit": restock_cost_base},
                ),
                status_target="posted",
                allow_control_accounts=True,
                source_type="rma_cost",
                source_id=str(rid),
                idempotency_key=f"rma-cost:{rid}",
            )

    await db.execute(
        text(
            """
            UPDATE rma_cases
            SET status = 'RESOLVED',
                disposition = :disp,
                qty_accepted = :q_acc,
                refund_amount = :ref_amt,
                base_refund_amount = :base_ref,
                quarantine_bin = :qbin,
                inspection_notes = COALESCE(:notes, inspection_notes),
                refund_journal_entry_id = :rjid,
                cost_journal_entry_id = :cjid,
                inspected_by = :actor,
                inspected_at = NOW(),
                resolved_at = NOW(),
                updated_at = NOW()
            WHERE id = :id
            """
        ),
        {
            "disp": payload.disposition,
            "q_acc": qty_accepted,
            "ref_amt": refund_amt,
            "base_ref": base_refund,
            "qbin": (payload.quarantine_bin or "").strip() or None,
            "notes": (payload.inspection_notes or "").strip() or None,
            "rjid": refund_jid,
            "cjid": cost_jid,
            "actor": auth.actor_id,
            "id": rid,
        },
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="rma_case",
        entity_id=str(rid),
        action=f"rma_resolved_{payload.disposition.lower()}",
        actor=auth.actor_id,
        notes=str(rma["rma_number"]),
        details={"qty_accepted": str(qty_accepted), "refund_amount": str(refund_amt)},
    )
    await notify_client_event(
        db,
        tenant_id=tenant["id"],
        portal_client_id=rma["portal_client_id"],
        category="orders",
        title_en=f"RMA {rma['rma_number']} resolved ({payload.disposition})",
        title_ar=f"تمت معالجة المرتجع {rma['rma_number']}",
        body_en=f"Accepted qty {qty_accepted}; refund/credit {refund_amt}.",
        body_ar=f"الكمية المقبولة {qty_accepted}؛ المبلغ {refund_amt}.",
        entity_type="rma",
        entity_id=str(rid),
        severity="success",
        target_route="orders",
    )
    await db.commit()
    return {
        "id": str(rid),
        "rma_number": rma["rma_number"],
        "status": "RESOLVED",
        "disposition": payload.disposition,
        "qty_accepted": str(qty_accepted),
        "refund_amount": str(refund_amt),
        "base_refund_amount": str(base_refund),
        "refund_journal_entry_id": str(refund_jid) if refund_jid else None,
        "cost_journal_entry_id": str(cost_jid) if cost_jid else None,
    }


@router.get("/core-deposits")
async def list_core_deposits(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[dict[str, object]]:
    tenant = await _tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT c.id::text AS id, c.order_id::text AS order_id, o.order_number,
                           c.order_item_id::text AS order_item_id, c.part_id::text AS part_id, p.sku,
                           c.customer_ref,
                           c.qty_cores::text AS qty_cores,
                           c.qty_returned::text AS qty_returned,
                           c.qty_forfeited::text AS qty_forfeited,
                           (c.qty_cores - c.qty_returned - c.qty_forfeited)::text AS qty_remaining,
                           c.unit_core_amount::text AS unit_core_amount,
                           c.total_core_amount::text AS total_core_amount,
                           c.currency_code, c.base_currency_code,
                           c.fx_rate_to_base::text AS fx_rate_to_base,
                           c.base_total_core_amount::text AS base_total_core_amount,
                           c.core_status,
                           to_char(c.return_due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS return_due_at
                    FROM core_deposit_records c
                    JOIN orders o ON o.id = c.order_id
                    JOIN spare_parts p ON p.id = c.part_id
                    WHERE c.tenant_id = :tid
                    ORDER BY c.created_at DESC
                    """
                ),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    return [dict(r) for r in rows]


def _proportional_core_clear(
    record: Mapping[str, object],
    qty_to_process: Decimal,
    remaining_qty: Decimal,
) -> tuple[Decimal, Decimal]:
    """Scale core deposit clearing by `qty_to_process`, avoiding rounding drift on the final unit."""
    total_qty = Decimal(str(record["qty_cores"]))
    total_amt = Decimal(str(record["total_core_amount"]))
    base_total = Decimal(str(record["base_total_core_amount"]))
    unit_amt = Decimal(str(record["unit_core_amount"]))
    fx_rate = Decimal(str(record["fx_rate_to_base"]))

    already_processed_qty = total_qty - remaining_qty
    already_cleared_doc = (already_processed_qty * unit_amt).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    already_cleared_base = convert_money(already_cleared_doc, fx_rate)

    if qty_to_process >= remaining_qty:
        clear_doc = (total_amt - already_cleared_doc).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        clear_base = (base_total - already_cleared_base).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    else:
        clear_doc = (qty_to_process * unit_amt).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        clear_base = convert_money(clear_doc, fx_rate)
    return max(clear_doc, Decimal("0.01")), max(clear_base, Decimal("0.01"))


async def _process_core_clear(
    db: AsyncSession,
    *,
    tenant_id: object,
    record: Mapping[str, object],
    qty_to_process: Decimal,
    remaining_qty: Decimal,
    as_forfeiture: bool,
    refund_mode: Literal["treasury", "ar_credit"],
    payment_method: str,
    action_date: date,
    actor: str,
    notes: str | None,
) -> dict[str, object]:
    clear_doc, clear_base = _proportional_core_clear(record, qty_to_process, remaining_qty)
    fx_rate = Decimal(str(record["fx_rate_to_base"]))
    await ensure_default_accounts(db, tenant_id)
    accts = await account_ids_by_code(db, tenant_id, ("213000", "421111"))

    if as_forfeiture:
        credit_id = accts["421111"]
        src_type = "core_forfeiture"
        desc = f"Core Deposit Forfeiture ({qty_to_process} cores) -> Income"
    elif refund_mode == "ar_credit":
        credit_id = await _order_ar_account_id(db, tenant_id, record)
        src_type = "core_return_credit"
        desc = f"Core Deposit Return ({qty_to_process} cores) -> AR Credit"
    else:
        t_code = PAYMENT_METHOD_ACCOUNT_CODES.get(payment_method.strip().lower(), "111111")
        credit_id = (await account_ids_by_code(db, tenant_id, (t_code,)))[t_code]
        src_type = "core_return_refund"
        desc = f"Core Deposit Cash Refund ({qty_to_process} cores)"

    action_uuid = uuid.uuid4()
    jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant_id,
        actor=actor,
        entry_date=action_date,
        currency=str(record["currency_code"]),
        description=desc,
        lines=(
            {
                "account_id": accts["213000"],
                "debit": clear_doc,
                "credit": Decimal("0.00"),
                "base_debit": clear_base,
                "base_credit": Decimal("0.00"),
            },
            {
                "account_id": credit_id,
                "debit": Decimal("0.00"),
                "credit": clear_doc,
                "base_debit": Decimal("0.00"),
                "base_credit": clear_base,
            },
        ),
        status_target="posted",
        allow_control_accounts=True,
        source_type=src_type,
        source_id=f"{record['id']}:{action_uuid}",
        counterparty_type="client" if record["customer_ref"] else None,
        counterparty_ref=str(record["customer_ref"]) if record["customer_ref"] else None,
        idempotency_key=f"core-clear:{record['id']}:{action_uuid}",
        fx_rate_to_base=fx_rate,
        fx_rate_captured_at=record["created_at"],
    )

    new_returned = Decimal(str(record["qty_returned"])) + (Decimal("0") if as_forfeiture else qty_to_process)
    new_forfeited = Decimal(str(record["qty_forfeited"])) + (qty_to_process if as_forfeiture else Decimal("0"))
    new_remaining = Decimal(str(record["qty_cores"])) - new_returned - new_forfeited
    if new_remaining > 0:
        next_status = "PARTIALLY_RETURNED"
    elif as_forfeiture:
        next_status = "FORFEITED_EXPIRED"
    else:
        next_status = "CREDITED_REFUNDED"

    await db.execute(
        text(
            """
            UPDATE core_deposit_records
            SET qty_returned = :ret,
                qty_forfeited = :forf,
                core_status = :st,
                received_at = COALESCE(received_at, NOW()),
                resolved_at = CASE WHEN :rem = 0 THEN NOW() ELSE resolved_at END,
                forfeited_at = CASE WHEN :is_forf AND :rem = 0 THEN NOW() ELSE forfeited_at END,
                disposition_notes = COALESCE(:notes, disposition_notes),
                updated_at = NOW()
            WHERE id = :id
            """
        ),
        {
            "ret": new_returned,
            "forf": new_forfeited,
            "st": next_status,
            "rem": new_remaining,
            "is_forf": as_forfeiture,
            "notes": (notes or "").strip() or None,
            "id": record["id"],
        },
    )
    return {
        "core_deposit_id": str(record["id"]),
        "processed_qty": str(qty_to_process),
        "remaining_qty": str(new_remaining),
        "cleared_amount": str(clear_doc),
        "cleared_base_amount": str(clear_base),
        "core_status": next_status,
        "journal_entry_id": str(jid),
    }


@router.post("/core-deposits/{core_id}/return")
async def return_core_deposit_qty(
    core_id: str,
    payload: CoreActionIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    cid = _uuid(core_id, "core_id")
    action_date = payload.action_date or date.today()
    await check_accounting_period(db, tenant["id"], action_date)

    record = (
        (
            await db.execute(
                text(
                    """
                    SELECT c.*, o.portal_client_id
                    FROM core_deposit_records c
                    JOIN orders o ON o.id = c.order_id
                    WHERE c.id = :id AND c.tenant_id = :tid
                    FOR UPDATE OF c
                    """
                ),
                {"id": cid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not record:
        raise HTTPException(status_code=404, detail="Core deposit record not found")
    remaining = (
        Decimal(str(record["qty_cores"]))
        - Decimal(str(record["qty_returned"]))
        - Decimal(str(record["qty_forfeited"]))
    ).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    if remaining <= 0:
        raise HTTPException(status_code=409, detail="Core deposit record is already completely settled")

    qty = (payload.qty_to_process or remaining).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
    if qty > remaining:
        raise HTTPException(status_code=409, detail=f"Requested core return qty {qty} exceeds remaining {remaining}")

    res = await _process_core_clear(
        db,
        tenant_id=tenant["id"],
        record=record,
        qty_to_process=qty,
        remaining_qty=remaining,
        as_forfeiture=(payload.disposition == "NON_REBUILDABLE"),
        refund_mode=payload.refund_mode,
        payment_method=payload.payment_method,
        action_date=action_date,
        actor=auth.actor_id,
        notes=payload.notes or payload.disposition,
    )
    await notify_client_event(
        db,
        tenant_id=tenant["id"],
        portal_client_id=record["portal_client_id"],
        category="orders",
        title_en="Core deposit updated",
        title_ar="تحديث تأمين القطعة المسترجعة",
        body_en=f"Processed {qty} unit(s) ({payload.disposition}).",
        body_ar=f"تمت معالجة {qty} قطعة ({payload.disposition}).",
        entity_type="core_deposit",
        entity_id=str(cid),
        severity="warning" if payload.disposition == "NON_REBUILDABLE" else "success",
        target_route="orders",
    )
    await db.commit()
    return res


@router.post("/core-deposits/expire-overdue")
async def expire_overdue_core_deposits(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    payload: CoreForfeitBatchIn | None = None,
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    entry_date = (payload.entry_date if payload and payload.entry_date else date.today())
    await check_accounting_period(db, tenant["id"], entry_date)
    cutoff = payload.as_of if payload and payload.as_of else None

    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT c.*, o.portal_client_id
                    FROM core_deposit_records c
                    JOIN orders o ON o.id = c.order_id
                    WHERE c.tenant_id = :tid
                      AND c.core_status IN ('AWAITING_CORE_RETURN', 'PARTIALLY_RETURNED')
                      AND c.return_due_at < COALESCE(:cutoff, NOW())
                    FOR UPDATE OF c
                    """
                ),
                {"tid": tenant["id"], "cutoff": cutoff},
            )
        )
        .mappings()
        .all()
    )
    results = []
    for rec in rows:
        remaining = (
            Decimal(str(rec["qty_cores"]))
            - Decimal(str(rec["qty_returned"]))
            - Decimal(str(rec["qty_forfeited"]))
        ).quantize(QTY_QUANT, rounding=ROUND_HALF_UP)
        if remaining <= 0:
            continue
        results.append(
            await _process_core_clear(
                db,
                tenant_id=tenant["id"],
                record=rec,
                qty_to_process=remaining,
                remaining_qty=remaining,
                as_forfeiture=True,
                refund_mode="ar_credit",
                payment_method="cash",
                action_date=entry_date,
                actor=auth.actor_id,
                notes="expired_return_window",
            )
        )
        await notify_client_event(
            db,
            tenant_id=tenant["id"],
            portal_client_id=rec["portal_client_id"],
            category="orders",
            title_en="Core deposit return deadline expired",
            title_ar="انتهت مهلة إرجاع القطعة المؤمّنة",
            body_en=f"Remaining core qty {remaining} was forfeited after return window.",
            body_ar=f"تمت مصادرة تأمين {remaining} قطعة بعد انتهاء مهلة الإرجاع.",
            entity_type="core_deposit",
            entity_id=str(rec["id"]),
            severity="warning",
            target_route="orders",
        )
    await db.commit()
    return {"expired_count": len(results), "results": results}
