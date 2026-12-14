"""Treasury Management: Cash/Bank/Wallet Balances, Statement Reconciliation, PDC Register & Petty Cash."""

from __future__ import annotations

import csv
import io
import uuid
from collections.abc import Mapping
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    POSTED_QUANT,
    TREASURY_GUARDED_CODES,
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
from app.main import (
    AuthVerifyOut,
    get_db,
    require_staff_token,
    require_tenant_id,
    validate_currency,
)
from app.media import validate_tenant_slug
from app.notifications import emit_notification
from app.tax_engine import resolve_effective_tax_rate

router = APIRouter(prefix="/api/v1/treasury", tags=["treasury-banking-pdc"])

TREASURY_RECON_ACCOUNTS = tuple(sorted(TREASURY_GUARDED_CODES))
TREASURY_SUMMARY_CODES = tuple(sorted(TREASURY_GUARDED_CODES | {"111311", "111312", "214114"}))
MAX_AMOUNT = Decimal("999999999999.99")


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


async def _resolve_partner_account(
    db: AsyncSession,
    *,
    tenant_id: object,
    counterparty_type: Literal["client", "vendor"],
    counterparty_ref: str,
) -> tuple[uuid.UUID, str, str]:
    clean_ref = counterparty_ref.strip()
    if counterparty_type == "client":
        cli = (
            (
                await db.execute(
                    text(
                        """
                        SELECT pc.id, pc.client_code, pc.workshop_name, pc.coa_account_code
                        FROM portal_clients pc
                        JOIN tenants t ON t.slug = pc.store_slug
                        WHERE t.id = :tid AND (pc.id::text = :ref OR UPPER(pc.client_code) = UPPER(:ref))
                        LIMIT 1
                        """
                    ),
                    {"tid": tenant_id, "ref": clean_ref},
                )
            )
            .mappings()
            .first()
        )
        if cli:
            code = str(cli["coa_account_code"] or "").strip()
            if code:
                amap = await account_ids_by_code(db, tenant_id, (code,))
                if code in amap:
                    return amap[code], code, str(cli["client_code"])
            sub = await provision_subledger_account(
                db,
                tenant_id=tenant_id,
                subledger_type="customer",
                partner_ref=str(cli["client_code"]),
                name_en=f"AR: {cli['workshop_name']}",
                name_ar=f"ذمة العميل: {cli['workshop_name']}",
            )
            await db.execute(
                text("UPDATE portal_clients SET coa_account_code = :c WHERE id = :id"),
                {"c": str(sub["code"]), "id": cli["id"]},
            )
            return uuid.UUID(str(sub["id"])), str(sub["code"]), str(cli["client_code"])
        accts = await account_ids_by_code(db, tenant_id, ("112100",))
        return accts["112100"], "112100", clean_ref

    vnd = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, code, name_en, name_ar, coa_account_code
                    FROM vendors
                    WHERE tenant_id = :tid AND (id::text = :ref OR UPPER(code) = UPPER(:ref))
                    LIMIT 1
                    """
                ),
                {"tid": tenant_id, "ref": clean_ref},
            )
        )
        .mappings()
        .first()
    )
    if vnd:
        code = str(vnd["coa_account_code"] or "").strip()
        if code:
            amap = await account_ids_by_code(db, tenant_id, (code,))
            if code in amap:
                return amap[code], code, str(vnd["id"])
        sub = await provision_subledger_account(
            db,
            tenant_id=tenant_id,
            subledger_type="vendor",
            partner_ref=str(vnd["id"]),
            name_en=f"Vendor AP: {vnd['name_en']}",
            name_ar=f"ذمة المورد: {vnd['name_ar']}",
        )
        await db.execute(
            text("UPDATE vendors SET coa_account_code = :c WHERE id = :id"),
            {"c": str(sub["code"]), "id": vnd["id"]},
        )
        return uuid.UUID(str(sub["id"])), str(sub["code"]), str(vnd["id"])
    accts = await account_ids_by_code(db, tenant_id, ("211100",))
    return accts["211100"], "211100", clean_ref


class ReconLineIn(BaseModel):
    txn_date: date
    external_ref: str | None = Field(default=None, max_length=120)
    description: str = Field(default="", max_length=500)
    amount: Decimal = Field(allow_inf_nan=False)

    @model_validator(mode="after")
    def _nz(self) -> "ReconLineIn":
        if self.amount.quantize(POSTED_QUANT) == Decimal("0.00"):
            raise ValueError("Statement line amount cannot be zero")
        return self


class BankReconImportIn(BaseModel):
    account_code: str = Field(min_length=6, max_length=16)
    statement_ref: str = Field(min_length=2, max_length=80)
    period_start: date
    period_end: date
    currency: str | None = Field(default=None, max_length=8)
    opening_balance: Decimal = Field(default=Decimal("0.00"), allow_inf_nan=False)
    closing_balance: Decimal = Field(allow_inf_nan=False)
    lines: list[ReconLineIn] = Field(default_factory=list)
    csv_text: str | None = None

    @model_validator(mode="after")
    def _validate(self) -> "BankReconImportIn":
        if self.period_end < self.period_start:
            raise ValueError("period_end must be >= period_start")
        if not self.lines and not (self.csv_text and self.csv_text.strip()):
            raise ValueError("Provide lines or csv_text")
        return self


class BankReconMatchIn(BaseModel):
    action: Literal["match_journal", "post_adjustment"]
    journal_line_id: str | None = None
    offset_account_code: str | None = Field(default=None, max_length=16)
    description: str | None = Field(default=None, max_length=240)


class ChequeCreateIn(BaseModel):
    cheque_number: str = Field(min_length=2, max_length=64)
    direction: Literal["INBOUND", "OUTBOUND"]
    counterparty_type: Literal["client", "vendor"]
    counterparty_ref: str = Field(min_length=1, max_length=120)
    bank_account_code: str = Field(default="111215", min_length=6, max_length=16)
    drawer_bank_name: str = Field(min_length=2, max_length=120)
    issue_date: date
    maturity_date: date
    currency: str | None = Field(default=None, max_length=8)
    amount: Decimal = Field(gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    order_id: str | None = None
    vendor_bill_id: str | None = None
    notes: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def _dates(self) -> "ChequeCreateIn":
        if self.maturity_date < self.issue_date:
            raise ValueError("maturity_date must be >= issue_date")
        if self.direction == "INBOUND" and self.counterparty_type != "client":
            raise ValueError("INBOUND customer cheques must use counterparty_type='client'")
        if self.direction == "OUTBOUND" and self.counterparty_type != "vendor":
            raise ValueError("OUTBOUND supplier cheques must use counterparty_type='vendor'")
        return self


class ChequeClearIn(BaseModel):
    cleared_date: date | None = None
    notes: str | None = Field(default=None, max_length=300)


class ChequeBounceIn(BaseModel):
    bounced_date: date | None = None
    reason: str = Field(min_length=3, max_length=300)


class PettyCashFundCreateIn(BaseModel):
    fund_code: str = Field(min_length=2, max_length=32)
    name_en: str = Field(min_length=2, max_length=120)
    name_ar: str = Field(min_length=2, max_length=120)
    custodian_name: str = Field(min_length=2, max_length=120)
    imprest_limit: Decimal = Field(gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    account_code: str = Field(default="111112", min_length=6, max_length=16)


class PettyCashVoucherCreateIn(BaseModel):
    fund_id: str
    voucher_type: Literal["ESTABLISH", "EXPENSE", "REPLENISH"]
    voucher_date: date
    payee_or_source: str = Field(min_length=2, max_length=160)
    subtotal_amount: Decimal = Field(gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    expense_account_code: str | None = Field(default=None, max_length=16)
    funding_account_code: str | None = Field(default=None, max_length=16)
    tax_code: str | None = Field(default=None, max_length=32)
    description: str = Field(min_length=3, max_length=500)


@router.get("/accounts")
async def list_treasury_accounts(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.id::text AS id, a.code, a.name_en, a.name_ar, a.account_nature,
                           COALESCE(SUM(CASE WHEN e.status = 'posted' THEN l.base_debit ELSE 0 END), 0)::numeric(14,2) AS base_debit,
                           COALESCE(SUM(CASE WHEN e.status = 'posted' THEN l.base_credit ELSE 0 END), 0)::numeric(14,2) AS base_credit
                    FROM accounting_accounts a
                    LEFT JOIN accounting_journal_lines l ON l.tenant_id = a.tenant_id AND l.account_id = a.id
                    LEFT JOIN accounting_journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                    WHERE a.tenant_id = :tid AND a.code = ANY(:codes)
                    GROUP BY a.id, a.code, a.name_en, a.name_ar, a.account_nature
                    ORDER BY a.code
                    """
                ),
                {"tid": tenant["id"], "codes": list(TREASURY_SUMMARY_CODES)},
            )
        )
        .mappings()
        .all()
    )
    items: list[dict[str, object]] = []
    liquid_total = Decimal("0.00")
    for r in rows:
        dr = Decimal(str(r["base_debit"]))
        cr = Decimal(str(r["base_credit"]))
        bal = (dr - cr if str(r["account_nature"]) == "DEBIT" else cr - dr).quantize(POSTED_QUANT)
        if str(r["code"]) in TREASURY_GUARDED_CODES:
            liquid_total += bal
        items.append(
            {
                "id": r["id"],
                "code": r["code"],
                "name_en": r["name_en"],
                "name_ar": r["name_ar"],
                "account_nature": r["account_nature"],
                "balance_base": f"{bal:.2f}",
                "overdraft_protected": str(r["code"]) in TREASURY_GUARDED_CODES,
            }
        )
    return {
        "tenant_slug": tenant["slug"],
        "base_currency_code": base_curr,
        "liquid_total_base": f"{liquid_total:.2f}",
        "accounts": items,
    }


def _parse_bank_csv(csv_text: str) -> list[ReconLineIn]:
    raw_rows = [r for r in csv.reader(io.StringIO(csv_text.strip())) if any(c.strip() for c in r)]
    if not raw_rows:
        raise HTTPException(status_code=422, detail="CSV statement contained no valid rows")

    first_cell = raw_rows[0][0].strip() if raw_rows[0] else ""
    is_headerless = False
    try:
        date.fromisoformat(first_cell)
        is_headerless = True
    except ValueError:
        is_headerless = False

    parsed: list[ReconLineIn] = []
    if is_headerless:
        for row in raw_rows:
            if len(row) < 3:
                raise HTTPException(
                    status_code=422,
                    detail="Headerless statement CSV rows must have at least 3 columns (date, [ref,] description, amount)",
                )
            dt_str = row[0].strip()
            try:
                txn_dt = date.fromisoformat(dt_str)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=f"Invalid CSV txn_date: {dt_str}") from exc
            if len(row) == 3:
                ext_ref = None
                desc = row[1].strip()
                amt_raw = row[2].strip()
            else:
                ext_ref = row[1].strip() or None
                desc = row[2].strip()
                amt_raw = row[3].strip()
            try:
                amt_val = Decimal(amt_raw)
            except (InvalidOperation, ValueError) as exc:
                raise HTTPException(status_code=422, detail="Invalid numeric amount in statement CSV") from exc
            parsed.append(
                ReconLineIn(
                    txn_date=txn_dt,
                    external_ref=ext_ref,
                    description=desc,
                    amount=amt_val,
                )
            )
        return parsed

    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    for raw_row in reader:
        norm = {str(k or "").strip().lower(): str(v or "").strip() for k, v in raw_row.items()}
        dt_str = norm.get("txn_date") or norm.get("date") or norm.get("transaction_date") or ""
        amt_str = norm.get("amount") or ""
        try:
            if not amt_str and (norm.get("credit") or norm.get("debit")):
                dr = Decimal(norm.get("debit") or "0")
                cr = Decimal(norm.get("credit") or "0")
                amt_val = cr - dr
            else:
                amt_val = Decimal(amt_str)
        except (InvalidOperation, ValueError) as exc:
            raise HTTPException(status_code=422, detail="Invalid numeric amount in statement CSV") from exc
        try:
            txn_dt = date.fromisoformat(dt_str)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=f"Invalid CSV txn_date: {dt_str}") from exc
        parsed.append(
            ReconLineIn(
                txn_date=txn_dt,
                external_ref=norm.get("external_ref") or norm.get("reference") or norm.get("ref") or None,
                description=norm.get("description") or norm.get("memo") or "",
                amount=amt_val,
            )
        )
    if not parsed:
        raise HTTPException(status_code=422, detail="CSV statement contained no valid rows")
    return parsed


async def _refresh_recon_counts(db: AsyncSession, session_id: uuid.UUID, tenant_id: object) -> tuple[int, int]:
    agg = (
        (
            await db.execute(
                text(
                    """
                    SELECT
                        COUNT(*) FILTER (WHERE match_status IN ('MATCHED', 'ADJUSTMENT_POSTED'))::int AS matched_cnt,
                        COUNT(*) FILTER (WHERE match_status = 'UNMATCHED')::int AS unmatched_cnt
                    FROM bank_statement_lines
                    WHERE tenant_id = :tid AND session_id = :sid
                    """
                ),
                {"tid": tenant_id, "sid": session_id},
            )
        )
        .mappings()
        .one()
    )
    await db.execute(
        text(
            "UPDATE bank_reconciliation_sessions SET matched_count = :mc, unmatched_count = :uc WHERE id = :sid"
        ),
        {"mc": agg["matched_cnt"], "uc": agg["unmatched_cnt"], "sid": session_id},
    )
    return int(agg["matched_cnt"]), int(agg["unmatched_cnt"])


@router.get("/reconciliations")
async def list_bank_reconciliations(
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
                    SELECT id::text AS id, account_code, statement_ref,
                           period_start::text AS period_start, period_end::text AS period_end,
                           currency_code, opening_balance::text AS opening_balance,
                           closing_balance::text AS closing_balance,
                           matched_count, unmatched_count,
                           gl_book_balance_base::text AS gl_book_balance_base,
                           difference_base::text AS difference_base,
                           status, reconciled_by,
                           to_char(reconciled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reconciled_at,
                           created_by,
                           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                    FROM bank_reconciliation_sessions
                    WHERE tenant_id = :tid
                    ORDER BY period_end DESC, created_at DESC
                    """
                ),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    return [dict(r) for r in rows]


@router.get("/reconciliations/{session_id}")
async def get_bank_reconciliation(
    session_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    sid = _uuid(session_id, "session_id")
    sess = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, account_id::text AS account_id, account_code, statement_ref,
                           period_start::text AS period_start, period_end::text AS period_end,
                           currency_code, opening_balance::text AS opening_balance,
                           closing_balance::text AS closing_balance,
                           matched_count, unmatched_count,
                           gl_book_balance_base::text AS gl_book_balance_base,
                           difference_base::text AS difference_base,
                           status, reconciled_by,
                           to_char(reconciled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reconciled_at
                    FROM bank_reconciliation_sessions
                    WHERE id = :sid AND tenant_id = :tid
                    """
                ),
                {"sid": sid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not sess:
        raise HTTPException(status_code=404, detail="Reconciliation session not found")
    lines = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, line_no, txn_date::text AS txn_date, external_ref,
                           description, amount::text AS amount, match_status,
                           matched_journal_entry_id::text AS matched_journal_entry_id,
                           matched_journal_line_id::text AS matched_journal_line_id,
                           matched_by
                    FROM bank_statement_lines
                    WHERE session_id = :sid AND tenant_id = :tid
                    ORDER BY line_no
                    """
                ),
                {"sid": sid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    return {**dict(sess), "lines": [dict(r) for r in lines]}


@router.post("/reconciliations/import", status_code=status.HTTP_201_CREATED)
async def import_bank_statement(
    payload: BankReconImportIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    acct_code = payload.account_code.strip()
    if acct_code not in TREASURY_RECON_ACCOUNTS:
        raise HTTPException(
            status_code=422,
            detail=f"Account {acct_code} is not a supported Cash/Bank/Wallet treasury account",
        )
    acct_map = await account_ids_by_code(db, tenant["id"], (acct_code,))
    acct_id = acct_map[acct_code]
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    curr = validate_currency(payload.currency, fallback=base_curr)

    try:
        parsed_lines = payload.lines or _parse_bank_csv(payload.csv_text or "")
    except InvalidOperation as exc:
        raise HTTPException(status_code=422, detail="Invalid numeric amount in statement CSV") from exc

    gl_book_bal = await get_account_posted_base_balance(db, tenant_id=tenant["id"], account_id=acct_id)
    closing = payload.closing_balance.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    fx_rate = Decimal("1.00000000")
    if curr != base_curr:
        fx_rate, _, _ = await resolve_spot_fx_rate(db, tenant_id=tenant["id"], from_currency=curr, to_currency=base_curr)
    closing_base = convert_money(closing, fx_rate)
    diff_base = (closing_base - gl_book_bal).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

    sid = uuid.uuid4()
    try:
        await db.execute(
            text(
                """
                INSERT INTO bank_reconciliation_sessions (
                    id, tenant_id, account_id, account_code, statement_ref,
                    period_start, period_end, currency_code,
                    opening_balance, closing_balance, gl_book_balance_base, difference_base,
                    status, created_by
                )
                VALUES (
                    :id, :tid, :aid, :code, :sref,
                    :ps, :pe, :curr,
                    :ob, :cb, :gl_bal, :diff,
                    'OPEN', :actor
                )
                """
            ),
            {
                "id": sid,
                "tid": tenant["id"],
                "aid": acct_id,
                "code": acct_code,
                "sref": payload.statement_ref.strip(),
                "ps": payload.period_start,
                "pe": payload.period_end,
                "curr": curr,
                "ob": payload.opening_balance.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP),
                "cb": closing,
                "gl_bal": gl_book_bal,
                "diff": diff_base,
                "actor": auth.actor_id,
            },
        )
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Statement reference already imported for this account") from exc

    # Load candidate posted GL lines for auto-matching by exact signed amount + date proximity (<= 7 days)
    gl_candidates = (
        (
            await db.execute(
                text(
                    """
                    SELECT l.id AS line_id, e.id AS entry_id, e.entry_date,
                           (l.debit - l.credit)::numeric(14,2) AS signed_amount
                    FROM accounting_journal_lines l
                    JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                    WHERE l.tenant_id = :tid
                      AND l.account_id = :aid
                      AND e.status = 'posted'
                      AND e.currency = :curr
                      AND e.entry_date BETWEEN CAST(:ps AS DATE) - INTERVAL '7 days'
                                           AND CAST(:pe AS DATE) + INTERVAL '7 days'
                    ORDER BY e.entry_date, l.id
                    """
                ),
                {
                    "tid": tenant["id"],
                    "aid": acct_id,
                    "curr": curr,
                    "ps": payload.period_start,
                    "pe": payload.period_end,
                },
            )
        )
        .mappings()
        .all()
    )
    already_used = {
        row
        for row in (
            await db.execute(
                text(
                    "SELECT matched_journal_line_id FROM bank_statement_lines "
                    "WHERE tenant_id = :tid AND matched_journal_line_id IS NOT NULL"
                ),
                {"tid": tenant["id"]},
            )
        )
        .scalars()
        .all()
    }

    for idx, ln in enumerate(parsed_lines, start=1):
        amt = ln.amount.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        match_eid = None
        match_lid = None
        for cand in gl_candidates:
            cid = cand["line_id"]
            if cid in already_used:
                continue
            if Decimal(str(cand["signed_amount"])) == amt and abs((cand["entry_date"] - ln.txn_date).days) <= 7:
                match_eid = cand["entry_id"]
                match_lid = cid
                already_used.add(cid)
                break
        await db.execute(
            text(
                """
                INSERT INTO bank_statement_lines (
                    id, tenant_id, session_id, line_no, txn_date, external_ref,
                    description, amount, match_status, matched_journal_entry_id, matched_journal_line_id,
                    matched_by, matched_at
                )
                VALUES (
                    :id, :tid, :sid, :lno, :tdt, :eref,
                    :desc, :amt, :mstatus, :meid, :mlid,
                    :mby, CASE WHEN :is_matched THEN NOW() ELSE NULL END
                )
                """
            ),
            {
                "id": uuid.uuid4(),
                "tid": tenant["id"],
                "sid": sid,
                "lno": idx,
                "tdt": ln.txn_date,
                "eref": ln.external_ref,
                "desc": ln.description.strip(),
                "amt": amt,
                "mstatus": "MATCHED" if match_lid else "UNMATCHED",
                "meid": match_eid,
                "mlid": match_lid,
                "mby": "auto_matcher" if match_lid else None,
                "is_matched": match_lid is not None,
            },
        )

    await _refresh_recon_counts(db, sid, tenant["id"])
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="bank_reconciliation",
        entity_id=str(sid),
        action="statement_imported",
        actor=auth.actor_id,
        notes=payload.statement_ref,
        details={"account_code": acct_code, "line_count": len(parsed_lines)},
    )
    await db.commit()
    return await get_bank_reconciliation(str(sid), tenant_slug, auth, db)


@router.post("/reconciliations/{session_id}/lines/{line_id}/match")
async def match_or_adjust_bank_line(
    session_id: str,
    line_id: str,
    payload: BankReconMatchIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    sid = _uuid(session_id, "session_id")
    lid = _uuid(line_id, "line_id")
    sess = (
        (
            await db.execute(
                text(
                    "SELECT * FROM bank_reconciliation_sessions WHERE id = :sid AND tenant_id = :tid FOR UPDATE"
                ),
                {"sid": sid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not sess:
        raise HTTPException(status_code=404, detail="Reconciliation session not found")
    if sess["status"] == "RECONCILED":
        raise HTTPException(status_code=409, detail="Reconciliation session is already finalized")

    line = (
        (
            await db.execute(
                text(
                    "SELECT * FROM bank_statement_lines WHERE id = :lid AND session_id = :sid AND tenant_id = :tid FOR UPDATE"
                ),
                {"lid": lid, "sid": sid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not line:
        raise HTTPException(status_code=404, detail="Bank statement line not found")

    if payload.action == "match_journal":
        if not payload.journal_line_id:
            raise HTTPException(status_code=422, detail="journal_line_id is required")
        jl_id = _uuid(payload.journal_line_id, "journal_line_id")
        jl = (
            (
                await db.execute(
                    text(
                        """
                        SELECT l.id, l.journal_entry_id, e.currency,
                               (l.debit - l.credit)::numeric(14,2) AS signed_amount
                        FROM accounting_journal_lines l
                        JOIN accounting_journal_entries e
                          ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                        WHERE l.id = :jlid AND l.tenant_id = :tid AND l.account_id = :aid AND e.status = 'posted'
                        """
                    ),
                    {"jlid": jl_id, "tid": tenant["id"], "aid": sess["account_id"]},
                )
            )
            .mappings()
            .first()
        )
        if not jl:
            raise HTTPException(status_code=404, detail="Matching posted GL journal line not found for this account")
        if Decimal(str(jl["signed_amount"])) != Decimal(str(line["amount"])):
            raise HTTPException(status_code=409, detail="Journal line amount does not match statement line amount")
        await db.execute(
            text(
                """
                UPDATE bank_statement_lines
                SET match_status = 'MATCHED',
                    matched_journal_entry_id = :eid,
                    matched_journal_line_id = :jlid,
                    matched_by = :actor,
                    matched_at = NOW()
                WHERE id = :lid
                """
            ),
            {"eid": jl["journal_entry_id"], "jlid": jl["id"], "actor": auth.actor_id, "lid": lid},
        )
    else:
        amt = Decimal(str(line["amount"]))
        default_offset = "421114" if amt > 0 else "611115"
        offset_code = (payload.offset_account_code or default_offset).strip()
        abs_amt = abs(amt).quantize(POSTED_QUANT)
        je_lines = (
            (
                {"account_id": str(sess["account_id"]), "debit": abs_amt, "credit": Decimal("0.00")},
                {"account_code": offset_code, "debit": Decimal("0.00"), "credit": abs_amt},
            )
            if amt > 0
            else (
                {"account_code": offset_code, "debit": abs_amt, "credit": Decimal("0.00")},
                {"account_id": str(sess["account_id"]), "debit": Decimal("0.00"), "credit": abs_amt},
            )
        )
        desc = (payload.description or f"Bank Recon Adjustment: {line['description'] or sess['statement_ref']}").strip()
        jid = await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=auth.actor_id,
            entry_date=line["txn_date"],
            currency=str(sess["currency_code"]),
            description=desc,
            lines=je_lines,
            status_target="posted",
            allow_control_accounts=False,
            source_type="bank_recon_adjustment",
            source_id=str(lid),
            idempotency_key=f"bank-recon-adj:{lid}",
        )
        matched_line_id = await db.scalar(
            text(
                "SELECT id FROM accounting_journal_lines "
                "WHERE journal_entry_id = :jid AND account_id = :aid LIMIT 1"
            ),
            {"jid": jid, "aid": sess["account_id"]},
        )
        await db.execute(
            text(
                """
                UPDATE bank_statement_lines
                SET match_status = 'ADJUSTMENT_POSTED',
                    matched_journal_entry_id = :eid,
                    matched_journal_line_id = :jlid,
                    matched_by = :actor,
                    matched_at = NOW()
                WHERE id = :lid
                """
            ),
            {"eid": jid, "jlid": matched_line_id, "actor": auth.actor_id, "lid": lid},
        )

    await _refresh_recon_counts(db, sid, tenant["id"])
    gl_book = await get_account_posted_base_balance(db, tenant_id=tenant["id"], account_id=sess["account_id"])
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    fx_rate = Decimal("1.00000000")
    if str(sess["currency_code"]) != base_curr:
        fx_rate, _, _ = await resolve_spot_fx_rate(
            db, tenant_id=tenant["id"], from_currency=str(sess["currency_code"]), to_currency=base_curr
        )
    diff = (convert_money(Decimal(str(sess["closing_balance"])), fx_rate) - gl_book).quantize(POSTED_QUANT)
    await db.execute(
        text(
            "UPDATE bank_reconciliation_sessions SET gl_book_balance_base = :gl, difference_base = :diff WHERE id = :sid"
        ),
        {"gl": gl_book, "diff": diff, "sid": sid},
    )
    await db.commit()
    return await get_bank_reconciliation(str(sid), tenant_slug, auth, db)


@router.post("/reconciliations/{session_id}/finalize")
async def finalize_bank_reconciliation(
    session_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    sid = _uuid(session_id, "session_id")
    sess = (
        (
            await db.execute(
                text(
                    "SELECT * FROM bank_reconciliation_sessions WHERE id = :sid AND tenant_id = :tid FOR UPDATE"
                ),
                {"sid": sid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not sess:
        raise HTTPException(status_code=404, detail="Reconciliation session not found")
    _, unmatched = await _refresh_recon_counts(db, sid, tenant["id"])
    if unmatched > 0:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot finalize reconciliation while {unmatched} statement line(s) remain UNMATCHED",
        )
    gl_book = await get_account_posted_base_balance(db, tenant_id=tenant["id"], account_id=sess["account_id"])
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    fx_rate = Decimal("1.00000000")
    if str(sess["currency_code"]) != base_curr:
        fx_rate, _, _ = await resolve_spot_fx_rate(
            db, tenant_id=tenant["id"], from_currency=str(sess["currency_code"]), to_currency=base_curr
        )
    diff = (convert_money(Decimal(str(sess["closing_balance"])), fx_rate) - gl_book).quantize(POSTED_QUANT)
    await db.execute(
        text(
            """
            UPDATE bank_reconciliation_sessions
            SET status = 'RECONCILED',
                gl_book_balance_base = :gl,
                difference_base = :diff,
                reconciled_by = :actor,
                reconciled_at = NOW()
            WHERE id = :sid
            """
        ),
        {"gl": gl_book, "diff": diff, "actor": auth.actor_id, "sid": sid},
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="bank_reconciliation",
        entity_id=str(sid),
        action="statement_reconciled",
        actor=auth.actor_id,
        notes=str(sess["statement_ref"]),
        details={"difference_base": str(diff)},
    )
    await db.commit()
    return await get_bank_reconciliation(str(sid), tenant_slug, auth, db)


@router.get("/cheques")
async def list_cheques(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    direction: Literal["INBOUND", "OUTBOUND"] | None = Query(default=None),
    cheque_status: str | None = Query(default=None, alias="status"),
) -> list[dict[str, object]]:
    tenant = await _tenant(db, tenant_slug)
    sql = """
        SELECT id::text AS id, cheque_number, direction, counterparty_type, counterparty_ref,
               counterparty_account_code, bank_account_code, drawer_bank_name,
               issue_date::text AS issue_date, maturity_date::text AS maturity_date,
               currency_code, base_currency_code, fx_rate_to_base::text AS fx_rate_to_base,
               amount::text AS amount, base_amount::text AS base_amount, status,
               cleared_date::text AS cleared_date, bounced_date::text AS bounced_date,
               bounce_reason, notes
        FROM treasury_cheques
        WHERE tenant_id = :tid
    """
    params: dict[str, object] = {"tid": tenant["id"]}
    if isinstance(direction, str) and direction:
        sql += " AND direction = :dir"
        params["dir"] = direction
    if isinstance(cheque_status, str) and cheque_status:
        sql += " AND status = :st"
        params["st"] = cheque_status.strip().upper()
    sql += " ORDER BY maturity_date ASC, created_at DESC"
    rows = (await db.execute(text(sql), params)).mappings().all()
    return [dict(r) for r in rows]


@router.post("/cheques", status_code=status.HTTP_201_CREATED)
async def register_cheque(
    payload: ChequeCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    await check_accounting_period(db, tenant["id"], payload.issue_date)

    bank_code = payload.bank_account_code.strip()
    if bank_code not in TREASURY_GUARDED_CODES or bank_code in {"111111", "111112"}:
        raise HTTPException(status_code=422, detail="Cheques must target a valid Bank or Wallet account (11121x)")

    base_curr = await get_tenant_base_currency(db, tenant["id"])
    curr = validate_currency(payload.currency, fallback=base_curr)
    fx_rate = Decimal("1.00000000")
    if curr != base_curr:
        fx_rate, _, _ = await resolve_spot_fx_rate(
            db, tenant_id=tenant["id"], from_currency=curr, to_currency=base_curr
        )
    amt = payload.amount.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    base_amt = convert_money(amt, fx_rate)

    partner_acct_id, partner_acct_code, normalized_ref = await _resolve_partner_account(
        db,
        tenant_id=tenant["id"],
        counterparty_type=payload.counterparty_type,
        counterparty_ref=payload.counterparty_ref,
    )
    accts = await account_ids_by_code(db, tenant["id"], ("111312", "214114", bank_code))
    cid = uuid.uuid4()

    bill_uuid = _uuid(payload.vendor_bill_id, "vendor_bill_id") if payload.vendor_bill_id else None
    order_uuid = _uuid(payload.order_id, "order_id") if payload.order_id else None

    if payload.direction == "INBOUND":
        reg_lines = (
            {"account_id": accts["111312"], "debit": amt, "credit": Decimal("0.00")},
            {"account_id": partner_acct_id, "debit": Decimal("0.00"), "credit": amt},
        )
    else:
        if bill_uuid:
            bill = (
                (
                    await db.execute(
                        text(
                            "SELECT id, total_amount, paid_amount, credited_amount FROM vendor_bills "
                            "WHERE id = :bid AND tenant_id = :tid FOR UPDATE"
                        ),
                        {"bid": bill_uuid, "tid": tenant["id"]},
                    )
                )
                .mappings()
                .first()
            )
            if not bill:
                raise HTTPException(status_code=404, detail="Linked vendor bill not found")
            rem = (
                Decimal(str(bill["total_amount"]))
                - Decimal(str(bill["paid_amount"]))
                - Decimal(str(bill["credited_amount"]))
            ).quantize(POSTED_QUANT)
            if amt > rem:
                raise HTTPException(status_code=409, detail=f"Cheque amount {amt} exceeds bill balance {rem}")
            await db.execute(
                text(
                    """
                    UPDATE vendor_bills
                    SET paid_amount = paid_amount + :amt,
                        status = CASE WHEN paid_amount + credited_amount + :amt >= total_amount THEN 'PAID' ELSE 'PARTIAL' END,
                        updated_at = NOW()
                    WHERE id = :bid
                    """
                ),
                {"amt": amt, "bid": bill_uuid},
            )
        reg_lines = (
            {"account_id": partner_acct_id, "debit": amt, "credit": Decimal("0.00")},
            {"account_id": accts["214114"], "debit": Decimal("0.00"), "credit": amt},
        )

    reg_jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=payload.issue_date,
        currency=curr,
        description=f"PDC Registered ({payload.direction}) #{payload.cheque_number} - {payload.drawer_bank_name}",
        lines=reg_lines,
        status_target="posted",
        allow_control_accounts=True,
        source_type="pdc_register",
        source_id=str(cid),
        counterparty_type=payload.counterparty_type,
        counterparty_ref=normalized_ref,
        idempotency_key=f"pdc-reg:{cid}",
        fx_rate_to_base=fx_rate,
    )

    try:
        await db.execute(
            text(
                """
                INSERT INTO treasury_cheques (
                    id, tenant_id, cheque_number, direction, counterparty_type, counterparty_ref,
                    counterparty_account_code, bank_account_code, drawer_bank_name,
                    issue_date, maturity_date, currency_code, base_currency_code, fx_rate_to_base,
                    amount, base_amount, status, order_id, vendor_bill_id,
                    register_journal_entry_id, notes, created_by
                )
                VALUES (
                    :id, :tid, :cnum, :dir, :ctype, :cref,
                    :pacct, :bacct, :dbank,
                    :idate, :mdate, :curr, :bcurr, :fx,
                    :amt, :bamt, 'REGISTERED', :oid, :bid,
                    :rjid, :notes, :actor
                )
                """
            ),
            {
                "id": cid,
                "tid": tenant["id"],
                "cnum": payload.cheque_number.strip(),
                "dir": payload.direction,
                "ctype": payload.counterparty_type,
                "cref": normalized_ref,
                "pacct": partner_acct_code,
                "bacct": bank_code,
                "dbank": payload.drawer_bank_name.strip(),
                "idate": payload.issue_date,
                "mdate": payload.maturity_date,
                "curr": curr,
                "bcurr": base_curr,
                "fx": fx_rate,
                "amt": amt,
                "bamt": base_amt,
                "oid": order_uuid,
                "bid": bill_uuid,
                "rjid": reg_jid,
                "notes": (payload.notes or "").strip() or None,
                "actor": auth.actor_id,
            },
        )
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Cheque number already registered for this drawer bank") from exc

    await db.commit()
    rows = await list_cheques(tenant_slug, auth, db, direction=None, cheque_status=None)
    return next(c for c in rows if c["id"] == str(cid))


@router.post("/cheques/{cheque_id}/clear")
async def clear_cheque(
    cheque_id: str,
    payload: ChequeClearIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    cid = _uuid(cheque_id, "cheque_id")
    chq = (
        (
            await db.execute(
                text("SELECT * FROM treasury_cheques WHERE id = :cid AND tenant_id = :tid FOR UPDATE"),
                {"cid": cid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not chq:
        raise HTTPException(status_code=404, detail="Cheque not found")
    if chq["status"] != "REGISTERED":
        raise HTTPException(status_code=409, detail=f"Cheque cannot be cleared from status {chq['status']}")

    clear_dt = payload.cleared_date or max(date.today(), chq["maturity_date"])
    if clear_dt < chq["maturity_date"]:
        raise HTTPException(
            status_code=409,
            detail=f"Post-dated cheque cannot be cleared before maturity date {chq['maturity_date']}",
        )
    await check_accounting_period(db, tenant["id"], clear_dt)

    curr = str(chq["currency_code"])
    base_curr = str(chq["base_currency_code"])
    spot_fx = Decimal("1.00000000")
    if curr != base_curr:
        spot_fx, _, _ = await resolve_spot_fx_rate(db, tenant_id=tenant["id"], from_currency=curr, to_currency=base_curr)

    amt = Decimal(str(chq["amount"])).quantize(POSTED_QUANT)
    hist_base = Decimal(str(chq["base_amount"])).quantize(POSTED_QUANT)
    spot_base = convert_money(amt, spot_fx)
    accts = await account_ids_by_code(
        db, tenant["id"], ("111312", "214114", str(chq["bank_account_code"]))
    )
    bank_id = accts[str(chq["bank_account_code"])]
    pdc_code = "111312" if chq["direction"] == "INBOUND" else "214114"
    pdc_id = accts[pdc_code]

    clear_lines = (
        (
            {"account_id": bank_id, "debit": amt, "credit": Decimal("0.00")},
            {"account_id": pdc_id, "debit": Decimal("0.00"), "credit": amt},
        )
        if chq["direction"] == "INBOUND"
        else (
            {"account_id": pdc_id, "debit": amt, "credit": Decimal("0.00")},
            {"account_id": bank_id, "debit": Decimal("0.00"), "credit": amt},
        )
    )
    clear_jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=clear_dt,
        currency=curr,
        description=f"PDC Cleared ({chq['direction']}) #{chq['cheque_number']}",
        lines=clear_lines,
        status_target="posted",
        allow_control_accounts=True,
        source_type="pdc_clear",
        source_id=str(cid),
        counterparty_type=str(chq["counterparty_type"]),
        counterparty_ref=str(chq["counterparty_ref"]),
        idempotency_key=f"pdc-clear:{cid}",
        fx_rate_to_base=spot_fx,
    )
    await PostingEngine.post_realized_fx_adjustment(
        db,
        tenant_id=tenant["id"],
        partner_account_id=pdc_id,
        source_type="realized_fx_pdc",
        source_id=str(cid),
        entry_date=clear_dt,
        doc_currency=curr,
        historical_base_amount=hist_base,
        settlement_base_amount=spot_base,
        is_receivable=(chq["direction"] == "INBOUND"),
        counterparty_type=str(chq["counterparty_type"]),
        counterparty_ref=str(chq["counterparty_ref"]),
        actor=auth.actor_id,
    )

    await db.execute(
        text(
            """
            UPDATE treasury_cheques
            SET status = 'CLEARED', cleared_date = :cdt, clear_journal_entry_id = :jid,
                notes = COALESCE(:notes, notes), updated_at = NOW()
            WHERE id = :cid
            """
        ),
        {"cdt": clear_dt, "jid": clear_jid, "notes": (payload.notes or "").strip() or None, "cid": cid},
    )
    await db.commit()
    rows = await list_cheques(tenant_slug, auth, db, direction=None, cheque_status=None)
    return next(c for c in rows if c["id"] == str(cid))


@router.post("/cheques/{cheque_id}/bounce")
async def bounce_cheque(
    cheque_id: str,
    payload: ChequeBounceIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    cid = _uuid(cheque_id, "cheque_id")
    chq = (
        (
            await db.execute(
                text("SELECT * FROM treasury_cheques WHERE id = :cid AND tenant_id = :tid FOR UPDATE"),
                {"cid": cid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not chq:
        raise HTTPException(status_code=404, detail="Cheque not found")
    if chq["status"] != "REGISTERED":
        raise HTTPException(status_code=409, detail=f"Only REGISTERED cheques can bounce (current: {chq['status']})")

    bdt = payload.bounced_date or date.today()
    await check_accounting_period(db, tenant["id"], bdt)

    amt = Decimal(str(chq["amount"])).quantize(POSTED_QUANT)
    accts = await account_ids_by_code(
        db, tenant["id"], ("111312", "214114", str(chq["counterparty_account_code"]))
    )
    partner_id = accts[str(chq["counterparty_account_code"])]
    if chq["direction"] == "INBOUND":
        bounce_lines = (
            {"account_id": partner_id, "debit": amt, "credit": Decimal("0.00")},
            {"account_id": accts["111312"], "debit": Decimal("0.00"), "credit": amt},
        )
    else:
        bounce_lines = (
            {"account_id": accts["214114"], "debit": amt, "credit": Decimal("0.00")},
            {"account_id": partner_id, "debit": Decimal("0.00"), "credit": amt},
        )
        if chq["vendor_bill_id"]:
            await db.execute(
                text(
                    """
                    UPDATE vendor_bills
                    SET paid_amount = GREATEST(0.00, paid_amount - :amt),
                        status = CASE
                            WHEN GREATEST(0.00, paid_amount - :amt) + credited_amount <= 0.00 THEN 'OPEN'
                            ELSE 'PARTIAL'
                        END,
                        updated_at = NOW()
                    WHERE id = :bid AND tenant_id = :tid
                    """
                ),
                {"amt": amt, "bid": chq["vendor_bill_id"], "tid": tenant["id"]},
            )

    bounce_jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=bdt,
        currency=str(chq["currency_code"]),
        description=f"PDC Bounced ({chq['direction']}) #{chq['cheque_number']}: {payload.reason.strip()}",
        lines=bounce_lines,
        status_target="posted",
        allow_control_accounts=True,
        source_type="pdc_bounce",
        source_id=str(cid),
        counterparty_type=str(chq["counterparty_type"]),
        counterparty_ref=str(chq["counterparty_ref"]),
        idempotency_key=f"pdc-bounce:{cid}",
        fx_rate_to_base=Decimal(str(chq["fx_rate_to_base"])),
    )
    await db.execute(
        text(
            """
            UPDATE treasury_cheques
            SET status = 'BOUNCED', bounced_date = :bdt, bounce_reason = :reason,
                bounce_journal_entry_id = :jid, updated_at = NOW()
            WHERE id = :cid
            """
        ),
        {"bdt": bdt, "reason": payload.reason.strip(), "jid": bounce_jid, "cid": cid},
    )
    await emit_notification(
        db,
        tenant_id=tenant["id"],
        recipient_scope="staff",
        category="payments",
        title_en=f"PDC cheque bounced: #{chq['cheque_number']}",
        title_ar=f"شيك مرتجع: #{chq['cheque_number']}",
        body_en=f"{chq['direction']} cheque bounced ({payload.reason.strip()}).",
        body_ar=f"ارتجع الشيك ({chq['direction']}) — السبب: {payload.reason.strip()}.",
        entity_type="cheque",
        entity_id=str(cid),
        severity="critical",
        target_route="treasury",
        dedup_key=f"pdc_bounce:{cid}",
    )
    await db.commit()
    rows = await list_cheques(tenant_slug, auth, db, direction=None, cheque_status=None)
    return next(c for c in rows if c["id"] == str(cid))


@router.get("/petty-cash/funds")
async def list_petty_cash_funds(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[dict[str, object]]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT f.id::text AS id, f.fund_code, f.name_en, f.name_ar, f.custodian_name,
                           f.account_code, f.currency_code, f.imprest_limit::text AS imprest_limit,
                           f.is_active
                    FROM petty_cash_funds f
                    WHERE f.tenant_id = :tid
                    ORDER BY f.fund_code
                    """
                ),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    results: list[dict[str, object]] = []
    for r in rows:
        acct_map = await account_ids_by_code(db, tenant["id"], (str(r["account_code"]),))
        gl_bal = await get_account_posted_base_balance(
            db, tenant_id=tenant["id"], account_id=acct_map[str(r["account_code"])]
        )
        results.append({**dict(r), "current_gl_balance_base": f"{gl_bal:.2f}"})
    return results


@router.post("/petty-cash/funds", status_code=status.HTTP_201_CREATED)
async def create_petty_cash_fund(
    payload: PettyCashFundCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    accts = await account_ids_by_code(db, tenant["id"], (payload.account_code.strip(),))
    if payload.account_code.strip() not in accts:
        raise HTTPException(status_code=422, detail="Invalid petty cash GL account code")
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    fid = uuid.uuid4()
    try:
        await db.execute(
            text(
                """
                INSERT INTO petty_cash_funds (
                    id, tenant_id, fund_code, name_en, name_ar, custodian_name,
                    account_code, currency_code, imprest_limit, created_by
                )
                VALUES (:id, :tid, :fcode, :ne, :na, :cust, :acode, :curr, :lim, :actor)
                """
            ),
            {
                "id": fid,
                "tid": tenant["id"],
                "fcode": payload.fund_code.strip().upper(),
                "ne": payload.name_en.strip(),
                "na": payload.name_ar.strip(),
                "cust": payload.custodian_name.strip(),
                "acode": payload.account_code.strip(),
                "curr": base_curr,
                "lim": payload.imprest_limit.quantize(POSTED_QUANT),
                "actor": auth.actor_id,
            },
        )
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Petty cash fund code already exists") from exc
    await db.commit()
    funds = await list_petty_cash_funds(tenant_slug, auth, db)
    return next(f for f in funds if f["id"] == str(fid))


@router.get("/petty-cash/vouchers")
async def list_petty_cash_vouchers(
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
                    SELECT v.id::text AS id, v.fund_id::text AS fund_id, f.fund_code,
                           v.voucher_number, v.voucher_type, v.voucher_date::text AS voucher_date,
                           v.payee_or_source, v.expense_account_code, v.funding_account_code,
                           v.tax_code, v.subtotal_amount::text AS subtotal_amount,
                           v.tax_amount::text AS tax_amount, v.total_amount::text AS total_amount,
                           v.currency_code, v.description, v.journal_entry_id::text AS journal_entry_id,
                           v.created_by
                    FROM petty_cash_vouchers v
                    JOIN petty_cash_funds f ON f.id = v.fund_id
                    WHERE v.tenant_id = :tid
                    ORDER BY v.voucher_date DESC, v.created_at DESC
                    """
                ),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    return [dict(r) for r in rows]


@router.post("/petty-cash/vouchers", status_code=status.HTTP_201_CREATED)
async def create_petty_cash_voucher(
    payload: PettyCashVoucherCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    fid = _uuid(payload.fund_id, "fund_id")
    await check_accounting_period(db, tenant["id"], payload.voucher_date)

    fund = (
        (
            await db.execute(
                text("SELECT * FROM petty_cash_funds WHERE id = :fid AND tenant_id = :tid FOR UPDATE"),
                {"fid": fid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not fund or not fund["is_active"]:
        raise HTTPException(status_code=404, detail="Active petty cash fund not found")

    petty_code = str(fund["account_code"])
    accts = await account_ids_by_code(db, tenant["id"], (petty_code, "115111"))
    petty_id = accts[petty_code]
    cur_bal = await get_account_posted_base_balance(db, tenant_id=tenant["id"], account_id=petty_id)
    imprest_limit = Decimal(str(fund["imprest_limit"])).quantize(POSTED_QUANT)

    subtotal = payload.subtotal_amount.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    tax_amt = Decimal("0.00")
    resolved_tax_code: str | None = None
    if payload.voucher_type == "EXPENSE" and payload.tax_code and payload.tax_code.strip():
        resolved_tax_code, rate_pct, is_exempt = await resolve_effective_tax_rate(
            db,
            tenant_id=tenant["id"],
            tax_code=payload.tax_code,
            as_of_date=payload.voucher_date,
            expected_type="VAT",
        )
        if not is_exempt and rate_pct > 0:
            tax_amt = (subtotal * rate_pct / Decimal("100")).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    total = (subtotal + tax_amt).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

    if payload.voucher_type in {"ESTABLISH", "REPLENISH"}:
        src_code = (payload.funding_account_code or "111111").strip()
        if src_code == petty_code or src_code not in TREASURY_GUARDED_CODES:
            raise HTTPException(status_code=422, detail="Invalid funding treasury account code")
        if (cur_bal + total) > imprest_limit:
            raise HTTPException(
                status_code=409,
                detail=f"Petty cash {payload.voucher_type} exceeds imprest limit ({cur_bal} + {total} > {imprest_limit})",
            )
        je_lines = [
            {"account_id": petty_id, "debit": total, "credit": Decimal("0.00")},
            {"account_code": src_code, "debit": Decimal("0.00"), "credit": total},
        ]
        exp_code = None
    else:
        exp_code = (payload.expense_account_code or "611111").strip()
        src_code = None
        if cur_bal < total:
            raise HTTPException(
                status_code=409,
                detail=f"Insufficient petty cash balance ({cur_bal} < {total})",
            )
        je_lines = [{"account_code": exp_code, "debit": subtotal, "credit": Decimal("0.00")}]
        if tax_amt > Decimal("0.00"):
            je_lines.append({"account_id": accts["115111"], "debit": tax_amt, "credit": Decimal("0.00")})
        je_lines.append({"account_id": petty_id, "debit": Decimal("0.00"), "credit": total})

    vid = uuid.uuid4()
    vnum = f"PCV-{uuid.uuid4().hex[:8].upper()}"
    jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=payload.voucher_date,
        currency=str(fund["currency_code"]),
        description=f"Petty Cash {payload.voucher_type} {vnum}: {payload.description.strip()}",
        lines=je_lines,
        status_target="posted",
        allow_control_accounts=False,
        source_type="petty_cash_voucher",
        source_id=str(vid),
        idempotency_key=f"pcv:{vid}",
    )
    await db.execute(
        text(
            """
            INSERT INTO petty_cash_vouchers (
                id, tenant_id, fund_id, voucher_number, voucher_type, voucher_date,
                payee_or_source, expense_account_code, funding_account_code, tax_code,
                subtotal_amount, tax_amount, total_amount, currency_code,
                fx_rate_to_base, base_total_amount, description, journal_entry_id, created_by
            )
            VALUES (
                :id, :tid, :fid, :vnum, :vtype, :vdt,
                :payee, :exp, :fund_src, :tcode,
                :sub, :tax, :tot, :curr,
                1.00000000, :tot, :desc, :jid, :actor
            )
            """
        ),
        {
            "id": vid,
            "tid": tenant["id"],
            "fid": fid,
            "vnum": vnum,
            "vtype": payload.voucher_type,
            "vdt": payload.voucher_date,
            "payee": payload.payee_or_source.strip(),
            "exp": exp_code,
            "fund_src": src_code,
            "tcode": resolved_tax_code,
            "sub": subtotal,
            "tax": tax_amt,
            "tot": total,
            "curr": str(fund["currency_code"]),
            "desc": payload.description.strip(),
            "jid": jid,
            "actor": auth.actor_id,
        },
    )
    await db.commit()
    vouchers = await list_petty_cash_vouchers(tenant_slug, auth, db)
    return next(v for v in vouchers if v["id"] == str(vid))
