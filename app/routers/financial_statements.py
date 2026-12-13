"""Authoritative Server-Side Financial Statements (`IAS 1` / `IAS 7`), AR/AP Aging,
Account Ledger & Interactive Source-Document Drill-Down (`Phase 4`).
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    POSTED_QUANT,
    TREASURY_GUARDED_CODES,
    ensure_default_accounts,
    get_tenant_base_currency,
)
from app.main import (
    AuthVerifyOut,
    get_db,
    require_staff_token,
    require_tenant_id,
)
from app.media import validate_tenant_slug
from app.statement_exports import ExportColumn, export_statement_response

router = APIRouter(prefix="/api/v1/accounting", tags=["financial-statements"])

CASH_EQUIV_CODES: tuple[str, ...] = tuple(sorted(TREASURY_GUARDED_CODES | {"111311"}))


def _q(val: object) -> Decimal:
    return Decimal(str(val or "0")).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)


def _fmt(val: Decimal) -> str:
    return f"{val.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP):.2f}"


async def _tenant_info(db: AsyncSession, tenant_slug: str) -> dict[str, object]:
    slug = validate_tenant_slug(tenant_slug)
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT t.id, t.slug, t.name, t.default_currency,
                           COALESCE(NULLIF(tb.brand_name_en, ''), t.name, t.slug) AS brand_name_en,
                           COALESCE(NULLIF(tb.brand_name_ar, ''), t.name, t.slug) AS brand_name_ar,
                           tb.tax_or_cr_number
                    FROM tenants t
                    LEFT JOIN tenant_branding tb ON tb.tenant_id = t.id
                    WHERE t.slug = :slug AND t.is_active = TRUE
                    """
                ),
                {"slug": slug},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Tenant not found")
    await ensure_default_accounts(db, row["id"])
    return dict(row)


def _resolve_period_dates(
    period_start: date | None,
    period_end: date | None,
    compare_start: date | None,
    compare_end: date | None,
    compare_prior: bool,
) -> tuple[date, date, date | None, date | None]:
    pe = period_end or date.today()
    ps = period_start or date(pe.year, 1, 1)
    if pe < ps:
        raise HTTPException(status_code=422, detail="period_end must be >= period_start")
    cs, ce = compare_start, compare_end
    if (cs and not ce) or (ce and not cs):
        raise HTTPException(status_code=422, detail="Provide both compare_start and compare_end")
    if cs and ce and ce < cs:
        raise HTTPException(status_code=422, detail="compare_end must be >= compare_start")
    if compare_prior and not cs and not ce:
        span_days = (pe - ps).days + 1
        ce = ps - timedelta(days=1)
        cs = ce - timedelta(days=span_days - 1)
    return ps, pe, cs, ce


async def _posted_accounts_and_lines(
    db: AsyncSession,
    *,
    tenant_id: object,
    end_date: date,
) -> tuple[list[Mapping[str, object]], list[Mapping[str, object]]]:
    accounts = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, code, parent_code, level, name_en, name_ar,
                           category, normal_balance, account_nature, is_postable, is_control_account
                    FROM accounting_accounts
                    WHERE tenant_id = :tid AND is_active = TRUE
                    ORDER BY code
                    """
                ),
                {"tid": tenant_id},
            )
        )
        .mappings()
        .all()
    )
    lines = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.code AS account_code, a.name_en, a.name_ar, a.category, a.normal_balance,
                           e.id::text AS entry_id, e.entry_number, e.entry_date,
                           COALESCE(e.source_type, '') AS source_type, e.source_id,
                           e.counterparty_type, e.counterparty_ref, e.description AS entry_desc,
                           COALESCE(l.base_debit, l.debit, 0)::numeric(14,2) AS base_debit,
                           COALESCE(l.base_credit, l.credit, 0)::numeric(14,2) AS base_credit
                    FROM accounting_journal_entries e
                    JOIN accounting_journal_lines l
                      ON l.tenant_id = e.tenant_id AND l.journal_entry_id = e.id
                    JOIN accounting_accounts a
                      ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE e.tenant_id = :tid
                      AND e.status = 'posted'
                      AND e.entry_date <= :end_date
                    ORDER BY e.entry_date ASC, e.posted_at ASC, e.entry_number ASC, l.id ASC
                    """
                ),
                {"tid": tenant_id, "end_date": end_date},
            )
        )
        .mappings()
        .all()
    )
    return accounts, lines


@router.get("/statements/trial-balance", response_model=None)
async def statement_trial_balance(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period_start: date | None = None,
    period_end: date | None = None,
    post_close: bool = False,
    compare_start: date | None = None,
    compare_end: date | None = None,
    compare_prior: bool = False,
    include_zero: bool = False,
    format: Literal["json", "csv", "xlsx", "pdf"] = Query(default="json"),
    lang: Literal["en", "ar"] = Query(default="en"),
) -> Response | dict[str, object]:
    """6-Column Trial Balance (Opening DR/CR, Movement DR/CR, Closing DR/CR) in base currency."""
    tenant = await _tenant_info(db, tenant_slug)
    ps, pe, cs, ce = _resolve_period_dates(period_start, period_end, compare_start, compare_end, compare_prior)
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    max_date = max(pe, ce) if ce else pe
    accounts, lines = await _posted_accounts_and_lines(db, tenant_id=tenant["id"], end_date=max_date)

    postable = {str(a["code"]): a for a in accounts if a["is_postable"]}
    stats: dict[str, dict[str, Decimal]] = {
        code: {
            "open_net": Decimal("0.00"),
            "mov_dr": Decimal("0.00"),
            "mov_cr": Decimal("0.00"),
            "prior_net": Decimal("0.00"),
        }
        for code in postable
    }

    for ln in lines:
        code = str(ln["account_code"])
        if code not in stats:
            continue
        ed: date = ln["entry_date"]
        dr = _q(ln["base_debit"])
        cr = _q(ln["base_credit"])
        is_close = str(ln["source_type"]) == "year_end_close"

        if ed < ps:
            stats[code]["open_net"] += dr - cr
        elif ps <= ed <= pe:
            if post_close or not is_close:
                stats[code]["mov_dr"] += dr
                stats[code]["mov_cr"] += cr
        if ce and ed <= ce:
            if post_close or ed < (cs or ce) or not is_close:
                stats[code]["prior_net"] += dr - cr

    rows_out: list[dict[str, object]] = []
    tot_open_dr = Decimal("0.00")
    tot_open_cr = Decimal("0.00")
    tot_mov_dr = Decimal("0.00")
    tot_mov_cr = Decimal("0.00")
    tot_close_dr = Decimal("0.00")
    tot_close_cr = Decimal("0.00")
    tot_prior_dr = Decimal("0.00")
    tot_prior_cr = Decimal("0.00")

    for code in sorted(postable):
        meta = postable[code]
        st = stats[code]
        open_net = st["open_net"].quantize(POSTED_QUANT)
        mov_dr = st["mov_dr"].quantize(POSTED_QUANT)
        mov_cr = st["mov_cr"].quantize(POSTED_QUANT)
        close_net = (open_net + mov_dr - mov_cr).quantize(POSTED_QUANT)
        prior_net = st["prior_net"].quantize(POSTED_QUANT)

        if (
            not include_zero
            and open_net == 0
            and mov_dr == 0
            and mov_cr == 0
            and close_net == 0
            and (not ce or prior_net == 0)
        ):
            continue

        o_dr = open_net if open_net > 0 else Decimal("0.00")
        o_cr = -open_net if open_net < 0 else Decimal("0.00")
        c_dr = close_net if close_net > 0 else Decimal("0.00")
        c_cr = -close_net if close_net < 0 else Decimal("0.00")
        p_dr = prior_net if prior_net > 0 else Decimal("0.00")
        p_cr = -prior_net if prior_net < 0 else Decimal("0.00")

        tot_open_dr += o_dr
        tot_open_cr += o_cr
        tot_mov_dr += mov_dr
        tot_mov_cr += mov_cr
        tot_close_dr += c_dr
        tot_close_cr += c_cr
        tot_prior_dr += p_dr
        tot_prior_cr += p_cr

        item: dict[str, object] = {
            "account_code": code,
            "name_en": meta["name_en"],
            "name_ar": meta["name_ar"],
            "category": meta["category"],
            "opening_debit": _fmt(o_dr),
            "opening_credit": _fmt(o_cr),
            "movement_debit": _fmt(mov_dr),
            "movement_credit": _fmt(mov_cr),
            "closing_debit": _fmt(c_dr),
            "closing_credit": _fmt(c_cr),
            "net_balance": _fmt(close_net),
        }
        if ce:
            item["prior_closing_debit"] = _fmt(p_dr)
            item["prior_closing_credit"] = _fmt(p_cr)
            item["variance_net"] = _fmt(close_net - prior_net)
        rows_out.append(item)

    is_balanced = (
        tot_open_dr == tot_open_cr
        and tot_mov_dr == tot_mov_cr
        and tot_close_dr == tot_close_cr
    )
    totals: dict[str, object] = {
        "account_code": "TOTAL",
        "name_en": "Trial Balance Totals",
        "name_ar": "إجمالي ميزان المراجعة",
        "opening_debit": _fmt(tot_open_dr),
        "opening_credit": _fmt(tot_open_cr),
        "movement_debit": _fmt(tot_mov_dr),
        "movement_credit": _fmt(tot_mov_cr),
        "closing_debit": _fmt(tot_close_dr),
        "closing_credit": _fmt(tot_close_cr),
        "net_balance": _fmt(tot_close_dr - tot_close_cr),
    }
    if ce:
        totals["prior_closing_debit"] = _fmt(tot_prior_dr)
        totals["prior_closing_credit"] = _fmt(tot_prior_cr)
        totals["variance_net"] = _fmt((tot_close_dr - tot_close_cr) - (tot_prior_dr - tot_prior_cr))

    await db.commit()
    if format != "json":
        cols = [
            ExportColumn("account_code", "GL Code", "كود الحساب"),
            ExportColumn("name_ar" if lang == "ar" else "name_en", "Account Name", "اسم الحساب"),
            ExportColumn("opening_debit", "Opening DR", "مدين أول المدة", True, True),
            ExportColumn("opening_credit", "Opening CR", "دائن أول المدة", True, True),
            ExportColumn("movement_debit", "Movement DR", "حركة مدين", True, True),
            ExportColumn("movement_credit", "Movement CR", "حركة دائن", True, True),
            ExportColumn("closing_debit", "Closing DR", "رصيد مدين", True, True),
            ExportColumn("closing_credit", "Closing CR", "رصيد دائن", True, True),
        ]
        if ce:
            cols.append(ExportColumn("prior_closing_debit", "Prior DR", "مدين مقارن", True, True))
            cols.append(ExportColumn("prior_closing_credit", "Prior CR", "دائن مقارن", True, True))
            cols.append(ExportColumn("variance_net", "Variance", "الفرق", True, True))
        return export_statement_response(
            fmt=format,
            filename_base=f"trial-balance-{tenant['slug']}-{ps}-{pe}",
            sheet_name="Trial_Balance",
            title_en="6-Column Trial Balance",
            title_ar="ميزان المراجعة ذو الستة أعمدة",
            entity_name_en=str(tenant["brand_name_en"]),
            entity_name_ar=str(tenant["brand_name_ar"]),
            tenant_slug=str(tenant["slug"]),
            tax_or_cr=str(tenant["tax_or_cr_number"]) if tenant.get("tax_or_cr_number") else None,
            period_label=f"{ps} to {pe}",
            base_currency=base_curr,
            equilibrium_label="BALANCED (SUM DR = SUM CR)" if is_balanced else "UNBALANCED",
            columns=cols,
            rows=rows_out,
            totals_row=totals,
            lang=lang,
        )

    return {
        "tenant_slug": tenant["slug"],
        "base_currency_code": base_curr,
        "period_start": ps.isoformat(),
        "period_end": pe.isoformat(),
        "compare_start": cs.isoformat() if cs else None,
        "compare_end": ce.isoformat() if ce else None,
        "post_close": post_close,
        "is_balanced": is_balanced,
        "totals": totals,
        "rows": rows_out,
    }


def _pnl_aggregate(
    accounts_meta: dict[str, Mapping[str, object]],
    lines: Sequence[Mapping[str, object]],
    start_d: date,
    end_d: date,
) -> dict[str, Decimal]:
    agg: dict[str, Decimal] = {}
    for ln in lines:
        if str(ln["source_type"]) == "year_end_close":
            continue
        ed: date = ln["entry_date"]
        if not (start_d <= ed <= end_d):
            continue
        code = str(ln["account_code"])
        meta = accounts_meta.get(code)
        if not meta:
            continue
        cat = str(meta["category"])
        if cat not in {"revenue", "cogs", "expense"}:
            continue
        dr = _q(ln["base_debit"])
        cr = _q(ln["base_credit"])
        agg[code] = (agg.get(code, Decimal("0.00")) + (cr - dr if cat == "revenue" else dr - cr)).quantize(POSTED_QUANT)
    return agg


@router.get("/statements/income-statement", response_model=None)
async def statement_income_statement(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period_start: date | None = None,
    period_end: date | None = None,
    compare_start: date | None = None,
    compare_end: date | None = None,
    compare_prior: bool = False,
    format: Literal["json", "csv", "xlsx", "pdf"] = Query(default="json"),
    lang: Literal["en", "ar"] = Query(default="en"),
) -> Response | dict[str, object]:
    """IAS 1 Income Statement (P&L) with comparative prior-period variance."""
    tenant = await _tenant_info(db, tenant_slug)
    ps, pe, cs, ce = _resolve_period_dates(period_start, period_end, compare_start, compare_end, compare_prior)
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    max_date = max(pe, ce) if ce else pe
    accounts, lines = await _posted_accounts_and_lines(db, tenant_id=tenant["id"], end_date=max_date)
    meta_by_code = {str(a["code"]): a for a in accounts if a["is_postable"]}

    curr_map = _pnl_aggregate(meta_by_code, lines, ps, pe)
    prior_map = _pnl_aggregate(meta_by_code, lines, cs, ce) if cs and ce else {}

    all_codes = sorted(set(curr_map.keys()) | set(prior_map.keys()))

    def _mk_rows(predicate) -> tuple[list[dict[str, object]], Decimal, Decimal]:
        items: list[dict[str, object]] = []
        tot_c = Decimal("0.00")
        tot_p = Decimal("0.00")
        for code in all_codes:
            meta = meta_by_code[code]
            if not predicate(code, str(meta["category"])):
                continue
            c_amt = curr_map.get(code, Decimal("0.00"))
            p_amt = prior_map.get(code, Decimal("0.00"))
            if c_amt == 0 and p_amt == 0:
                continue
            tot_c += c_amt
            tot_p += p_amt
            row: dict[str, object] = {
                "account_code": code,
                "name_en": meta["name_en"],
                "name_ar": meta["name_ar"],
                "amount": _fmt(c_amt),
            }
            if ce:
                row["prior_amount"] = _fmt(p_amt)
                row["variance"] = _fmt(c_amt - p_amt)
            items.append(row)
        return items, tot_c.quantize(POSTED_QUANT), tot_p.quantize(POSTED_QUANT)

    rev_lines, gross_rev, prior_gross_rev = _mk_rows(
        lambda c, cat: cat == "revenue" and not c.startswith("412") and not c.startswith("42")
    )
    # 412xxx Sales returns are contra-revenue (`cr - dr` is negative); display positive deduction in sales_returns
    raw_ret_lines, raw_ret_c, raw_ret_p = _mk_rows(lambda c, cat: cat == "revenue" and c.startswith("412"))
    sales_returns_lines: list[dict[str, object]] = []
    for r in raw_ret_lines:
        neg_c = -Decimal(str(r["amount"]))
        entry_r: dict[str, object] = {**r, "amount": _fmt(neg_c)}
        if ce:
            neg_p = -Decimal(str(r["prior_amount"]))
            entry_r["prior_amount"] = _fmt(neg_p)
            entry_r["variance"] = _fmt(neg_c - neg_p)
        sales_returns_lines.append(entry_r)
    sales_returns = (-raw_ret_c).quantize(POSTED_QUANT)
    prior_sales_returns = (-raw_ret_p).quantize(POSTED_QUANT)

    net_rev = (gross_rev - sales_returns).quantize(POSTED_QUANT)
    prior_net_rev = (prior_gross_rev - prior_sales_returns).quantize(POSTED_QUANT)

    cogs_lines, tot_cogs, prior_cogs = _mk_rows(lambda _c, cat: cat == "cogs")
    gross_profit = (net_rev - tot_cogs).quantize(POSTED_QUANT)
    prior_gross_profit = (prior_net_rev - prior_cogs).quantize(POSTED_QUANT)

    opex_lines, tot_opex, prior_opex = _mk_rows(
        lambda c, cat: cat == "expense" and c not in {"611113", "611114"}
    )
    operating_income = (gross_profit - tot_opex).quantize(POSTED_QUANT)
    prior_operating_income = (prior_gross_profit - prior_opex).quantize(POSTED_QUANT)

    other_gain_lines, other_gains, prior_other_gains = _mk_rows(
        lambda c, cat: cat == "revenue" and c.startswith("42")
    )
    fx_loss_raw, fx_losses, prior_fx_losses = _mk_rows(
        lambda c, cat: cat == "expense" and c in {"611113", "611114"}
    )
    other_fx_lines: list[dict[str, object]] = [*other_gain_lines]
    for r in fx_loss_raw:
        neg_c = -Decimal(str(r["amount"]))
        row_fx: dict[str, object] = {**r, "amount": _fmt(neg_c)}
        if ce:
            neg_p = -Decimal(str(r["prior_amount"]))
            row_fx["prior_amount"] = _fmt(neg_p)
            row_fx["variance"] = _fmt(neg_c - neg_p)
        other_fx_lines.append(row_fx)

    net_other_fx = (other_gains - fx_losses).quantize(POSTED_QUANT)
    prior_net_other_fx = (prior_other_gains - prior_fx_losses).quantize(POSTED_QUANT)

    net_income = (operating_income + net_other_fx).quantize(POSTED_QUANT)
    prior_net_income = (prior_operating_income + prior_net_other_fx).quantize(POSTED_QUANT)

    await db.commit()
    if format != "json":
        exp_rows: list[dict[str, object]] = []
        def _push_sec(sec_en: str, sec_ar: str, items: Sequence[dict[str, object]], sign: int = 1) -> None:
            for it in items:
                c_v = Decimal(str(it["amount"])) * sign
                row_e: dict[str, object] = {
                    "section": sec_ar if lang == "ar" else sec_en,
                    "account_code": it["account_code"],
                    "name": it["name_ar"] if lang == "ar" else it["name_en"],
                    "amount": _fmt(c_v),
                }
                if ce:
                    p_v = Decimal(str(it["prior_amount"])) * sign
                    row_e["prior_amount"] = _fmt(p_v)
                    row_e["variance"] = _fmt(c_v - p_v)
                exp_rows.append(row_e)

        _push_sec("Operating Revenue", "إيرادات المبيعات", rev_lines, 1)
        _push_sec("Sales Returns", "مردودات المبيعات", sales_returns_lines, -1)
        _push_sec("Cost of Goods Sold", "تكلفة البضاعة المباعة", cogs_lines, -1)
        _push_sec("Operating Expenses", "المصروفات التشغيلية", opex_lines, -1)
        _push_sec("Other & FX Income/(Loss)", "إيرادات وخسائر أخرى وفروقات عملة", other_fx_lines, 1)

        tot_e: dict[str, object] = {
            "section": "SUMMARY",
            "account_code": "NET-INC",
            "name": "صافي الربح / الخسارة" if lang == "ar" else "Net Profit / (Loss)",
            "amount": _fmt(net_income),
        }
        if ce:
            tot_e["prior_amount"] = _fmt(prior_net_income)
            tot_e["variance"] = _fmt(net_income - prior_net_income)

        cols = [
            ExportColumn("section", "Section", "القسم"),
            ExportColumn("account_code", "GL Code", "كود الحساب"),
            ExportColumn("name", "Line Item", "البند المالي"),
            ExportColumn("amount", "Current Period", "الفترة الحالية", True, True),
        ]
        if ce:
            cols.append(ExportColumn("prior_amount", "Prior Period", "الفترة المقارنة", True, True))
            cols.append(ExportColumn("variance", "Variance", "الفرق", True, True))

        return export_statement_response(
            fmt=format,
            filename_base=f"income-statement-{tenant['slug']}-{ps}-{pe}",
            sheet_name="Income_Statement",
            title_en="IAS 1 Income Statement (Profit & Loss)",
            title_ar="قائمة الدخل الشاملة (الأرباح والخسائر)",
            entity_name_en=str(tenant["brand_name_en"]),
            entity_name_ar=str(tenant["brand_name_ar"]),
            tenant_slug=str(tenant["slug"]),
            tax_or_cr=str(tenant["tax_or_cr_number"]) if tenant.get("tax_or_cr_number") else None,
            period_label=f"{ps} to {pe}" + (f" vs {cs} to {ce}" if ce else ""),
            base_currency=base_curr,
            equilibrium_label=f"Gross Profit: {_fmt(gross_profit)} | Net Income: {_fmt(net_income)}",
            columns=cols,
            rows=exp_rows,
            totals_row=tot_e,
            lang=lang,
        )

    return {
        "tenant_slug": tenant["slug"],
        "base_currency_code": base_curr,
        "period_start": ps.isoformat(),
        "period_end": pe.isoformat(),
        "compare_start": cs.isoformat() if cs else None,
        "compare_end": ce.isoformat() if ce else None,
        "revenue_lines": rev_lines,
        "sales_returns_lines": sales_returns_lines,
        "cogs_lines": cogs_lines,
        "operating_expense_lines": opex_lines,
        "other_and_fx_lines": other_fx_lines,
        "gross_revenue": _fmt(gross_rev),
        "sales_returns": _fmt(sales_returns),
        "net_revenue": _fmt(net_rev),
        "total_cogs": _fmt(tot_cogs),
        "gross_profit": _fmt(gross_profit),
        "total_operating_expenses": _fmt(tot_opex),
        "operating_income": _fmt(operating_income),
        "net_other_fx": _fmt(net_other_fx),
        "net_income": _fmt(net_income),
        "prior_net_revenue": _fmt(prior_net_rev) if ce else None,
        "prior_gross_profit": _fmt(prior_gross_profit) if ce else None,
        "prior_net_income": _fmt(prior_net_income) if ce else None,
        "net_income_variance": _fmt(net_income - prior_net_income) if ce else None,
    }


def _bs_snapshot(
    accounts_meta: dict[str, Mapping[str, object]],
    lines: Sequence[Mapping[str, object]],
    cutoff: date,
    post_close: bool,
) -> tuple[dict[str, Decimal], Decimal]:
    bal: dict[str, Decimal] = {}
    unclosed_net = Decimal("0.00")
    for ln in lines:
        ed: date = ln["entry_date"]
        if ed > cutoff:
            continue
        if not post_close and str(ln["source_type"]) == "year_end_close" and ed == cutoff:
            continue
        code = str(ln["account_code"])
        meta = accounts_meta.get(code)
        if not meta:
            continue
        cat = str(meta["category"])
        dr = _q(ln["base_debit"])
        cr = _q(ln["base_credit"])
        if cat == "asset":
            bal[code] = (bal.get(code, Decimal("0.00")) + (dr - cr)).quantize(POSTED_QUANT)
        elif cat in {"liability", "equity"}:
            bal[code] = (bal.get(code, Decimal("0.00")) + (cr - dr)).quantize(POSTED_QUANT)
        else:
            unclosed_net += cr - dr
    return bal, unclosed_net.quantize(POSTED_QUANT)


@router.get("/statements/balance-sheet", response_model=None)
async def statement_balance_sheet(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    as_of: date | None = None,
    compare_as_of: date | None = None,
    post_close: bool = True,
    format: Literal["json", "csv", "xlsx", "pdf"] = Query(default="json"),
    lang: Literal["en", "ar"] = Query(default="en"),
) -> Response | dict[str, object]:
    """IAS 1 Balance Sheet (Statement of Financial Position) with Current / Non-Current split & Assets = L + E check."""
    tenant = await _tenant_info(db, tenant_slug)
    cutoff = as_of or date.today()
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    max_date = max(cutoff, compare_as_of) if compare_as_of else cutoff
    accounts, lines = await _posted_accounts_and_lines(db, tenant_id=tenant["id"], end_date=max_date)
    meta_by_code = {str(a["code"]): a for a in accounts if a["is_postable"]}

    curr_bal, curr_unclosed = _bs_snapshot(meta_by_code, lines, cutoff, post_close)
    prior_bal, prior_unclosed = (
        _bs_snapshot(meta_by_code, lines, compare_as_of, post_close) if compare_as_of else ({}, Decimal("0.00"))
    )
    all_codes = sorted(set(curr_bal.keys()) | set(prior_bal.keys()))

    def _collect(predicate) -> tuple[list[dict[str, object]], Decimal, Decimal]:
        items: list[dict[str, object]] = []
        tot_c = Decimal("0.00")
        tot_p = Decimal("0.00")
        for code in all_codes:
            meta = meta_by_code[code]
            if not predicate(code, str(meta["category"])):
                continue
            c_amt = curr_bal.get(code, Decimal("0.00"))
            p_amt = prior_bal.get(code, Decimal("0.00"))
            if c_amt == 0 and p_amt == 0:
                continue
            tot_c += c_amt
            tot_p += p_amt
            row: dict[str, object] = {
                "account_code": code,
                "name_en": meta["name_en"],
                "name_ar": meta["name_ar"],
                "amount": _fmt(c_amt),
            }
            if compare_as_of:
                row["prior_amount"] = _fmt(p_amt)
                row["variance"] = _fmt(c_amt - p_amt)
            items.append(row)
        return items, tot_c.quantize(POSTED_QUANT), tot_p.quantize(POSTED_QUANT)

    cur_assets, tot_cur_assets, p_cur_assets = _collect(lambda c, cat: cat == "asset" and c < "120000")
    non_cur_assets, tot_non_cur_assets, p_non_cur_assets = _collect(lambda c, cat: cat == "asset" and c >= "120000")
    tot_assets = (tot_cur_assets + tot_non_cur_assets).quantize(POSTED_QUANT)
    p_tot_assets = (p_cur_assets + p_non_cur_assets).quantize(POSTED_QUANT)

    cur_liab, tot_cur_liab, p_cur_liab = _collect(lambda c, cat: cat == "liability" and c < "220000")
    non_cur_liab, tot_non_cur_liab, p_non_cur_liab = _collect(lambda c, cat: cat == "liability" and c >= "220000")
    tot_liab = (tot_cur_liab + tot_non_cur_liab).quantize(POSTED_QUANT)
    p_tot_liab = (p_cur_liab + p_non_cur_liab).quantize(POSTED_QUANT)

    equity_lines, tot_posted_eq, p_tot_posted_eq = _collect(lambda _c, cat: cat == "equity")
    tot_equity = (tot_posted_eq + curr_unclosed).quantize(POSTED_QUANT)
    p_tot_equity = (p_tot_posted_eq + prior_unclosed).quantize(POSTED_QUANT)
    tot_l_and_e = (tot_liab + tot_equity).quantize(POSTED_QUANT)
    eq_diff = (tot_assets - tot_l_and_e).quantize(POSTED_QUANT)
    is_balanced = eq_diff == Decimal("0.00")

    await db.commit()
    if format != "json":
        exp_rows: list[dict[str, object]] = []
        def _add_group(grp_en: str, grp_ar: str, items: Sequence[dict[str, object]]) -> None:
            for it in items:
                r: dict[str, object] = {
                    "group": grp_ar if lang == "ar" else grp_en,
                    "account_code": it["account_code"],
                    "name": it["name_ar"] if lang == "ar" else it["name_en"],
                    "amount": it["amount"],
                }
                if compare_as_of:
                    r["prior_amount"] = it["prior_amount"]
                    r["variance"] = it["variance"]
                exp_rows.append(r)

        _add_group("Current Assets", "الأصول المتداولة", cur_assets)
        _add_group("Non-Current Assets", "الأصول غير المتداولة", non_cur_assets)
        _add_group("Current Liabilities", "الالتزامات المتداولة", cur_liab)
        _add_group("Non-Current Liabilities", "الالتزامات غير المتداولة", non_cur_liab)
        _add_group("Equity", "حقوق الملكية", equity_lines)
        if curr_unclosed != 0 or (compare_as_of and prior_unclosed != 0):
            r_unclosed: dict[str, object] = {
                "group": "حقوق الملكية" if lang == "ar" else "Equity",
                "account_code": "NET-INC",
                "name": "أرباح / خسائر غير مقفلة" if lang == "ar" else "Unclosed Net Profit / (Loss)",
                "amount": _fmt(curr_unclosed),
            }
            if compare_as_of:
                r_unclosed["prior_amount"] = _fmt(prior_unclosed)
                r_unclosed["variance"] = _fmt(curr_unclosed - prior_unclosed)
            exp_rows.append(r_unclosed)

        tot_row: dict[str, object] = {
            "group": "CHECK",
            "account_code": "A = L+E",
            "name": "إجمالي الأصول مقابل الخصوم وحقوق الملكية" if lang == "ar" else "Assets vs Liabilities + Equity",
            "amount": _fmt(tot_assets),
        }
        if compare_as_of:
            tot_row["prior_amount"] = _fmt(p_tot_assets)
            tot_row["variance"] = _fmt(tot_assets - p_tot_assets)

        cols = [
            ExportColumn("group", "Section", "التصنيف"),
            ExportColumn("account_code", "GL Code", "كود الحساب"),
            ExportColumn("name", "Account", "الحساب"),
            ExportColumn("amount", f"As Of {cutoff}", f"كما في {cutoff}", True, False),
        ]
        if compare_as_of:
            cols.append(ExportColumn("prior_amount", f"As Of {compare_as_of}", f"مقارن {compare_as_of}", True, False))
            cols.append(ExportColumn("variance", "Variance", "الفرق", True, False))

        return export_statement_response(
            fmt=format,
            filename_base=f"balance-sheet-{tenant['slug']}-{cutoff}",
            sheet_name="Balance_Sheet",
            title_en="IAS 1 Balance Sheet (Financial Position)",
            title_ar="قائمة المركز المالي (الميزانية العمومية)",
            entity_name_en=str(tenant["brand_name_en"]),
            entity_name_ar=str(tenant["brand_name_ar"]),
            tenant_slug=str(tenant["slug"]),
            tax_or_cr=str(tenant["tax_or_cr_number"]) if tenant.get("tax_or_cr_number") else None,
            period_label=f"As of {cutoff}" + (f" vs {compare_as_of}" if compare_as_of else ""),
            base_currency=base_curr,
            equilibrium_label=f"{'BALANCED' if is_balanced else 'VARIANCE'} (Assets {_fmt(tot_assets)} = L+E {_fmt(tot_l_and_e)})",
            columns=cols,
            rows=exp_rows,
            totals_row=tot_row,
            lang=lang,
        )

    return {
        "tenant_slug": tenant["slug"],
        "base_currency_code": base_curr,
        "as_of": cutoff.isoformat(),
        "compare_as_of": compare_as_of.isoformat() if compare_as_of else None,
        "post_close": post_close,
        "current_assets": cur_assets,
        "non_current_assets": non_cur_assets,
        "current_liabilities": cur_liab,
        "non_current_liabilities": non_cur_liab,
        "equity_lines": equity_lines,
        "unclosed_net_income": _fmt(curr_unclosed),
        "total_current_assets": _fmt(tot_cur_assets),
        "total_non_current_assets": _fmt(tot_non_cur_assets),
        "total_assets": _fmt(tot_assets),
        "total_current_liabilities": _fmt(tot_cur_liab),
        "total_non_current_liabilities": _fmt(tot_non_cur_liab),
        "total_liabilities": _fmt(tot_liab),
        "total_equity": _fmt(tot_equity),
        "total_liabilities_and_equity": _fmt(tot_l_and_e),
        "equilibrium_difference": _fmt(eq_diff),
        "is_balanced": is_balanced,
        "prior_total_assets": _fmt(p_tot_assets) if compare_as_of else None,
        "prior_total_liabilities": _fmt(p_tot_liab) if compare_as_of else None,
        "prior_total_equity": _fmt(p_tot_equity) if compare_as_of else None,
    }


@router.get("/statements/cash-flow", response_model=None)
async def statement_cash_flow(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period_start: date | None = None,
    period_end: date | None = None,
    format: Literal["json", "csv", "xlsx", "pdf"] = Query(default="json"),
    lang: Literal["en", "ar"] = Query(default="en"),
) -> Response | dict[str, object]:
    """IAS 7 Statement of Cash Flows (Operating, Investing, Financing & Wallet Reconciliation)."""
    tenant = await _tenant_info(db, tenant_slug)
    ps, pe, _, _ = _resolve_period_dates(period_start, period_end, None, None, False)
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    accounts, lines = await _posted_accounts_and_lines(db, tenant_id=tenant["id"], end_date=pe)
    cash_set = set(CASH_EQUIV_CODES)
    meta_by_code = {str(a["code"]): a for a in accounts}

    wallet_open: dict[str, Decimal] = {c: Decimal("0.00") for c in CASH_EQUIV_CODES}
    wallet_delta: dict[str, Decimal] = {c: Decimal("0.00") for c in CASH_EQUIV_CODES}
    by_entry: dict[str, list[Mapping[str, object]]] = {}

    for ln in lines:
        ed: date = ln["entry_date"]
        code = str(ln["account_code"])
        dr = _q(ln["base_debit"])
        cr = _q(ln["base_credit"])
        if ed < ps:
            if code in cash_set:
                wallet_open[code] += dr - cr
        elif ps <= ed <= pe:
            if code in cash_set:
                wallet_delta[code] += dr - cr
            by_entry.setdefault(str(ln["entry_id"]), []).append(ln)

    op_buckets: dict[str, Decimal] = {}
    inv_buckets: dict[str, Decimal] = {}
    fin_buckets: dict[str, Decimal] = {}
    fx_effect = Decimal("0.00")

    for eid, entry_lines in by_entry.items():
        cash_delta = sum(
            (_q(l["base_debit"]) - _q(l["base_credit"]) for l in entry_lines if str(l["account_code"]) in cash_set),
            Decimal("0.00"),
        ).quantize(POSTED_QUANT)
        if cash_delta == 0:
            continue
        src_type = str(entry_lines[0]["source_type"])
        if src_type == "fx_revaluation":
            fx_effect += cash_delta
            continue

        non_cash = [l for l in entry_lines if str(l["account_code"]) not in cash_set]
        if not non_cash:
            continue
        for l in non_cash:
            code = str(l["account_code"])
            cat = str(l["category"])
            impact = (_q(l["base_credit"]) - _q(l["base_debit"])).quantize(POSTED_QUANT)
            if impact == 0:
                continue
            if cat == "asset" and code >= "120000":
                inv_buckets[code] = inv_buckets.get(code, Decimal("0.00")) + impact
            elif (cat == "liability" and code >= "220000") or (cat == "equity" and src_type != "year_end_close"):
                fin_buckets[code] = fin_buckets.get(code, Decimal("0.00")) + impact
            else:
                op_buckets[code] = op_buckets.get(code, Decimal("0.00")) + impact

    def _to_lines(bucket: dict[str, Decimal]) -> tuple[list[dict[str, object]], Decimal]:
        rows: list[dict[str, object]] = []
        tot = Decimal("0.00")
        for code in sorted(bucket):
            val = bucket[code].quantize(POSTED_QUANT)
            if val == 0:
                continue
            tot += val
            meta = meta_by_code.get(code, {})
            rows.append(
                {
                    "account_code": code,
                    "name_en": meta.get("name_en", code),
                    "name_ar": meta.get("name_ar", code),
                    "cash_impact_base": _fmt(val),
                }
            )
        return rows, tot.quantize(POSTED_QUANT)

    op_lines, net_op = _to_lines(op_buckets)
    inv_lines, net_inv = _to_lines(inv_buckets)
    fin_lines, net_fin = _to_lines(fin_buckets)
    fx_effect = fx_effect.quantize(POSTED_QUANT)

    opening_cash = sum(wallet_open.values(), Decimal("0.00")).quantize(POSTED_QUANT)
    net_change = (net_op + net_inv + net_fin + fx_effect).quantize(POSTED_QUANT)
    closing_cash_ledger = sum((wallet_open[c] + wallet_delta[c] for c in CASH_EQUIV_CODES), Decimal("0.00")).quantize(POSTED_QUANT)
    computed_closing = (opening_cash + net_change).quantize(POSTED_QUANT)
    recon_diff = (closing_cash_ledger - computed_closing).quantize(POSTED_QUANT)

    # Indirect operating bridge: Net Income -> Net Cash Operating
    pnl_agg = _pnl_aggregate({str(a["code"]): a for a in accounts if a["is_postable"]}, lines, ps, pe)
    period_net_income = sum(
        (
            v if str(meta_by_code[c]["category"]) == "revenue" else -v
            for c, v in pnl_agg.items()
        ),
        Decimal("0.00"),
    ).quantize(POSTED_QUANT)
    non_cash_and_wc_adj = (net_op - period_net_income).quantize(POSTED_QUANT)

    wallet_recon = [
        {
            "account_code": code,
            "name_en": meta_by_code[code]["name_en"] if code in meta_by_code else code,
            "name_ar": meta_by_code[code]["name_ar"] if code in meta_by_code else code,
            "opening_base": _fmt(wallet_open[code]),
            "net_change_base": _fmt(wallet_delta[code]),
            "closing_base": _fmt(wallet_open[code] + wallet_delta[code]),
        }
        for code in CASH_EQUIV_CODES
        if code in meta_by_code and (wallet_open[code] != 0 or wallet_delta[code] != 0)
    ]

    await db.commit()
    if format != "json":
        exp_rows: list[dict[str, object]] = []
        for sec_en, sec_ar, items in (
            ("Operating Activities", "الأنشطة التشغيلية", op_lines),
            ("Investing Activities", "الأنشطة الاستثمارية", inv_lines),
            ("Financing Activities", "الأنشطة التمويلية", fin_lines),
        ):
            for it in items:
                exp_rows.append(
                    {
                        "activity": sec_ar if lang == "ar" else sec_en,
                        "account_code": it["account_code"],
                        "name": it["name_ar"] if lang == "ar" else it["name_en"],
                        "cash_impact_base": it["cash_impact_base"],
                    }
                )
        if fx_effect != 0:
            exp_rows.append(
                {
                    "activity": "فروقات العملة على النقدية" if lang == "ar" else "FX Effect on Cash",
                    "account_code": "FX-CASH",
                    "name": "أثر فروقات العملة على أرصدة النقد" if lang == "ar" else "Exchange Differences on Cash Balances",
                    "cash_impact_base": _fmt(fx_effect),
                }
            )
        tot_r = {
            "activity": "SUMMARY",
            "account_code": "NET-CASH",
            "name": "صافي التغير في النقدية" if lang == "ar" else "Net Increase/(Decrease) in Cash",
            "cash_impact_base": _fmt(net_change),
        }
        return export_statement_response(
            fmt=format,
            filename_base=f"cash-flow-ias7-{tenant['slug']}-{ps}-{pe}",
            sheet_name="Cash_Flow_IAS7",
            title_en="IAS 7 Statement of Cash Flows",
            title_ar="قائمة التدفقات النقدية (IAS 7)",
            entity_name_en=str(tenant["brand_name_en"]),
            entity_name_ar=str(tenant["brand_name_ar"]),
            tenant_slug=str(tenant["slug"]),
            tax_or_cr=str(tenant["tax_or_cr_number"]) if tenant.get("tax_or_cr_number") else None,
            period_label=f"{ps} to {pe}",
            base_currency=base_curr,
            equilibrium_label=f"Open: {_fmt(opening_cash)} + Net: {_fmt(net_change)} = Close: {_fmt(closing_cash_ledger)}",
            columns=[
                ExportColumn("activity", "Activity", "النشاط"),
                ExportColumn("account_code", "GL Code", "كود الحساب"),
                ExportColumn("name", "Counterpart Account", "البند المقابل"),
                ExportColumn("cash_impact_base", "Cash Flow Impact", "التدفق النقدي", True, True),
            ],
            rows=exp_rows,
            totals_row=tot_r,
            lang=lang,
        )

    return {
        "tenant_slug": tenant["slug"],
        "base_currency_code": base_curr,
        "period_start": ps.isoformat(),
        "period_end": pe.isoformat(),
        "operating_lines": op_lines,
        "investing_lines": inv_lines,
        "financing_lines": fin_lines,
        "net_cash_from_operating": _fmt(net_op),
        "net_cash_from_investing": _fmt(net_inv),
        "net_cash_from_financing": _fmt(net_fin),
        "fx_effect_on_cash": _fmt(fx_effect),
        "opening_cash_base": _fmt(opening_cash),
        "net_change_in_cash_base": _fmt(net_change),
        "closing_cash_base": _fmt(closing_cash_ledger),
        "reconciliation_difference_base": _fmt(recon_diff),
        "is_reconciled": recon_diff == Decimal("0.00"),
        "indirect_operating_bridge": {
            "period_net_income_base": _fmt(period_net_income),
            "working_capital_and_non_cash_adjustments_base": _fmt(non_cash_and_wc_adj),
            "net_cash_from_operating_base": _fmt(net_op),
        },
        "wallet_reconciliation": wallet_recon,
    }


@router.get("/statements/changes-in-equity", response_model=None)
async def statement_changes_in_equity(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period_start: date | None = None,
    period_end: date | None = None,
    format: Literal["json", "csv", "xlsx", "pdf"] = Query(default="json"),
    lang: Literal["en", "ar"] = Query(default="en"),
) -> Response | dict[str, object]:
    """IAS 1 Statement of Changes in Equity."""
    tenant = await _tenant_info(db, tenant_slug)
    ps, pe, _, _ = _resolve_period_dates(period_start, period_end, None, None, False)
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    accounts, lines = await _posted_accounts_and_lines(db, tenant_id=tenant["id"], end_date=pe)
    meta_by_code = {str(a["code"]): a for a in accounts if a["is_postable"]}

    prior_cutoff = ps - timedelta(days=1)
    open_bal, open_unclosed = _bs_snapshot(meta_by_code, lines, prior_cutoff, True)
    opening_capital = sum(
        (v for c, v in open_bal.items() if meta_by_code[c]["category"] == "equity" and c.startswith("311") and c != "311112"),
        Decimal("0.00"),
    ).quantize(POSTED_QUANT)
    opening_drawings = open_bal.get("311112", Decimal("0.00"))
    opening_re = (
        sum(
            (v for c, v in open_bal.items() if meta_by_code[c]["category"] == "equity" and not c.startswith("311")),
            Decimal("0.00"),
        )
        + open_unclosed
    ).quantize(POSTED_QUANT)
    opening_total = (opening_capital + opening_drawings + opening_re).quantize(POSTED_QUANT)

    cap_inj = Decimal("0.00")
    drawings_mov = Decimal("0.00")
    other_re_mov = Decimal("0.00")
    period_net_income = Decimal("0.00")

    for ln in lines:
        ed: date = ln["entry_date"]
        if not (ps <= ed <= pe):
            continue
        code = str(ln["account_code"])
        meta = meta_by_code.get(code)
        if not meta:
            continue
        cat = str(meta["category"])
        dr = _q(ln["base_debit"])
        cr = _q(ln["base_credit"])
        is_close = str(ln["source_type"]) == "year_end_close"
        if cat == "equity":
            if code == "311112":
                drawings_mov += cr - dr
            elif code.startswith("311"):
                cap_inj += cr - dr
            elif not is_close:
                other_re_mov += cr - dr
        elif cat in {"revenue", "cogs", "expense"} and not is_close:
            period_net_income += cr - dr

    cap_inj = cap_inj.quantize(POSTED_QUANT)
    drawings_mov = drawings_mov.quantize(POSTED_QUANT)
    other_re_mov = other_re_mov.quantize(POSTED_QUANT)
    period_net_income = period_net_income.quantize(POSTED_QUANT)

    closing_capital = (opening_capital + cap_inj).quantize(POSTED_QUANT)
    closing_drawings = (opening_drawings + drawings_mov).quantize(POSTED_QUANT)
    closing_re = (opening_re + other_re_mov + period_net_income).quantize(POSTED_QUANT)
    closing_total = (closing_capital + closing_drawings + closing_re).quantize(POSTED_QUANT)

    # Cross-check against Balance Sheet Total Equity as of period_end
    bs_end_bal, bs_end_unclosed = _bs_snapshot(meta_by_code, lines, pe, True)
    bs_total_eq = (
        sum((v for c, v in bs_end_bal.items() if meta_by_code[c]["category"] == "equity"), Decimal("0.00"))
        + bs_end_unclosed
    ).quantize(POSTED_QUANT)
    is_reconciled = closing_total == bs_total_eq

    schedule_rows = [
        {
            "component": "Opening Balance" if lang == "en" else "الرصيد الافتتاحي",
            "paid_in_capital": _fmt(opening_capital),
            "owner_drawings": _fmt(opening_drawings),
            "retained_earnings": _fmt(opening_re),
            "total_equity": _fmt(opening_total),
        },
        {
            "component": "Capital Injections / Adjustments" if lang == "en" else "إضافات رأس المال",
            "paid_in_capital": _fmt(cap_inj),
            "owner_drawings": "0.00",
            "retained_earnings": _fmt(other_re_mov),
            "total_equity": _fmt(cap_inj + other_re_mov),
        },
        {
            "component": "Owner Drawings & Distributions" if lang == "en" else "مسحوبات وتوزيعات المالك",
            "paid_in_capital": "0.00",
            "owner_drawings": _fmt(drawings_mov),
            "retained_earnings": "0.00",
            "total_equity": _fmt(drawings_mov),
        },
        {
            "component": "Net Profit / (Loss) for Period" if lang == "en" else "صافي ربح / خسارة الفترة",
            "paid_in_capital": "0.00",
            "owner_drawings": "0.00",
            "retained_earnings": _fmt(period_net_income),
            "total_equity": _fmt(period_net_income),
        },
    ]
    closing_row = {
        "component": "Closing Equity" if lang == "en" else "حقوق الملكية الختامية",
        "paid_in_capital": _fmt(closing_capital),
        "owner_drawings": _fmt(closing_drawings),
        "retained_earnings": _fmt(closing_re),
        "total_equity": _fmt(closing_total),
    }

    await db.commit()
    if format != "json":
        return export_statement_response(
            fmt=format,
            filename_base=f"changes-in-equity-{tenant['slug']}-{ps}-{pe}",
            sheet_name="Changes_In_Equity",
            title_en="Statement of Changes in Equity",
            title_ar="قائمة التغيرات في حقوق الملكية",
            entity_name_en=str(tenant["brand_name_en"]),
            entity_name_ar=str(tenant["brand_name_ar"]),
            tenant_slug=str(tenant["slug"]),
            tax_or_cr=str(tenant["tax_or_cr_number"]) if tenant.get("tax_or_cr_number") else None,
            period_label=f"{ps} to {pe}",
            base_currency=base_curr,
            equilibrium_label="RECONCILED TO BALANCE SHEET EQUITY" if is_reconciled else "VARIANCE",
            columns=[
                ExportColumn("component", "Equity Component", "بيان الحركة"),
                ExportColumn("paid_in_capital", "Paid-In Capital", "رأس المال", True, True),
                ExportColumn("owner_drawings", "Owner Drawings", "المسحوبات", True, True),
                ExportColumn("retained_earnings", "Retained Earnings", "الأرباح المبقاة", True, True),
                ExportColumn("total_equity", "Total Equity", "إجمالي حقوق الملكية", True, True),
            ],
            rows=schedule_rows,
            totals_row=closing_row,
            lang=lang,
        )

    return {
        "tenant_slug": tenant["slug"],
        "base_currency_code": base_curr,
        "period_start": ps.isoformat(),
        "period_end": pe.isoformat(),
        "opening_equity_base": _fmt(opening_total),
        "capital_injections_base": _fmt(cap_inj),
        "owner_drawings_base": _fmt(-drawings_mov),
        "other_equity_movements_base": _fmt(other_re_mov),
        "net_income_base": _fmt(period_net_income),
        "closing_equity_base": _fmt(closing_total),
        "balance_sheet_equity_base": _fmt(bs_total_eq),
        "is_reconciled": is_reconciled,
        "rows": [*schedule_rows, closing_row],
    }


@router.get("/statements/aging", response_model=None)
async def statement_ar_ap_aging(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    scope: Literal["ar", "ap"] = Query(default="ar"),
    as_of: date | None = None,
    format: Literal["json", "csv", "xlsx", "pdf"] = Query(default="json"),
    lang: Literal["en", "ar"] = Query(default="en"),
) -> Response | dict[str, object]:
    """AR & AP Aging Schedule (0-30, 31-60, 61-90, 90+ days) reconciled directly to GL controls (1121% / 2111%)."""
    tenant = await _tenant_info(db, tenant_slug)
    cutoff = as_of or date.today()
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    prefix = "1121%" if scope == "ar" else "2111%"
    control_code = "112100" if scope == "ar" else "211100"

    lines = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.code AS account_code, a.name_en, a.name_ar, a.partner_ref,
                           e.id::text AS entry_id, e.entry_number, e.entry_date,
                           COALESCE(e.source_type, '') AS source_type, e.source_id,
                           e.counterparty_type, e.counterparty_ref,
                           COALESCE(l.base_debit, l.debit, 0)::numeric(14,2) AS base_debit,
                           COALESCE(l.base_credit, l.credit, 0)::numeric(14,2) AS base_credit
                    FROM accounting_journal_lines l
                    JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                    JOIN accounting_accounts a
                      ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE l.tenant_id = :tid
                      AND e.status = 'posted'
                      AND e.entry_date <= :cutoff
                      AND a.code LIKE :prefix
                    ORDER BY e.entry_date ASC, e.posted_at ASC, e.entry_number ASC, l.id ASC
                    """
                ),
                {"tid": tenant["id"], "cutoff": cutoff, "prefix": prefix},
            )
        )
        .mappings()
        .all()
    )

    partner_names: dict[str, tuple[str, str]] = {}
    if scope == "ar":
        cli_rows = (
            (
                await db.execute(
                    text(
                        """
                        SELECT client_code, workshop_name, coa_account_code
                        FROM portal_clients WHERE store_slug = :slug
                        """
                    ),
                    {"slug": tenant["slug"]},
                )
            )
            .mappings()
            .all()
        )
        for c in cli_rows:
            if c["coa_account_code"]:
                partner_names[str(c["coa_account_code"])] = (str(c["client_code"]), str(c["workshop_name"]))
            partner_names[str(c["client_code"])] = (str(c["client_code"]), str(c["workshop_name"]))
    else:
        vnd_rows = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id::text AS id, code, name_en, name_ar, coa_account_code
                        FROM vendors WHERE tenant_id = :tid
                        """
                    ),
                    {"tid": tenant["id"]},
                )
            )
            .mappings()
            .all()
        )
        for v in vnd_rows:
            label = f"{v['name_en']} / {v['name_ar']}" if v["name_ar"] != v["name_en"] else str(v["name_en"])
            if v["coa_account_code"]:
                partner_names[str(v["coa_account_code"])] = (str(v["code"]), label)
            partner_names[str(v["code"])] = (str(v["code"]), label)
            partner_names[str(v["id"])] = (str(v["code"]), label)

    groups: dict[str, dict[str, object]] = {}
    gl_control_total = Decimal("0.00")

    for ln in lines:
        code = str(ln["account_code"])
        dr = _q(ln["base_debit"])
        cr = _q(ln["base_credit"])
        signed = (dr - cr if scope == "ar" else cr - dr).quantize(POSTED_QUANT)
        gl_control_total += signed

        cref = str(ln["counterparty_ref"] or ln["partner_ref"] or "").strip()
        key = code if code != control_code else f"{control_code}:{cref or 'UNASSIGNED'}"
        if key not in groups:
            ref_lookup = partner_names.get(code) or partner_names.get(cref)
            display_ref = ref_lookup[0] if ref_lookup else (cref or code)
            display_name = ref_lookup[1] if ref_lookup else str(ln["name_en"])
            groups[key] = {
                "account_code": code,
                "partner_ref": display_ref,
                "partner_name": display_name,
                "slices": [],
                "unapplied_credit": Decimal("0.00"),
            }
        grp = groups[key]
        slices: list[dict[str, object]] = grp["slices"]  # type: ignore[assignment]
        src_id = str(ln["source_id"] or "")
        if signed > 0:
            rem_charge = signed
            prior_unapp = Decimal(str(grp["unapplied_credit"]))
            if prior_unapp > 0:
                absorb = min(rem_charge, prior_unapp)
                rem_charge -= absorb
                grp["unapplied_credit"] = prior_unapp - absorb
            if rem_charge > 0:
                slices.append({"date": ln["entry_date"], "remaining": rem_charge, "source_id": src_id})
        elif signed < 0:
            rem_pay = -signed
            # Apply first to matching source_id (bill payment, deposit clear), then FIFO
            if src_id:
                for sl in slices:
                    if rem_pay <= 0:
                        break
                    if sl["source_id"] == src_id and Decimal(str(sl["remaining"])) > 0:
                        take = min(rem_pay, Decimal(str(sl["remaining"])))
                        sl["remaining"] = Decimal(str(sl["remaining"])) - take
                        rem_pay -= take
            for sl in slices:
                if rem_pay <= 0:
                    break
                cur_r = Decimal(str(sl["remaining"]))
                if cur_r > 0:
                    take = min(rem_pay, cur_r)
                    sl["remaining"] = cur_r - take
                    rem_pay -= take
            if rem_pay > 0:
                grp["unapplied_credit"] = Decimal(str(grp["unapplied_credit"])) + rem_pay

    partner_rows: list[dict[str, object]] = []
    tot_b0_30 = Decimal("0.00")
    tot_b31_60 = Decimal("0.00")
    tot_b61_90 = Decimal("0.00")
    tot_b90p = Decimal("0.00")
    tot_unapplied = Decimal("0.00")
    tot_net = Decimal("0.00")

    for key in sorted(groups):
        grp = groups[key]
        b0 = Decimal("0.00")
        b31 = Decimal("0.00")
        b61 = Decimal("0.00")
        b90 = Decimal("0.00")
        for sl in grp["slices"]:  # type: ignore[attr-defined]
            rem = Decimal(str(sl["remaining"])).quantize(POSTED_QUANT)
            if rem <= 0:
                continue
            days = max(0, (cutoff - sl["date"]).days)  # type: ignore[operator]
            if days <= 30:
                b0 += rem
            elif days <= 60:
                b31 += rem
            elif days <= 90:
                b61 += rem
            else:
                b90 += rem
        unapp = Decimal(str(grp["unapplied_credit"])).quantize(POSTED_QUANT)
        net_bal = (b0 + b31 + b61 + b90 - unapp).quantize(POSTED_QUANT)
        if b0 == 0 and b31 == 0 and b61 == 0 and b90 == 0 and unapp == 0:
            continue
        tot_b0_30 += b0
        tot_b31_60 += b31
        tot_b61_90 += b61
        tot_b90p += b90
        tot_unapplied += unapp
        tot_net += net_bal
        partner_rows.append(
            {
                "account_code": grp["account_code"],
                "partner_ref": grp["partner_ref"],
                "partner_name": grp["partner_name"],
                "bucket_0_30": _fmt(b0),
                "bucket_31_60": _fmt(b31),
                "bucket_61_90": _fmt(b61),
                "bucket_90_plus": _fmt(b90),
                "unapplied_credit": _fmt(unapp),
                "net_balance": _fmt(net_bal),
            }
        )

    gl_control_total = gl_control_total.quantize(POSTED_QUANT)
    tot_net = tot_net.quantize(POSTED_QUANT)
    variance = (tot_net - gl_control_total).quantize(POSTED_QUANT)
    is_reconciled = variance == Decimal("0.00")

    tot_row = {
        "account_code": control_code,
        "partner_ref": "TOTAL",
        "partner_name": "إجمالي الأعمار" if lang == "ar" else "Total Aging Schedule",
        "bucket_0_30": _fmt(tot_b0_30),
        "bucket_31_60": _fmt(tot_b31_60),
        "bucket_61_90": _fmt(tot_b61_90),
        "bucket_90_plus": _fmt(tot_b90p),
        "unapplied_credit": _fmt(tot_unapplied),
        "net_balance": _fmt(tot_net),
    }

    await db.commit()
    if format != "json":
        title_en = "Accounts Receivable (AR) Aging Schedule" if scope == "ar" else "Accounts Payable (AP) Aging Schedule"
        title_ar = "تقرير أعمار ذمم العملاء (AR)" if scope == "ar" else "تقرير أعمار ذمم الموردين (AP)"
        return export_statement_response(
            fmt=format,
            filename_base=f"{scope}-aging-{tenant['slug']}-{cutoff}",
            sheet_name=f"{scope.upper()}_Aging",
            title_en=title_en,
            title_ar=title_ar,
            entity_name_en=str(tenant["brand_name_en"]),
            entity_name_ar=str(tenant["brand_name_ar"]),
            tenant_slug=str(tenant["slug"]),
            tax_or_cr=str(tenant["tax_or_cr_number"]) if tenant.get("tax_or_cr_number") else None,
            period_label=f"As of {cutoff}",
            base_currency=base_curr,
            equilibrium_label=f"Aging Total: {_fmt(tot_net)} | GL Control ({control_code}*): {_fmt(gl_control_total)}",
            columns=[
                ExportColumn("account_code", "GL Code", "كود الحساب"),
                ExportColumn("partner_ref", "Ref", "الرمز"),
                ExportColumn("partner_name", "Partner", "العميل / المورد"),
                ExportColumn("bucket_0_30", "0-30 Days", "0-30 يوم", True, True),
                ExportColumn("bucket_31_60", "31-60 Days", "31-60 يوم", True, True),
                ExportColumn("bucket_61_90", "61-90 Days", "61-90 يوم", True, True),
                ExportColumn("bucket_90_plus", "90+ Days", "أكثر من 90", True, True),
                ExportColumn("unapplied_credit", "Unapplied", "دفعات غير موزعة", True, True),
                ExportColumn("net_balance", "Net Balance", "الصافي", True, True),
            ],
            rows=partner_rows,
            totals_row=tot_row,
            lang=lang,
        )

    return {
        "tenant_slug": tenant["slug"],
        "scope": scope,
        "control_account_code": control_code,
        "base_currency_code": base_curr,
        "as_of": cutoff.isoformat(),
        "gl_control_total_base": _fmt(gl_control_total),
        "aging_total_base": _fmt(tot_net),
        "variance_to_gl_base": _fmt(variance),
        "is_reconciled_to_gl": is_reconciled,
        "totals": tot_row,
        "rows": partner_rows,
    }


@router.get("/ledger/{account_code}", response_model=None)
async def get_account_ledger_drilldown(
    account_code: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period_start: date | None = None,
    period_end: date | None = None,
    include_descendants: bool = True,
    post_close: bool = True,
    format: Literal["json", "csv", "xlsx", "pdf"] = Query(default="json"),
    lang: Literal["en", "ar"] = Query(default="en"),
) -> Response | dict[str, object]:
    """Account General Ledger statement with opening balance, chronological lines & running balance."""
    tenant = await _tenant_info(db, tenant_slug)
    ps, pe, _, _ = _resolve_period_dates(period_start, period_end, None, None, False)
    base_curr = await get_tenant_base_currency(db, tenant["id"])

    all_accts = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, code, parent_code, level, name_en, name_ar, category, normal_balance, is_postable
                    FROM accounting_accounts
                    WHERE tenant_id = :tid AND is_active = TRUE
                    """
                ),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    by_code = {str(a["code"]): a for a in all_accts}
    clean_code = account_code.strip()
    target = by_code.get(clean_code)
    if not target:
        raise HTTPException(status_code=404, detail=f"Account {clean_code} not found")

    target_codes = [clean_code]
    if include_descendants:
        children_map: dict[str, list[str]] = {}
        for a in all_accts:
            if a["parent_code"]:
                children_map.setdefault(str(a["parent_code"]), []).append(str(a["code"]))
        queue = [clean_code]
        seen = {clean_code}
        while queue:
            cur = queue.pop(0)
            for ch in children_map.get(cur, []):
                if ch not in seen:
                    seen.add(ch)
                    target_codes.append(ch)
                    queue.append(ch)

    is_debit_normal = str(target["normal_balance"]).lower() == "debit"
    open_row = (
        (
            await db.execute(
                text(
                    """
                    SELECT COALESCE(SUM(COALESCE(l.base_debit, l.debit, 0)), 0)::numeric(14,2) AS dr,
                           COALESCE(SUM(COALESCE(l.base_credit, l.credit, 0)), 0)::numeric(14,2) AS cr
                    FROM accounting_journal_lines l
                    JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                    JOIN accounting_accounts a
                      ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE l.tenant_id = :tid AND a.code = ANY(:codes)
                      AND e.status = 'posted' AND e.entry_date < :ps
                    """
                ),
                {"tid": tenant["id"], "codes": target_codes, "ps": ps},
            )
        )
        .mappings()
        .one()
    )
    opening_bal = (
        (_q(open_row["dr"]) - _q(open_row["cr"])) if is_debit_normal else (_q(open_row["cr"]) - _q(open_row["dr"]))
    ).quantize(POSTED_QUANT)

    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT e.id::text AS journal_entry_id, e.entry_number, e.entry_date::text AS entry_date,
                           e.currency, e.base_currency_code, e.fx_rate_to_base::text AS fx_rate_to_base,
                           e.description, e.source_type, e.source_id,
                           e.counterparty_type, e.counterparty_ref,
                           a.code AS account_code, l.description AS line_description,
                           l.debit::text AS debit, l.credit::text AS credit,
                           COALESCE(l.base_debit, l.debit, 0)::numeric(14,2) AS base_debit,
                           COALESCE(l.base_credit, l.credit, 0)::numeric(14,2) AS base_credit
                    FROM accounting_journal_lines l
                    JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                    JOIN accounting_accounts a
                      ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE l.tenant_id = :tid AND a.code = ANY(:codes)
                      AND e.status = 'posted'
                      AND e.entry_date BETWEEN :ps AND :pe
                      AND (:post_close = TRUE OR COALESCE(e.source_type, '') <> 'year_end_close')
                    ORDER BY e.entry_date ASC, e.posted_at ASC, e.entry_number ASC, l.id ASC
                    """
                ),
                {"tid": tenant["id"], "codes": target_codes, "ps": ps, "pe": pe, "post_close": post_close},
            )
        )
        .mappings()
        .all()
    )

    running = opening_bal
    tot_dr = Decimal("0.00")
    tot_cr = Decimal("0.00")
    ledger_lines: list[dict[str, object]] = []
    for r in rows:
        bdr = _q(r["base_debit"])
        bcr = _q(r["base_credit"])
        tot_dr += bdr
        tot_cr += bcr
        delta = (bdr - bcr) if is_debit_normal else (bcr - bdr)
        running = (running + delta).quantize(POSTED_QUANT)
        ledger_lines.append(
            {
                "journal_entry_id": r["journal_entry_id"],
                "entry_number": r["entry_number"],
                "entry_date": r["entry_date"],
                "account_code": r["account_code"],
                "description": r["line_description"] or r["description"],
                "source_type": r["source_type"],
                "source_id": r["source_id"],
                "counterparty_type": r["counterparty_type"],
                "counterparty_ref": r["counterparty_ref"],
                "currency": r["currency"],
                "fx_rate_to_base": r["fx_rate_to_base"],
                "debit": r["debit"],
                "credit": r["credit"],
                "base_debit": _fmt(bdr),
                "base_credit": _fmt(bcr),
                "running_balance_base": _fmt(running),
                "has_source_document": bool(r["source_type"] and r["source_id"]),
            }
        )

    await db.commit()
    if format != "json":
        tot_row = {
            "entry_date": str(pe),
            "entry_number": "CLOSING",
            "account_code": clean_code,
            "description": "الرصيد الختامي" if lang == "ar" else "Closing Account Balance",
            "source_type": "",
            "base_debit": _fmt(tot_dr),
            "base_credit": _fmt(tot_cr),
            "running_balance_base": _fmt(running),
        }
        return export_statement_response(
            fmt=format,
            filename_base=f"ledger-{clean_code}-{tenant['slug']}-{ps}-{pe}",
            sheet_name=f"Ledger_{clean_code}",
            title_en=f"Account Ledger — {clean_code} {target['name_en']}",
            title_ar=f"كشف حساب الأستاذ — {clean_code} {target['name_ar']}",
            entity_name_en=str(tenant["brand_name_en"]),
            entity_name_ar=str(tenant["brand_name_ar"]),
            tenant_slug=str(tenant["slug"]),
            tax_or_cr=str(tenant["tax_or_cr_number"]) if tenant.get("tax_or_cr_number") else None,
            period_label=f"{ps} to {pe}",
            base_currency=base_curr,
            equilibrium_label=f"Open: {_fmt(opening_bal)} | Close: {_fmt(running)}",
            columns=[
                ExportColumn("entry_date", "Date", "التاريخ"),
                ExportColumn("entry_number", "Journal #", "رقم القيد"),
                ExportColumn("account_code", "GL Code", "الحساب"),
                ExportColumn("description", "Description", "البيان"),
                ExportColumn("source_type", "Source", "المصدر"),
                ExportColumn("base_debit", "Base Debit", "مدين", True, True),
                ExportColumn("base_credit", "Base Credit", "دائن", True, True),
                ExportColumn("running_balance_base", "Running Balance", "الرصيد التراكمي", True, False),
            ],
            rows=ledger_lines,
            totals_row=tot_row,
            lang=lang,
        )

    return {
        "tenant_slug": tenant["slug"],
        "account_code": clean_code,
        "name_en": target["name_en"],
        "name_ar": target["name_ar"],
        "category": target["category"],
        "normal_balance": target["normal_balance"],
        "included_account_codes": target_codes,
        "base_currency_code": base_curr,
        "period_start": ps.isoformat(),
        "period_end": pe.isoformat(),
        "opening_balance_base": _fmt(opening_bal),
        "total_debit_base": _fmt(tot_dr),
        "total_credit_base": _fmt(tot_cr),
        "closing_balance_base": _fmt(running),
        "entries": ledger_lines,
    }


def _safe_uuid(raw: str | None) -> uuid.UUID | None:
    if not raw:
        return None
    head = str(raw).split(":", 1)[0].strip()
    try:
        return uuid.UUID(head)
    except ValueError:
        return None


@router.get("/drilldown/journals/{entry_id}")
async def drilldown_journal_and_source(
    entry_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    """Full journal breakdown + live PostgreSQL source-document drill-down."""
    tenant = await _tenant_info(db, tenant_slug)
    try:
        eid = uuid.UUID(entry_id.strip())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid journal entry_id") from exc

    entry = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, entry_number, entry_date::text AS entry_date, period_code,
                           currency, base_currency_code, fx_rate_to_base::text AS fx_rate_to_base,
                           description, source_type, source_id, counterparty_type, counterparty_ref,
                           status, posted_by,
                           to_char(posted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS posted_at,
                           submitted_by, approved_by, reverses_entry_id::text AS reverses_entry_id
                    FROM accounting_journal_entries
                    WHERE tenant_id = :tid AND id = :eid
                    """
                ),
                {"tid": tenant["id"], "eid": eid},
            )
        )
        .mappings()
        .first()
    )
    if not entry:
        raise HTTPException(status_code=404, detail="Journal entry not found for tenant")

    j_lines = (
        (
            await db.execute(
                text(
                    """
                    SELECT l.id::text AS id, a.code AS account_code, a.name_en, a.name_ar,
                           l.description, l.debit::text AS debit, l.credit::text AS credit,
                           l.base_debit::text AS base_debit, l.base_credit::text AS base_credit
                    FROM accounting_journal_lines l
                    JOIN accounting_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE l.tenant_id = :tid AND l.journal_entry_id = :eid
                    ORDER BY l.id
                    """
                ),
                {"tid": tenant["id"], "eid": eid},
            )
        )
        .mappings()
        .all()
    )

    src_type = str(entry["source_type"] or "").strip()
    src_raw = str(entry["source_id"] or "").strip()
    src_uuid = _safe_uuid(src_raw)
    source_doc: dict[str, object] | None = None

    if src_type in {
        "sales_invoice",
        "order_fulfill_cogs",
        "order_deposit_clear",
        "order_deposit_clear_fx",
        "pod_partial_return",
        "pod_return_cogs",
        "order_credit_memo",
        "stock_dispatch",
    } and src_uuid:
        ord_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id::text AS id, order_number, status::text AS status, currency,
                               base_currency_code, fx_rate_to_base::text AS fx_rate_to_base,
                               subtotal_amount::text AS subtotal_amount, tax_amount::text AS tax_amount,
                               total_amount::text AS total_amount, base_total_amount::text AS base_total_amount,
                               core_deposit_total::text AS core_deposit_total, customer_name, customer_phone,
                               pod_status, accounting_date::text AS accounting_date
                        FROM orders WHERE tenant_id = :tid AND id = :oid
                        """
                    ),
                    {"tid": tenant["id"], "oid": src_uuid},
                )
            )
            .mappings()
            .first()
        )
        if ord_row:
            ord_items = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT p.sku, p.name AS part_name, oi.quantity::text AS quantity,
                                   oi.unit_price::text AS unit_price, oi.line_total::text AS line_total,
                                   oi.unit_cost_snapshot::text AS unit_cost_snapshot,
                                   oi.tax_amount::text AS tax_amount
                            FROM order_items oi
                            JOIN spare_parts p ON p.id = oi.part_id
                            WHERE oi.order_id = :oid
                            ORDER BY oi.id
                            """
                        ),
                        {"oid": src_uuid},
                    )
                )
                .mappings()
                .all()
            )
            source_doc = {"document_kind": "order", "header": dict(ord_row), "lines": [dict(i) for i in ord_items]}

    elif src_type in {"payment_settlement", "payment_refund", "payment_settlement_fx"} and src_uuid:
        pay_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id::text AS id, order_id::text AS order_id, kind, payment_method,
                               transaction_ref, amount::text AS amount, currency,
                               base_amount::text AS base_amount, status, accounting_date::text AS accounting_date
                        FROM payment_transactions WHERE tenant_id = :tid AND id = :pid
                        """
                    ),
                    {"tid": tenant["id"], "pid": src_uuid},
                )
            )
            .mappings()
            .first()
        )
        if pay_row:
            source_doc = {"document_kind": "payment", "header": dict(pay_row), "lines": []}

    elif src_type in {"grn_receipt", "grn_landed_cost"} and src_uuid:
        grn_id = src_uuid
        if src_type == "grn_landed_cost":
            resolved_grn = await db.scalar(
                text("SELECT grn_id FROM grn_landed_costs WHERE tenant_id = :tid AND id = :lcid"),
                {"tid": tenant["id"], "lcid": src_uuid},
            )
            if resolved_grn:
                grn_id = resolved_grn
        grn_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT g.id::text AS id, g.grn_number, g.receipt_date::text AS receipt_date,
                               g.qc_status, g.currency_code, g.total_goods_amount::text AS total_goods_amount,
                               g.total_landed_cost_base::text AS total_landed_cost_base,
                               v.code AS vendor_code, v.name_en AS vendor_name
                        FROM goods_receipt_notes g
                        JOIN vendors v ON v.id = g.vendor_id
                        WHERE g.tenant_id = :tid AND g.id = :gid
                        """
                    ),
                    {"tid": tenant["id"], "gid": grn_id},
                )
            )
            .mappings()
            .first()
        )
        if grn_row:
            grn_lines = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT p.sku, p.name AS part_name, gl.accepted_qty::text AS accepted_qty,
                                   gl.unit_cost::text AS unit_cost, gl.landed_cost_allocated_base::text AS landed_cost_allocated_base
                            FROM goods_receipt_lines gl
                            JOIN spare_parts p ON p.id = gl.part_id
                            WHERE gl.tenant_id = :tid AND gl.grn_id = :gid
                            """
                        ),
                        {"tid": tenant["id"], "gid": grn_id},
                    )
                )
                .mappings()
                .all()
            )
            source_doc = {"document_kind": "grn", "header": dict(grn_row), "lines": [dict(i) for i in grn_lines]}

    elif src_type in {"vendor_bill", "vendor_bill_tax", "vendor_bill_ppv", "vendor_memo"} and src_uuid:
        bill_id = src_uuid
        if src_type == "vendor_memo":
            resolved_bill = await db.scalar(
                text("SELECT bill_id FROM vendor_memos WHERE tenant_id = :tid AND id = :mid"),
                {"tid": tenant["id"], "mid": src_uuid},
            )
            if resolved_bill:
                bill_id = resolved_bill
        bill_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT b.id::text AS id, b.bill_number, b.supplier_invoice_number,
                               b.bill_date::text AS bill_date, b.due_date::text AS due_date,
                               b.currency_code, b.subtotal_amount::text AS subtotal_amount,
                               b.tax_amount::text AS tax_amount, b.total_amount::text AS total_amount,
                               b.paid_amount::text AS paid_amount, b.status,
                               v.code AS vendor_code, v.name_en AS vendor_name
                        FROM vendor_bills b
                        JOIN vendors v ON v.id = b.vendor_id
                        WHERE b.tenant_id = :tid AND b.id = :bid
                        """
                    ),
                    {"tid": tenant["id"], "bid": bill_id},
                )
            )
            .mappings()
            .first()
        )
        if bill_row:
            bill_lines = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT p.sku, p.name AS part_name, bl.billed_qty::text AS billed_qty,
                                   bl.unit_cost::text AS unit_cost, bl.line_total::text AS line_total,
                                   bl.tax_amount::text AS tax_amount
                            FROM vendor_bill_lines bl
                            JOIN spare_parts p ON p.id = bl.part_id
                            WHERE bl.tenant_id = :tid AND bl.bill_id = :bid
                            """
                        ),
                        {"tid": tenant["id"], "bid": bill_id},
                    )
                )
                .mappings()
                .all()
            )
            source_doc = {"document_kind": "vendor_bill", "header": dict(bill_row), "lines": [dict(i) for i in bill_lines]}

    elif src_type in {"vendor_payment", "realized_fx_ap"} and src_uuid:
        vp_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT vp.id::text AS id, vp.payment_number, vp.payment_date::text AS payment_date,
                               vp.payment_method, vp.reference, vp.currency_code, vp.amount::text AS amount,
                               vp.wht_amount::text AS wht_amount, vp.net_cash_amount::text AS net_cash_amount,
                               vb.bill_number, v.code AS vendor_code, v.name_en AS vendor_name
                        FROM vendor_payments vp
                        JOIN vendor_bills vb ON vb.id = vp.bill_id
                        JOIN vendors v ON v.id = vp.vendor_id
                        WHERE vp.tenant_id = :tid AND vp.id = :vpid
                        """
                    ),
                    {"tid": tenant["id"], "vpid": src_uuid},
                )
            )
            .mappings()
            .first()
        )
        if vp_row:
            source_doc = {"document_kind": "vendor_payment", "header": dict(vp_row), "lines": []}

    elif src_type in {"rma_refund", "rma_cost"} and src_uuid:
        rma_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT r.id::text AS id, r.rma_number, r.disposition, r.reason_code,
                               r.qty_requested::text AS qty_requested, r.qty_accepted::text AS qty_accepted,
                               r.refund_amount::text AS refund_amount, r.status, r.accounting_date::text AS accounting_date,
                               o.order_number, p.sku
                        FROM rma_cases r
                        JOIN orders o ON o.id = r.order_id
                        JOIN spare_parts p ON p.id = r.part_id
                        WHERE r.tenant_id = :tid AND r.id = :rid
                        """
                    ),
                    {"tid": tenant["id"], "rid": src_uuid},
                )
            )
            .mappings()
            .first()
        )
        if rma_row:
            source_doc = {"document_kind": "rma", "header": dict(rma_row), "lines": []}

    elif src_type in {"core_deposit_return", "core_deposit_forfeiture"} and src_uuid:
        core_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT c.id::text AS id, c.customer_ref, c.qty_cores::text AS qty_cores,
                               c.qty_returned::text AS qty_returned, c.qty_forfeited::text AS qty_forfeited,
                               c.total_core_amount::text AS total_core_amount, c.core_status,
                               o.order_number, p.sku
                        FROM core_deposit_records c
                        JOIN orders o ON o.id = c.order_id
                        JOIN spare_parts p ON p.id = c.part_id
                        WHERE c.tenant_id = :tid AND c.id = :cid
                        """
                    ),
                    {"tid": tenant["id"], "cid": src_uuid},
                )
            )
            .mappings()
            .first()
        )
        if core_row:
            source_doc = {"document_kind": "core_deposit", "header": dict(core_row), "lines": []}

    elif src_type == "petty_cash_voucher" and src_uuid:
        pc_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT v.id::text AS id, v.voucher_number, v.voucher_type,
                               v.voucher_date::text AS voucher_date, v.payee_or_source,
                               v.subtotal_amount::text AS subtotal_amount, v.tax_amount::text AS tax_amount,
                               v.total_amount::text AS total_amount, v.description, f.fund_code
                        FROM petty_cash_vouchers v
                        JOIN petty_cash_funds f ON f.id = v.fund_id
                        WHERE v.tenant_id = :tid AND v.id = :vid
                        """
                    ),
                    {"tid": tenant["id"], "vid": src_uuid},
                )
            )
            .mappings()
            .first()
        )
        if pc_row:
            source_doc = {"document_kind": "petty_cash", "header": dict(pc_row), "lines": []}

    elif src_type == "bank_recon_adjustment" and src_uuid:
        br_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT l.id::text AS line_id, l.txn_date::text AS txn_date,
                               l.external_ref, l.description, l.amount::text AS amount,
                               s.id::text AS session_id, s.statement_ref, s.account_code, s.status
                        FROM bank_statement_lines l
                        JOIN bank_reconciliation_sessions s ON s.id = l.session_id
                        WHERE l.tenant_id = :tid AND l.id = :lid
                        """
                    ),
                    {"tid": tenant["id"], "lid": src_uuid},
                )
            )
            .mappings()
            .first()
        )
        if br_row:
            source_doc = {"document_kind": "reconciliation", "header": dict(br_row), "lines": []}

    elif src_type in {"pdc_register", "pdc_clear", "pdc_bounce", "realized_fx_pdc"} and src_uuid:
        chq_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id::text AS id, cheque_number, direction, counterparty_type, counterparty_ref,
                               drawer_bank_name, issue_date::text AS issue_date,
                               maturity_date::text AS maturity_date, amount::text AS amount, status
                        FROM treasury_cheques WHERE tenant_id = :tid AND id = :cid
                        """
                    ),
                    {"tid": tenant["id"], "cid": src_uuid},
                )
            )
            .mappings()
            .first()
        )
        if chq_row:
            source_doc = {"document_kind": "pdc", "header": dict(chq_row), "lines": []}

    elif src_type == "year_end_close" and src_uuid:
        fy_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id::text AS id, year_code, name_en, starts_on::text AS starts_on,
                               ends_on::text AS ends_on, retained_earnings_account_code, status
                        FROM fiscal_years WHERE tenant_id = :tid AND id = :fid
                        """
                    ),
                    {"tid": tenant["id"], "fid": src_uuid},
                )
            )
            .mappings()
            .first()
        )
        if fy_row:
            source_doc = {"document_kind": "fiscal_year", "header": dict(fy_row), "lines": []}

    await db.commit()
    return {
        "tenant_slug": tenant["slug"],
        "journal": dict(entry),
        "lines": [dict(l) for l in j_lines],
        "source_document": source_doc,
    }
