"""Tax Management (VAT / WHT), Fiscal Years, Period-Close Checklist & Year-End Closing."""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    POSTED_QUANT,
    PostingEngine,
    account_ids_by_code,
    ensure_default_accounts,
    get_tenant_base_currency,
)
from app.governance_audit import write_governance_audit
from app.main import AuthVerifyOut, get_db, require_staff_token, require_tenant_id
from app.media import validate_tenant_slug
from app.notifications import emit_notification
from app.tax_engine import RATE_QUANT, ensure_default_tax_codes

router = APIRouter(prefix="/api/v1", tags=["tax-fiscal-closing"])


def _uuid(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw.strip())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"Invalid {label}") from exc


async def _tenant(db: AsyncSession, tenant_slug: str) -> Mapping[str, object]:
    slug = validate_tenant_slug(tenant_slug)
    row = (
        (
            await db.execute(
                text(
                    "SELECT id, slug, default_currency, is_active FROM tenants WHERE slug = :slug AND is_active = TRUE"
                ),
                {"slug": slug},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return row


class TaxCodeCreateIn(BaseModel):
    code: str = Field(min_length=2, max_length=32)
    name_en: str = Field(min_length=2, max_length=120)
    name_ar: str = Field(min_length=2, max_length=120)
    tax_type: Literal["VAT", "WHT"]
    is_exempt: bool = False
    is_zero_rated: bool = False
    rate_percent: Decimal = Field(default=Decimal("0.0000"), ge=Decimal("0"), le=Decimal("100"), allow_inf_nan=False)
    effective_from: date = Field(default_factory=lambda: date(2020, 1, 1))


class TaxRateCreateIn(BaseModel):
    rate_percent: Decimal = Field(ge=Decimal("0"), le=Decimal("100"), allow_inf_nan=False)
    effective_from: date
    effective_to: date | None = None

    @model_validator(mode="after")
    def _dates(self) -> "TaxRateCreateIn":
        if self.effective_to and self.effective_to < self.effective_from:
            raise ValueError("effective_to must be >= effective_from")
        return self


class FiscalYearCreateIn(BaseModel):
    year_code: str = Field(min_length=2, max_length=16)
    name_en: str = Field(min_length=2, max_length=120)
    name_ar: str = Field(min_length=2, max_length=120)
    starts_on: date
    ends_on: date
    retained_earnings_account_code: str = Field(default="321100", min_length=6, max_length=16)
    auto_create_monthly_periods: bool = False

    @model_validator(mode="after")
    def _dates(self) -> "FiscalYearCreateIn":
        if self.ends_on < self.starts_on:
            raise ValueError("ends_on must be >= starts_on")
        return self


class PeriodCloseIn(BaseModel):
    ignore_unposted_drafts: bool = False


class PeriodReopenIn(BaseModel):
    reopen_reason: str = Field(min_length=5, max_length=500)


class YearEndCloseIn(BaseModel):
    close_date: date | None = None
    ignore_unposted_drafts: bool = False
    notes: str | None = Field(default=None, max_length=300)


@router.get("/tax/codes")
async def list_tax_codes(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[dict[str, object]]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_tax_codes(db, tenant["id"])
    await db.commit()
    codes = (
        (
            await db.execute(
                text(
                    """
                    SELECT c.id::text AS id, c.code, c.name_en, c.name_ar, c.tax_type,
                           c.is_exempt, c.is_zero_rated, c.output_account_code,
                           c.input_account_code, c.wht_payable_account_code,
                           c.wht_receivable_account_code, c.is_active
                    FROM tax_codes c
                    WHERE c.tenant_id = :tid
                    ORDER BY c.tax_type, c.code
                    """
                ),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    rates = (
        (
            await db.execute(
                text(
                    """
                    SELECT r.tax_code_id::text AS tax_code_id, r.rate_percent::text AS rate_percent,
                           r.effective_from::text AS effective_from,
                           r.effective_to::text AS effective_to
                    FROM tax_code_rates r
                    WHERE r.tenant_id = :tid
                    ORDER BY r.effective_from DESC
                    """
                ),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    by_code: dict[str, list[dict[str, object]]] = {}
    for rt in rates:
        by_code.setdefault(str(rt["tax_code_id"]), []).append(dict(rt))
    return [{**dict(c), "rates": by_code.get(str(c["id"]), [])} for c in codes]


@router.post("/tax/codes", status_code=status.HTTP_201_CREATED)
async def create_tax_code(
    payload: TaxCodeCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_tax_codes(db, tenant["id"])
    code = payload.code.strip().upper()
    tcid = uuid.uuid4()
    try:
        await db.execute(
            text(
                """
                INSERT INTO tax_codes (
                    id, tenant_id, code, name_en, name_ar, tax_type,
                    is_exempt, is_zero_rated
                )
                VALUES (:id, :tid, :code, :ne, :na, :tt, :ex, :zr)
                """
            ),
            {
                "id": tcid,
                "tid": tenant["id"],
                "code": code,
                "ne": payload.name_en.strip(),
                "na": payload.name_ar.strip(),
                "tt": payload.tax_type,
                "ex": payload.is_exempt,
                "zr": payload.is_zero_rated,
            },
        )
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"Tax code {code} already exists") from exc

    rate = Decimal("0.0000") if (payload.is_exempt or payload.is_zero_rated) else payload.rate_percent.quantize(RATE_QUANT, rounding=ROUND_HALF_UP)
    await db.execute(
        text(
            """
            INSERT INTO tax_code_rates (tenant_id, tax_code_id, rate_percent, effective_from, created_by)
            VALUES (:tid, :tcid, :rate, :ef, :actor)
            """
        ),
        {"tid": tenant["id"], "tcid": tcid, "rate": rate, "ef": payload.effective_from, "actor": auth.actor_id},
    )
    await db.commit()
    rows = await list_tax_codes(tenant_slug, auth, db)
    return next(r for r in rows if r["code"] == code)


@router.post("/tax/codes/{code}/rates", status_code=status.HTTP_201_CREATED)
async def add_tax_code_rate(
    code: str,
    payload: TaxRateCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_tax_codes(db, tenant["id"])
    clean_code = code.strip().upper()
    tc = (
        (
            await db.execute(
                text("SELECT id, is_exempt, is_zero_rated FROM tax_codes WHERE tenant_id = :tid AND UPPER(code) = :c"),
                {"tid": tenant["id"], "c": clean_code},
            )
        )
        .mappings()
        .first()
    )
    if not tc:
        raise HTTPException(status_code=404, detail="Tax code not found")
    if tc["is_exempt"] or tc["is_zero_rated"]:
        raise HTTPException(status_code=409, detail="Exempt/Zero-rated tax codes cannot carry non-zero rates")

    # Close any open-ended previous rate starting strictly before payload.effective_from
    await db.execute(
        text(
            """
            UPDATE tax_code_rates
            SET effective_to = CAST(:ef AS DATE) - INTERVAL '1 day'
            WHERE tax_code_id = :tcid AND tenant_id = :tid
              AND effective_from < :ef AND effective_to IS NULL
            """
        ),
        {"ef": payload.effective_from, "tcid": tc["id"], "tid": tenant["id"]},
    )
    try:
        await db.execute(
            text(
                """
                INSERT INTO tax_code_rates (tenant_id, tax_code_id, rate_percent, effective_from, effective_to, created_by)
                VALUES (:tid, :tcid, :rate, :ef, :et, :actor)
                """
            ),
            {
                "tid": tenant["id"],
                "tcid": tc["id"],
                "rate": payload.rate_percent.quantize(RATE_QUANT, rounding=ROUND_HALF_UP),
                "ef": payload.effective_from,
                "et": payload.effective_to,
                "actor": auth.actor_id,
            },
        )
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="A rate already exists for this effective_from date") from exc
    await db.commit()
    rows = await list_tax_codes(tenant_slug, auth, db)
    return next(r for r in rows if r["code"] == clean_code)


@router.get("/tax/vat-return")
async def get_vat_return_summary(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period_start: date = Query(...),
    period_end: date = Query(...),
) -> dict[str, object]:
    if period_end < period_start:
        raise HTTPException(status_code=422, detail="period_end must be >= period_start")
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    base_curr = await get_tenant_base_currency(db, tenant["id"])

    # Output VAT (215111) & Input VAT (115111) directly from posted GL ledger lines in [period_start, period_end]
    gl_rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.code,
                           COALESCE(SUM(l.base_debit), 0)::numeric(14,2) AS dr,
                           COALESCE(SUM(l.base_credit), 0)::numeric(14,2) AS cr
                    FROM accounting_accounts a
                    LEFT JOIN accounting_journal_lines l ON l.tenant_id = a.tenant_id AND l.account_id = a.id
                    LEFT JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                     AND e.status = 'posted'
                     AND e.entry_date BETWEEN :ps AND :pe
                    WHERE a.tenant_id = :tid AND a.code IN ('215111', '115111')
                    GROUP BY a.code
                    """
                ),
                {"tid": tenant["id"], "ps": period_start, "pe": period_end},
            )
        )
        .mappings()
        .all()
    )
    by_gl = {str(r["code"]): r for r in gl_rows}
    out_dr = Decimal(str(by_gl["215111"]["dr"])) if "215111" in by_gl else Decimal("0.00")
    out_cr = Decimal(str(by_gl["215111"]["cr"])) if "215111" in by_gl else Decimal("0.00")
    in_dr = Decimal(str(by_gl["115111"]["dr"])) if "115111" in by_gl else Decimal("0.00")
    in_cr = Decimal(str(by_gl["115111"]["cr"])) if "115111" in by_gl else Decimal("0.00")

    gl_output_vat_net = (out_cr - out_dr).quantize(POSTED_QUANT)
    gl_input_vat_net = (in_dr - in_cr).quantize(POSTED_QUANT)
    net_vat_payable = (gl_output_vat_net - gl_input_vat_net).quantize(POSTED_QUANT)

    sales_agg = (
        (
            await db.execute(
                text(
                    """
                    SELECT COALESCE(SUM(ROUND(o.subtotal_amount * o.fx_rate_to_base, 2)), 0)::numeric(14,2) AS taxable_sales_base,
                           COALESCE(SUM(o.base_tax_amount), 0)::numeric(14,2) AS invoiced_output_vat_base
                    FROM orders o
                    WHERE o.tenant_id = :tid
                      AND o.invoiced_at IS NOT NULL
                      AND (o.invoiced_at AT TIME ZONE 'UTC')::date BETWEEN :ps AND :pe
                    """
                ),
                {"tid": tenant["id"], "ps": period_start, "pe": period_end},
            )
        )
        .mappings()
        .one()
    )
    purch_agg = (
        (
            await db.execute(
                text(
                    """
                    SELECT COALESCE(SUM(ROUND(b.subtotal_amount * b.fx_rate_to_base, 2)), 0)::numeric(14,2) AS taxable_purchases_base,
                           COALESCE(SUM(b.base_tax_amount), 0)::numeric(14,2) AS billed_input_vat_base
                    FROM vendor_bills b
                    WHERE b.tenant_id = :tid
                      AND b.bill_date BETWEEN :ps AND :pe
                    """
                ),
                {"tid": tenant["id"], "ps": period_start, "pe": period_end},
            )
        )
        .mappings()
        .one()
    )
    petty_input_vat = Decimal(
        str(
            await db.scalar(
                text(
                    """
                    SELECT COALESCE(SUM(ROUND(v.tax_amount * v.fx_rate_to_base, 2)), 0)::numeric(14,2)
                    FROM petty_cash_vouchers v
                    WHERE v.tenant_id = :tid AND v.voucher_type = 'EXPENSE'
                      AND v.voucher_date BETWEEN :ps AND :pe
                    """
                ),
                {"tid": tenant["id"], "ps": period_start, "pe": period_end},
            )
        )
    )
    doc_output_vat = (Decimal(str(sales_agg["invoiced_output_vat_base"])) - out_dr).quantize(POSTED_QUANT)
    doc_input_vat = (Decimal(str(purch_agg["billed_input_vat_base"])) + petty_input_vat - in_cr).quantize(POSTED_QUANT)

    return {
        "tenant_slug": tenant["slug"],
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "base_currency_code": base_curr,
        "taxable_sales_base": str(sales_agg["taxable_sales_base"]),
        "taxable_purchases_base": str(purch_agg["taxable_purchases_base"]),
        "output_vat_gross_base": f"{out_cr:.2f}",
        "output_vat_returns_base": f"{out_dr:.2f}",
        "output_vat_net_base": f"{gl_output_vat_net:.2f}",
        "input_vat_bills_base": str(purch_agg["billed_input_vat_base"]),
        "input_vat_petty_cash_base": f"{petty_input_vat:.2f}",
        "input_vat_net_base": f"{gl_input_vat_net:.2f}",
        "net_vat_payable_base": f"{net_vat_payable:.2f}",
        "doc_net_output_vat_base": f"{doc_output_vat:.2f}",
        "doc_net_input_vat_base": f"{doc_input_vat:.2f}",
        "gl_reconciled": (gl_output_vat_net == out_cr - out_dr) and (gl_input_vat_net == in_dr - in_cr),
    }


@router.get("/tax/wht-summary")
async def get_wht_summary(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period_start: date = Query(...),
    period_end: date = Query(...),
) -> dict[str, object]:
    if period_end < period_start:
        raise HTTPException(status_code=422, detail="period_end must be >= period_start")
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    base_curr = await get_tenant_base_currency(db, tenant["id"])

    items = (
        (
            await db.execute(
                text(
                    """
                    SELECT vp.id::text AS payment_id, vp.payment_number, vp.payment_date::text AS payment_date,
                           v.code AS vendor_code, v.name_en AS vendor_name, v.tax_number AS vendor_tax_number,
                           vp.wht_code, vp.wht_rate_percent::text AS wht_rate_percent,
                           vp.currency_code, vp.amount::text AS gross_settled_amount,
                           vp.wht_amount::text AS wht_amount, vp.base_wht_amount::text AS base_wht_amount,
                           vp.net_cash_amount::text AS net_cash_amount
                    FROM vendor_payments vp
                    JOIN vendors v ON v.id = vp.vendor_id
                    WHERE vp.tenant_id = :tid
                      AND vp.wht_amount > 0
                      AND vp.payment_date BETWEEN :ps AND :pe
                    ORDER BY vp.payment_date, vp.payment_number
                    """
                ),
                {"tid": tenant["id"], "ps": period_start, "pe": period_end},
            )
        )
        .mappings()
        .all()
    )
    doc_total_base = sum((Decimal(str(r["base_wht_amount"])) for r in items), Decimal("0.00")).quantize(POSTED_QUANT)
    gl_wht_bal = Decimal(
        str(
            await db.scalar(
                text(
                    """
                    SELECT COALESCE(SUM(l.base_credit - l.base_debit), 0)::numeric(14,2)
                    FROM accounting_journal_lines l
                    JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                    JOIN accounting_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE l.tenant_id = :tid AND a.code = '215112' AND e.status = 'posted'
                      AND e.entry_date BETWEEN :ps AND :pe
                    """
                ),
                {"tid": tenant["id"], "ps": period_start, "pe": period_end},
            )
        )
    )
    return {
        "tenant_slug": tenant["slug"],
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "base_currency_code": base_curr,
        "wht_withheld_subledger_base": f"{doc_total_base:.2f}",
        "wht_payable_gl_base": f"{gl_wht_bal:.2f}",
        "gl_reconciled": doc_total_base == gl_wht_bal,
        "certificates": [dict(r) for r in items],
    }


@router.get("/fiscal-years")
async def list_fiscal_years(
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
                    SELECT id::text AS id, year_code, name_en, name_ar,
                           starts_on::text AS starts_on, ends_on::text AS ends_on,
                           status, retained_earnings_account_code,
                           closing_journal_entry_id::text AS closing_journal_entry_id,
                           closed_by,
                           to_char(closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS closed_at
                    FROM fiscal_years
                    WHERE tenant_id = :tid
                    ORDER BY starts_on DESC
                    """
                ),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    return [dict(r) for r in rows]


@router.post("/fiscal-years", status_code=status.HTTP_201_CREATED)
async def create_fiscal_year(
    payload: FiscalYearCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    re_code = payload.retained_earnings_account_code.strip()
    accts = await account_ids_by_code(db, tenant["id"], (re_code,))
    if re_code not in accts:
        raise HTTPException(status_code=422, detail=f"Retained earnings account {re_code} not found")

    fy_id = uuid.uuid4()
    try:
        async with db.begin_nested():
            await db.execute(
                text(
                    """
                    INSERT INTO fiscal_years (
                        id, tenant_id, year_code, name_en, name_ar,
                        starts_on, ends_on, status, retained_earnings_account_code, created_by
                    )
                    VALUES (:id, :tid, :yc, :ne, :na, :s, :e, 'open', :re, :actor)
                    """
                ),
                {
                    "id": fy_id,
                    "tid": tenant["id"],
                    "yc": payload.year_code.strip().upper(),
                    "ne": payload.name_en.strip(),
                    "na": payload.name_ar.strip(),
                    "s": payload.starts_on,
                    "e": payload.ends_on,
                    "re": re_code,
                    "actor": auth.actor_id,
                },
            )
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Fiscal year code or date range overlaps an existing fiscal year") from exc

    if payload.auto_create_monthly_periods:
        cur_y, cur_m = payload.starts_on.year, payload.starts_on.month
        while date(cur_y, cur_m, 1) <= payload.ends_on:
            m_start = max(payload.starts_on, date(cur_y, cur_m, 1))
            if cur_m == 12:
                next_m_start = date(cur_y + 1, 1, 1)
            else:
                next_m_start = date(cur_y, cur_m + 1, 1)
            m_end = min(payload.ends_on, date.fromordinal(next_m_start.toordinal() - 1))
            await db.execute(
                text(
                    """
                    INSERT INTO accounting_periods (tenant_id, fiscal_year_id, period_code, starts_on, ends_on)
                    VALUES (:tid, :fyid, :pcode, :s, :e)
                    """
                ),
                {
                    "tid": tenant["id"],
                    "fyid": fy_id,
                    "pcode": f"{cur_y:04d}-{cur_m:02d}",
                    "s": m_start,
                    "e": m_end,
                },
            )
            cur_y, cur_m = (cur_y + 1, 1) if cur_m == 12 else (cur_y, cur_m + 1)

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="fiscal_year",
        entity_id=str(fy_id),
        action="fiscal_year_created",
        actor=auth.actor_id,
        notes=payload.year_code,
        details={"starts_on": payload.starts_on.isoformat(), "ends_on": payload.ends_on.isoformat()},
    )
    await db.commit()
    rows = await list_fiscal_years(tenant_slug, auth, db)
    return next(r for r in rows if r["id"] == str(fy_id))


async def _compute_period_checklist(
    db: AsyncSession,
    *,
    tenant_id: object,
    starts_on: date,
    ends_on: date,
) -> dict[str, object]:
    unposted_journals = int(
        await db.scalar(
            text(
                """
                SELECT COUNT(*)::int FROM accounting_journal_entries
                WHERE tenant_id = :tid AND entry_date BETWEEN :s AND :e
                  AND status IN ('draft', 'pending_approval')
                """
            ),
            {"tid": tenant_id, "s": starts_on, "e": ends_on},
        )
        or 0
    )
    pending_governance = int(
        await db.scalar(
            text(
                """
                SELECT COUNT(*)::int FROM governance_requests
                WHERE tenant_id = :tid AND status IN ('draft', 'pending_approval')
                  AND (submitted_at AT TIME ZONE 'UTC')::date BETWEEN :s AND :e
                """
            ),
            {"tid": tenant_id, "s": starts_on, "e": ends_on},
        )
        or 0
    )
    open_bank_recons = int(
        await db.scalar(
            text(
                """
                SELECT COUNT(*)::int FROM bank_reconciliation_sessions
                WHERE tenant_id = :tid AND period_end BETWEEN :s AND :e AND status = 'OPEN'
                """
            ),
            {"tid": tenant_id, "s": starts_on, "e": ends_on},
        )
        or 0
    )
    unbilled_grns = int(
        await db.scalar(
            text(
                """
                SELECT COUNT(*)::int FROM goods_receipt_notes g
                WHERE g.tenant_id = :tid AND g.receipt_date BETWEEN :s AND :e
                  AND NOT EXISTS (SELECT 1 FROM vendor_bills b WHERE b.grn_id = g.id)
                """
            ),
            {"tid": tenant_id, "s": starts_on, "e": ends_on},
        )
        or 0
    )
    fx_reval_ran = bool(
        await db.scalar(
            text(
                """
                SELECT EXISTS (
                    SELECT 1 FROM fx_revaluation_runs
                    WHERE tenant_id = :tid AND valuation_date BETWEEN :s AND :e
                )
                """
            ),
            {"tid": tenant_id, "s": starts_on, "e": ends_on},
        )
    )
    ready_to_close = unposted_journals == 0
    return {
        "starts_on": starts_on.isoformat(),
        "ends_on": ends_on.isoformat(),
        "unposted_journals": unposted_journals,
        "pending_governance_requests": pending_governance,
        "open_bank_reconciliations": open_bank_recons,
        "unbilled_grns": unbilled_grns,
        "fx_revaluation_recorded": fx_reval_ran,
        "ready_to_close": ready_to_close,
    }


@router.get("/accounting/periods/{period_id}/close-checklist")
async def get_period_close_checklist(
    period_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    pid = _uuid(period_id, "period_id")
    period = (
        (
            await db.execute(
                text(
                    "SELECT id::text AS id, starts_on, ends_on, status, period_code FROM accounting_periods WHERE id = :pid AND tenant_id = :tid"
                ),
                {"pid": pid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not period:
        raise HTTPException(status_code=404, detail="Accounting period not found")
    chk = await _compute_period_checklist(
        db, tenant_id=tenant["id"], starts_on=period["starts_on"], ends_on=period["ends_on"]
    )
    return {"period_id": period["id"], "status": period["status"], "period_code": period["period_code"], **chk}


@router.post("/accounting/periods/{period_id}/close")
async def close_accounting_period(
    period_id: str,
    payload: PeriodCloseIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    pid = _uuid(period_id, "period_id")
    period = (
        (
            await db.execute(
                text("SELECT * FROM accounting_periods WHERE id = :pid AND tenant_id = :tid FOR UPDATE"),
                {"pid": pid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not period:
        raise HTTPException(status_code=404, detail="Accounting period not found")
    chk = await _compute_period_checklist(
        db, tenant_id=tenant["id"], starts_on=period["starts_on"], ends_on=period["ends_on"]
    )
    if not payload.ignore_unposted_drafts and int(chk["unposted_journals"]) > 0:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot close period while {chk['unposted_journals']} draft/pending journal(s) exist in range",
        )
    await db.execute(
        text(
            """
            UPDATE accounting_periods
            SET status = 'closed', locked_at = NOW(), locked_by = :actor,
                closed_at = NOW(), closed_by = :actor
            WHERE id = :pid
            """
        ),
        {"pid": pid, "actor": auth.actor_id},
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="accounting_period",
        entity_id=str(pid),
        action="period_closed",
        actor=auth.actor_id,
        notes=period["period_code"] or f"{period['starts_on']}..{period['ends_on']}",
        details=chk,
    )
    await emit_notification(
        db,
        tenant_id=tenant["id"],
        recipient_scope="staff",
        category="accounting",
        title_en=f"Accounting period closed: {period['period_code'] or pid}",
        title_ar=f"إقفال الفترة المحاسبية: {period['period_code'] or pid}",
        body_en=f"Period closed by {auth.actor_id}.",
        body_ar=f"تم إقفال الفترة المحاسبية بواسطة {auth.actor_id}.",
        entity_type="accounting_period",
        entity_id=str(pid),
        severity="info",
        target_route="statements",
    )
    await db.commit()
    return {"period_id": str(pid), "status": "closed", **chk}


@router.post("/accounting/periods/{period_id}/reopen")
async def reopen_accounting_period(
    period_id: str,
    payload: PeriodReopenIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    pid = _uuid(period_id, "period_id")
    period = (
        (
            await db.execute(
                text("SELECT * FROM accounting_periods WHERE id = :pid AND tenant_id = :tid FOR UPDATE"),
                {"pid": pid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not period:
        raise HTTPException(status_code=404, detail="Accounting period not found")
    if period["fiscal_year_id"]:
        fy_status = await db.scalar(
            text("SELECT status FROM fiscal_years WHERE id = :fyid"),
            {"fyid": period["fiscal_year_id"]},
        )
        if fy_status == "closed":
            raise HTTPException(status_code=409, detail="Cannot reopen period belonging to a closed fiscal year")
    await db.execute(
        text(
            """
            UPDATE accounting_periods
            SET status = 'open', locked_at = NULL, locked_by = NULL,
                reopened_at = NOW(), reopened_by = :actor, reopen_reason = :reason
            WHERE id = :pid
            """
        ),
        {"pid": pid, "actor": auth.actor_id, "reason": payload.reopen_reason.strip()},
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="accounting_period",
        entity_id=str(pid),
        action="period_reopened",
        actor=auth.actor_id,
        notes=payload.reopen_reason.strip(),
        details={"starts_on": period["starts_on"].isoformat(), "ends_on": period["ends_on"].isoformat()},
    )
    await emit_notification(
        db,
        tenant_id=tenant["id"],
        recipient_scope="staff",
        category="accounting",
        title_en=f"Accounting period reopened: {period['period_code'] or pid}",
        title_ar=f"إعادة فتح الفترة المحاسبية: {period['period_code'] or pid}",
        body_en=f"Reopened by {auth.actor_id}: {payload.reopen_reason.strip()}",
        body_ar=f"أعيد فتح الفترة بواسطة {auth.actor_id}: {payload.reopen_reason.strip()}",
        entity_type="accounting_period",
        entity_id=str(pid),
        severity="warning",
        target_route="statements",
    )
    await db.commit()
    return {"period_id": str(pid), "status": "open", "reopen_reason": payload.reopen_reason.strip()}


@router.post("/fiscal-years/{fy_id}/year-end-close")
async def year_end_close_fiscal_year(
    fy_id: str,
    payload: YearEndCloseIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    fid = _uuid(fy_id, "fiscal_year_id")
    fy = (
        (
            await db.execute(
                text("SELECT * FROM fiscal_years WHERE id = :fid AND tenant_id = :tid FOR UPDATE"),
                {"fid": fid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not fy:
        raise HTTPException(status_code=404, detail="Fiscal year not found")
    if fy["status"] == "closed":
        raise HTTPException(status_code=409, detail="Fiscal year is already closed")

    chk = await _compute_period_checklist(
        db, tenant_id=tenant["id"], starts_on=fy["starts_on"], ends_on=fy["ends_on"]
    )
    if not payload.ignore_unposted_drafts and int(chk["unposted_journals"]) > 0:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot run year-end close while {chk['unposted_journals']} draft/pending journal(s) remain",
        )

    close_date = payload.close_date or fy["ends_on"]
    if close_date < fy["starts_on"] or close_date > fy["ends_on"]:
        raise HTTPException(status_code=422, detail="close_date must fall within the fiscal year dates")

    base_curr = await get_tenant_base_currency(db, tenant["id"])
    re_code = str(fy["retained_earnings_account_code"] or "321100").strip()
    re_map = await account_ids_by_code(db, tenant["id"], (re_code,))
    if re_code not in re_map:
        raise HTTPException(status_code=422, detail=f"Retained earnings account {re_code} not found")
    re_id = re_map[re_code]

    # Sum all posted revenue/cogs/expense balances in [starts_on..ends_on]
    nominal_rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.id, a.code, a.name_en, a.category,
                           COALESCE(SUM(l.base_debit), 0)::numeric(14,2) AS dr,
                           COALESCE(SUM(l.base_credit), 0)::numeric(14,2) AS cr
                    FROM accounting_accounts a
                    JOIN accounting_journal_lines l ON l.tenant_id = a.tenant_id AND l.account_id = a.id
                    JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                    WHERE a.tenant_id = :tid
                      AND a.category IN ('revenue', 'cogs', 'expense')
                      AND e.status = 'posted'
                      AND e.entry_date BETWEEN :s AND :e
                    GROUP BY a.id, a.code, a.name_en, a.category
                    ORDER BY a.code
                    """
                ),
                {"tid": tenant["id"], "s": fy["starts_on"], "e": fy["ends_on"]},
            )
        )
        .mappings()
        .all()
    )

    close_lines: list[dict[str, object]] = []
    net_income_base = Decimal("0.00")
    for row in nominal_rows:
        dr = Decimal(str(row["dr"]))
        cr = Decimal(str(row["cr"]))
        net_credit = (cr - dr).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        if net_credit == Decimal("0.00"):
            continue
        net_income_base += net_credit
        if net_credit > 0:
            # Credit-heavy revenue/gain account: DEBIT to zero out
            close_lines.append(
                {
                    "account_id": row["id"],
                    "debit": net_credit,
                    "credit": Decimal("0.00"),
                    "description": f"Year-End Close {fy['year_code']}: zero {row['code']}",
                }
            )
        else:
            # Debit-heavy COGS/expense/contra-revenue account: CREDIT to zero out
            close_lines.append(
                {
                    "account_id": row["id"],
                    "debit": Decimal("0.00"),
                    "credit": abs(net_credit),
                    "description": f"Year-End Close {fy['year_code']}: zero {row['code']}",
                }
            )

    net_income_base = net_income_base.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    await db.execute(
        text("SELECT set_config('spmp.year_end_close_fy', CAST(:fid AS TEXT), true)"),
        {"fid": str(fid)},
    )
    closing_jid: uuid.UUID | None = None
    if close_lines and net_income_base != Decimal("0.00"):
        if net_income_base > 0:
            close_lines.append(
                {
                    "account_id": re_id,
                    "debit": Decimal("0.00"),
                    "credit": net_income_base,
                    "description": f"Transfer FY {fy['year_code']} Net Income to Retained Earnings",
                }
            )
        else:
            close_lines.append(
                {
                    "account_id": re_id,
                    "debit": abs(net_income_base),
                    "credit": Decimal("0.00"),
                    "description": f"Transfer FY {fy['year_code']} Net Loss to Retained Earnings",
                }
            )
        closing_jid = await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=auth.actor_id,
            entry_date=close_date,
            currency=base_curr,
            description=(payload.notes or f"Year-End P&L Close {fy['year_code']} -> {re_code}").strip(),
            lines=close_lines,
            status_target="posted",
            allow_control_accounts=True,
            source_type="year_end_close",
            source_id=str(fid),
            idempotency_key=f"year-end-close:{fid}",
        )
    elif len(close_lines) >= 2 and net_income_base == Decimal("0.00"):
        closing_jid = await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=auth.actor_id,
            entry_date=close_date,
            currency=base_curr,
            description=(payload.notes or f"Year-End P&L Close {fy['year_code']} (Break-Even)").strip(),
            lines=close_lines,
            status_target="posted",
            allow_control_accounts=True,
            source_type="year_end_close",
            source_id=str(fid),
            idempotency_key=f"year-end-close:{fid}",
        )

    # Lock & close all accounting periods intersecting this fiscal year, and close fiscal year
    await db.execute(
        text(
            """
            UPDATE accounting_periods
            SET status = 'closed',
                fiscal_year_id = COALESCE(fiscal_year_id, :fid),
                locked_at = COALESCE(locked_at, NOW()),
                locked_by = COALESCE(locked_by, :actor),
                closed_at = NOW(),
                closed_by = :actor
            WHERE tenant_id = :tid
              AND daterange(starts_on, ends_on, '[]') && daterange(:s, :e, '[]')
            """
        ),
        {"fid": fid, "actor": auth.actor_id, "tid": tenant["id"], "s": fy["starts_on"], "e": fy["ends_on"]},
    )
    await db.execute(
        text(
            """
            UPDATE fiscal_years
            SET status = 'closed',
                closing_journal_entry_id = :jid,
                closed_by = :actor,
                closed_at = NOW()
            WHERE id = :fid
            """
        ),
        {"jid": closing_jid, "actor": auth.actor_id, "fid": fid},
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="fiscal_year",
        entity_id=str(fid),
        action="year_end_closed",
        actor=auth.actor_id,
        notes=str(fy["year_code"]),
        details={
            "net_income_base": f"{net_income_base:.2f}",
            "retained_earnings_account": re_code,
            "closing_journal_entry_id": str(closing_jid) if closing_jid else None,
        },
    )
    await db.commit()
    return {
        "fiscal_year_id": str(fid),
        "year_code": fy["year_code"],
        "status": "closed",
        "retained_earnings_account_code": re_code,
        "net_income_base": f"{net_income_base:.2f}",
        "closing_journal_entry_id": str(closing_jid) if closing_jid else None,
        "closed_accounts_count": len(close_lines),
    }
