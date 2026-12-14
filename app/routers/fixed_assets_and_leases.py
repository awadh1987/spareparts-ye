"""Store-scoped Fixed Assets (IAS 16) & Leases (IFRS 16) (/api/v1/stores/{slug}/erp/*)."""

from __future__ import annotations

import calendar
import re
import uuid
from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP, localcontext
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    CONTROL_ACCOUNT_CODES,
    LEGACY_CODE_MAP,
    POSTED_QUANT,
    PostingEngine,
    check_accounting_period,
)
from app.governance_audit import write_governance_audit
from app.main import AuthVerifyOut, get_db, require_staff_token
from app.routers.cost_centers_and_budgets import (
    _authorize_store_erp,
    _period_bounds,
    _uuid_or_422,
)

router = APIRouter(prefix="/api/v1/stores/{slug}/erp", tags=["fixed-assets-and-leases"])

AssetCategory = Literal[
    "EQUIPMENT",
    "VEHICLE",
    "WAREHOUSE_FIXTURE",
    "IT_HARDWARE",
    "GENERATOR",
    "OTHER",
]
AssetStatus = Literal["ACTIVE", "FULLY_DEPRECIATED", "DISPOSED"]
LeaseStatus = Literal["ACTIVE", "COMPLETED", "TERMINATED"]

_CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{1,31}$")
_VALID_CURRENCIES = frozenset({"YER", "USD", "SAR"})
_MAX_MONEY = Decimal("999999999999.99")
_ZERO = Decimal("0.00")


def _q(val: object) -> Decimal:
    return Decimal(str(val if val is not None else "0")).quantize(
        POSTED_QUANT, rounding=ROUND_HALF_UP
    )


def _fmt(val: Decimal) -> str:
    return f"{val.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP):.2f}"


def _iso(val: datetime | date | None) -> str | None:
    return val.isoformat() if val else None


def _add_months_ym(start_date: date, offset_months: int) -> tuple[str, date]:
    total_months = (start_date.year * 12 + (start_date.month - 1)) + offset_months
    year, month_idx = divmod(total_months, 12)
    month = month_idx + 1
    last_day = calendar.monthrange(year, month)[1]
    return f"{year:04d}-{month:02d}", date(year, month, last_day)


async def _validate_postable_accounts(
    db: AsyncSession,
    *,
    tenant_id: object,
    codes: list[str],
) -> dict[str, str]:
    normalized = {c: LEGACY_CODE_MAP.get(c.strip(), c.strip()) for c in codes}
    unique_codes = sorted(set(normalized.values()))
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT code, is_active, is_postable, is_control_account
                    FROM accounting_accounts
                    WHERE tenant_id = :tenant_id AND code = ANY(:codes)
                    """
                ),
                {"tenant_id": tenant_id, "codes": unique_codes},
            )
        )
        .mappings()
        .all()
    )
    by_code = {str(r["code"]): r for r in rows}
    for code in unique_codes:
        acct = by_code.get(code)
        if not acct or not acct["is_active"]:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"GL account {code} not found or inactive in this store",
            )
        if not acct["is_postable"]:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"GL account {code} is a summary account and cannot be posted",
            )
        if acct["is_control_account"] or code in CONTROL_ACCOUNT_CODES:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Control account {code} cannot be used directly on fixed assets or leases",
            )
    return normalized


async def _validate_optional_cost_center(
    db: AsyncSession,
    *,
    tenant_id: object,
    raw_cost_center_id: str | None,
) -> tuple[uuid.UUID | None, str | None]:
    if not raw_cost_center_id or not raw_cost_center_id.strip():
        return None, None
    cc_uuid = _uuid_or_422(raw_cost_center_id, "cost_center_id")
    cc = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, code, is_active
                    FROM cost_centers
                    WHERE tenant_id = :tenant_id AND id = :cc_id
                    """
                ),
                {"tenant_id": tenant_id, "cc_id": cc_uuid},
            )
        )
        .mappings()
        .first()
    )
    if not cc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cost center not found")
    if not cc["is_active"]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Cost center is inactive",
        )
    return cc["id"], str(cc["code"])


def _resolve_date_and_period(
    target_date: date | None,
    target_period: str | None,
    *,
    label: str = "effective",
) -> tuple[date, str]:
    clean_period = target_period.strip() if target_period and target_period.strip() else None
    if target_date is None and clean_period is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Provide {label}_date or {label}_period (YYYY-MM)",
        )
    if clean_period is not None:
        _, period_end = _period_bounds(clean_period)
        if target_date is None:
            return period_end, clean_period
        if target_date.strftime("%Y-%m") != clean_period:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{label}_date must fall inside {label}_period ({clean_period})",
            )
        return target_date, clean_period
    assert target_date is not None
    return target_date, target_date.strftime("%Y-%m")


def _build_ifrs16_lines_from_balances(
    *,
    start_date: date,
    start_installment_no: int,
    term_months: int,
    monthly_payment: Decimal,
    monthly_rate: Decimal,
    opening_liability: Decimal,
    opening_rou_nbv: Decimal,
) -> list[dict[str, object]]:
    """Build exact IFRS 16 schedule lines from given opening liability and ROU NBV."""
    pmt = _q(monthly_payment)
    rem_liab = _q(opening_liability)
    rem_rou = _q(opening_rou_nbv)
    monthly_rou_base = (rem_rou / Decimal(term_months)).quantize(
        POSTED_QUANT, rounding=ROUND_HALF_UP
    )
    lines: list[dict[str, object]] = []

    for offset in range(term_months):
        idx = start_installment_no + offset
        period_code, due_date = _add_months_ym(start_date, offset)
        opening = rem_liab
        is_last = offset == (term_months - 1)

        if not is_last:
            interest = (opening * monthly_rate).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
            principal = _q(pmt - interest)
            if principal < _ZERO:
                principal = _ZERO
            if principal > opening:
                principal = opening
            payment = _q(interest + principal)
        else:
            principal = opening
            if monthly_rate == Decimal("0"):
                interest = _ZERO
            else:
                interest = (opening * monthly_rate).quantize(
                    POSTED_QUANT, rounding=ROUND_HALF_UP
                )
            payment = _q(principal + interest)

        closing = _q(opening - principal)
        rem_liab = closing

        if not is_last:
            rou_amort = monthly_rou_base if monthly_rou_base <= rem_rou else rem_rou
        else:
            rou_amort = rem_rou
        rou_nbv_after = _q(rem_rou - rou_amort)
        rem_rou = rou_nbv_after

        lines.append(
            {
                "installment_no": idx,
                "period_code": period_code,
                "due_date": due_date,
                "opening_liability": opening,
                "payment_amount": payment,
                "interest_amount": interest,
                "principal_amount": principal,
                "closing_liability": closing,
                "rou_amortization_amount": rou_amort,
                "rou_nbv_after": rou_nbv_after,
            }
        )
    return lines


def build_ifrs16_schedule(
    *,
    commencement_date: date,
    term_months: int,
    monthly_payment: Decimal,
    annual_discount_rate_pct: Decimal,
    initial_direct_costs: Decimal = _ZERO,
) -> tuple[Decimal, Decimal, list[dict[str, object]]]:
    """Compute exact IFRS 16 PV Lease Liability, Initial ROU Asset, and full monthly schedule."""
    pmt = _q(monthly_payment)
    idc = _q(initial_direct_costs)
    annual_rate = Decimal(str(annual_discount_rate_pct))

    with localcontext() as ctx:
        ctx.prec = 28
        monthly_rate = (annual_rate / Decimal("100")) / Decimal("12")
        if monthly_rate == Decimal("0"):
            pv = _q(pmt * Decimal(term_months))
        else:
            discount_factor = (Decimal("1") - ((Decimal("1") + monthly_rate) ** (-term_months))) / monthly_rate
            pv = (pmt * discount_factor).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

        rou_initial = _q(pv + idc)
        lines = _build_ifrs16_lines_from_balances(
            start_date=commencement_date,
            start_installment_no=1,
            term_months=term_months,
            monthly_payment=pmt,
            monthly_rate=monthly_rate,
            opening_liability=pv,
            opening_rou_nbv=rou_initial,
        )

    return pv, rou_initial, lines


def build_ifrs16_remeasurement_schedule(
    *,
    schedule_start_date: date,
    start_installment_no: int,
    remaining_term_months: int,
    new_monthly_payment: Decimal,
    new_annual_discount_rate_pct: Decimal,
    previous_remaining_liability: Decimal,
    previous_rou_nbv: Decimal,
) -> tuple[Decimal, Decimal, Decimal, Decimal, Decimal, list[dict[str, object]]]:
    """Recompute PV lease liability, ROU/P&L adjustments, and remaining IFRS 16 schedule."""
    pmt = _q(new_monthly_payment)
    prev_liab = _q(previous_remaining_liability)
    prev_rou = _q(previous_rou_nbv)
    annual_rate = Decimal(str(new_annual_discount_rate_pct))

    with localcontext() as ctx:
        ctx.prec = 28
        monthly_rate = (annual_rate / Decimal("100")) / Decimal("12")
        if monthly_rate == Decimal("0"):
            new_pv = _q(pmt * Decimal(remaining_term_months))
        else:
            discount_factor = (
                Decimal("1") - ((Decimal("1") + monthly_rate) ** (-remaining_term_months))
            ) / monthly_rate
            new_pv = (pmt * discount_factor).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

        liability_delta = _q(new_pv - prev_liab)
        if liability_delta >= _ZERO:
            rou_adjustment = liability_delta
            pnl_gain = _ZERO
            new_rou_nbv = _q(prev_rou + rou_adjustment)
        else:
            reduction = _q(-liability_delta)
            rou_reduction = reduction if reduction <= prev_rou else prev_rou
            rou_adjustment = _q(-rou_reduction)
            pnl_gain = _q(reduction - rou_reduction)
            new_rou_nbv = _q(prev_rou - rou_reduction)

        lines = _build_ifrs16_lines_from_balances(
            start_date=schedule_start_date,
            start_installment_no=start_installment_no,
            term_months=remaining_term_months,
            monthly_payment=pmt,
            monthly_rate=monthly_rate,
            opening_liability=new_pv,
            opening_rou_nbv=new_rou_nbv,
        )

    return new_pv, liability_delta, rou_adjustment, pnl_gain, new_rou_nbv, lines


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------


class FixedAssetCreateIn(BaseModel):
    asset_code: str = Field(min_length=2, max_length=32)
    name_ar: str = Field(min_length=2, max_length=160)
    name_en: str = Field(min_length=2, max_length=160)
    asset_category: AssetCategory
    acquisition_date: date
    currency_code: str | None = Field(default=None, max_length=8)
    acquisition_cost: Decimal = Field(gt=_ZERO, le=_MAX_MONEY, allow_inf_nan=False)
    salvage_value: Decimal = Field(default=_ZERO, ge=_ZERO, le=_MAX_MONEY, allow_inf_nan=False)
    useful_life_months: int = Field(ge=1, le=1200)
    depreciation_method: Literal["STRAIGHT_LINE"] = "STRAIGHT_LINE"
    asset_account_code: str = Field(default="121111", min_length=4, max_length=16)
    accum_depr_account_code: str = Field(default="121112", min_length=4, max_length=16)
    depr_expense_account_code: str = Field(default="611116", min_length=4, max_length=16)
    cost_center_id: str | None = None
    post_acquisition_journal: bool = False
    funding_account_code: str = Field(default="214111", min_length=4, max_length=16)
    notes: str | None = Field(default=None, max_length=500)

    @field_validator("asset_code")
    @classmethod
    def _clean_code(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not _CODE_RE.fullmatch(cleaned):
            raise ValueError("asset_code must match ^[A-Z0-9][A-Z0-9_-]{1,31}$")
        return cleaned

    @field_validator("name_ar", "name_en")
    @classmethod
    def _clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Name must contain at least 2 non-whitespace characters")
        return cleaned

    @field_validator("currency_code")
    @classmethod
    def _clean_curr(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        cleaned = value.strip().upper()
        if cleaned not in _VALID_CURRENCIES:
            raise ValueError("currency_code must be YER, USD, or SAR")
        return cleaned

    @model_validator(mode="after")
    def _check_salvage(self) -> FixedAssetCreateIn:
        if _q(self.salvage_value) > _q(self.acquisition_cost):
            raise ValueError("salvage_value cannot exceed acquisition_cost")
        return self


class DepreciationRunOut(BaseModel):
    id: str
    asset_id: str
    asset_code: str | None = None
    period_code: str
    posting_date: str
    depreciation_amount: str
    accumulated_depreciation_after: str
    net_book_value_after: str
    journal_entry_id: str
    posted_by: str
    created_at: str | None = None


class FixedAssetOut(BaseModel):
    id: str
    asset_code: str
    name_ar: str
    name_en: str
    asset_category: AssetCategory
    acquisition_date: str
    currency_code: str
    acquisition_cost: str
    salvage_value: str
    depreciable_base: str
    useful_life_months: int
    depreciation_method: str
    monthly_depreciation: str
    accumulated_depreciation: str
    net_book_value: str
    asset_account_code: str
    accum_depr_account_code: str
    depr_expense_account_code: str
    acquisition_journal_entry_id: str | None = None
    cost_center_id: str | None = None
    cost_center_code: str | None = None
    status: AssetStatus
    disposed_at: str | None = None
    disposal_period: str | None = None
    disposal_proceeds: str | None = None
    disposal_gain_loss: str | None = None
    disposal_settlement_account_code: str | None = None
    disposal_journal_entry_id: str | None = None
    disposal_notes: str | None = None
    notes: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    recent_runs: list[DepreciationRunOut] = Field(default_factory=list)


class FixedAssetDisposeIn(BaseModel):
    disposal_date: date | None = None
    disposal_period: str | None = Field(default=None, max_length=7)
    proceeds_amount: Decimal = Field(default=_ZERO, ge=_ZERO, le=_MAX_MONEY, allow_inf_nan=False)
    settlement_account_code: str = Field(default="111111", min_length=4, max_length=16)
    gain_account_code: str = Field(default="421115", min_length=4, max_length=16)
    loss_account_code: str = Field(default="611119", min_length=4, max_length=16)
    notes: str | None = Field(default=None, max_length=500)


class FixedAssetDisposeResultOut(BaseModel):
    store_slug: str
    asset_id: str
    asset_code: str
    disposal_date: str
    disposal_period: str
    acquisition_cost: str
    accumulated_depreciation: str
    carrying_amount: str
    proceeds_amount: str
    gain_loss_amount: str
    journal_entry_id: str
    asset: FixedAssetOut


class DepreciationBatchResultOut(BaseModel):
    store_slug: str
    period: str
    posting_date: str
    posted_count: int
    skipped_count: int
    total_depreciation_amount: str
    runs: list[DepreciationRunOut]
    skipped_asset_codes: list[str]


class LeaseContractCreateIn(BaseModel):
    lease_code: str = Field(min_length=2, max_length=32)
    name_ar: str = Field(min_length=2, max_length=160)
    name_en: str = Field(min_length=2, max_length=160)
    lessor_name: str = Field(min_length=2, max_length=160)
    commencement_date: date
    term_months: int = Field(ge=1, le=600)
    currency_code: str | None = Field(default=None, max_length=8)
    monthly_payment: Decimal = Field(gt=_ZERO, le=_MAX_MONEY, allow_inf_nan=False)
    annual_discount_rate_pct: Decimal = Field(
        default=_ZERO, ge=_ZERO, le=Decimal("100"), allow_inf_nan=False
    )
    initial_direct_costs: Decimal = Field(
        default=_ZERO, ge=_ZERO, le=_MAX_MONEY, allow_inf_nan=False
    )
    rou_asset_account_code: str = Field(default="121113", min_length=4, max_length=16)
    rou_accum_amort_account_code: str = Field(default="121114", min_length=4, max_length=16)
    lease_liability_account_code: str = Field(default="221112", min_length=4, max_length=16)
    interest_expense_account_code: str = Field(default="611118", min_length=4, max_length=16)
    amortization_expense_account_code: str = Field(default="611117", min_length=4, max_length=16)
    payment_account_code: str = Field(default="214111", min_length=4, max_length=16)
    cost_center_id: str | None = None
    notes: str | None = Field(default=None, max_length=500)

    @field_validator("lease_code")
    @classmethod
    def _clean_lease_code(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not _CODE_RE.fullmatch(cleaned):
            raise ValueError("lease_code must match ^[A-Z0-9][A-Z0-9_-]{1,31}$")
        return cleaned

    @field_validator("name_ar", "name_en", "lessor_name")
    @classmethod
    def _clean_text(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Text must contain at least 2 non-whitespace characters")
        return cleaned

    @field_validator("currency_code")
    @classmethod
    def _clean_curr(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        cleaned = value.strip().upper()
        if cleaned not in _VALID_CURRENCIES:
            raise ValueError("currency_code must be YER, USD, or SAR")
        return cleaned


class LeaseScheduleLineOut(BaseModel):
    id: str
    installment_no: int
    period_code: str
    due_date: str
    opening_liability: str
    payment_amount: str
    interest_amount: str
    principal_amount: str
    closing_liability: str
    rou_amortization_amount: str
    rou_nbv_after: str
    status: Literal["SCHEDULED", "POSTED", "CANCELLED"]
    journal_entry_id: str | None = None
    posted_at: str | None = None
    posted_by: str | None = None


class LeaseContractOut(BaseModel):
    id: str
    lease_code: str
    name_ar: str
    name_en: str
    lessor_name: str
    commencement_date: str
    term_months: int
    currency_code: str
    monthly_payment: str
    annual_discount_rate_pct: str
    initial_direct_costs: str
    initial_lease_liability: str
    initial_rou_asset: str
    remaining_lease_liability: str
    rou_accumulated_amortization: str
    rou_net_book_value: str
    rou_asset_account_code: str
    rou_accum_amort_account_code: str
    lease_liability_account_code: str
    interest_expense_account_code: str
    amortization_expense_account_code: str
    payment_account_code: str
    recognition_journal_entry_id: str
    cost_center_id: str | None = None
    cost_center_code: str | None = None
    status: LeaseStatus
    remeasurement_count: int = 0
    last_remeasured_at: str | None = None
    last_remeasurement_journal_entry_id: str | None = None
    terminated_at: str | None = None
    termination_period: str | None = None
    termination_penalty: str | None = None
    termination_gain_loss: str | None = None
    termination_journal_entry_id: str | None = None
    termination_notes: str | None = None
    notes: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    schedule: list[LeaseScheduleLineOut] = Field(default_factory=list)


class LeaseRemeasureIn(BaseModel):
    effective_date: date | None = None
    effective_period: str | None = Field(default=None, max_length=7)
    new_monthly_payment: Decimal = Field(gt=_ZERO, le=_MAX_MONEY, allow_inf_nan=False)
    new_remaining_term_months: int = Field(ge=1, le=600)
    new_annual_discount_rate_pct: Decimal = Field(
        ge=_ZERO, le=Decimal("100"), allow_inf_nan=False
    )
    gain_account_code: str = Field(default="421115", min_length=4, max_length=16)
    notes: str | None = Field(default=None, max_length=500)


class LeaseRemeasureResultOut(BaseModel):
    store_slug: str
    lease_id: str
    lease_code: str
    effective_date: str
    effective_period: str
    previous_remaining_liability: str
    new_remaining_liability: str
    liability_delta: str
    previous_rou_nbv: str
    new_rou_nbv: str
    rou_adjustment: str
    pnl_gain_amount: str
    journal_entry_id: str | None = None
    lease: LeaseContractOut


class LeaseTerminateIn(BaseModel):
    termination_date: date | None = None
    termination_period: str | None = Field(default=None, max_length=7)
    termination_penalty: Decimal = Field(default=_ZERO, ge=_ZERO, le=_MAX_MONEY, allow_inf_nan=False)
    settlement_account_code: str | None = Field(default=None, min_length=4, max_length=16)
    gain_account_code: str = Field(default="421115", min_length=4, max_length=16)
    loss_account_code: str = Field(default="611119", min_length=4, max_length=16)
    notes: str | None = Field(default=None, max_length=500)


class LeaseTerminateResultOut(BaseModel):
    store_slug: str
    lease_id: str
    lease_code: str
    termination_date: str
    termination_period: str
    derecognized_liability: str
    derecognized_rou_nbv: str
    termination_penalty: str
    gain_loss_amount: str
    cancelled_installments: int
    journal_entry_id: str
    lease: LeaseContractOut


class LeasePeriodPostResultOut(BaseModel):
    store_slug: str
    lease_id: str
    lease_code: str
    period: str
    already_posted: bool
    journal_entry_id: str
    remaining_lease_liability: str
    rou_net_book_value: str
    lease_status: LeaseStatus
    schedule_line: LeaseScheduleLineOut


# ---------------------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------------------


def _serialize_run(row: Mapping[str, object], asset_code: str | None = None) -> DepreciationRunOut:
    return DepreciationRunOut(
        id=str(row["id"]),
        asset_id=str(row["asset_id"]),
        asset_code=asset_code or (str(row["asset_code"]) if row.get("asset_code") else None),
        period_code=str(row["period_code"]),
        posting_date=_iso(row["posting_date"]) or "",  # type: ignore[arg-type]
        depreciation_amount=_fmt(_q(row["depreciation_amount"])),
        accumulated_depreciation_after=_fmt(_q(row["accumulated_depreciation_after"])),
        net_book_value_after=_fmt(_q(row["net_book_value_after"])),
        journal_entry_id=str(row["journal_entry_id"]),
        posted_by=str(row["posted_by"]),
        created_at=_iso(row["created_at"]),  # type: ignore[arg-type]
    )


def _serialize_asset(
    row: Mapping[str, object],
    runs: list[DepreciationRunOut] | None = None,
) -> FixedAssetOut:
    cost = _q(row["acquisition_cost"])
    salvage = _q(row["salvage_value"])
    depr_base = _q(cost - salvage)
    life = int(row["useful_life_months"])  # type: ignore[arg-type]
    monthly = (depr_base / Decimal(life)).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    return FixedAssetOut(
        id=str(row["id"]),
        asset_code=str(row["asset_code"]),
        name_ar=str(row["name_ar"]),
        name_en=str(row["name_en"]),
        asset_category=row["asset_category"],  # type: ignore[arg-type]
        acquisition_date=_iso(row["acquisition_date"]) or "",  # type: ignore[arg-type]
        currency_code=str(row["currency_code"]),
        acquisition_cost=_fmt(cost),
        salvage_value=_fmt(salvage),
        depreciable_base=_fmt(depr_base),
        useful_life_months=life,
        depreciation_method=str(row["depreciation_method"]),
        monthly_depreciation=_fmt(monthly),
        accumulated_depreciation=_fmt(_q(row["accumulated_depreciation"])),
        net_book_value=_fmt(_q(row["net_book_value"])),
        asset_account_code=str(row["asset_account_code"]),
        accum_depr_account_code=str(row["accum_depr_account_code"]),
        depr_expense_account_code=str(row["depr_expense_account_code"]),
        acquisition_journal_entry_id=(
            str(row["acquisition_journal_entry_id"])
            if row["acquisition_journal_entry_id"] is not None
            else None
        ),
        cost_center_id=str(row["cost_center_id"]) if row["cost_center_id"] is not None else None,
        cost_center_code=(
            str(row["cost_center_code"]) if row.get("cost_center_code") is not None else None
        ),
        status=row["status"],  # type: ignore[arg-type]
        disposed_at=_iso(row.get("disposed_at")),  # type: ignore[arg-type]
        disposal_period=str(row["disposal_period"]) if row.get("disposal_period") is not None else None,
        disposal_proceeds=(
            _fmt(_q(row["disposal_proceeds"])) if row.get("disposal_proceeds") is not None else None
        ),
        disposal_gain_loss=(
            _fmt(_q(row["disposal_gain_loss"])) if row.get("disposal_gain_loss") is not None else None
        ),
        disposal_settlement_account_code=(
            str(row["disposal_settlement_account_code"])
            if row.get("disposal_settlement_account_code") is not None
            else None
        ),
        disposal_journal_entry_id=(
            str(row["disposal_journal_entry_id"])
            if row.get("disposal_journal_entry_id") is not None
            else None
        ),
        disposal_notes=str(row["disposal_notes"]) if row.get("disposal_notes") is not None else None,
        notes=str(row["notes"]) if row["notes"] is not None else None,
        created_at=_iso(row["created_at"]),  # type: ignore[arg-type]
        updated_at=_iso(row["updated_at"]),  # type: ignore[arg-type]
        recent_runs=runs or [],
    )


def _serialize_schedule_line(row: Mapping[str, object]) -> LeaseScheduleLineOut:
    return LeaseScheduleLineOut(
        id=str(row["id"]),
        installment_no=int(row["installment_no"]),  # type: ignore[arg-type]
        period_code=str(row["period_code"]),
        due_date=_iso(row["due_date"]) or "",  # type: ignore[arg-type]
        opening_liability=_fmt(_q(row["opening_liability"])),
        payment_amount=_fmt(_q(row["payment_amount"])),
        interest_amount=_fmt(_q(row["interest_amount"])),
        principal_amount=_fmt(_q(row["principal_amount"])),
        closing_liability=_fmt(_q(row["closing_liability"])),
        rou_amortization_amount=_fmt(_q(row["rou_amortization_amount"])),
        rou_nbv_after=_fmt(_q(row["rou_nbv_after"])),
        status=row["status"],  # type: ignore[arg-type]
        journal_entry_id=(
            str(row["journal_entry_id"]) if row["journal_entry_id"] is not None else None
        ),
        posted_at=_iso(row["posted_at"]),  # type: ignore[arg-type]
        posted_by=str(row["posted_by"]) if row["posted_by"] is not None else None,
    )


def _serialize_lease(
    row: Mapping[str, object],
    schedule: list[LeaseScheduleLineOut],
) -> LeaseContractOut:
    return LeaseContractOut(
        id=str(row["id"]),
        lease_code=str(row["lease_code"]),
        name_ar=str(row["name_ar"]),
        name_en=str(row["name_en"]),
        lessor_name=str(row["lessor_name"]),
        commencement_date=_iso(row["commencement_date"]) or "",  # type: ignore[arg-type]
        term_months=int(row["term_months"]),  # type: ignore[arg-type]
        currency_code=str(row["currency_code"]),
        monthly_payment=_fmt(_q(row["monthly_payment"])),
        annual_discount_rate_pct=f"{Decimal(str(row['annual_discount_rate_pct'])):.4f}",
        initial_direct_costs=_fmt(_q(row["initial_direct_costs"])),
        initial_lease_liability=_fmt(_q(row["initial_lease_liability"])),
        initial_rou_asset=_fmt(_q(row["initial_rou_asset"])),
        remaining_lease_liability=_fmt(_q(row["remaining_lease_liability"])),
        rou_accumulated_amortization=_fmt(_q(row["rou_accumulated_amortization"])),
        rou_net_book_value=_fmt(_q(row["rou_net_book_value"])),
        rou_asset_account_code=str(row["rou_asset_account_code"]),
        rou_accum_amort_account_code=str(row["rou_accum_amort_account_code"]),
        lease_liability_account_code=str(row["lease_liability_account_code"]),
        interest_expense_account_code=str(row["interest_expense_account_code"]),
        amortization_expense_account_code=str(row["amortization_expense_account_code"]),
        payment_account_code=str(row["payment_account_code"]),
        recognition_journal_entry_id=str(row["recognition_journal_entry_id"]),
        cost_center_id=str(row["cost_center_id"]) if row["cost_center_id"] is not None else None,
        cost_center_code=(
            str(row["cost_center_code"]) if row.get("cost_center_code") is not None else None
        ),
        status=row["status"],  # type: ignore[arg-type]
        remeasurement_count=int(row.get("remeasurement_count") or 0),  # type: ignore[arg-type]
        last_remeasured_at=_iso(row.get("last_remeasured_at")),  # type: ignore[arg-type]
        last_remeasurement_journal_entry_id=(
            str(row["last_remeasurement_journal_entry_id"])
            if row.get("last_remeasurement_journal_entry_id") is not None
            else None
        ),
        terminated_at=_iso(row.get("terminated_at")),  # type: ignore[arg-type]
        termination_period=(
            str(row["termination_period"]) if row.get("termination_period") is not None else None
        ),
        termination_penalty=(
            _fmt(_q(row["termination_penalty"])) if row.get("termination_penalty") is not None else None
        ),
        termination_gain_loss=(
            _fmt(_q(row["termination_gain_loss"])) if row.get("termination_gain_loss") is not None else None
        ),
        termination_journal_entry_id=(
            str(row["termination_journal_entry_id"])
            if row.get("termination_journal_entry_id") is not None
            else None
        ),
        termination_notes=(
            str(row["termination_notes"]) if row.get("termination_notes") is not None else None
        ),
        notes=str(row["notes"]) if row["notes"] is not None else None,
        created_at=_iso(row["created_at"]),  # type: ignore[arg-type]
        updated_at=_iso(row["updated_at"]),  # type: ignore[arg-type]
        schedule=schedule,
    )


# ---------------------------------------------------------------------------
# IAS 16 Fixed Assets Endpoints
# ---------------------------------------------------------------------------


@router.get("/fixed-assets", response_model=list[FixedAssetOut])
async def list_fixed_assets(
    slug: str,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    asset_status: AssetStatus | None = Query(default=None, alias="status"),
    cost_center_id: str | None = Query(default=None),
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> list[FixedAssetOut]:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:read",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    clauses = ["fa.tenant_id = :tenant_id"]
    params: dict[str, object] = {"tenant_id": tenant["id"]}
    if asset_status is not None:
        clauses.append("fa.status = :asset_status")
        params["asset_status"] = asset_status
    if cost_center_id and cost_center_id.strip():
        clauses.append("fa.cost_center_id = :cc_id")
        params["cc_id"] = _uuid_or_422(cost_center_id, "cost_center_id")

    where_sql = " AND ".join(clauses)
    asset_rows = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT fa.*, cc.code AS cost_center_code
                    FROM fixed_assets fa
                    LEFT JOIN cost_centers cc
                      ON cc.tenant_id = fa.tenant_id AND cc.id = fa.cost_center_id
                    WHERE {where_sql}
                    ORDER BY fa.asset_code ASC
                    """
                ),
                params,
            )
        )
        .mappings()
        .all()
    )
    if not asset_rows:
        return []

    asset_ids = [r["id"] for r in asset_rows]
    run_rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT r.*, fa.asset_code
                    FROM fixed_asset_depreciation_runs r
                    JOIN fixed_assets fa
                      ON fa.tenant_id = r.tenant_id AND fa.id = r.asset_id
                    WHERE r.tenant_id = :tenant_id AND r.asset_id = ANY(:asset_ids)
                    ORDER BY r.period_code DESC
                    """
                ),
                {"tenant_id": tenant["id"], "asset_ids": asset_ids},
            )
        )
        .mappings()
        .all()
    )
    runs_by_asset: dict[str, list[DepreciationRunOut]] = {}
    for rr in run_rows:
        runs_by_asset.setdefault(str(rr["asset_id"]), []).append(_serialize_run(rr))

    return [_serialize_asset(row, runs_by_asset.get(str(row["id"]), [])) for row in asset_rows]


@router.post("/fixed-assets", response_model=FixedAssetOut, status_code=status.HTTP_201_CREATED)
async def create_fixed_asset(
    slug: str,
    payload: FixedAssetCreateIn,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> FixedAssetOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    acct_codes = [
        payload.asset_account_code,
        payload.accum_depr_account_code,
        payload.depr_expense_account_code,
    ]
    if payload.post_acquisition_journal:
        acct_codes.append(payload.funding_account_code)
    acct_map = await _validate_postable_accounts(db, tenant_id=tenant["id"], codes=acct_codes)
    cc_id, cc_code = await _validate_optional_cost_center(
        db, tenant_id=tenant["id"], raw_cost_center_id=payload.cost_center_id
    )

    currency = (payload.currency_code or str(tenant["default_currency"] or "YER")).strip().upper()
    if currency not in _VALID_CURRENCIES:
        currency = "YER"
    cost = _q(payload.acquisition_cost)
    salvage = _q(payload.salvage_value)
    asset_acct = acct_map[payload.asset_account_code]
    accum_acct = acct_map[payload.accum_depr_account_code]
    exp_acct = acct_map[payload.depr_expense_account_code]
    clean_notes = payload.notes.strip() if payload.notes and payload.notes.strip() else None

    acq_entry_id: uuid.UUID | None = None
    if payload.post_acquisition_journal:
        funding_acct = acct_map[payload.funding_account_code]
        acq_entry_id = await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=auth.actor_id,
            entry_date=payload.acquisition_date,
            currency=currency,
            description=f"IAS 16 Fixed Asset Acquisition: {payload.asset_code} ({payload.name_en})",
            lines=[
                {
                    "account_code": asset_acct,
                    "cost_center_id": cc_id,
                    "debit": cost,
                    "credit": _ZERO,
                    "description": f"Capitalize {payload.asset_code}",
                },
                {
                    "account_code": funding_acct,
                    "cost_center_id": cc_id,
                    "debit": _ZERO,
                    "credit": cost,
                    "description": f"Funding for {payload.asset_code}",
                },
            ],
            status_target="posted",
            allow_control_accounts=False,
            source_type="ias16_asset_acquisition",
            source_id=payload.asset_code,
            idempotency_key=f"ias16-acq:{tenant['id']}:{payload.asset_code}",
        )

    init_status: AssetStatus = "FULLY_DEPRECIATED" if cost == salvage else "ACTIVE"
    try:
        row = (
            (
                await db.execute(
                    text(
                        """
                        INSERT INTO fixed_assets (
                            tenant_id, asset_code, name_ar, name_en, asset_category,
                            acquisition_date, currency_code, acquisition_cost, salvage_value,
                            useful_life_months, depreciation_method, accumulated_depreciation,
                            net_book_value, asset_account_code, accum_depr_account_code,
                            depr_expense_account_code, acquisition_journal_entry_id,
                            cost_center_id, status, notes
                        )
                        VALUES (
                            :tenant_id, :asset_code, :name_ar, :name_en, :asset_category,
                            :acquisition_date, :currency_code, :acquisition_cost, :salvage_value,
                            :useful_life_months, 'STRAIGHT_LINE', 0.00,
                            :net_book_value, :asset_account_code, :accum_depr_account_code,
                            :depr_expense_account_code, :acquisition_journal_entry_id,
                            :cost_center_id, :status, :notes
                        )
                        RETURNING *
                        """
                    ),
                    {
                        "tenant_id": tenant["id"],
                        "asset_code": payload.asset_code,
                        "name_ar": payload.name_ar,
                        "name_en": payload.name_en,
                        "asset_category": payload.asset_category,
                        "acquisition_date": payload.acquisition_date,
                        "currency_code": currency,
                        "acquisition_cost": cost,
                        "salvage_value": salvage,
                        "useful_life_months": payload.useful_life_months,
                        "net_book_value": cost,
                        "asset_account_code": asset_acct,
                        "accum_depr_account_code": accum_acct,
                        "depr_expense_account_code": exp_acct,
                        "acquisition_journal_entry_id": acq_entry_id,
                        "cost_center_id": cc_id,
                        "status": init_status,
                        "notes": clean_notes,
                    },
                )
            )
            .mappings()
            .one()
        )
    except IntegrityError as exc:
        await db.rollback()
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if constraint == "uq_fixed_assets_tenant_code":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Asset code already exists in this store",
            ) from exc
        raise

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],  # type: ignore[arg-type]
        entity_type="fixed_asset",
        entity_id=str(row["id"]),
        action="fixed_asset_registered",
        actor=auth.actor_id,
        notes=f"{payload.asset_code} ({_fmt(cost)} {currency})",
        details={
            "asset_code": payload.asset_code,
            "acquisition_cost": _fmt(cost),
            "salvage_value": _fmt(salvage),
            "useful_life_months": payload.useful_life_months,
            "cost_center_id": str(cc_id) if cc_id else None,
        },
    )
    await db.commit()
    return _serialize_asset({**dict(row), "cost_center_code": cc_code}, [])


@router.post("/fixed-assets/depreciate", response_model=DepreciationBatchResultOut)
async def run_monthly_depreciation(
    slug: str,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period: str = Query(..., description="Depreciation period YYYY-MM"),
    asset_id: str | None = Query(default=None),
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> DepreciationBatchResultOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    clean_period = period.strip()
    _, period_end = _period_bounds(clean_period)
    await check_accounting_period(db, tenant["id"], period_end)

    clauses = [
        "tenant_id = :tenant_id",
        "status = 'ACTIVE'",
        "acquisition_date <= :period_end",
    ]
    params: dict[str, object] = {"tenant_id": tenant["id"], "period_end": period_end}
    if asset_id and asset_id.strip():
        target_id = _uuid_or_422(asset_id, "asset_id")
        clauses.append("id = :asset_id")
        params["asset_id"] = target_id

    assets = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT *
                    FROM fixed_assets
                    WHERE {" AND ".join(clauses)}
                    ORDER BY asset_code ASC
                    FOR UPDATE
                    """
                ),
                params,
            )
        )
        .mappings()
        .all()
    )
    if asset_id and asset_id.strip() and not assets:
        exists_other = await db.scalar(
            text("SELECT id FROM fixed_assets WHERE tenant_id = :tid AND id = :aid"),
            {"tid": tenant["id"], "aid": _uuid_or_422(asset_id, "asset_id")},
        )
        if not exists_other:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fixed asset not found")

    posted_runs: list[DepreciationRunOut] = []
    skipped_codes: list[str] = []
    total_depr = _ZERO

    for asset in assets:
        existing_run = await db.scalar(
            text(
                """
                SELECT id FROM fixed_asset_depreciation_runs
                WHERE tenant_id = :tenant_id AND asset_id = :asset_id AND period_code = :period_code
                """
            ),
            {
                "tenant_id": tenant["id"],
                "asset_id": asset["id"],
                "period_code": clean_period,
            },
        )
        if existing_run is not None:
            skipped_codes.append(str(asset["asset_code"]))
            continue

        cost = _q(asset["acquisition_cost"])
        salvage = _q(asset["salvage_value"])
        accum_before = _q(asset["accumulated_depreciation"])
        depr_base = _q(cost - salvage)
        remaining_depr = _q(depr_base - accum_before)

        if remaining_depr <= _ZERO:
            await db.execute(
                text(
                    """
                    UPDATE fixed_assets
                    SET status = 'FULLY_DEPRECIATED', updated_at = NOW()
                    WHERE tenant_id = :tenant_id AND id = :asset_id
                    """
                ),
                {"tenant_id": tenant["id"], "asset_id": asset["id"]},
            )
            skipped_codes.append(str(asset["asset_code"]))
            continue

        prior_count = int(
            (
                await db.scalar(
                    text(
                        """
                        SELECT COUNT(*) FROM fixed_asset_depreciation_runs
                        WHERE tenant_id = :tenant_id AND asset_id = :asset_id
                        """
                    ),
                    {"tenant_id": tenant["id"], "asset_id": asset["id"]},
                )
            )
            or 0
        )
        life = int(asset["useful_life_months"])  # type: ignore[arg-type]
        monthly = (depr_base / Decimal(life)).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        if (prior_count + 1) >= life or monthly >= remaining_depr:
            depr_amt = remaining_depr
        else:
            depr_amt = monthly

        if depr_amt <= _ZERO:
            skipped_codes.append(str(asset["asset_code"]))
            continue

        entry_id = await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=auth.actor_id,
            entry_date=period_end,
            currency=str(asset["currency_code"]),
            description=f"IAS 16 Monthly Depreciation {clean_period}: {asset['asset_code']}",
            lines=[
                {
                    "account_code": str(asset["depr_expense_account_code"]),
                    "cost_center_id": asset["cost_center_id"],
                    "debit": depr_amt,
                    "credit": _ZERO,
                    "description": f"Depreciation {clean_period} - {asset['asset_code']}",
                },
                {
                    "account_code": str(asset["accum_depr_account_code"]),
                    "cost_center_id": asset["cost_center_id"],
                    "debit": _ZERO,
                    "credit": depr_amt,
                    "description": f"Accum Depr {clean_period} - {asset['asset_code']}",
                },
            ],
            status_target="posted",
            allow_control_accounts=False,
            source_type="ias16_depreciation",
            source_id=f"{asset['id']}:{clean_period}",
            idempotency_key=f"ias16-depr:{asset['id']}:{clean_period}",
        )

        new_accum = _q(accum_before + depr_amt)
        new_nbv = _q(cost - new_accum)
        new_status: AssetStatus = "FULLY_DEPRECIATED" if new_nbv <= salvage else "ACTIVE"

        await db.execute(
            text(
                """
                UPDATE fixed_assets
                SET accumulated_depreciation = :accum,
                    net_book_value = :nbv,
                    status = :status,
                    updated_at = NOW()
                WHERE tenant_id = :tenant_id AND id = :asset_id
                """
            ),
            {
                "accum": new_accum,
                "nbv": new_nbv,
                "status": new_status,
                "tenant_id": tenant["id"],
                "asset_id": asset["id"],
            },
        )

        run_row = (
            (
                await db.execute(
                    text(
                        """
                        INSERT INTO fixed_asset_depreciation_runs (
                            tenant_id, asset_id, period_code, posting_date,
                            depreciation_amount, accumulated_depreciation_after,
                            net_book_value_after, journal_entry_id, posted_by
                        )
                        VALUES (
                            :tenant_id, :asset_id, :period_code, :posting_date,
                            :depr_amt, :accum_after, :nbv_after, :entry_id, :posted_by
                        )
                        RETURNING *
                        """
                    ),
                    {
                        "tenant_id": tenant["id"],
                        "asset_id": asset["id"],
                        "period_code": clean_period,
                        "posting_date": period_end,
                        "depr_amt": depr_amt,
                        "accum_after": new_accum,
                        "nbv_after": new_nbv,
                        "entry_id": entry_id,
                        "posted_by": auth.actor_id,
                    },
                )
            )
            .mappings()
            .one()
        )
        posted_runs.append(_serialize_run(run_row, asset_code=str(asset["asset_code"])))
        total_depr = _q(total_depr + depr_amt)

    if posted_runs:
        await write_governance_audit(
            db,
            tenant_id=tenant["id"],  # type: ignore[arg-type]
            entity_type="fixed_asset_depreciation",
            entity_id=clean_period,
            action="fixed_asset_depreciation_posted",
            actor=auth.actor_id,
            notes=f"{len(posted_runs)} assets depreciated for {clean_period} ({_fmt(total_depr)})",
            details={
                "period": clean_period,
                "posted_count": len(posted_runs),
                "skipped_count": len(skipped_codes),
                "total_depreciation_amount": _fmt(total_depr),
            },
        )
    await db.commit()
    return DepreciationBatchResultOut(
        store_slug=str(tenant["slug"]),
        period=clean_period,
        posting_date=period_end.isoformat(),
        posted_count=len(posted_runs),
        skipped_count=len(skipped_codes),
        total_depreciation_amount=_fmt(total_depr),
        runs=posted_runs,
        skipped_asset_codes=skipped_codes,
    )


# ---------------------------------------------------------------------------
# IFRS 16 Leases Endpoints
# ---------------------------------------------------------------------------


@router.get("/leases", response_model=list[LeaseContractOut])
async def list_leases(
    slug: str,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    lease_status: LeaseStatus | None = Query(default=None, alias="status"),
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> list[LeaseContractOut]:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:read",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    clauses = ["lc.tenant_id = :tenant_id"]
    params: dict[str, object] = {"tenant_id": tenant["id"]}
    if lease_status is not None:
        clauses.append("lc.status = :lease_status")
        params["lease_status"] = lease_status

    lease_rows = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT lc.*, cc.code AS cost_center_code
                    FROM lease_contracts lc
                    LEFT JOIN cost_centers cc
                      ON cc.tenant_id = lc.tenant_id AND cc.id = lc.cost_center_id
                    WHERE {" AND ".join(clauses)}
                    ORDER BY lc.lease_code ASC
                    """
                ),
                params,
            )
        )
        .mappings()
        .all()
    )
    if not lease_rows:
        return []

    lease_ids = [r["id"] for r in lease_rows]
    sched_rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT *
                    FROM lease_schedule_lines
                    WHERE tenant_id = :tenant_id AND lease_id = ANY(:lease_ids)
                    ORDER BY lease_id, installment_no ASC
                    """
                ),
                {"tenant_id": tenant["id"], "lease_ids": lease_ids},
            )
        )
        .mappings()
        .all()
    )
    sched_by_lease: dict[str, list[LeaseScheduleLineOut]] = {}
    for sr in sched_rows:
        sched_by_lease.setdefault(str(sr["lease_id"]), []).append(_serialize_schedule_line(sr))

    return [_serialize_lease(row, sched_by_lease.get(str(row["id"]), [])) for row in lease_rows]


@router.post("/leases", response_model=LeaseContractOut, status_code=status.HTTP_201_CREATED)
async def create_lease_contract(
    slug: str,
    payload: LeaseContractCreateIn,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> LeaseContractOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    await check_accounting_period(db, tenant["id"], payload.commencement_date)

    acct_map = await _validate_postable_accounts(
        db,
        tenant_id=tenant["id"],
        codes=[
            payload.rou_asset_account_code,
            payload.rou_accum_amort_account_code,
            payload.lease_liability_account_code,
            payload.interest_expense_account_code,
            payload.amortization_expense_account_code,
            payload.payment_account_code,
        ],
    )
    cc_id, cc_code = await _validate_optional_cost_center(
        db, tenant_id=tenant["id"], raw_cost_center_id=payload.cost_center_id
    )

    currency = (payload.currency_code or str(tenant["default_currency"] or "YER")).strip().upper()
    if currency not in _VALID_CURRENCIES:
        currency = "YER"

    pv_liab, rou_initial, schedule_dicts = build_ifrs16_schedule(
        commencement_date=payload.commencement_date,
        term_months=payload.term_months,
        monthly_payment=payload.monthly_payment,
        annual_discount_rate_pct=payload.annual_discount_rate_pct,
        initial_direct_costs=payload.initial_direct_costs,
    )

    rou_acct = acct_map[payload.rou_asset_account_code]
    rou_accum_acct = acct_map[payload.rou_accum_amort_account_code]
    liab_acct = acct_map[payload.lease_liability_account_code]
    int_acct = acct_map[payload.interest_expense_account_code]
    amort_acct = acct_map[payload.amortization_expense_account_code]
    pmt_acct = acct_map[payload.payment_account_code]
    idc = _q(payload.initial_direct_costs)
    clean_notes = payload.notes.strip() if payload.notes and payload.notes.strip() else None

    recog_lines: list[dict[str, object]] = [
        {
            "account_code": rou_acct,
            "cost_center_id": cc_id,
            "debit": rou_initial,
            "credit": _ZERO,
            "description": f"IFRS 16 ROU Asset recognition - {payload.lease_code}",
        },
        {
            "account_code": liab_acct,
            "cost_center_id": cc_id,
            "debit": _ZERO,
            "credit": pv_liab,
            "description": f"IFRS 16 Lease Liability recognition - {payload.lease_code}",
        },
    ]
    if idc > _ZERO:
        recog_lines.append(
            {
                "account_code": pmt_acct,
                "cost_center_id": cc_id,
                "debit": _ZERO,
                "credit": idc,
                "description": f"Initial direct costs - {payload.lease_code}",
            }
        )

    recog_entry_id = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=payload.commencement_date,
        currency=currency,
        description=f"IFRS 16 Initial Lease Recognition: {payload.lease_code} ({payload.lessor_name})",
        lines=recog_lines,
        status_target="posted",
        allow_control_accounts=False,
        source_type="ifrs16_lease_recognition",
        source_id=payload.lease_code,
        idempotency_key=f"ifrs16-init:{tenant['id']}:{payload.lease_code}",
    )

    try:
        lease_row = (
            (
                await db.execute(
                    text(
                        """
                        INSERT INTO lease_contracts (
                            tenant_id, lease_code, name_ar, name_en, lessor_name,
                            commencement_date, term_months, currency_code,
                            monthly_payment, annual_discount_rate_pct, initial_direct_costs,
                            initial_lease_liability, initial_rou_asset,
                            remaining_lease_liability, rou_accumulated_amortization, rou_net_book_value,
                            rou_asset_account_code, rou_accum_amort_account_code,
                            lease_liability_account_code, interest_expense_account_code,
                            amortization_expense_account_code, payment_account_code,
                            recognition_journal_entry_id, cost_center_id, status, notes
                        )
                        VALUES (
                            :tenant_id, :lease_code, :name_ar, :name_en, :lessor_name,
                            :commencement_date, :term_months, :currency_code,
                            :monthly_payment, :annual_discount_rate_pct, :initial_direct_costs,
                            :initial_lease_liability, :initial_rou_asset,
                            :remaining_lease_liability, 0.00, :rou_net_book_value,
                            :rou_asset_account_code, :rou_accum_amort_account_code,
                            :lease_liability_account_code, :interest_expense_account_code,
                            :amortization_expense_account_code, :payment_account_code,
                            :recognition_journal_entry_id, :cost_center_id, 'ACTIVE', :notes
                        )
                        RETURNING *
                        """
                    ),
                    {
                        "tenant_id": tenant["id"],
                        "lease_code": payload.lease_code,
                        "name_ar": payload.name_ar,
                        "name_en": payload.name_en,
                        "lessor_name": payload.lessor_name.strip(),
                        "commencement_date": payload.commencement_date,
                        "term_months": payload.term_months,
                        "currency_code": currency,
                        "monthly_payment": _q(payload.monthly_payment),
                        "annual_discount_rate_pct": Decimal(str(payload.annual_discount_rate_pct)),
                        "initial_direct_costs": idc,
                        "initial_lease_liability": pv_liab,
                        "initial_rou_asset": rou_initial,
                        "remaining_lease_liability": pv_liab,
                        "rou_net_book_value": rou_initial,
                        "rou_asset_account_code": rou_acct,
                        "rou_accum_amort_account_code": rou_accum_acct,
                        "lease_liability_account_code": liab_acct,
                        "interest_expense_account_code": int_acct,
                        "amortization_expense_account_code": amort_acct,
                        "payment_account_code": pmt_acct,
                        "recognition_journal_entry_id": recog_entry_id,
                        "cost_center_id": cc_id,
                        "notes": clean_notes,
                    },
                )
            )
            .mappings()
            .one()
        )
    except IntegrityError as exc:
        await db.rollback()
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if constraint == "uq_lease_contracts_tenant_code":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Lease code already exists in this store",
            ) from exc
        raise

    created_schedule: list[LeaseScheduleLineOut] = []
    for item in schedule_dicts:
        srow = (
            (
                await db.execute(
                    text(
                        """
                        INSERT INTO lease_schedule_lines (
                            tenant_id, lease_id, installment_no, period_code, due_date,
                            opening_liability, payment_amount, interest_amount,
                            principal_amount, closing_liability,
                            rou_amortization_amount, rou_nbv_after, status
                        )
                        VALUES (
                            :tenant_id, :lease_id, :installment_no, :period_code, :due_date,
                            :opening_liability, :payment_amount, :interest_amount,
                            :principal_amount, :closing_liability,
                            :rou_amortization_amount, :rou_nbv_after, 'SCHEDULED'
                        )
                        RETURNING *
                        """
                    ),
                    {
                        "tenant_id": tenant["id"],
                        "lease_id": lease_row["id"],
                        **item,
                    },
                )
            )
            .mappings()
            .one()
        )
        created_schedule.append(_serialize_schedule_line(srow))

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],  # type: ignore[arg-type]
        entity_type="lease_contract",
        entity_id=str(lease_row["id"]),
        action="lease_contract_recognized",
        actor=auth.actor_id,
        notes=f"{payload.lease_code} PV={_fmt(pv_liab)} ROU={_fmt(rou_initial)} {currency}",
        details={
            "lease_code": payload.lease_code,
            "term_months": payload.term_months,
            "initial_lease_liability": _fmt(pv_liab),
            "initial_rou_asset": _fmt(rou_initial),
        },
    )
    await db.commit()
    return _serialize_lease({**dict(lease_row), "cost_center_code": cc_code}, created_schedule)


@router.post("/leases/{lease_id}/post-period", response_model=LeasePeriodPostResultOut)
async def post_lease_period(
    slug: str,
    lease_id: str,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period: str = Query(..., description="Installment period YYYY-MM"),
    payment_account_code: str | None = Query(default=None, min_length=4, max_length=16),
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> LeasePeriodPostResultOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    lease_uuid = _uuid_or_422(lease_id, "lease_id")
    clean_period = period.strip()
    _period_bounds(clean_period)

    lease = (
        (
            await db.execute(
                text(
                    """
                    SELECT *
                    FROM lease_contracts
                    WHERE tenant_id = :tenant_id AND id = :lease_id
                    FOR UPDATE
                    """
                ),
                {"tenant_id": tenant["id"], "lease_id": lease_uuid},
            )
        )
        .mappings()
        .first()
    )
    if not lease:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lease contract not found")

    sched_line = (
        (
            await db.execute(
                text(
                    """
                    SELECT *
                    FROM lease_schedule_lines
                    WHERE tenant_id = :tenant_id AND lease_id = :lease_id AND period_code = :period_code
                    FOR UPDATE
                    """
                ),
                {
                    "tenant_id": tenant["id"],
                    "lease_id": lease["id"],
                    "period_code": clean_period,
                },
            )
        )
        .mappings()
        .first()
    )
    if not sched_line:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Period {clean_period} not found in lease schedule",
        )

    if sched_line["status"] == "POSTED":
        return LeasePeriodPostResultOut(
            store_slug=str(tenant["slug"]),
            lease_id=str(lease["id"]),
            lease_code=str(lease["lease_code"]),
            period=clean_period,
            already_posted=True,
            journal_entry_id=str(sched_line["journal_entry_id"]),
            remaining_lease_liability=_fmt(_q(lease["remaining_lease_liability"])),
            rou_net_book_value=_fmt(_q(lease["rou_net_book_value"])),
            lease_status=lease["status"],  # type: ignore[arg-type]
            schedule_line=_serialize_schedule_line(sched_line),
        )

    if lease["status"] != "ACTIVE":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot post lease period when lease status is {lease['status']}",
        )

    has_earlier_unposted = await db.scalar(
        text(
            """
            SELECT EXISTS (
                SELECT 1
                FROM lease_schedule_lines
                WHERE tenant_id = :tenant_id
                  AND lease_id = :lease_id
                  AND installment_no < :inst_no
                  AND status = 'SCHEDULED'
            )
            """
        ),
        {
            "tenant_id": tenant["id"],
            "lease_id": lease["id"],
            "inst_no": int(sched_line["installment_no"]),  # type: ignore[arg-type]
        },
    )
    if has_earlier_unposted:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Earlier lease periods must be posted sequentially first",
        )

    due_dt: date = sched_line["due_date"]  # type: ignore[assignment]
    await check_accounting_period(db, tenant["id"], due_dt)

    effective_pmt_acct = str(lease["payment_account_code"])
    if payment_account_code and payment_account_code.strip():
        acct_map = await _validate_postable_accounts(
            db, tenant_id=tenant["id"], codes=[payment_account_code]
        )
        effective_pmt_acct = acct_map[payment_account_code]

    interest_amt = _q(sched_line["interest_amount"])
    principal_amt = _q(sched_line["principal_amount"])
    payment_amt = _q(sched_line["payment_amount"])
    rou_amort_amt = _q(sched_line["rou_amortization_amount"])
    cc_id = lease["cost_center_id"]

    j_lines: list[dict[str, object]] = []
    if interest_amt > _ZERO:
        j_lines.append(
            {
                "account_code": str(lease["interest_expense_account_code"]),
                "cost_center_id": cc_id,
                "debit": interest_amt,
                "credit": _ZERO,
                "description": f"IFRS 16 Lease Interest {clean_period} - {lease['lease_code']}",
            }
        )
    if principal_amt > _ZERO:
        j_lines.append(
            {
                "account_code": str(lease["lease_liability_account_code"]),
                "cost_center_id": cc_id,
                "debit": principal_amt,
                "credit": _ZERO,
                "description": f"IFRS 16 Lease Liability Reduction {clean_period} - {lease['lease_code']}",
            }
        )
    if payment_amt > _ZERO:
        j_lines.append(
            {
                "account_code": effective_pmt_acct,
                "cost_center_id": cc_id,
                "debit": _ZERO,
                "credit": payment_amt,
                "description": f"IFRS 16 Lease Payment {clean_period} - {lease['lease_code']}",
            }
        )
    if rou_amort_amt > _ZERO:
        j_lines.append(
            {
                "account_code": str(lease["amortization_expense_account_code"]),
                "cost_center_id": cc_id,
                "debit": rou_amort_amt,
                "credit": _ZERO,
                "description": f"IFRS 16 ROU Amortization {clean_period} - {lease['lease_code']}",
            }
        )
        j_lines.append(
            {
                "account_code": str(lease["rou_accum_amort_account_code"]),
                "cost_center_id": cc_id,
                "debit": _ZERO,
                "credit": rou_amort_amt,
                "description": f"IFRS 16 ROU Accum Amort {clean_period} - {lease['lease_code']}",
            }
        )

    entry_id = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=due_dt,
        currency=str(lease["currency_code"]),
        description=f"IFRS 16 Lease Schedule Posting {clean_period}: {lease['lease_code']}",
        lines=j_lines,
        status_target="posted",
        allow_control_accounts=False,
        source_type="ifrs16_lease_period",
        source_id=f"{lease['id']}:{clean_period}",
        idempotency_key=f"ifrs16-period:{lease['id']}:{clean_period}",
    )

    updated_sched = (
        (
            await db.execute(
                text(
                    """
                    UPDATE lease_schedule_lines
                    SET status = 'POSTED',
                        journal_entry_id = :entry_id,
                        posted_at = NOW(),
                        posted_by = :posted_by
                    WHERE tenant_id = :tenant_id AND id = :line_id
                    RETURNING *
                    """
                ),
                {
                    "entry_id": entry_id,
                    "posted_by": auth.actor_id,
                    "tenant_id": tenant["id"],
                    "line_id": sched_line["id"],
                },
            )
        )
        .mappings()
        .one()
    )

    new_rem_liab = _q(sched_line["closing_liability"])
    new_rou_accum = _q(_q(lease["rou_accumulated_amortization"]) + rou_amort_amt)
    new_rou_nbv = _q(sched_line["rou_nbv_after"])
    new_lease_status: LeaseStatus = (
        "COMPLETED" if (new_rem_liab == _ZERO and new_rou_nbv == _ZERO) else "ACTIVE"
    )

    await db.execute(
        text(
            """
            UPDATE lease_contracts
            SET remaining_lease_liability = :rem_liab,
                rou_accumulated_amortization = :rou_accum,
                rou_net_book_value = :rou_nbv,
                status = :lease_status,
                updated_at = NOW()
            WHERE tenant_id = :tenant_id AND id = :lease_id
            """
        ),
        {
            "rem_liab": new_rem_liab,
            "rou_accum": new_rou_accum,
            "rou_nbv": new_rou_nbv,
            "lease_status": new_lease_status,
            "tenant_id": tenant["id"],
            "lease_id": lease["id"],
        },
    )

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],  # type: ignore[arg-type]
        entity_type="lease_schedule",
        entity_id=str(sched_line["id"]),
        action="lease_period_posted",
        actor=auth.actor_id,
        notes=f"{lease['lease_code']} {clean_period} (Interest={_fmt(interest_amt)}, Principal={_fmt(principal_amt)}, ROU={_fmt(rou_amort_amt)})",
        details={
            "lease_id": str(lease["id"]),
            "period": clean_period,
            "journal_entry_id": str(entry_id),
            "remaining_lease_liability": _fmt(new_rem_liab),
            "rou_net_book_value": _fmt(new_rou_nbv),
        },
    )
    await db.commit()
    return LeasePeriodPostResultOut(
        store_slug=str(tenant["slug"]),
        lease_id=str(lease["id"]),
        lease_code=str(lease["lease_code"]),
        period=clean_period,
        already_posted=False,
        journal_entry_id=str(entry_id),
        remaining_lease_liability=_fmt(new_rem_liab),
        rou_net_book_value=_fmt(new_rou_nbv),
        lease_status=new_lease_status,
        schedule_line=_serialize_schedule_line(updated_sched),
    )


async def _load_asset_out(
    db: AsyncSession,
    *,
    tenant_id: object,
    asset_id: object,
) -> FixedAssetOut:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT fa.*, cc.code AS cost_center_code
                    FROM fixed_assets fa
                    LEFT JOIN cost_centers cc
                      ON cc.tenant_id = fa.tenant_id AND cc.id = fa.cost_center_id
                    WHERE fa.tenant_id = :tenant_id AND fa.id = :asset_id
                    """
                ),
                {"tenant_id": tenant_id, "asset_id": asset_id},
            )
        )
        .mappings()
        .one()
    )
    run_rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT r.*, :asset_code AS asset_code
                    FROM fixed_asset_depreciation_runs r
                    WHERE r.tenant_id = :tenant_id AND r.asset_id = :asset_id
                    ORDER BY r.period_code DESC
                    """
                ),
                {
                    "tenant_id": tenant_id,
                    "asset_id": asset_id,
                    "asset_code": str(row["asset_code"]),
                },
            )
        )
        .mappings()
        .all()
    )
    return _serialize_asset(row, [_serialize_run(rr) for rr in run_rows])


async def _load_lease_out(
    db: AsyncSession,
    *,
    tenant_id: object,
    lease_id: object,
) -> LeaseContractOut:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT lc.*, cc.code AS cost_center_code
                    FROM lease_contracts lc
                    LEFT JOIN cost_centers cc
                      ON cc.tenant_id = lc.tenant_id AND cc.id = lc.cost_center_id
                    WHERE lc.tenant_id = :tenant_id AND lc.id = :lease_id
                    """
                ),
                {"tenant_id": tenant_id, "lease_id": lease_id},
            )
        )
        .mappings()
        .one()
    )
    sched_rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT *
                    FROM lease_schedule_lines
                    WHERE tenant_id = :tenant_id AND lease_id = :lease_id
                    ORDER BY installment_no ASC
                    """
                ),
                {"tenant_id": tenant_id, "lease_id": lease_id},
            )
        )
        .mappings()
        .all()
    )
    return _serialize_lease(row, [_serialize_schedule_line(sr) for sr in sched_rows])


@router.post("/fixed-assets/{asset_id}/dispose", response_model=FixedAssetDisposeResultOut)
async def dispose_fixed_asset(
    slug: str,
    asset_id: str,
    payload: FixedAssetDisposeIn,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> FixedAssetDisposeResultOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    asset_uuid = _uuid_or_422(asset_id, "asset_id")
    disposal_dt, disposal_period = _resolve_date_and_period(
        payload.disposal_date, payload.disposal_period, label="disposal"
    )

    asset = (
        (
            await db.execute(
                text(
                    """
                    SELECT *
                    FROM fixed_assets
                    WHERE tenant_id = :tenant_id AND id = :asset_id
                    FOR UPDATE
                    """
                ),
                {"tenant_id": tenant["id"], "asset_id": asset_uuid},
            )
        )
        .mappings()
        .first()
    )
    if not asset:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fixed asset not found")
    if asset["status"] == "DISPOSED":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Fixed asset is already disposed",
        )
    acq_date: date = asset["acquisition_date"]  # type: ignore[assignment]
    if disposal_dt < acq_date:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="disposal_date cannot be earlier than acquisition_date",
        )

    await check_accounting_period(db, tenant["id"], disposal_dt)

    cost = _q(asset["acquisition_cost"])
    accum = _q(asset["accumulated_depreciation"])
    carrying_amt = _q(cost - accum)
    proceeds = _q(payload.proceeds_amount)
    gain_loss = _q(proceeds - carrying_amt)

    codes_to_validate: list[str] = []
    if proceeds > _ZERO:
        codes_to_validate.append(payload.settlement_account_code)
    if gain_loss > _ZERO:
        codes_to_validate.append(payload.gain_account_code)
    elif gain_loss < _ZERO:
        codes_to_validate.append(payload.loss_account_code)
    acct_map = (
        await _validate_postable_accounts(db, tenant_id=tenant["id"], codes=codes_to_validate)
        if codes_to_validate
        else {}
    )

    cc_id = asset["cost_center_id"]
    settlement_acct = acct_map.get(
        payload.settlement_account_code,
        LEGACY_CODE_MAP.get(payload.settlement_account_code.strip(), payload.settlement_account_code.strip()),
    )

    j_lines: list[dict[str, object]] = []
    if proceeds > _ZERO:
        j_lines.append(
            {
                "account_code": settlement_acct,
                "cost_center_id": cc_id,
                "debit": proceeds,
                "credit": _ZERO,
                "description": f"IAS 16 Disposal Proceeds - {asset['asset_code']}",
            }
        )
    if accum > _ZERO:
        j_lines.append(
            {
                "account_code": str(asset["accum_depr_account_code"]),
                "cost_center_id": cc_id,
                "debit": accum,
                "credit": _ZERO,
                "description": f"IAS 16 Derecognize Accum Depr - {asset['asset_code']}",
            }
        )
    if gain_loss < _ZERO:
        j_lines.append(
            {
                "account_code": acct_map[payload.loss_account_code],
                "cost_center_id": cc_id,
                "debit": _q(-gain_loss),
                "credit": _ZERO,
                "description": f"IAS 16 Loss on Asset Disposal - {asset['asset_code']}",
            }
        )
    j_lines.append(
        {
            "account_code": str(asset["asset_account_code"]),
            "cost_center_id": cc_id,
            "debit": _ZERO,
            "credit": cost,
            "description": f"IAS 16 Derecognize Gross Asset Cost - {asset['asset_code']}",
        }
    )
    if gain_loss > _ZERO:
        j_lines.append(
            {
                "account_code": acct_map[payload.gain_account_code],
                "cost_center_id": cc_id,
                "debit": _ZERO,
                "credit": gain_loss,
                "description": f"IAS 16 Gain on Asset Disposal - {asset['asset_code']}",
            }
        )

    entry_id = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=disposal_dt,
        currency=str(asset["currency_code"]),
        description=f"IAS 16 Fixed Asset Disposal: {asset['asset_code']} ({disposal_period})",
        lines=j_lines,
        status_target="posted",
        allow_control_accounts=False,
        source_type="ias16_asset_disposal",
        source_id=str(asset["id"]),
        idempotency_key=f"ias16-dispose:{asset['id']}",
    )

    clean_notes = payload.notes.strip() if payload.notes and payload.notes.strip() else None
    await db.execute(
        text(
            """
            UPDATE fixed_assets
            SET status = 'DISPOSED',
                disposed_at = :disposed_at,
                disposal_period = :disposal_period,
                disposal_proceeds = :disposal_proceeds,
                disposal_gain_loss = :disposal_gain_loss,
                disposal_settlement_account_code = :settlement_acct,
                disposal_journal_entry_id = :entry_id,
                disposal_notes = :disposal_notes,
                updated_at = NOW()
            WHERE tenant_id = :tenant_id AND id = :asset_id
            """
        ),
        {
            "disposed_at": disposal_dt,
            "disposal_period": disposal_period,
            "disposal_proceeds": proceeds,
            "disposal_gain_loss": gain_loss,
            "settlement_acct": settlement_acct if proceeds > _ZERO else None,
            "entry_id": entry_id,
            "disposal_notes": clean_notes,
            "tenant_id": tenant["id"],
            "asset_id": asset["id"],
        },
    )

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],  # type: ignore[arg-type]
        entity_type="fixed_asset",
        entity_id=str(asset["id"]),
        action="fixed_asset_disposed",
        actor=auth.actor_id,
        notes=(
            f"{asset['asset_code']} disposed on {disposal_dt.isoformat()} "
            f"(NBV={_fmt(carrying_amt)}, Proceeds={_fmt(proceeds)}, Gain/Loss={_fmt(gain_loss)})"
        ),
        details={
            "asset_code": str(asset["asset_code"]),
            "disposal_date": disposal_dt.isoformat(),
            "disposal_period": disposal_period,
            "carrying_amount": _fmt(carrying_amt),
            "proceeds_amount": _fmt(proceeds),
            "gain_loss_amount": _fmt(gain_loss),
            "journal_entry_id": str(entry_id),
        },
    )
    await db.commit()
    asset_out = await _load_asset_out(db, tenant_id=tenant["id"], asset_id=asset["id"])
    return FixedAssetDisposeResultOut(
        store_slug=str(tenant["slug"]),
        asset_id=str(asset["id"]),
        asset_code=str(asset["asset_code"]),
        disposal_date=disposal_dt.isoformat(),
        disposal_period=disposal_period,
        acquisition_cost=_fmt(cost),
        accumulated_depreciation=_fmt(accum),
        carrying_amount=_fmt(carrying_amt),
        proceeds_amount=_fmt(proceeds),
        gain_loss_amount=_fmt(gain_loss),
        journal_entry_id=str(entry_id),
        asset=asset_out,
    )


@router.post("/leases/{lease_id}/remeasure", response_model=LeaseRemeasureResultOut)
async def remeasure_lease_contract(
    slug: str,
    lease_id: str,
    payload: LeaseRemeasureIn,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> LeaseRemeasureResultOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    lease_uuid = _uuid_or_422(lease_id, "lease_id")
    eff_dt, eff_period = _resolve_date_and_period(
        payload.effective_date, payload.effective_period, label="effective"
    )

    lease = (
        (
            await db.execute(
                text(
                    """
                    SELECT *
                    FROM lease_contracts
                    WHERE tenant_id = :tenant_id AND id = :lease_id
                    FOR UPDATE
                    """
                ),
                {"tenant_id": tenant["id"], "lease_id": lease_uuid},
            )
        )
        .mappings()
        .first()
    )
    if not lease:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lease contract not found")
    if lease["status"] != "ACTIVE":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot remeasure lease when status is {lease['status']}",
        )
    commencement_dt: date = lease["commencement_date"]  # type: ignore[assignment]
    if eff_dt < commencement_dt:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="effective_date cannot be earlier than commencement_date",
        )

    await check_accounting_period(db, tenant["id"], eff_dt)

    sched_rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT *
                    FROM lease_schedule_lines
                    WHERE tenant_id = :tenant_id AND lease_id = :lease_id
                    ORDER BY installment_no ASC
                    FOR UPDATE
                    """
                ),
                {"tenant_id": tenant["id"], "lease_id": lease["id"]},
            )
        )
        .mappings()
        .all()
    )
    posted_lines = [r for r in sched_rows if r["status"] == "POSTED"]
    scheduled_lines = [r for r in sched_rows if r["status"] == "SCHEDULED"]
    if scheduled_lines:
        schedule_start_date, _ = _period_bounds(str(scheduled_lines[0]["period_code"]))
    elif posted_lines:
        last_posted_start, _ = _period_bounds(str(posted_lines[-1]["period_code"]))
        _, schedule_start_date = _add_months_ym(last_posted_start, 1)
    else:
        schedule_start_date = eff_dt

    prev_liab = _q(lease["remaining_lease_liability"])
    prev_rou_nbv = _q(lease["rou_net_book_value"])
    start_inst = len(posted_lines) + 1

    (
        new_pv,
        liability_delta,
        rou_adjustment,
        pnl_gain,
        new_rou_nbv,
        new_lines,
    ) = build_ifrs16_remeasurement_schedule(
        schedule_start_date=schedule_start_date,
        start_installment_no=start_inst,
        remaining_term_months=payload.new_remaining_term_months,
        new_monthly_payment=payload.new_monthly_payment,
        new_annual_discount_rate_pct=payload.new_annual_discount_rate_pct,
        previous_remaining_liability=prev_liab,
        previous_rou_nbv=prev_rou_nbv,
    )

    remeasure_seq = int(lease.get("remeasurement_count") or 0) + 1
    cc_id = lease["cost_center_id"]
    entry_id: uuid.UUID | None = None

    if liability_delta != _ZERO:
        j_lines: list[dict[str, object]] = []
        if liability_delta > _ZERO:
            j_lines.append(
                {
                    "account_code": str(lease["rou_asset_account_code"]),
                    "cost_center_id": cc_id,
                    "debit": liability_delta,
                    "credit": _ZERO,
                    "description": f"IFRS 16 Remeasurement ROU Increase - {lease['lease_code']}",
                }
            )
            j_lines.append(
                {
                    "account_code": str(lease["lease_liability_account_code"]),
                    "cost_center_id": cc_id,
                    "debit": _ZERO,
                    "credit": liability_delta,
                    "description": f"IFRS 16 Remeasurement Liability Increase - {lease['lease_code']}",
                }
            )
        else:
            decrease_amt = _q(-liability_delta)
            rou_reduction = _q(-rou_adjustment)
            j_lines.append(
                {
                    "account_code": str(lease["lease_liability_account_code"]),
                    "cost_center_id": cc_id,
                    "debit": decrease_amt,
                    "credit": _ZERO,
                    "description": f"IFRS 16 Remeasurement Liability Reduction - {lease['lease_code']}",
                }
            )
            if rou_reduction > _ZERO:
                j_lines.append(
                    {
                        "account_code": str(lease["rou_asset_account_code"]),
                        "cost_center_id": cc_id,
                        "debit": _ZERO,
                        "credit": rou_reduction,
                        "description": f"IFRS 16 Remeasurement ROU Reduction - {lease['lease_code']}",
                    }
                )
            if pnl_gain > _ZERO:
                acct_map = await _validate_postable_accounts(
                    db, tenant_id=tenant["id"], codes=[payload.gain_account_code]
                )
                j_lines.append(
                    {
                        "account_code": acct_map[payload.gain_account_code],
                        "cost_center_id": cc_id,
                        "debit": _ZERO,
                        "credit": pnl_gain,
                        "description": f"IFRS 16 Remeasurement Gain (ROU Floor) - {lease['lease_code']}",
                    }
                )

        entry_id = await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=auth.actor_id,
            entry_date=eff_dt,
            currency=str(lease["currency_code"]),
            description=f"IFRS 16 Lease Remeasurement #{remeasure_seq}: {lease['lease_code']} ({eff_period})",
            lines=j_lines,
            status_target="posted",
            allow_control_accounts=False,
            source_type="ifrs16_lease_remeasurement",
            source_id=f"{lease['id']}:{remeasure_seq}",
            idempotency_key=f"ifrs16-remeasure:{lease['id']}:{remeasure_seq}",
        )

    await db.execute(
        text(
            """
            DELETE FROM lease_schedule_lines
            WHERE tenant_id = :tenant_id AND lease_id = :lease_id AND status = 'SCHEDULED'
            """
        ),
        {"tenant_id": tenant["id"], "lease_id": lease["id"]},
    )
    for item in new_lines:
        await db.execute(
            text(
                """
                INSERT INTO lease_schedule_lines (
                    tenant_id, lease_id, installment_no, period_code, due_date,
                    opening_liability, payment_amount, interest_amount,
                    principal_amount, closing_liability,
                    rou_amortization_amount, rou_nbv_after, status
                )
                VALUES (
                    :tenant_id, :lease_id, :installment_no, :period_code, :due_date,
                    :opening_liability, :payment_amount, :interest_amount,
                    :principal_amount, :closing_liability,
                    :rou_amortization_amount, :rou_nbv_after, 'SCHEDULED'
                )
                """
            ),
            {"tenant_id": tenant["id"], "lease_id": lease["id"], **item},
        )

    new_total_term = len(posted_lines) + payload.new_remaining_term_months
    new_init_rou = _q(_q(lease["initial_rou_asset"]) + rou_adjustment)
    await db.execute(
        text(
            """
            UPDATE lease_contracts
            SET term_months = :term_months,
                monthly_payment = :monthly_payment,
                annual_discount_rate_pct = :discount_rate,
                initial_rou_asset = :init_rou,
                remaining_lease_liability = :rem_liab,
                rou_net_book_value = :rou_nbv,
                remeasurement_count = :remeasure_cnt,
                last_remeasured_at = :remeasured_at,
                last_remeasurement_journal_entry_id = COALESCE(:entry_id, last_remeasurement_journal_entry_id),
                updated_at = NOW()
            WHERE tenant_id = :tenant_id AND id = :lease_id
            """
        ),
        {
            "term_months": new_total_term,
            "monthly_payment": _q(payload.new_monthly_payment),
            "discount_rate": Decimal(str(payload.new_annual_discount_rate_pct)),
            "init_rou": new_init_rou,
            "rem_liab": new_pv,
            "rou_nbv": new_rou_nbv,
            "remeasure_cnt": remeasure_seq,
            "remeasured_at": eff_dt,
            "entry_id": entry_id,
            "tenant_id": tenant["id"],
            "lease_id": lease["id"],
        },
    )

    clean_notes = payload.notes.strip() if payload.notes and payload.notes.strip() else None
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],  # type: ignore[arg-type]
        entity_type="lease_contract",
        entity_id=str(lease["id"]),
        action="lease_contract_remeasured",
        actor=auth.actor_id,
        notes=(
            f"{lease['lease_code']} remeasured #{remeasure_seq} on {eff_dt.isoformat()} "
            f"(Liab {_fmt(prev_liab)} -> {_fmt(new_pv)}, ROU NBV {_fmt(prev_rou_nbv)} -> {_fmt(new_rou_nbv)})"
        ),
        details={
            "lease_code": str(lease["lease_code"]),
            "remeasurement_count": remeasure_seq,
            "effective_date": eff_dt.isoformat(),
            "effective_period": eff_period,
            "previous_remaining_liability": _fmt(prev_liab),
            "new_remaining_liability": _fmt(new_pv),
            "liability_delta": _fmt(liability_delta),
            "rou_adjustment": _fmt(rou_adjustment),
            "pnl_gain_amount": _fmt(pnl_gain),
            "journal_entry_id": str(entry_id) if entry_id else None,
            "notes": clean_notes,
        },
    )
    await db.commit()
    lease_out = await _load_lease_out(db, tenant_id=tenant["id"], lease_id=lease["id"])
    return LeaseRemeasureResultOut(
        store_slug=str(tenant["slug"]),
        lease_id=str(lease["id"]),
        lease_code=str(lease["lease_code"]),
        effective_date=eff_dt.isoformat(),
        effective_period=eff_period,
        previous_remaining_liability=_fmt(prev_liab),
        new_remaining_liability=_fmt(new_pv),
        liability_delta=_fmt(liability_delta),
        previous_rou_nbv=_fmt(prev_rou_nbv),
        new_rou_nbv=_fmt(new_rou_nbv),
        rou_adjustment=_fmt(rou_adjustment),
        pnl_gain_amount=_fmt(pnl_gain),
        journal_entry_id=str(entry_id) if entry_id else None,
        lease=lease_out,
    )


@router.post("/leases/{lease_id}/terminate", response_model=LeaseTerminateResultOut)
async def terminate_lease_contract(
    slug: str,
    lease_id: str,
    payload: LeaseTerminateIn,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> LeaseTerminateResultOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    lease_uuid = _uuid_or_422(lease_id, "lease_id")
    term_dt, term_period = _resolve_date_and_period(
        payload.termination_date, payload.termination_period, label="termination"
    )

    lease = (
        (
            await db.execute(
                text(
                    """
                    SELECT *
                    FROM lease_contracts
                    WHERE tenant_id = :tenant_id AND id = :lease_id
                    FOR UPDATE
                    """
                ),
                {"tenant_id": tenant["id"], "lease_id": lease_uuid},
            )
        )
        .mappings()
        .first()
    )
    if not lease:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lease contract not found")
    if lease["status"] != "ACTIVE":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot terminate lease when status is {lease['status']}",
        )
    commencement_dt: date = lease["commencement_date"]  # type: ignore[assignment]
    if term_dt < commencement_dt:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="termination_date cannot be earlier than commencement_date",
        )

    await check_accounting_period(db, tenant["id"], term_dt)

    rem_liab = _q(lease["remaining_lease_liability"])
    rou_gross = _q(lease["initial_rou_asset"])
    rou_accum = _q(lease["rou_accumulated_amortization"])
    rou_nbv = _q(lease["rou_net_book_value"])
    penalty = _q(payload.termination_penalty)
    gain_loss = _q(rem_liab - rou_nbv - penalty)

    raw_settle = (
        payload.settlement_account_code.strip()
        if payload.settlement_account_code and payload.settlement_account_code.strip()
        else str(lease["payment_account_code"])
    )
    codes_to_validate: list[str] = []
    if penalty > _ZERO:
        codes_to_validate.append(raw_settle)
    if gain_loss > _ZERO:
        codes_to_validate.append(payload.gain_account_code)
    elif gain_loss < _ZERO:
        codes_to_validate.append(payload.loss_account_code)
    acct_map = (
        await _validate_postable_accounts(db, tenant_id=tenant["id"], codes=codes_to_validate)
        if codes_to_validate
        else {}
    )

    cc_id = lease["cost_center_id"]
    j_lines: list[dict[str, object]] = []
    if rem_liab > _ZERO:
        j_lines.append(
            {
                "account_code": str(lease["lease_liability_account_code"]),
                "cost_center_id": cc_id,
                "debit": rem_liab,
                "credit": _ZERO,
                "description": f"IFRS 16 Derecognize Lease Liability - {lease['lease_code']}",
            }
        )
    if rou_accum > _ZERO:
        j_lines.append(
            {
                "account_code": str(lease["rou_accum_amort_account_code"]),
                "cost_center_id": cc_id,
                "debit": rou_accum,
                "credit": _ZERO,
                "description": f"IFRS 16 Derecognize ROU Accum Amort - {lease['lease_code']}",
            }
        )
    if gain_loss < _ZERO:
        j_lines.append(
            {
                "account_code": acct_map[payload.loss_account_code],
                "cost_center_id": cc_id,
                "debit": _q(-gain_loss),
                "credit": _ZERO,
                "description": f"IFRS 16 Loss on Lease Termination - {lease['lease_code']}",
            }
        )
    if rou_gross > _ZERO:
        j_lines.append(
            {
                "account_code": str(lease["rou_asset_account_code"]),
                "cost_center_id": cc_id,
                "debit": _ZERO,
                "credit": rou_gross,
                "description": f"IFRS 16 Derecognize Gross ROU Asset - {lease['lease_code']}",
            }
        )
    if penalty > _ZERO:
        j_lines.append(
            {
                "account_code": acct_map[raw_settle],
                "cost_center_id": cc_id,
                "debit": _ZERO,
                "credit": penalty,
                "description": f"IFRS 16 Lease Termination Penalty - {lease['lease_code']}",
            }
        )
    if gain_loss > _ZERO:
        j_lines.append(
            {
                "account_code": acct_map[payload.gain_account_code],
                "cost_center_id": cc_id,
                "debit": _ZERO,
                "credit": gain_loss,
                "description": f"IFRS 16 Gain on Lease Termination - {lease['lease_code']}",
            }
        )

    entry_id = await PostingEngine.create_journal(
        db,
        tenant_id=tenant["id"],
        actor=auth.actor_id,
        entry_date=term_dt,
        currency=str(lease["currency_code"]),
        description=f"IFRS 16 Early Lease Termination: {lease['lease_code']} ({term_period})",
        lines=j_lines,
        status_target="posted",
        allow_control_accounts=False,
        source_type="ifrs16_lease_termination",
        source_id=str(lease["id"]),
        idempotency_key=f"ifrs16-terminate:{lease['id']}",
    )

    cancelled_rows = (
        await db.execute(
            text(
                """
                UPDATE lease_schedule_lines
                SET status = 'CANCELLED'
                WHERE tenant_id = :tenant_id AND lease_id = :lease_id AND status = 'SCHEDULED'
                RETURNING id
                """
            ),
            {"tenant_id": tenant["id"], "lease_id": lease["id"]},
        )
    ).all()
    cancelled_count = len(cancelled_rows)

    clean_notes = payload.notes.strip() if payload.notes and payload.notes.strip() else None
    await db.execute(
        text(
            """
            UPDATE lease_contracts
            SET remaining_lease_liability = 0.00,
                rou_net_book_value = 0.00,
                status = 'TERMINATED',
                terminated_at = :terminated_at,
                termination_period = :term_period,
                termination_penalty = :term_penalty,
                termination_gain_loss = :term_gain_loss,
                termination_journal_entry_id = :entry_id,
                termination_notes = :term_notes,
                updated_at = NOW()
            WHERE tenant_id = :tenant_id AND id = :lease_id
            """
        ),
        {
            "terminated_at": term_dt,
            "term_period": term_period,
            "term_penalty": penalty,
            "term_gain_loss": gain_loss,
            "entry_id": entry_id,
            "term_notes": clean_notes,
            "tenant_id": tenant["id"],
            "lease_id": lease["id"],
        },
    )

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],  # type: ignore[arg-type]
        entity_type="lease_contract",
        entity_id=str(lease["id"]),
        action="lease_contract_terminated",
        actor=auth.actor_id,
        notes=(
            f"{lease['lease_code']} terminated on {term_dt.isoformat()} "
            f"(Liab={_fmt(rem_liab)}, ROU={_fmt(rou_nbv)}, Penalty={_fmt(penalty)}, Gain/Loss={_fmt(gain_loss)})"
        ),
        details={
            "lease_code": str(lease["lease_code"]),
            "termination_date": term_dt.isoformat(),
            "termination_period": term_period,
            "derecognized_liability": _fmt(rem_liab),
            "derecognized_rou_nbv": _fmt(rou_nbv),
            "termination_penalty": _fmt(penalty),
            "gain_loss_amount": _fmt(gain_loss),
            "cancelled_installments": cancelled_count,
            "journal_entry_id": str(entry_id),
        },
    )
    await db.commit()
    lease_out = await _load_lease_out(db, tenant_id=tenant["id"], lease_id=lease["id"])
    return LeaseTerminateResultOut(
        store_slug=str(tenant["slug"]),
        lease_id=str(lease["id"]),
        lease_code=str(lease["lease_code"]),
        termination_date=term_dt.isoformat(),
        termination_period=term_period,
        derecognized_liability=_fmt(rem_liab),
        derecognized_rou_nbv=_fmt(rou_nbv),
        termination_penalty=_fmt(penalty),
        gain_loss_amount=_fmt(gain_loss),
        cancelled_installments=cancelled_count,
        journal_entry_id=str(entry_id),
        lease=lease_out,
    )
