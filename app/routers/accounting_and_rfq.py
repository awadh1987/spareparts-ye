from __future__ import annotations

import csv
import hashlib
import io
import secrets
import uuid
from collections.abc import Mapping
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    PostingEngine,
    account_ids_by_code,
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
from app.statement_exports import ExportColumn, export_statement_response

router = APIRouter(prefix="/api/v1", tags=["accounting-and-rfq"])
MAX_AMOUNT = Decimal("999999999999.99")
MAX_QTY = Decimal("999999999.999")


class AccountCreateIn(BaseModel):
    code: str = Field(pattern=r"^[1-6][0-9]{5}([0-9]{2})?$", min_length=6, max_length=24)
    parent_code: str | None = Field(default=None, max_length=24)
    level: int | None = Field(default=None, ge=1, le=6)
    name_en: str = Field(min_length=1, max_length=120)
    name_ar: str = Field(min_length=1, max_length=120)
    category: Literal["asset", "liability", "equity", "revenue", "cogs", "expense"]
    normal_balance: Literal["debit", "credit"]
    is_postable: bool = True
    is_control_account: bool = False


class AccountOut(BaseModel):
    id: str
    code: str
    parent_code: str | None = None
    level: int = 6
    name_en: str
    name_ar: str
    category: Literal["asset", "liability", "equity", "revenue", "cogs", "expense"]
    normal_balance: Literal["debit", "credit"]
    account_nature: Literal["DEBIT", "CREDIT"] = "DEBIT"
    is_system: bool
    is_active: bool
    is_postable: bool = True
    is_control_account: bool = False
    subledger_type: str | None = None
    partner_ref: str | None = None
    legacy_code: str | None = None


class SubledgerProvisionIn(BaseModel):
    subledger_type: Literal["customer", "vendor"]
    partner_ref: str = Field(min_length=1, max_length=120)
    name_en: str = Field(min_length=1, max_length=120)
    name_ar: str = Field(min_length=1, max_length=120)


class JournalLineIn(BaseModel):
    account_id: str | None = None
    account_code: str | None = None
    cost_center_id: str | None = None
    cost_center_code: str | None = Field(default=None, max_length=32)
    debit: Decimal = Field(default=Decimal("0"), ge=0, le=MAX_AMOUNT, allow_inf_nan=False)
    credit: Decimal = Field(default=Decimal("0"), ge=0, le=MAX_AMOUNT, allow_inf_nan=False)
    description: str | None = Field(default=None, max_length=240)

    @model_validator(mode="after")
    def require_account_ref(self) -> JournalLineIn:
        if not (self.account_id and self.account_id.strip()) and not (
            self.account_code and self.account_code.strip()
        ):
            raise ValueError("Either account_id or account_code must be provided")
        return self


class JournalLineOut(BaseModel):
    account_id: str
    account_code: str
    account_name_en: str
    account_name_ar: str
    cost_center_id: str | None = None
    cost_center_code: str | None = None
    description: str | None
    debit: str
    credit: str
    base_debit: str = "0.00"
    base_credit: str = "0.00"


class JournalCreateIn(BaseModel):
    entry_date: date
    currency: str = Field(default="YER", max_length=8)
    description: str = Field(min_length=1, max_length=300)
    lines: list[JournalLineIn] = Field(min_length=2, max_length=100)
    counterparty_type: Literal["client", "vendor"] | None = None
    counterparty_ref: str | None = Field(default=None, max_length=120)
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=120)
    mode: Literal["draft", "submit", "direct_post"] = "direct_post"

    @model_validator(mode="after")
    def require_counterparty_pair(self) -> JournalCreateIn:
        if (self.counterparty_type is None) != (self.counterparty_ref is None):
            raise ValueError("counterparty_type and counterparty_ref must be supplied together")
        if self.counterparty_ref is not None and not self.counterparty_ref.strip():
            raise ValueError("counterparty_ref must not be blank")
        if not self.description.strip():
            raise ValueError("description must not be blank")
        return self


class JournalOut(BaseModel):
    id: str
    entry_number: str
    entry_date: str
    currency: str
    base_currency_code: str = "YER"
    fx_rate_to_base: str = "1.00000000"
    fx_rate_captured_at: str | None = None
    revalued_currency: str | None = None
    description: str
    status: str = "posted"
    source_type: str | None
    source_id: str | None
    counterparty_type: str | None
    counterparty_ref: str | None
    reverses_entry_id: str | None
    is_reversed: bool = False
    created_by: str | None = None
    created_at: str | None = None
    submitted_by: str | None = None
    submitted_at: str | None = None
    approved_by: str | None = None
    approved_at: str | None = None
    rejected_by: str | None = None
    rejected_at: str | None = None
    rejection_reason: str | None = None
    posted_by: str | None = None
    posted_at: str | None = None
    lines: list[JournalLineOut]
    debit_total: str
    credit_total: str
    base_debit_total: str = "0.00"
    base_credit_total: str = "0.00"


class RejectJournalIn(BaseModel):
    reason: str = Field(min_length=2, max_length=300)


class ReverseJournalIn(BaseModel):
    entry_date: date
    description: str | None = Field(default=None, max_length=300)


class AccountingSettingsIn(BaseModel):
    period_lock_date: date | None
    default_sales_tax_code: str | None = Field(default=None, max_length=32)
    default_purchase_tax_code: str | None = Field(default=None, max_length=32)


class PeriodCreateIn(BaseModel):
    starts_on: date
    ends_on: date

    @model_validator(mode="after")
    def valid_range(self) -> PeriodCreateIn:
        if self.ends_on < self.starts_on:
            raise ValueError("ends_on must not precede starts_on")
        return self


class PeriodOut(BaseModel):
    id: str
    starts_on: str
    ends_on: str
    status: str
    period_code: str | None = None
    locked_at: str | None
    locked_by: str | None


class PeriodStatusIn(BaseModel):
    status: Literal["open", "locked"]
    reopen_reason: str | None = Field(default=None, max_length=500)


class RfqCreateIn(BaseModel):
    customer_name: str | None = Field(default=None, max_length=160)
    customer_phone: str | None = Field(default=None, max_length=64)
    part_name: str = Field(min_length=2, max_length=220)
    requested_qty: Decimal = Field(default=Decimal("1"), gt=0, le=MAX_QTY, allow_inf_nan=False)
    requested_sku: str | None = Field(default=None, max_length=64)
    requested_oem: str | None = Field(default=None, max_length=96)
    interchange_number: str | None = Field(default=None, max_length=96)
    vin: str | None = Field(default=None, max_length=64)
    generator_kva: Decimal | None = Field(
        default=None, gt=0, le=Decimal("9999999"), allow_inf_nan=False
    )
    vertical: str | None = Field(default=None, max_length=64)
    condition_grade: str | None = Field(default=None, max_length=24)
    notes: str | None = Field(default=None, max_length=2000)


class RfqPublicOut(BaseModel):
    id: str
    tenant_slug: str
    request_number: str
    part_name: str
    requested_qty: str
    requested_sku: str | None
    requested_oem: str | None
    interchange_number: str | None
    generator_kva: str | None
    status: str
    quote_amount: str | None
    quote_currency: str | None
    quote_notes: str | None
    created_at: str
    access_token: str | None = None


class RfqStaffOut(RfqPublicOut):
    customer_name: str | None
    customer_phone: str | None
    vin: str | None
    vertical: str | None
    condition_grade: str | None
    notes: str | None
    linked_order_id: str | None
    reviewed_by: str | None
    reviewed_at: str | None
    base_currency_code: str | None = None
    fx_rate_to_base: str | None = None
    base_quote_amount: str | None = None


class RfqReviewIn(BaseModel):
    status: Literal["quoted", "rejected", "closed"]
    quote_amount: Decimal | None = Field(default=None, ge=0, le=MAX_AMOUNT, allow_inf_nan=False)
    quote_currency: str | None = Field(default=None, max_length=8)
    quote_notes: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def validate_quote(self) -> RfqReviewIn:
        if self.status == "quoted" and self.quote_amount is None:
            raise ValueError("quote_amount is required when quoting an RFQ")
        if self.status != "quoted" and self.quote_amount is not None:
            raise ValueError("quote_amount is only valid for a quoted RFQ")
        if self.status == "rejected" and not (self.quote_notes or "").strip():
            raise ValueError("quote_notes is required when rejecting an RFQ")
        if self.status == "quoted" and self.quote_currency is None:
            raise ValueError("quote_currency is required when quoting an RFQ")
        if self.status != "quoted" and self.quote_currency is not None:
            raise ValueError("quote_currency is only valid for a quoted RFQ")
        return self


def _uuid(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"Invalid {label}") from exc


async def _tenant_by_slug(db: AsyncSession, slug: str) -> Mapping[str, object]:
    clean = validate_tenant_slug(slug)
    row = (
        (
            await db.execute(
                text("SELECT id, slug FROM tenants WHERE slug = :slug AND is_active = TRUE"),
                {"slug": clean},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return row


async def _staff_tenant(db: AsyncSession, slug: str) -> Mapping[str, object]:
    return await _tenant_by_slug(db, slug)


def _format_timestamp(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


async def _journal_out(db: AsyncSession, tenant_id: object, entry_id: object) -> JournalOut:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT e.id::text AS id, e.entry_number, e.entry_date::text AS entry_date,
                           e.currency,
                           COALESCE(e.base_currency_code, 'YER') AS base_currency_code,
                           COALESCE(e.fx_rate_to_base, 1.00000000)::numeric(18,8)::text AS fx_rate_to_base,
                           e.fx_rate_captured_at,
                           e.revalued_currency,
                           e.description, e.status, e.source_type, e.source_id,
                           e.counterparty_type, e.counterparty_ref,
                           e.reverses_entry_id::text AS reverses_entry_id,
                           EXISTS(
                               SELECT 1 FROM accounting_journal_entries rev
                               WHERE rev.tenant_id = e.tenant_id AND rev.reverses_entry_id = e.id
                           ) AS is_reversed,
                           e.created_by, e.created_at,
                           e.submitted_by, e.submitted_at,
                           e.approved_by, e.approved_at,
                           e.rejected_by, e.rejected_at, e.rejection_reason,
                           e.posted_by, e.posted_at
                    FROM accounting_journal_entries e
                    WHERE e.tenant_id = :tenant_id AND e.id = :entry_id
                    """
                ),
                {"tenant_id": tenant_id, "entry_id": entry_id},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Journal entry not found")
    lines = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.id::text AS account_id, a.code AS account_code,
                           a.name_en AS account_name_en, a.name_ar AS account_name_ar,
                           l.cost_center_id::text AS cost_center_id,
                           cc.code AS cost_center_code,
                           l.description, l.debit::text AS debit, l.credit::text AS credit,
                           COALESCE(l.base_debit, l.debit)::text AS base_debit,
                           COALESCE(l.base_credit, l.credit)::text AS base_credit
                    FROM accounting_journal_lines l
                    JOIN accounting_accounts a
                      ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    LEFT JOIN cost_centers cc
                      ON cc.tenant_id = l.tenant_id AND cc.id = l.cost_center_id
                    WHERE l.tenant_id = :tenant_id AND l.journal_entry_id = :entry_id
                    ORDER BY l.id
                    """
                ),
                {"tenant_id": tenant_id, "entry_id": entry_id},
            )
        )
        .mappings()
        .all()
    )
    debit = sum((Decimal(line["debit"]) for line in lines), Decimal("0"))
    credit = sum((Decimal(line["credit"]) for line in lines), Decimal("0"))
    base_debit = sum((Decimal(line["base_debit"]) for line in lines), Decimal("0"))
    base_credit = sum((Decimal(line["base_credit"]) for line in lines), Decimal("0"))
    return JournalOut(
        **{
            **row,
            "fx_rate_captured_at": _format_timestamp(row["fx_rate_captured_at"]),
            "created_at": _format_timestamp(row["created_at"]),
            "submitted_at": _format_timestamp(row["submitted_at"]),
            "approved_at": _format_timestamp(row["approved_at"]),
            "rejected_at": _format_timestamp(row["rejected_at"]),
            "posted_at": _format_timestamp(row["posted_at"]),
        },
        lines=[JournalLineOut(**line) for line in lines],
        debit_total=str(debit),
        credit_total=str(credit),
        base_debit_total=str(base_debit),
        base_credit_total=str(base_credit),
    )


@router.get("/accounting/accounts", response_model=list[AccountOut])
async def list_accounts(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[AccountOut]:
    tenant = await _staff_tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, code, parent_code, level, name_en, name_ar, category,
                           normal_balance, account_nature, is_system, is_active,
                           is_postable, is_control_account, subledger_type, partner_ref, legacy_code
                    FROM accounting_accounts WHERE tenant_id = :tenant_id
                    ORDER BY code
                    """
                ),
                {"tenant_id": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    await db.commit()
    return [AccountOut(**row) for row in rows]


@router.get("/accounting/coa-tree")
async def get_coa_tree(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    accounts = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.id::text AS id, a.code, a.parent_code, a.level,
                           a.name_en, a.name_ar, a.category, a.normal_balance, a.account_nature,
                           a.is_system, a.is_active, a.is_postable, a.is_control_account,
                           a.subledger_type, a.partner_ref, a.legacy_code,
                           COALESCE(SUM(l.debit) FILTER (WHERE e.status = 'posted'), 0)::numeric(14,2) AS direct_debit,
                           COALESCE(SUM(l.credit) FILTER (WHERE e.status = 'posted'), 0)::numeric(14,2) AS direct_credit
                    FROM accounting_accounts a
                    LEFT JOIN accounting_journal_lines l
                      ON l.tenant_id = a.tenant_id AND l.account_id = a.id
                    LEFT JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                    WHERE a.tenant_id = :tenant_id
                    GROUP BY a.id
                    ORDER BY a.code
                    """
                ),
                {"tenant_id": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    await db.commit()

    children: dict[str | None, list[str]] = {}
    node_map: dict[str, dict[str, object]] = {}
    for row in accounts:
        code = str(row["code"])
        parent = str(row["parent_code"]) if row["parent_code"] else None
        children.setdefault(parent, []).append(code)
        node_map[code] = {
            **row,
            "direct_debit": Decimal(str(row["direct_debit"])),
            "direct_credit": Decimal(str(row["direct_credit"])),
        }

    roll_cache: dict[str, tuple[Decimal, Decimal]] = {}

    def rollup(code: str) -> tuple[Decimal, Decimal]:
        if code in roll_cache:
            return roll_cache[code]
        n = node_map[code]
        dr = Decimal(str(n["direct_debit"]))
        cr = Decimal(str(n["direct_credit"]))
        for child_code in children.get(code, []):
            cdr, ccr = rollup(child_code)
            dr += cdr
            cr += ccr
        roll_cache[code] = (dr, cr)
        return dr, cr

    total_dr = Decimal("0.00")
    total_cr = Decimal("0.00")
    result_nodes = []
    for row in accounts:
        code = str(row["code"])
        n = node_map[code]
        dr, cr = rollup(code)
        total_dr += Decimal(str(n["direct_debit"]))
        total_cr += Decimal(str(n["direct_credit"]))
        net = dr - cr if str(n["account_nature"]) == "DEBIT" else cr - dr
        result_nodes.append(
            {
                **row,
                "direct_debit": f"{n['direct_debit']:.2f}",
                "direct_credit": f"{n['direct_credit']:.2f}",
                "rolled_debit": f"{dr:.2f}",
                "rolled_credit": f"{cr:.2f}",
                "net_balance": f"{net:.2f}",
                "children_count": len(children.get(code, [])),
            }
        )
    return {
        "tenant_slug": tenant["slug"],
        "total_debit": f"{total_dr:.2f}",
        "total_credit": f"{total_cr:.2f}",
        "is_balanced": total_dr == total_cr,
        "nodes": result_nodes,
    }


@router.post("/accounting/subledgers/provision", response_model=AccountOut, status_code=201)
async def provision_partner_subledger(
    payload: SubledgerProvisionIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AccountOut:
    tenant = await _staff_tenant(db, tenant_slug)
    row = await provision_subledger_account(
        db,
        tenant_id=tenant["id"],
        subledger_type=payload.subledger_type,
        partner_ref=payload.partner_ref,
        name_en=payload.name_en,
        name_ar=payload.name_ar,
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="accounting_account",
        entity_id=str(row["id"]),
        action="subledger_provisioned",
        actor=auth.actor_id,
        notes=f"{payload.subledger_type}:{payload.partner_ref}",
        details={"code": row["code"], "parent_code": row["parent_code"]},
    )
    await db.commit()
    return AccountOut(**row)


@router.post("/accounting/accounts", response_model=AccountOut, status_code=201)
async def create_account(
    payload: AccountCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AccountOut:
    tenant = await _staff_tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    parent_code = (payload.parent_code or "").strip() or None
    if parent_code:
        parent = (
            (
                await db.execute(
                    text(
                        """
                        SELECT code, level, category, normal_balance, is_postable, is_control_account
                        FROM accounting_accounts
                        WHERE tenant_id = :tenant_id AND code = :code
                        """
                    ),
                    {"tenant_id": tenant["id"], "code": parent_code},
                )
            )
            .mappings()
            .first()
        )
        if not parent:
            raise HTTPException(status_code=422, detail=f"Parent COA-6 account {parent_code} not found")
        if int(parent["level"]) >= 6:
            raise HTTPException(status_code=422, detail="Cannot create child account under a Level-6 leaf")
        resolved_level = payload.level or min(6, int(parent["level"]) + 1)
    else:
        resolved_level = payload.level or 6
        if resolved_level > 1:
            prefix_guess = f"{payload.code[0]}10000" if resolved_level >= 3 else f"{payload.code[0]}00000"
            if prefix_guess != payload.code:
                parent_code = prefix_guess
    if resolved_level > 1 and not parent_code:
        raise HTTPException(status_code=422, detail="parent_code is required for Level 2–6 COA-6 accounts")

    account_nature = payload.normal_balance.upper()
    try:
        row = (
            (
                await db.execute(
                    text(
                        """
                        INSERT INTO accounting_accounts (
                            tenant_id, code, parent_code, level, name_en, name_ar,
                            category, normal_balance, account_nature,
                            is_postable, is_control_account
                        )
                        VALUES (
                            :tenant_id, :code, :parent_code, :level, :name_en, :name_ar,
                            :category, :normal_balance, :account_nature,
                            :is_postable, :is_control_account
                        )
                        RETURNING id::text AS id, code, parent_code, level, name_en, name_ar,
                                  category, normal_balance, account_nature, is_system, is_active,
                                  is_postable, is_control_account, subledger_type, partner_ref, legacy_code
                        """
                    ),
                    {
                        "tenant_id": tenant["id"],
                        "code": payload.code.strip(),
                        "parent_code": parent_code,
                        "level": resolved_level,
                        "name_en": payload.name_en.strip(),
                        "name_ar": payload.name_ar.strip(),
                        "category": payload.category,
                        "normal_balance": payload.normal_balance,
                        "account_nature": account_nature,
                        "is_postable": payload.is_postable,
                        "is_control_account": payload.is_control_account,
                    },
                )
            )
            .mappings()
            .one()
        )
    except IntegrityError as exc:
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if constraint == "uq_accounting_accounts_tenant_code":
            raise HTTPException(status_code=409, detail="Account code already exists") from exc
        raise
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="accounting_account",
        entity_id=row["id"],
        action="account_created",
        actor=auth.actor_id,
        notes=payload.name_en,
        details=payload.model_dump(),
    )
    await db.commit()
    return AccountOut(**row)


@router.post("/accounting/journals", response_model=JournalOut, status_code=201)
async def create_journal(
    payload: JournalCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JournalOut:
    tenant = await _staff_tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    status_target: Literal["draft", "pending_approval", "posted"] = (
        "draft"
        if payload.mode == "draft"
        else "pending_approval"
        if payload.mode == "submit"
        else "posted"
    )
    entry_id = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=payload.entry_date,
        currency=validate_currency(payload.currency),
        description=payload.description.strip(),
        lines=[line.model_dump() for line in payload.lines],
        status_target=status_target,
        allow_control_accounts=False,
        source_type="manual" if status_target != "posted" else None,
        counterparty_type=payload.counterparty_type,
        counterparty_ref=payload.counterparty_ref.strip() if payload.counterparty_ref else None,
        idempotency_key=payload.idempotency_key,
    )
    await db.commit()
    return await _journal_out(db, tenant["id"], entry_id)


@router.get("/accounting/journals", response_model=list[JournalOut])
async def list_journals(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    from_date: date | None = None,
    to_date: date | None = None,
    status_filter: str | None = Query(default=None, alias="status"),
    limit: int = Query(default=100, ge=1, le=500),
) -> list[JournalOut]:
    tenant = await _staff_tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT id FROM accounting_journal_entries
                    WHERE tenant_id = :tenant_id
                      AND (CAST(:from_date AS DATE) IS NULL OR entry_date >= :from_date)
                      AND (CAST(:to_date AS DATE) IS NULL OR entry_date <= :to_date)
                      AND (CAST(:status_filter AS VARCHAR) IS NULL OR status = :status_filter)
                    ORDER BY entry_date DESC, COALESCE(posted_at, created_at) DESC LIMIT :limit
                    """
                ),
                {
                    "tenant_id": tenant["id"],
                    "from_date": from_date,
                    "to_date": to_date,
                    "status_filter": status_filter,
                    "limit": limit,
                },
            )
        )
        .mappings()
        .all()
    )
    return [await _journal_out(db, tenant["id"], row["id"]) for row in rows]


@router.post("/accounting/journals/{entry_id}/submit", response_model=JournalOut)
async def submit_journal(
    entry_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JournalOut:
    tenant = await _staff_tenant(db, tenant_slug)
    jid = await PostingEngine.submit_journal(
        db,
        tenant_id=tenant["id"],
        entry_id=_uuid(entry_id, "journal entry ID"),
        actor=auth.actor_id,
    )
    await db.commit()
    return await _journal_out(db, tenant["id"], jid)


@router.post("/accounting/journals/{entry_id}/approve", response_model=JournalOut)
async def approve_journal(
    entry_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JournalOut:
    tenant = await _staff_tenant(db, tenant_slug)
    jid = await PostingEngine.approve_and_post_journal(
        db,
        tenant_id=tenant["id"],
        entry_id=_uuid(entry_id, "journal entry ID"),
        actor=auth.actor_id,
    )
    await db.commit()
    return await _journal_out(db, tenant["id"], jid)


@router.post("/accounting/journals/{entry_id}/reject", response_model=JournalOut)
async def reject_journal(
    entry_id: str,
    payload: RejectJournalIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JournalOut:
    tenant = await _staff_tenant(db, tenant_slug)
    jid = await PostingEngine.reject_journal(
        db,
        tenant_id=tenant["id"],
        entry_id=_uuid(entry_id, "journal entry ID"),
        actor=auth.actor_id,
        reason=payload.reason,
    )
    await db.commit()
    return await _journal_out(db, tenant["id"], jid)


@router.post("/accounting/journals/{entry_id}/reverse", response_model=JournalOut, status_code=201)
async def reverse_journal(
    entry_id: str,
    payload: ReverseJournalIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JournalOut:
    tenant = await _staff_tenant(db, tenant_slug)
    entry = await PostingEngine.reverse_journal(
        db,
        tenant_id=tenant["id"],
        entry_id=_uuid(entry_id, "journal entry ID"),
        actor=auth.actor_id,
        entry_date=payload.entry_date,
        description=payload.description,
    )
    await db.commit()
    return await _journal_out(db, tenant["id"], entry)


@router.get("/accounting/trial-balance")
async def trial_balance(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    as_of: date | None = None,
    post_close: bool = True,
) -> dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.id::text AS account_id, a.code, a.name_en, a.name_ar,
                           a.category, a.normal_balance, e.currency,
                           COALESCE(SUM(l.debit) FILTER (WHERE e.id IS NOT NULL), 0)::numeric(14,2)::text AS debit,
                           COALESCE(SUM(l.credit) FILTER (WHERE e.id IS NOT NULL), 0)::numeric(14,2)::text AS credit,
                           COALESCE(SUM(l.base_debit) FILTER (WHERE e.id IS NOT NULL), 0)::numeric(14,2)::text AS base_debit,
                           COALESCE(SUM(l.base_credit) FILTER (WHERE e.id IS NOT NULL), 0)::numeric(14,2)::text AS base_credit
                    FROM accounting_accounts a
                    LEFT JOIN accounting_journal_lines l
                      ON l.tenant_id = a.tenant_id AND l.account_id = a.id
                    LEFT JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                     AND e.status = 'posted'
                     AND (CAST(:as_of AS DATE) IS NULL OR e.entry_date <= :as_of)
                     AND (:post_close = TRUE OR COALESCE(e.source_type, '') <> 'year_end_close')
                    WHERE a.tenant_id = :tenant_id AND a.is_active = TRUE
                      AND a.is_postable = TRUE
                    GROUP BY a.id, a.code, a.name_en, a.name_ar, a.category, a.normal_balance, e.currency
                    ORDER BY a.code, e.currency
                    """
                ),
                {"tenant_id": tenant["id"], "as_of": as_of, "post_close": post_close},
            )
        )
        .mappings()
        .all()
    )
    accounts = []
    totals: dict[str, dict[str, Decimal]] = {}
    func_debit = Decimal("0.00")
    func_credit = Decimal("0.00")
    for row in rows:
        debit, credit = Decimal(row["debit"]), Decimal(row["credit"])
        base_dr, base_cr = Decimal(row["base_debit"]), Decimal(row["base_credit"])
        func_debit += base_dr
        func_credit += base_cr
        currency = str(row["currency"] or base_curr)
        currency_totals = totals.setdefault(
            currency, {"debit": Decimal("0"), "credit": Decimal("0")}
        )
        currency_totals["debit"] += debit
        currency_totals["credit"] += credit
        accounts.append(
            {
                **row,
                "balance": str(debit - credit),
                "base_balance": str(base_dr - base_cr),
            }
        )
    await db.commit()
    return {
        "tenant_slug": tenant["slug"],
        "as_of": as_of.isoformat() if as_of else None,
        "base_currency_code": base_curr,
        "accounts": accounts,
        "totals_by_currency": {
            currency: {key: str(value) for key, value in values.items()}
            for currency, values in totals.items()
        },
        "functional_totals": {
            "base_currency": base_curr,
            "debit": f"{func_debit:.2f}",
            "credit": f"{func_credit:.2f}",
            "is_balanced": func_debit == func_credit,
        },
    }


class FXRateCreateIn(BaseModel):
    from_currency: str = Field(min_length=3, max_length=8)
    to_currency: str = Field(min_length=3, max_length=8)
    rate: Decimal = Field(gt=Decimal("0"), le=Decimal("999999999.99999999"), allow_inf_nan=False)
    effective_at: datetime | None = None
    source: str = Field(default="manual_treasury", min_length=2, max_length=40)


class FXRateOut(BaseModel):
    id: str
    tenant_id: str | None
    from_currency: str
    to_currency: str
    rate: str
    effective_at: str
    source: str
    created_by: str | None
    created_at: str


class FXRevaluationIn(BaseModel):
    valuation_date: date


class TreasuryTransferIn(BaseModel):
    from_account_code: str = Field(min_length=4, max_length=24)
    to_account_code: str = Field(min_length=4, max_length=24)
    amount: Decimal = Field(gt=Decimal("0"), le=MAX_AMOUNT, allow_inf_nan=False)
    currency: str = Field(default="YER", max_length=8)
    entry_date: date
    description: str = Field(min_length=2, max_length=300)
    fx_rate_to_base: Decimal | None = Field(default=None, gt=Decimal("0"), allow_inf_nan=False)
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=120)


@router.get("/accounting/fx-rates", response_model=list[FXRateOut])
async def list_fx_rates(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    from_currency: str | None = None,
    to_currency: str | None = None,
    limit: int = Query(default=100, ge=1, le=500),
) -> list[FXRateOut]:
    tenant = await _staff_tenant(db, tenant_slug)
    fc = validate_currency(from_currency) if from_currency else None
    tc = validate_currency(to_currency) if to_currency else None
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, tenant_id::text AS tenant_id,
                           from_currency, to_currency, rate::numeric(18,8)::text AS rate,
                           effective_at, source, created_by, created_at
                    FROM fx_rates
                    WHERE (tenant_id = :tid OR tenant_id IS NULL)
                      AND (CAST(:fc AS VARCHAR) IS NULL OR from_currency = :fc)
                      AND (CAST(:tc AS VARCHAR) IS NULL OR to_currency = :tc)
                    ORDER BY effective_at DESC, created_at DESC
                    LIMIT :limit
                    """
                ),
                {"tid": tenant["id"], "fc": fc, "tc": tc, "limit": limit},
            )
        )
        .mappings()
        .all()
    )
    return [
        FXRateOut(
            **{
                **row,
                "effective_at": row["effective_at"].isoformat(),
                "created_at": row["created_at"].isoformat(),
            }
        )
        for row in rows
    ]


@router.post("/accounting/fx-rates", response_model=FXRateOut, status_code=201)
async def create_fx_rate(
    payload: FXRateCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> FXRateOut:
    tenant = await _staff_tenant(db, tenant_slug)
    fc = validate_currency(payload.from_currency)
    tc = validate_currency(payload.to_currency)
    if fc == tc:
        raise HTTPException(status_code=422, detail="from_currency and to_currency must differ")
    eff_at = payload.effective_at or datetime.now(UTC)
    if eff_at.tzinfo is None:
        eff_at = eff_at.replace(tzinfo=UTC)
    row = (
        (
            await db.execute(
                text(
                    """
                    INSERT INTO fx_rates (
                        tenant_id, from_currency, to_currency, rate, effective_at, source, created_by
                    )
                    VALUES (:tid, :fc, :tc, :rate, :eff_at, :source, :actor)
                    RETURNING id::text AS id, tenant_id::text AS tenant_id,
                              from_currency, to_currency, rate::numeric(18,8)::text AS rate,
                              effective_at, source, created_by, created_at
                    """
                ),
                {
                    "tid": tenant["id"],
                    "fc": fc,
                    "tc": tc,
                    "rate": payload.rate.quantize(Decimal("0.00000001"), rounding=ROUND_HALF_UP),
                    "eff_at": eff_at,
                    "source": payload.source.strip(),
                    "actor": auth.actor_id[:120],
                },
            )
        )
        .mappings()
        .one()
    )
    await db.commit()
    return FXRateOut(
        **{
            **row,
            "effective_at": row["effective_at"].isoformat(),
            "created_at": row["created_at"].isoformat(),
        }
    )


@router.post("/accounting/fx-revaluation")
async def run_fx_revaluation(
    payload: FXRevaluationIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    res = await PostingEngine.run_period_end_fx_revaluation(
        db,
        tenant_id=tenant["id"],
        valuation_date=payload.valuation_date,
        actor=auth.actor_id,
    )
    await db.commit()
    return res


@router.get("/accounting/fx-revaluations")
async def list_fx_revaluations(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[dict[str, object]]:
    tenant = await _staff_tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, valuation_date::text AS valuation_date,
                           base_currency_code, journal_entry_id::text AS journal_entry_id,
                           revalued_accounts_count, net_gain_loss_base::text AS net_gain_loss_base,
                           details_json, created_by, created_at
                    FROM fx_revaluation_runs
                    WHERE tenant_id = :tid
                    ORDER BY valuation_date DESC, created_at DESC
                    LIMIT 100
                    """
                ),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    return [
        {**row, "created_at": _format_timestamp(row["created_at"])}
        for row in rows
    ]


@router.post("/accounting/treasury-transfers", response_model=JournalOut, status_code=201)
async def create_treasury_transfer(
    payload: TreasuryTransferIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JournalOut:
    tenant = await _staff_tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    src_code = payload.from_account_code.strip()
    dst_code = payload.to_account_code.strip()
    if src_code == dst_code:
        raise HTTPException(status_code=422, detail="Source and destination accounts must differ")
    acc_map = await account_ids_by_code(db, tenant["id"], [src_code, dst_code])
    src_id = acc_map.get(src_code)
    dst_id = acc_map.get(dst_code)
    if not src_id or not dst_id:
        raise HTTPException(status_code=404, detail="Treasury account code not found in tenant COA")

    curr = validate_currency(payload.currency)
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    if payload.fx_rate_to_base is not None:
        fx_rate = payload.fx_rate_to_base.quantize(Decimal("0.00000001"), rounding=ROUND_HALF_UP)
        fx_at = datetime.now(UTC)
    elif curr == base_curr:
        fx_rate = Decimal("1.00000000")
        fx_at = datetime.now(UTC)
    else:
        fx_rate, fx_at, _ = await resolve_spot_fx_rate(
            db, tenant_id=tenant["id"], from_currency=curr, to_currency=base_curr
        )

    amt = payload.amount.quantize(Decimal("0.01"))
    amt_base = convert_money(amt, fx_rate)
    src_balance_base = await get_account_posted_base_balance(
        db, tenant_id=tenant["id"], account_id=src_id
    )
    if src_balance_base < amt_base:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "insufficient_treasury_balance",
                "available_base_balance": str(src_balance_base),
                "requested_base_amount": str(amt_base),
            },
        )

    jid = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=payload.entry_date,
        currency=curr,
        description=payload.description.strip(),
        lines=(
            {
                "account_id": str(dst_id),
                "debit": amt,
                "credit": Decimal("0.00"),
                "description": f"Treasury transfer from {src_code}",
            },
            {
                "account_id": str(src_id),
                "debit": Decimal("0.00"),
                "credit": amt,
                "description": f"Treasury transfer to {dst_code}",
            },
        ),
        status_target="posted",
        allow_control_accounts=False,
        source_type="treasury_transfer",
        source_id=f"{src_code}->{dst_code}:{uuid.uuid4()}",
        idempotency_key=payload.idempotency_key,
        fx_rate_to_base=fx_rate,
        fx_rate_captured_at=fx_at,
    )
    await db.commit()
    return await _journal_out(db, tenant["id"], jid)


@router.get("/accounting/settings")
async def get_accounting_settings(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    row = (
        (
            await db.execute(
                text(
                    "SELECT period_lock_date::text AS period_lock_date, updated_by, "
                    "default_sales_tax_code, default_purchase_tax_code "
                    "FROM tenant_accounting_settings WHERE tenant_id = :tenant_id"
                ),
                {"tenant_id": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    return {
        "period_lock_date": row["period_lock_date"] if row else None,
        "updated_by": row["updated_by"] if row else None,
        "default_sales_tax_code": row["default_sales_tax_code"] if row else None,
        "default_purchase_tax_code": row["default_purchase_tax_code"] if row else None,
    }


@router.put("/accounting/settings")
async def update_accounting_settings(
    payload: AccountingSettingsIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    sales_tc = payload.default_sales_tax_code.strip().upper() if payload.default_sales_tax_code and payload.default_sales_tax_code.strip() else None
    purch_tc = payload.default_purchase_tax_code.strip().upper() if payload.default_purchase_tax_code and payload.default_purchase_tax_code.strip() else None
    await db.execute(
        text(
            """
            INSERT INTO tenant_accounting_settings (
                tenant_id, period_lock_date, default_sales_tax_code, default_purchase_tax_code, updated_by
            )
            VALUES (:tenant_id, :period_lock_date, :sales_tc, :purch_tc, :actor)
            ON CONFLICT (tenant_id) DO UPDATE
              SET period_lock_date = EXCLUDED.period_lock_date,
                  default_sales_tax_code = COALESCE(:sales_tc, tenant_accounting_settings.default_sales_tax_code),
                  default_purchase_tax_code = COALESCE(:purch_tc, tenant_accounting_settings.default_purchase_tax_code),
                  updated_by = EXCLUDED.updated_by, updated_at = now()
            """
        ),
        {
            "tenant_id": tenant["id"],
            "period_lock_date": payload.period_lock_date,
            "sales_tc": sales_tc,
            "purch_tc": purch_tc,
            "actor": auth.actor_id,
        },
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="accounting_settings",
        entity_id=str(tenant["id"]),
        action="period_lock_date_updated",
        actor=auth.actor_id,
        notes=None,
        details={
            "period_lock_date": payload.period_lock_date.isoformat()
            if payload.period_lock_date
            else None,
            "default_sales_tax_code": sales_tc,
            "default_purchase_tax_code": purch_tc,
        },
    )
    await db.commit()
    return {
        "period_lock_date": payload.period_lock_date.isoformat()
        if payload.period_lock_date
        else None,
        "default_sales_tax_code": sales_tc,
        "default_purchase_tax_code": purch_tc,
    }


@router.get("/accounting/periods", response_model=list[PeriodOut])
async def list_accounting_periods(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[PeriodOut]:
    tenant = await _staff_tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, starts_on::text AS starts_on, ends_on::text AS ends_on,
                           status, period_code, locked_at, locked_by FROM accounting_periods
                    WHERE tenant_id = :tenant_id ORDER BY starts_on DESC
                    """
                ),
                {"tenant_id": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    return [PeriodOut(**{**row, "locked_at": _format_timestamp(row["locked_at"])}) for row in rows]


@router.post("/accounting/periods", response_model=PeriodOut, status_code=201)
async def create_accounting_period(
    payload: PeriodCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PeriodOut:
    tenant = await _staff_tenant(db, tenant_slug)
    try:
        row = (
            (
                await db.execute(
                    text(
                        """
                        INSERT INTO accounting_periods (tenant_id, starts_on, ends_on)
                        VALUES (:tenant_id, :starts_on, :ends_on)
                        RETURNING id::text AS id, starts_on::text AS starts_on,
                                  ends_on::text AS ends_on, status, period_code, locked_at, locked_by
                        """
                    ),
                    {"tenant_id": tenant["id"], **payload.model_dump()},
                )
            )
            .mappings()
            .first()
        )
    except IntegrityError as exc:
        orig = getattr(exc, "orig", None)
        sqlstate = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
        constraint = getattr(getattr(orig, "diag", None), "constraint_name", None)
        if constraint == "uq_accounting_period_range" or sqlstate == "23P01":
            raise HTTPException(
                status_code=409, detail="An accounting period already exists or overlaps this date range"
            ) from exc
        raise
    if not row:
        raise HTTPException(status_code=409, detail="An accounting period already exists")
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="accounting_period",
        entity_id=row["id"],
        action="period_created",
        actor=auth.actor_id,
        notes=None,
        details={
            "starts_on": payload.starts_on.isoformat(),
            "ends_on": payload.ends_on.isoformat(),
        },
    )
    await db.commit()
    return PeriodOut(**{**row, "locked_at": _format_timestamp(row["locked_at"])})


@router.patch("/accounting/periods/{period_id}", response_model=PeriodOut)
async def update_accounting_period(
    period_id: str,
    payload: PeriodStatusIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PeriodOut:
    tenant = await _staff_tenant(db, tenant_slug)
    pid = _uuid(period_id, "period ID")
    existing = (
        (
            await db.execute(
                text("SELECT status, fiscal_year_id FROM accounting_periods WHERE id = :pid AND tenant_id = :tid FOR UPDATE"),
                {"pid": pid, "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not existing:
        raise HTTPException(status_code=404, detail="Accounting period not found")
    if existing["status"] == "closed" and payload.status == "open":
        if not payload.reopen_reason or len(payload.reopen_reason.strip()) < 5:
            raise HTTPException(status_code=422, detail="reopen_reason (>= 5 chars) is required to reopen a closed period")
        if existing["fiscal_year_id"]:
            fy_st = await db.scalar(text("SELECT status FROM fiscal_years WHERE id = :id"), {"id": existing["fiscal_year_id"]})
            if fy_st == "closed":
                raise HTTPException(status_code=409, detail="Cannot reopen period in a closed fiscal year")

    row = (
        (
            await db.execute(
                text(
                    """
                    UPDATE accounting_periods
                    SET status = :period_status,
                        locked_at = CASE WHEN :is_locked THEN now() ELSE NULL END,
                        locked_by = CASE WHEN :is_locked THEN :actor ELSE NULL END,
                        reopened_at = CASE WHEN :is_open THEN now() ELSE reopened_at END,
                        reopened_by = CASE WHEN :is_open THEN :actor ELSE reopened_by END,
                        reopen_reason = COALESCE(:reason, reopen_reason)
                    WHERE id = :period_id AND tenant_id = :tenant_id
                    RETURNING id::text AS id, starts_on::text AS starts_on,
                              ends_on::text AS ends_on, status, period_code, locked_at, locked_by
                    """
                ),
                {
                    "period_status": payload.status,
                    "is_locked": payload.status == "locked",
                    "is_open": payload.status == "open",
                    "reason": payload.reopen_reason.strip() if payload.reopen_reason else None,
                    "period_id": pid,
                    "tenant_id": tenant["id"],
                    "actor": auth.actor_id,
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Accounting period not found")
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="accounting_period",
        entity_id=period_id,
        action=f"period_{payload.status}",
        actor=auth.actor_id,
        notes=None,
        details={"starts_on": row["starts_on"], "ends_on": row["ends_on"]},
    )
    await db.commit()
    return PeriodOut(**{**row, "locked_at": _format_timestamp(row["locked_at"])})


@router.get("/accounting/clients/{counterparty_ref}/statement", response_model=None)
async def client_statement(
    counterparty_ref: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    format: Literal["json", "csv", "xlsx", "pdf"] = Query(default="json"),
    lang: Literal["en", "ar"] = Query(default="en"),
) -> Response | dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    return await _counterparty_statement(db, tenant, "client", counterparty_ref, format, lang)


@router.get("/accounting/vendors/{counterparty_ref}/statement", response_model=None)
async def vendor_statement(
    counterparty_ref: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    format: Literal["json", "csv", "xlsx", "pdf"] = Query(default="json"),
    lang: Literal["en", "ar"] = Query(default="en"),
) -> Response | dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    return await _counterparty_statement(db, tenant, "vendor", counterparty_ref, format, lang)


async def _counterparty_statement(
    db: AsyncSession,
    tenant: Mapping[str, object],
    counterparty_type: Literal["client", "vendor"],
    counterparty_ref: str,
    format: Literal["json", "csv", "xlsx", "pdf"],
    lang: Literal["en", "ar"] = "en",
) -> Response | dict[str, object]:
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    lookup_refs = [counterparty_ref]
    if counterparty_type == "vendor":
        v_id = await db.scalar(
            text("SELECT id::text FROM vendors WHERE tenant_id = :tid AND code = :code LIMIT 1"),
            {"tid": tenant["id"], "code": counterparty_ref.strip().upper()},
        )
        if v_id and str(v_id) not in lookup_refs:
            lookup_refs.append(str(v_id))

    base_curr = await get_tenant_base_currency(db, tenant["id"])
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT e.id::text AS entry_id, e.entry_number, e.entry_date::text AS entry_date,
                           e.currency,
                           COALESCE(e.base_currency_code, :base_curr) AS base_currency_code,
                           COALESCE(e.fx_rate_to_base, 1.00000000)::numeric(18,8)::text AS fx_rate_to_base,
                           e.description, a.code AS account_code, a.name_en, a.name_ar,
                           l.debit::text AS debit, l.credit::text AS credit,
                           COALESCE(l.base_debit, l.debit)::text AS base_debit,
                           COALESCE(l.base_credit, l.credit)::text AS base_credit
                    FROM accounting_journal_entries e
                    JOIN accounting_journal_lines l ON l.tenant_id = e.tenant_id AND l.journal_entry_id = e.id
                    JOIN accounting_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE e.tenant_id = :tenant_id
                      AND e.status = 'posted'
                      AND e.counterparty_type = :counterparty_type
                      AND e.counterparty_ref = ANY(:counterparty_refs)
                    ORDER BY e.entry_date, e.posted_at, l.id
                    """
                ),
                {
                    "tenant_id": tenant["id"],
                    "base_curr": base_curr,
                    "counterparty_type": counterparty_type,
                    "counterparty_refs": lookup_refs,
                },
            )
        )
        .mappings()
        .all()
    )

    def _is_partner_account(code: str) -> bool:
        if counterparty_type == "client":
            return code.startswith("1121") or code == "212000"
        return code.startswith("2111") or code == "214112"

    # Group rows by entry_id preserving SQL order so offsetting non-partner legs
    # do not net balances to 0.00 (DEF-032) and intra-partner reclassifications
    # (e.g. 212000 -> 1121xxxx or 214112 -> 2111xxxx) emit one statement row.
    grouped_entries: dict[str, list[Mapping[str, object]]] = {}
    for row in rows:
        grouped_entries.setdefault(str(row["entry_id"]), []).append(row)

    running_base = Decimal("0.00")
    statement_rows: list[dict[str, object]] = []
    for eid, entry_rows in grouped_entries.items():
        partner_lines = [r for r in entry_rows if _is_partner_account(str(r["account_code"]))]
        if partner_lines:
            primary_prefix = "1121" if counterparty_type == "client" else "2111"
            primary = next(
                (r for r in partner_lines if str(r["account_code"]).startswith(primary_prefix)),
                partner_lines[0],
            )
            dr = sum((Decimal(str(r["debit"])) for r in partner_lines), Decimal("0.00"))
            cr = sum((Decimal(str(r["credit"])) for r in partner_lines), Decimal("0.00"))
            bdr = sum((Decimal(str(r["base_debit"])) for r in partner_lines), Decimal("0.00"))
            bcr = sum((Decimal(str(r["base_credit"])) for r in partner_lines), Decimal("0.00"))
            delta_base = (bdr - bcr) if counterparty_type == "client" else (bcr - bdr)
            running_base = (running_base + delta_base).quantize(Decimal("0.01"))
            statement_rows.append(
                {
                    **dict(primary),
                    "debit": f"{dr:.2f}",
                    "credit": f"{cr:.2f}",
                    "base_debit": f"{bdr:.2f}",
                    "base_credit": f"{bcr:.2f}",
                    "running_balance": f"{running_base:.2f}",
                    "is_memo_only": False,
                }
            )
        else:
            for row in entry_rows:
                statement_rows.append(
                    {
                        **dict(row),
                        "running_balance": f"{running_base:.2f}",
                        "is_memo_only": True,
                    }
                )

    if format in {"csv", "xlsx", "pdf"}:
        export_rows = [
            {
                "entry_number": r.get("entry_number") or "",
                "entry_date": str(r.get("entry_date") or ""),
                "currency": str(r.get("currency") or base_curr),
                "fx_rate_to_base": float(Decimal(str(r.get("fx_rate_to_base") or "1"))),
                "description": str(r.get("description") or ""),
                "account_code": str(r.get("account_code") or ""),
                "debit": Decimal(str(r.get("debit") or "0.00")),
                "credit": Decimal(str(r.get("credit") or "0.00")),
                "base_debit": Decimal(str(r.get("base_debit") or "0.00")),
                "base_credit": Decimal(str(r.get("base_credit") or "0.00")),
                "running_balance": Decimal(str(r.get("running_balance") or "0.00")),
            }
            for r in statement_rows
        ]
        total_bdr = sum((r["base_debit"] for r in export_rows), Decimal("0.00"))
        total_bcr = sum((r["base_credit"] for r in export_rows), Decimal("0.00"))
        is_client = counterparty_type == "client"
        return export_statement_response(
            fmt=format,
            filename_base=f"{counterparty_type}-statement-{counterparty_ref}",
            sheet_name="Statement" if lang == "en" else "كشف حساب",
            title_en=f"{'Customer' if is_client else 'Vendor'} Account Statement — {counterparty_ref}",
            title_ar=f"{'كشف حساب عميل' if is_client else 'كشف حساب مورد'} — {counterparty_ref}",
            entity_name_en=str(tenant.get("name") or tenant["slug"]),
            entity_name_ar=str(tenant.get("name_ar") or tenant.get("name") or tenant["slug"]),
            tenant_slug=str(tenant["slug"]),
            tax_or_cr=str(tenant.get("tax_id") or "") or None,
            period_label=f"Statement Ref: {counterparty_ref}",
            base_currency=base_curr,
            equilibrium_label=f"Closing Balance: {running_base:.2f} {base_curr}",
            columns=[
                ExportColumn("entry_number", "Entry #", "رقم القيد"),
                ExportColumn("entry_date", "Date", "التاريخ"),
                ExportColumn("account_code", "Account", "الحساب"),
                ExportColumn("currency", "CCY", "العملة"),
                ExportColumn("fx_rate_to_base", "FX Rate", "سعر الصرف", is_numeric=True),
                ExportColumn("description", "Description", "البيان"),
                ExportColumn("base_debit", f"Debit ({base_curr})", f"مدين ({base_curr})", is_numeric=True, sum_in_footer=True),
                ExportColumn("base_credit", f"Credit ({base_curr})", f"دائن ({base_curr})", is_numeric=True, sum_in_footer=True),
                ExportColumn("running_balance", f"Balance ({base_curr})", f"الرصيد ({base_curr})", is_numeric=True),
            ],
            rows=export_rows,
            totals_row={
                "entry_number": "TOTAL" if lang == "en" else "الإجمالي",
                "base_debit": total_bdr,
                "base_credit": total_bcr,
                "running_balance": running_base,
            },
            lang=lang,
        )
    return {
        "tenant_slug": tenant["slug"],
        "counterparty_type": counterparty_type,
        "counterparty_ref": counterparty_ref,
        "base_currency_code": base_curr,
        "closing_balance": f"{running_base:.2f}",
        "entries": statement_rows,
    }


def _sanitize_csv_cell(value: object) -> object:
    if not isinstance(value, str):
        return value
    if value.startswith(("=", "@", "\t", "\r")):
        return "'" + value
    if value.startswith(("+", "-")) and not (len(value) > 1 and (value[1].isdigit() or value[1] == ".")):
        return "'" + value
    return value


def _csv_response(filename: str, columns: list[str], rows: list[dict[str, object]]) -> Response:
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=columns, extrasaction="ignore")
    writer.writeheader()
    writer.writerows([{k: _sanitize_csv_cell(v) for k, v in r.items()} for r in rows])
    return Response(
        content=output.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/documents/orders/{order_id}", response_model=None)
async def export_order_document(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    format: Literal["json", "csv"] = Query(default="json"),
) -> Response | dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    order = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, order_number, status::text AS status, currency,
                           total_amount::text AS total_amount, customer_name, customer_phone,
                           customer_city, notes, created_at
                    FROM orders WHERE tenant_id = :tenant_id AND id = :order_id
                    """
                ),
                {"tenant_id": tenant["id"], "order_id": _uuid(order_id, "order ID")},
            )
        )
        .mappings()
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    items = (
        (
            await db.execute(
                text(
                    """
                    SELECT p.sku, p.oem_part_number, p.name AS part_name,
                           oi.quantity::text AS quantity, oi.unit_price::text AS unit_price,
                           oi.line_total::text AS line_total
                    FROM order_items oi
                    JOIN spare_parts p ON p.id = oi.part_id AND p.tenant_id = :tenant_id
                    WHERE oi.order_id = :order_id
                    ORDER BY oi.id
                    """
                ),
                {"tenant_id": tenant["id"], "order_id": _uuid(order_id, "order ID")},
            )
        )
        .mappings()
        .all()
    )
    if format == "csv":
        return _csv_response(
            f"{order['order_number']}-invoice.csv",
            [
                "order_number",
                "status",
                "sku",
                "oem_part_number",
                "part_name",
                "quantity",
                "unit_price",
                "line_total",
            ],
            [
                {"order_number": order["order_number"], "status": order["status"], **dict(item)}
                for item in items
            ],
        )
    return {
        "document_type": "invoice_order_summary",
        "tenant_slug": tenant["slug"],
        "order": {**dict(order), "created_at": _format_timestamp(order["created_at"])},
        "items": [dict(item) for item in items],
    }


@router.get("/documents/dispatch-notes", response_model=None)
async def export_dispatch_notes(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    order_id: str | None = None,
    format: Literal["json", "csv"] = Query(default="json"),
) -> Response | dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT m.id::text AS movement_id, m.order_id::text AS order_id,
                           o.order_number, p.sku, p.oem_part_number, p.name AS part_name,
                           m.movement_type, m.delta_on_hand::text AS delta_on_hand,
                           m.delta_staged::text AS delta_staged, m.reference, m.actor, m.created_at
                    FROM stock_movements m
                    JOIN spare_parts p ON p.tenant_id = m.tenant_id AND p.id = m.part_id
                    LEFT JOIN orders o ON o.tenant_id = m.tenant_id AND o.id = m.order_id
                    WHERE m.tenant_id = :tenant_id AND m.movement_type = 'dispatch'
                      AND (CAST(:order_id AS UUID) IS NULL OR m.order_id = :order_id)
                    ORDER BY m.created_at DESC LIMIT 500
                    """
                ),
                {
                    "tenant_id": tenant["id"],
                    "order_id": _uuid(order_id, "order ID") if order_id else None,
                },
            )
        )
        .mappings()
        .all()
    )
    items = [{**dict(row), "created_at": _format_timestamp(row["created_at"])} for row in rows]
    if format == "csv":
        return _csv_response(
            "dispatch-notes.csv",
            [
                "movement_id",
                "order_id",
                "order_number",
                "sku",
                "oem_part_number",
                "part_name",
                "movement_type",
                "delta_on_hand",
                "reference",
                "actor",
                "created_at",
            ],
            items,
        )
    return {"tenant_slug": tenant["slug"], "dispatch_notes": items}


@router.get("/documents/ledger-audit", response_model=None)
async def export_ledger_audit(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    format: Literal["json", "csv"] = Query(default="json"),
) -> Response | dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT entity_type, entity_id, action, actor, notes, details, created_at
                    FROM governance_audit_log
                    WHERE tenant_id = :tenant_id
                    ORDER BY created_at DESC LIMIT 1000
                    """
                ),
                {"tenant_id": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    journal_rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT e.entry_number, e.entry_date::text AS entry_date, e.currency,
                           e.description, e.source_type, e.source_id, e.posted_by,
                           a.code AS account_code, l.debit::text AS debit,
                           l.credit::text AS credit
                    FROM accounting_journal_entries e
                    JOIN accounting_journal_lines l
                      ON l.tenant_id = e.tenant_id AND l.journal_entry_id = e.id
                    JOIN accounting_accounts a
                      ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE e.tenant_id = :tenant_id AND e.status = 'posted'
                    ORDER BY e.entry_date DESC, e.posted_at DESC, l.id
                    LIMIT 2000
                    """
                ),
                {"tenant_id": tenant["id"]},
            )
        )
        .mappings()
        .all()
    )
    audit_items = [
        {**dict(row), "created_at": _format_timestamp(row["created_at"])} for row in rows
    ]
    if format == "csv":
        export_rows = [
            {
                "record_type": "journal",
                "entry_date": row["entry_date"],
                "entry_number": row["entry_number"],
                "currency": row["currency"],
                "description": row["description"],
                "source_type": row["source_type"],
                "source_id": row["source_id"],
                "account_code": row["account_code"],
                "debit": row["debit"],
                "credit": row["credit"],
                "entity_type": None,
                "entity_id": None,
                "action": None,
                "actor": row["posted_by"],
                "notes": None,
                "created_at": None,
            }
            for row in journal_rows
        ]
        export_rows.extend(
            {
                "record_type": "audit",
                "entry_date": None,
                "entry_number": None,
                "currency": None,
                "description": None,
                "source_type": None,
                "source_id": None,
                "account_code": None,
                "debit": None,
                "credit": None,
                "entity_type": row["entity_type"],
                "entity_id": row["entity_id"],
                "action": row["action"],
                "actor": row["actor"],
                "notes": row["notes"],
                "created_at": row["created_at"],
            }
            for row in audit_items
        )
        return _csv_response(
            "ledger-audit.csv",
            [
                "record_type",
                "entry_date",
                "entry_number",
                "currency",
                "description",
                "source_type",
                "source_id",
                "account_code",
                "debit",
                "credit",
                "entity_type",
                "entity_id",
                "action",
                "actor",
                "notes",
                "created_at",
            ],
            export_rows,
        )
    return {
        "tenant_slug": tenant["slug"],
        "journal_lines": [dict(row) for row in journal_rows],
        "audit_entries": audit_items,
    }


def _token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _rfq_public_out(row: Mapping[str, object], access_token: str | None = None) -> RfqPublicOut:
    return RfqPublicOut(
        id=str(row["id"]),
        tenant_slug=str(row["tenant_slug"]),
        request_number=str(row["request_number"]),
        part_name=str(row["part_name"]),
        requested_qty=str(row["requested_qty"]),
        requested_sku=row["requested_sku"],
        requested_oem=row["requested_oem"],
        interchange_number=row["interchange_number"],
        generator_kva=str(row["generator_kva"]) if row["generator_kva"] is not None else None,
        status=str(row["status"]),
        quote_amount=str(row["quote_amount"]) if row["quote_amount"] is not None else None,
        quote_currency=row["quote_currency"],
        quote_notes=row["quote_notes"],
        created_at=_format_timestamp(row["created_at"]) or "",
        access_token=access_token,
    )


@router.post("/public/tenants/{tenant_slug}/rfq", response_model=RfqPublicOut, status_code=201)
async def submit_public_rfq(
    tenant_slug: str,
    payload: RfqCreateIn,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> RfqPublicOut:
    tenant = await _tenant_by_slug(db, tenant_slug)
    if payload.vertical not in {None, "auto_vehicle", "industrial_generator_machinery"}:
        raise HTTPException(status_code=422, detail="Invalid vertical")
    if payload.condition_grade not in {None, "oem", "aftermarket", "refurbished", "used"}:
        raise HTTPException(status_code=422, detail="Invalid condition grade")
    access_token = secrets.token_urlsafe(32)
    rfq_id = uuid.uuid4()
    request_number = f"RFQ-{date.today():%y%m%d}-{rfq_id.hex[:8].upper()}"
    row = (
        (
            await db.execute(
                text(
                    """
                    INSERT INTO rfq_requests (
                        id, tenant_id, request_number, access_token_hash, customer_name,
                        customer_phone, part_name, requested_qty, requested_sku, requested_oem,
                        interchange_number, vin, generator_kva, vertical, condition_grade, notes
                    )
                    VALUES (
                        :id, :tenant_id, :request_number, :access_token_hash, :customer_name,
                        :customer_phone, :part_name, :requested_qty, :requested_sku, :requested_oem,
                        :interchange_number, :vin, :generator_kva, :vertical, :condition_grade, :notes
                    )
                    RETURNING id::text AS id, request_number, part_name, requested_qty::text AS requested_qty,
                              requested_sku, requested_oem, interchange_number, generator_kva,
                              status, quote_amount, quote_currency, quote_notes, created_at
                    """
                ),
                {
                    "id": rfq_id,
                    "tenant_id": tenant["id"],
                    "request_number": request_number,
                    "access_token_hash": _token_digest(access_token),
                    **payload.model_dump(),
                },
            )
        )
        .mappings()
        .one()
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="rfq",
        entity_id=str(rfq_id),
        action="rfq_submitted",
        actor="public_buyer",
        notes=None,
        details={
            "request_number": request_number,
            "requested_sku": payload.requested_sku,
            "requested_oem": payload.requested_oem,
        },
    )
    await emit_notification(
        db,
        tenant_id=tenant["id"],
        recipient_scope="staff",
        category="rfq",
        title_en="New spare-parts quote request",
        title_ar="طلب عرض سعر جديد لقطع الغيار",
        body_en=f"{request_number}: {payload.part_name}",
        body_ar=f"{request_number}: {payload.part_name}",
        entity_type="rfq",
        entity_id=str(rfq_id),
    )
    await db.commit()
    return _rfq_public_out({"tenant_slug": tenant["slug"], **row}, access_token)


@router.get("/public/tenants/{tenant_slug}/rfq/{rfq_id}", response_model=RfqPublicOut)
async def get_public_rfq(
    tenant_slug: str,
    rfq_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    x_rfq_access_token: Annotated[str | None, Header(alias="X-RFQ-Access-Token")] = None,
) -> RfqPublicOut:
    tenant = await _tenant_by_slug(db, tenant_slug)
    if not x_rfq_access_token or len(x_rfq_access_token) > 256:
        raise HTTPException(status_code=401, detail="RFQ access token required")
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT r.id::text AS id, t.slug AS tenant_slug, r.request_number,
                           r.part_name, r.requested_qty::text AS requested_qty,
                           r.requested_sku, r.requested_oem, r.interchange_number,
                           r.generator_kva, r.status, r.quote_amount, r.quote_currency,
                           r.quote_notes, r.created_at
                    FROM rfq_requests r JOIN tenants t ON t.id = r.tenant_id
                    WHERE r.id = :rfq_id AND r.tenant_id = :tenant_id
                      AND r.access_token_hash = :token_hash
                    """
                ),
                {
                    "rfq_id": _uuid(rfq_id, "RFQ ID"),
                    "tenant_id": tenant["id"],
                    "token_hash": _token_digest(x_rfq_access_token),
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="RFQ not found")
    return _rfq_public_out(row)


@router.get("/rfqs", response_model=list[RfqStaffOut])
async def list_rfqs(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    rfq_status: str | None = Query(default=None, alias="status"),
    limit: int = Query(default=100, ge=1, le=500),
) -> list[RfqStaffOut]:
    tenant = await _staff_tenant(db, tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT r.id::text AS id, t.slug AS tenant_slug, r.request_number,
                           r.part_name, r.requested_qty::text AS requested_qty,
                           r.requested_sku, r.requested_oem, r.interchange_number,
                           r.generator_kva, r.status, r.quote_amount, r.quote_currency,
                           r.quote_notes, r.created_at, r.customer_name, r.customer_phone,
                           r.vin, r.vertical, r.condition_grade, r.notes,
                           r.linked_order_id::text AS linked_order_id, r.reviewed_by, r.reviewed_at,
                           r.base_currency_code,
                           CASE WHEN r.fx_rate_to_base IS NOT NULL THEN r.fx_rate_to_base::numeric(18,8)::text ELSE NULL END AS fx_rate_to_base,
                           CASE WHEN r.base_quote_amount IS NOT NULL THEN r.base_quote_amount::numeric(14,2)::text ELSE NULL END AS base_quote_amount
                    FROM rfq_requests r JOIN tenants t ON t.id = r.tenant_id
                    WHERE r.tenant_id = :tenant_id
                      AND (CAST(:rfq_status AS VARCHAR) IS NULL OR r.status = :rfq_status)
                    ORDER BY r.created_at DESC LIMIT :limit
                    """
                ),
                {"tenant_id": tenant["id"], "rfq_status": rfq_status, "limit": limit},
            )
        )
        .mappings()
        .all()
    )
    result = []
    for row in rows:
        public = _rfq_public_out(row).model_dump()
        public.update(
            {
                "customer_name": row["customer_name"],
                "customer_phone": row["customer_phone"],
                "vin": row["vin"],
                "vertical": row["vertical"],
                "condition_grade": row["condition_grade"],
                "notes": row["notes"],
                "linked_order_id": row["linked_order_id"],
                "reviewed_by": row["reviewed_by"],
                "reviewed_at": _format_timestamp(row["reviewed_at"]),
                "base_currency_code": row["base_currency_code"],
                "fx_rate_to_base": row["fx_rate_to_base"],
                "base_quote_amount": row["base_quote_amount"],
            }
        )
        result.append(RfqStaffOut(**public))
    return result


class RfqConvertIn(BaseModel):
    part_id: str | None = None
    reserved_warehouse_id: str | None = None
    portal_client_id: str | None = None
    notes: str | None = Field(default=None, max_length=1000)


@router.patch("/rfqs/{rfq_id}", response_model=RfqStaffOut)
async def review_rfq(
    rfq_id: str,
    payload: RfqReviewIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> RfqStaffOut:
    tenant = await _staff_tenant(db, tenant_slug)
    quote_currency = validate_currency(payload.quote_currency) if payload.quote_currency else None
    base_curr = await get_tenant_base_currency(db, tenant["id"])
    fx_rate: Decimal | None = None
    fx_at: datetime | None = None
    base_quote_amount: Decimal | None = None
    if quote_currency and payload.quote_amount is not None:
        fx_rate, fx_at, _ = await resolve_spot_fx_rate(
            db, tenant_id=tenant["id"], from_currency=quote_currency, to_currency=base_curr
        )
        base_quote_amount = convert_money(payload.quote_amount, fx_rate)

    row = (
        (
            await db.execute(
                text(
                    """
                    UPDATE rfq_requests
                    SET status = :rfq_status,
                        quote_amount = :quote_amount,
                        quote_currency = :quote_currency,
                        quote_notes = :quote_notes,
                        base_currency_code = COALESCE(:base_curr, base_currency_code),
                        fx_rate_to_base = COALESCE(:fx_rate, fx_rate_to_base),
                        fx_rate_captured_at = COALESCE(:fx_at, fx_rate_captured_at),
                        base_quote_amount = COALESCE(:base_quote, base_quote_amount),
                        reviewed_by = :actor,
                        reviewed_at = now(),
                        updated_at = now()
                    WHERE id = :rfq_id AND tenant_id = :tenant_id AND status IN ('submitted', 'quoted')
                    RETURNING id::text AS id, request_number, part_name,
                              requested_qty::text AS requested_qty, requested_sku,
                              requested_oem, interchange_number, generator_kva, status,
                              quote_amount, quote_currency, quote_notes, created_at,
                              customer_name, customer_phone, vin, vertical, condition_grade,
                              notes, linked_order_id::text AS linked_order_id, reviewed_by, reviewed_at,
                              base_currency_code,
                              CASE WHEN fx_rate_to_base IS NOT NULL THEN fx_rate_to_base::numeric(18,8)::text ELSE NULL END AS fx_rate_to_base,
                              CASE WHEN base_quote_amount IS NOT NULL THEN base_quote_amount::numeric(14,2)::text ELSE NULL END AS base_quote_amount
                    """
                ),
                {
                    "rfq_status": payload.status,
                    "quote_amount": payload.quote_amount,
                    "quote_currency": quote_currency,
                    "quote_notes": payload.quote_notes.strip() if payload.quote_notes else None,
                    "base_curr": base_curr if quote_currency else None,
                    "fx_rate": fx_rate,
                    "fx_at": fx_at,
                    "base_quote": base_quote_amount,
                    "actor": auth.role,
                    "rfq_id": _uuid(rfq_id, "RFQ ID"),
                    "tenant_id": tenant["id"],
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=409, detail="RFQ is not available for review")
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="rfq",
        entity_id=rfq_id,
        action=f"rfq_{payload.status}",
        actor=auth.role,
        notes=payload.quote_notes,
        details={
            "quote_amount": str(payload.quote_amount) if payload.quote_amount is not None else None,
            "quote_currency": quote_currency,
            "fx_rate_to_base": str(fx_rate) if fx_rate is not None else None,
            "base_quote_amount": str(base_quote_amount) if base_quote_amount is not None else None,
        },
    )
    await emit_notification(
        db,
        tenant_id=tenant["id"],
        recipient_scope="client",
        category="rfq",
        title_en=f"RFQ {row['request_number']} {payload.status}",
        title_ar=f"تحديث طلب عرض السعر {row['request_number']}",
        body_en=(
            f"Quoted {payload.quote_amount} {quote_currency}"
            if payload.status == "quoted" and payload.quote_amount is not None
            else f"Request {row['request_number']} is now {payload.status}."
        ),
        body_ar=(
            f"تم تسعير الطلب بمبلغ {payload.quote_amount} {quote_currency}"
            if payload.status == "quoted" and payload.quote_amount is not None
            else f"حالة الطلب {row['request_number']} الآن: {payload.status}."
        ),
        entity_type="rfq",
        entity_id=rfq_id,
        severity="success" if payload.status == "quoted" else "info",
        target_route="rfqs",
    )
    await db.commit()
    public = _rfq_public_out({"tenant_slug": tenant["slug"], **row}).model_dump()
    public.update(
        {
            "customer_name": row["customer_name"],
            "customer_phone": row["customer_phone"],
            "vin": row["vin"],
            "vertical": row["vertical"],
            "condition_grade": row["condition_grade"],
            "notes": row["notes"],
            "linked_order_id": row["linked_order_id"],
            "reviewed_by": row["reviewed_by"],
            "reviewed_at": _format_timestamp(row["reviewed_at"]),
            "base_currency_code": row["base_currency_code"],
            "fx_rate_to_base": row["fx_rate_to_base"],
            "base_quote_amount": row["base_quote_amount"],
        }
    )
    return RfqStaffOut(**public)


@router.post("/rfqs/{rfq_id}/convert-to-order", status_code=201)
async def convert_rfq_to_order(
    rfq_id: str,
    payload: RfqConvertIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    rfq = (
        (
            await db.execute(
                text(
                    """
                    SELECT *
                    FROM rfq_requests
                    WHERE id = :rfq_id AND tenant_id = :tid
                    FOR UPDATE
                    """
                ),
                {"rfq_id": _uuid(rfq_id, "RFQ ID"), "tid": tenant["id"]},
            )
        )
        .mappings()
        .first()
    )
    if not rfq:
        raise HTTPException(status_code=404, detail="RFQ not found")
    if rfq["status"] != "quoted" or rfq["quote_amount"] is None or not rfq["quote_currency"]:
        raise HTTPException(status_code=409, detail="RFQ must be quoted before conversion to order")
    if rfq["linked_order_id"] is not None:
        raise HTTPException(status_code=409, detail="RFQ has already been converted to an order")

    part_id_str = payload.part_id.strip() if payload.part_id else None
    if part_id_str:
        part = (
            await db.execute(
                text("SELECT id, currency, unit_label FROM spare_parts WHERE id = :pid AND tenant_id = :tid"),
                {"pid": _uuid(part_id_str, "part ID"), "tid": tenant["id"]},
            )
        ).mappings().first()
    elif rfq["requested_sku"]:
        part = (
            await db.execute(
                text("SELECT id, currency, unit_label FROM spare_parts WHERE tenant_id = :tid AND sku = :sku"),
                {"tid": tenant["id"], "sku": str(rfq["requested_sku"]).strip().upper()},
            )
        ).mappings().first()
    else:
        part = None

    if not part:
        raise HTTPException(status_code=422, detail="Supply a matching part_id to convert RFQ to an order")

    qty = Decimal(str(rfq["requested_qty"])).quantize(Decimal("0.001"))
    quote_total = Decimal(str(rfq["quote_amount"])).quantize(Decimal("0.01"))
    unit_price = (quote_total / qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    quote_curr = str(rfq["quote_currency"]).strip().upper()
    base_curr = str(rfq["base_currency_code"] or await get_tenant_base_currency(db, tenant["id"]))
    if rfq["fx_rate_to_base"]:
        fx_rate = Decimal(str(rfq["fx_rate_to_base"]))
        fx_at = rfq["fx_rate_captured_at"] or datetime.now(UTC)
    else:
        fx_rate, fx_at, _ = await resolve_spot_fx_rate(
            db, tenant_id=tenant["id"], from_currency=quote_curr, to_currency=base_curr
        )
    base_total = convert_money(quote_total, fx_rate)

    order_id = uuid.uuid4()
    order_number = f"SP-RFQ-{uuid.uuid4().hex[:6].upper()}"
    access_token = secrets.token_urlsafe(24)
    token_hash = hashlib.sha256(access_token.encode("utf-8")).hexdigest()
    await db.execute(
        text(
            """
            INSERT INTO orders (
                id, tenant_id, order_number, status, currency, currency_code,
                base_currency_code, fx_rate_to_base, fx_rate_captured_at,
                total_amount, base_total_amount, portal_client_id,
                customer_name, customer_phone, notes, reserved_warehouse_id,
                buyer_access_token_hash
            )
            VALUES (
                :oid, :tid, :onum, 'submitted', :curr, :curr,
                :bcurr, :fx, :fx_at,
                :tot, :btot, :pcid,
                :cname, :cphone, :notes, :wh, :th
            )
            """
        ),
        {
            "oid": order_id,
            "tid": tenant["id"],
            "onum": order_number,
            "curr": quote_curr,
            "bcurr": base_curr,
            "fx": fx_rate,
            "fx_at": fx_at,
            "tot": quote_total,
            "btot": base_total,
            "pcid": _uuid(payload.portal_client_id, "portal_client_id") if payload.portal_client_id else None,
            "cname": rfq["customer_name"],
            "cphone": rfq["customer_phone"],
            "notes": payload.notes or rfq["quote_notes"] or rfq["notes"],
            "wh": _uuid(payload.reserved_warehouse_id, "warehouse_id") if payload.reserved_warehouse_id else None,
            "th": token_hash,
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO order_items (
                id, order_id, part_id, quantity, unit_price, line_total,
                unit_label, pack_multiplier, base_quantity, part_currency_code
            )
            VALUES (
                :id, :oid, :pid, :qty, :up, :lt,
                :ul, 1.000, :qty, :pcurr
            )
            """
        ),
        {
            "id": uuid.uuid4(),
            "oid": order_id,
            "pid": part["id"],
            "qty": qty,
            "up": unit_price,
            "lt": quote_total,
            "ul": part["unit_label"] or "piece",
            "pcurr": part["currency"],
        },
    )
    await db.execute(
        text(
            "UPDATE rfq_requests SET linked_order_id = :oid, status = 'closed', updated_at = now() WHERE id = :rid"
        ),
        {"oid": order_id, "rid": rfq["id"]},
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="rfq",
        entity_id=rfq_id,
        action="rfq_converted_to_order",
        actor=auth.role,
        notes=order_number,
        details={"order_id": str(order_id), "quote_total": str(quote_total), "currency": quote_curr},
    )
    await db.commit()
    return {
        "rfq_id": rfq_id,
        "order_id": str(order_id),
        "order_number": order_number,
        "currency": quote_curr,
        "total_amount": str(quote_total),
        "base_total_amount": str(base_total),
    }


@router.get(
    "/public/tenants/{tenant_slug}/orders/{order_id}/documents/summary",
    response_model=None,
)
async def public_order_summary(
    tenant_slug: str,
    order_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
    format: Literal["json", "csv"] = Query(default="json"),
) -> Response | dict[str, object]:
    tenant = await _tenant_by_slug(db, tenant_slug)
    if not x_portal_access_token:
        raise HTTPException(status_code=401, detail="Order access token required")
    digest = hashlib.sha256(x_portal_access_token.encode("utf-8")).hexdigest()
    order = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, order_number, status::text AS status, currency,
                           total_amount::text AS total_amount, created_at
                    FROM orders WHERE id = :order_id AND tenant_id = :tenant_id
                      AND buyer_access_token_hash = :token_hash
                    """
                ),
                {
                    "order_id": _uuid(order_id, "order ID"),
                    "tenant_id": tenant["id"],
                    "token_hash": digest,
                },
            )
        )
        .mappings()
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    items = (
        (
            await db.execute(
                text(
                    """
                    SELECT p.sku, p.oem_part_number, p.name AS part_name,
                           oi.quantity::text AS quantity, oi.unit_price::text AS unit_price,
                           oi.line_total::text AS line_total
                    FROM order_items oi
                    JOIN spare_parts p ON p.id = oi.part_id AND p.tenant_id = :tenant_id
                    WHERE oi.order_id = :order_id ORDER BY oi.id
                    """
                ),
                {"tenant_id": tenant["id"], "order_id": _uuid(order_id, "order ID")},
            )
        )
        .mappings()
        .all()
    )
    if format == "csv":
        return _csv_response(
            f"{order['order_number']}-summary.csv",
            [
                "order_number",
                "status",
                "sku",
                "oem_part_number",
                "part_name",
                "quantity",
                "unit_price",
                "line_total",
            ],
            [
                {"order_number": order["order_number"], "status": order["status"], **dict(item)}
                for item in items
            ],
        )
    return {
        "document_type": "order_summary",
        "tenant_slug": tenant["slug"],
        "order": dict(order),
        "items": [dict(i) for i in items],
    }
