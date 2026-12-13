from __future__ import annotations

import csv
import hashlib
import io
import secrets
import uuid
from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    PostingEngine,
    ensure_default_accounts,
    provision_subledger_account,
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
    description: str | None
    debit: str
    credit: str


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


class RejectJournalIn(BaseModel):
    reason: str = Field(min_length=2, max_length=300)


class ReverseJournalIn(BaseModel):
    entry_date: date
    description: str | None = Field(default=None, max_length=300)


class AccountingSettingsIn(BaseModel):
    period_lock_date: date | None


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
    locked_at: str | None
    locked_by: str | None


class PeriodStatusIn(BaseModel):
    status: Literal["open", "locked"]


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
                           e.currency, e.description, e.status, e.source_type, e.source_id,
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
                           l.description, l.debit::text AS debit, l.credit::text AS credit
                    FROM accounting_journal_lines l
                    JOIN accounting_accounts a
                      ON a.tenant_id = l.tenant_id AND a.id = l.account_id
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
    return JournalOut(
        **{
            **row,
            "created_at": _format_timestamp(row["created_at"]),
            "submitted_at": _format_timestamp(row["submitted_at"]),
            "approved_at": _format_timestamp(row["approved_at"]),
            "rejected_at": _format_timestamp(row["rejected_at"]),
            "posted_at": _format_timestamp(row["posted_at"]),
        },
        lines=[JournalLineOut(**line) for line in lines],
        debit_total=str(debit),
        credit_total=str(credit),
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
) -> dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    await ensure_default_accounts(db, tenant["id"])
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.id::text AS account_id, a.code, a.name_en, a.name_ar,
                           a.category, a.normal_balance, e.currency,
                           COALESCE(SUM(l.debit) FILTER (WHERE e.id IS NOT NULL), 0)::numeric(14,2)::text AS debit,
                           COALESCE(SUM(l.credit) FILTER (WHERE e.id IS NOT NULL), 0)::numeric(14,2)::text AS credit
                    FROM accounting_accounts a
                    LEFT JOIN accounting_journal_lines l
                      ON l.tenant_id = a.tenant_id AND l.account_id = a.id
                    LEFT JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                     AND e.status = 'posted'
                     AND (CAST(:as_of AS DATE) IS NULL OR e.entry_date <= :as_of)
                    WHERE a.tenant_id = :tenant_id AND a.is_active = TRUE
                      AND a.is_postable = TRUE
                    GROUP BY a.id, a.code, a.name_en, a.name_ar, a.category, a.normal_balance, e.currency
                    ORDER BY a.code, e.currency
                    """
                ),
                {"tenant_id": tenant["id"], "as_of": as_of},
            )
        )
        .mappings()
        .all()
    )
    accounts = []
    totals: dict[str, dict[str, Decimal]] = {}
    for row in rows:
        debit, credit = Decimal(row["debit"]), Decimal(row["credit"])
        currency = str(row["currency"] or "YER")
        currency_totals = totals.setdefault(
            currency, {"debit": Decimal("0"), "credit": Decimal("0")}
        )
        currency_totals["debit"] += debit
        currency_totals["credit"] += credit
        accounts.append({**row, "balance": str(debit - credit)})
    await db.commit()
    return {
        "tenant_slug": tenant["slug"],
        "as_of": as_of.isoformat() if as_of else None,
        "accounts": accounts,
        "totals_by_currency": {
            currency: {key: str(value) for key, value in values.items()}
            for currency, values in totals.items()
        },
    }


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
                    "SELECT period_lock_date::text AS period_lock_date, updated_by "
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
    }


@router.put("/accounting/settings")
async def update_accounting_settings(
    payload: AccountingSettingsIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    await db.execute(
        text(
            """
            INSERT INTO tenant_accounting_settings (tenant_id, period_lock_date, updated_by)
            VALUES (:tenant_id, :period_lock_date, :actor)
            ON CONFLICT (tenant_id) DO UPDATE
              SET period_lock_date = EXCLUDED.period_lock_date,
                  updated_by = EXCLUDED.updated_by, updated_at = now()
            """
        ),
        {
            "tenant_id": tenant["id"],
            "period_lock_date": payload.period_lock_date,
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
            else None
        },
    )
    await db.commit()
    return {
        "period_lock_date": payload.period_lock_date.isoformat()
        if payload.period_lock_date
        else None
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
                           status, locked_at, locked_by FROM accounting_periods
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
                                  ends_on::text AS ends_on, status, locked_at, locked_by
                        """
                    ),
                    {"tenant_id": tenant["id"], **payload.model_dump()},
                )
            )
            .mappings()
            .first()
        )
    except IntegrityError as exc:
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if constraint == "uq_accounting_period_range":
            raise HTTPException(
                status_code=409, detail="An accounting period already exists"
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
    row = (
        (
            await db.execute(
                text(
                    """
                    UPDATE accounting_periods
                    SET status = :period_status,
                        locked_at = CASE WHEN :is_locked THEN now() ELSE NULL END,
                        locked_by = CASE WHEN :is_locked THEN :actor ELSE NULL END
                    WHERE id = :period_id AND tenant_id = :tenant_id
                    RETURNING id::text AS id, starts_on::text AS starts_on,
                              ends_on::text AS ends_on, status, locked_at, locked_by
                    """
                ),
                {
                    "period_status": payload.status,
                    "is_locked": payload.status == "locked",
                    "period_id": _uuid(period_id, "period ID"),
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
    format: Literal["json", "csv"] = Query(default="json"),
) -> Response | dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    return await _counterparty_statement(db, tenant, "client", counterparty_ref, format)


@router.get("/accounting/vendors/{counterparty_ref}/statement", response_model=None)
async def vendor_statement(
    counterparty_ref: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    format: Literal["json", "csv"] = Query(default="json"),
) -> Response | dict[str, object]:
    tenant = await _staff_tenant(db, tenant_slug)
    return await _counterparty_statement(db, tenant, "vendor", counterparty_ref, format)


async def _counterparty_statement(
    db: AsyncSession,
    tenant: Mapping[str, object],
    counterparty_type: Literal["client", "vendor"],
    counterparty_ref: str,
    format: Literal["json", "csv"],
) -> Response | dict[str, object]:
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT e.id::text AS entry_id, e.entry_number, e.entry_date::text AS entry_date,
                           e.currency, e.description, a.code AS account_code, a.name_en, a.name_ar,
                           l.debit::text AS debit, l.credit::text AS credit
                    FROM accounting_journal_entries e
                    JOIN accounting_journal_lines l ON l.tenant_id = e.tenant_id AND l.journal_entry_id = e.id
                    JOIN accounting_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE e.tenant_id = :tenant_id
                      AND e.status = 'posted'
                      AND e.counterparty_type = :counterparty_type
                      AND e.counterparty_ref = :counterparty_ref
                    ORDER BY e.entry_date, e.posted_at, l.id
                    """
                ),
                {
                    "tenant_id": tenant["id"],
                    "counterparty_type": counterparty_type,
                    "counterparty_ref": counterparty_ref,
                },
            )
        )
        .mappings()
        .all()
    )
    if format == "csv":
        return _csv_response(
            f"{counterparty_type}-statement.csv",
            [
                "entry_id",
                "entry_number",
                "entry_date",
                "description",
                "account_code",
                "debit",
                "credit",
            ],
            [dict(row) for row in rows],
        )
    return {
        "tenant_slug": tenant["slug"],
        "counterparty_type": counterparty_type,
        "counterparty_ref": counterparty_ref,
        "entries": [dict(row) for row in rows],
    }


def _csv_response(filename: str, columns: list[str], rows: list[dict[str, object]]) -> Response:
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=columns, extrasaction="ignore")
    writer.writeheader()
    writer.writerows(rows)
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
                           r.linked_order_id::text AS linked_order_id, r.reviewed_by, r.reviewed_at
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
            }
        )
        result.append(RfqStaffOut(**public))
    return result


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
                        reviewed_by = :actor,
                        reviewed_at = now(),
                        updated_at = now()
                    WHERE id = :rfq_id AND tenant_id = :tenant_id AND status IN ('submitted', 'quoted')
                    RETURNING id::text AS id, request_number, part_name,
                              requested_qty::text AS requested_qty, requested_sku,
                              requested_oem, interchange_number, generator_kva, status,
                              quote_amount, quote_currency, quote_notes, created_at,
                              customer_name, customer_phone, vin, vertical, condition_grade,
                              notes, linked_order_id::text AS linked_order_id, reviewed_by, reviewed_at
                    """
                ),
                {
                    "rfq_status": payload.status,
                    "quote_amount": payload.quote_amount,
                    "quote_currency": quote_currency,
                    "quote_notes": payload.quote_notes.strip() if payload.quote_notes else None,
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
        },
    )
    await emit_notification(
        db,
        tenant_id=tenant["id"],
        recipient_scope="portal",
        category="rfq",
        title_en="Your quote request was reviewed",
        title_ar="تمت مراجعة طلب عرض السعر",
        body_en=f"Request {row['request_number']} is now {payload.status}.",
        body_ar=f"حالة الطلب {row['request_number']} الآن {payload.status}.",
        entity_type="rfq",
        entity_id=rfq_id,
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
        }
    )
    return RfqStaffOut(**public)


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
