"""Store-scoped Cost Centers & Departmental/Branch Budgets (/api/v1/stores/{slug}/erp/*)."""

from __future__ import annotations

import calendar
import csv
import io
import re
import uuid
from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import LEGACY_CODE_MAP, POSTED_QUANT, ensure_default_accounts
from app.governance_audit import write_governance_audit
from app.main import AuthVerifyOut, get_db, require_staff_token
from app.media import validate_tenant_slug
from app.statement_exports import sanitize_csv_text
from app.store_rbac import effective_permissions

router = APIRouter(prefix="/api/v1/stores/{slug}/erp", tags=["cost-centers-and-budgets"])

CenterType = Literal["BRANCH", "DEPARTMENT", "WORKSHOP", "WAREHOUSE"]
VarianceStatus = Literal[
    "UNDER_BUDGET",
    "OVER_BUDGET",
    "ON_BUDGET",
    "ABOVE_TARGET",
    "BELOW_TARGET",
    "UNBUDGETED",
]

_COST_CENTER_CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{1,31}$")
_PERIOD_YM_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
_VALID_CURRENCIES = frozenset({"YER", "USD", "SAR"})
_MAX_BUDGET = Decimal("999999999999.99")
_HUNDRED = Decimal("100")


def _q(value: object) -> Decimal:
    return Decimal(str(value if value is not None else "0")).quantize(
        POSTED_QUANT, rounding=ROUND_HALF_UP
    )


def _fmt(value: Decimal) -> str:
    return f"{value.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP):.2f}"


def _uuid_or_422(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw.strip())
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"Invalid {label}") from exc


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _period_bounds(period_code: str) -> tuple[date, date]:
    if not _PERIOD_YM_RE.fullmatch(period_code):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="period must use YYYY-MM format",
        )
    year_str, month_str = period_code.split("-")
    year = int(year_str)
    month = int(month_str)
    last_day = calendar.monthrange(year, month)[1]
    return date(year, month, 1), date(year, month, last_day)


async def _authorize_store_erp(
    db: AsyncSession,
    *,
    slug: str,
    required_permission: Literal["treasury:read", "treasury:post"],
    auth: AuthVerifyOut,
    x_tenant_slug: str | None = None,
) -> Mapping[str, object]:
    clean_slug = validate_tenant_slug(slug)
    tenant = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, slug, name, default_currency
                    FROM tenants
                    WHERE lower(slug) = lower(:slug) AND is_active = TRUE
                    """
                ),
                {"slug": clean_slug},
            )
        )
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Store not found")

    if x_tenant_slug and x_tenant_slug.strip().lower() != str(tenant["slug"]).lower():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="X-Tenant-Slug does not match target store slug",
        )

    if auth.auth_source == "session":
        platform_role = str(auth.platform_role or "").upper()
        allowed_platform = (
            platform_role in {"PLATFORM_ADMIN", "FINANCE_ADMIN"}
            or (required_permission == "treasury:read" and platform_role == "OPS_SUPPORT")
        )
        if not allowed_platform:
            if not auth.user_id:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Store membership required")
            uid = _uuid_or_422(str(auth.user_id), "user_id")
            memberships = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT role_code, permissions
                            FROM store_memberships
                            WHERE store_id = :store_id AND user_id = :user_id AND is_active = TRUE
                            """
                        ),
                        {"store_id": tenant["id"], "user_id": uid},
                    )
                )
                .mappings()
                .all()
            )
            if not memberships:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Active membership in this store is required",
                )
            granted: set[str] = set()
            for row in memberships:
                granted |= effective_permissions(row["role_code"], row["permissions"])
            if required_permission not in granted:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Missing required store permission: {required_permission}",
                )
    else:
        granted_api = set(auth.permissions or ())
        if required_permission not in granted_api:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required permission: {required_permission}",
            )

    await ensure_default_accounts(db, tenant["id"])
    return tenant


class CostCenterCreateIn(BaseModel):
    code: str = Field(min_length=2, max_length=32)
    name_ar: str = Field(min_length=2, max_length=160)
    name_en: str = Field(min_length=2, max_length=160)
    center_type: CenterType
    is_active: bool = True

    @field_validator("code")
    @classmethod
    def _clean_code(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not _COST_CENTER_CODE_RE.fullmatch(cleaned):
            raise ValueError("code must match ^[A-Z0-9][A-Z0-9_-]{1,31}$")
        return cleaned

    @field_validator("name_ar", "name_en")
    @classmethod
    def _clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Name must contain at least 2 non-whitespace characters")
        return cleaned


class CostCenterUpdateIn(BaseModel):
    name_ar: str | None = Field(default=None, min_length=2, max_length=160)
    name_en: str | None = Field(default=None, min_length=2, max_length=160)
    center_type: CenterType | None = None
    is_active: bool | None = None

    @field_validator("name_ar", "name_en")
    @classmethod
    def _clean_opt_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Name must contain at least 2 non-whitespace characters")
        return cleaned


class CostCenterOut(BaseModel):
    id: str
    code: str
    name_ar: str
    name_en: str
    center_type: CenterType
    is_active: bool
    created_at: str | None = None
    updated_at: str | None = None


class BudgetLineUpsertIn(BaseModel):
    cost_center_id: str = Field(min_length=1, max_length=64)
    account_code: str = Field(min_length=4, max_length=16)
    period_code: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    budget_amount: Decimal = Field(ge=Decimal("0"), le=_MAX_BUDGET, allow_inf_nan=False)
    currency_code: str | None = Field(default=None, max_length=8)
    notes: str | None = Field(default=None, max_length=500)

    @field_validator("account_code")
    @classmethod
    def _clean_account(cls, value: str) -> str:
        cleaned = value.strip()
        return LEGACY_CODE_MAP.get(cleaned, cleaned)

    @field_validator("currency_code")
    @classmethod
    def _clean_currency(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        cleaned = value.strip().upper()
        if cleaned not in _VALID_CURRENCIES:
            raise ValueError("currency_code must be YER, USD, or SAR")
        return cleaned


class BudgetLineOut(BaseModel):
    id: str
    cost_center_id: str
    cost_center_code: str
    cost_center_name_ar: str
    cost_center_name_en: str
    center_type: CenterType
    account_code: str
    account_name_ar: str
    account_name_en: str
    account_category: str
    period_code: str
    budget_amount: str
    currency_code: str
    notes: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class BudgetVarianceRowOut(BaseModel):
    cost_center_id: str
    cost_center_code: str
    cost_center_name_ar: str
    cost_center_name_en: str
    center_type: CenterType
    account_code: str
    account_name_ar: str
    account_name_en: str
    account_category: str
    normal_balance: Literal["debit", "credit"]
    period_code: str
    currency_code: str
    budget_amount: str
    actual_amount: str
    variance_amount: str
    over_under_amount: str
    variance_pct: str
    utilization_pct: str
    variance_status: VarianceStatus
    is_unbudgeted: bool
    notes: str | None = None


class CostCenterVarianceRollupOut(BaseModel):
    cost_center_id: str
    cost_center_code: str
    cost_center_name_ar: str
    cost_center_name_en: str
    center_type: CenterType
    currency_code: str
    budget_total: str
    actual_total: str
    variance_total: str
    variance_pct: str
    utilization_pct: str
    line_count: int
    over_budget_count: int


class BudgetVarianceTotalsOut(BaseModel):
    currency_code: str
    total_budget: str
    total_actual: str
    total_variance: str
    total_variance_pct: str
    total_utilization_pct: str
    line_count: int
    over_budget_count: int
    unbudgeted_count: int


class BudgetVarianceReportOut(BaseModel):
    store_slug: str
    period: str
    period_start: str
    period_end: str
    base_currency: str
    totals: BudgetVarianceTotalsOut
    by_cost_center: list[CostCenterVarianceRollupOut]
    items: list[BudgetVarianceRowOut]


def _serialize_cost_center(row: Mapping[str, object]) -> CostCenterOut:
    return CostCenterOut(
        id=str(row["id"]),
        code=str(row["code"]),
        name_ar=str(row["name_ar"]),
        name_en=str(row["name_en"]),
        center_type=row["center_type"],  # type: ignore[arg-type]
        is_active=bool(row["is_active"]),
        created_at=_iso(row["created_at"]),  # type: ignore[arg-type]
        updated_at=_iso(row["updated_at"]),  # type: ignore[arg-type]
    )


def _serialize_budget_line(row: Mapping[str, object]) -> BudgetLineOut:
    return BudgetLineOut(
        id=str(row["id"]),
        cost_center_id=str(row["cost_center_id"]),
        cost_center_code=str(row["cost_center_code"]),
        cost_center_name_ar=str(row["cost_center_name_ar"]),
        cost_center_name_en=str(row["cost_center_name_en"]),
        center_type=row["center_type"],  # type: ignore[arg-type]
        account_code=str(row["account_code"]),
        account_name_ar=str(row["account_name_ar"]),
        account_name_en=str(row["account_name_en"]),
        account_category=str(row["account_category"]),
        period_code=str(row["period_code"]),
        budget_amount=_fmt(_q(row["budget_amount"])),
        currency_code=str(row["currency_code"]),
        notes=str(row["notes"]) if row["notes"] is not None else None,
        created_at=_iso(row["created_at"]),  # type: ignore[arg-type]
        updated_at=_iso(row["updated_at"]),  # type: ignore[arg-type]
    )


@router.get("/cost-centers", response_model=list[CostCenterOut])
async def list_cost_centers(
    slug: str,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    include_inactive: bool = False,
    center_type: CenterType | None = None,
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> list[CostCenterOut]:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:read",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    clauses = ["tenant_id = :tenant_id"]
    params: dict[str, object] = {"tenant_id": tenant["id"]}
    if not include_inactive:
        clauses.append("is_active = TRUE")
    if center_type is not None:
        clauses.append("center_type = :center_type")
        params["center_type"] = center_type
    where_sql = " AND ".join(clauses)
    rows = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT id, code, name_ar, name_en, center_type, is_active, created_at, updated_at
                    FROM cost_centers
                    WHERE {where_sql}
                    ORDER BY code ASC
                    """
                ),
                params,
            )
        )
        .mappings()
        .all()
    )
    return [_serialize_cost_center(row) for row in rows]


@router.post("/cost-centers", response_model=CostCenterOut, status_code=status.HTTP_201_CREATED)
async def create_cost_center(
    slug: str,
    payload: CostCenterCreateIn,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> CostCenterOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    try:
        row = (
            (
                await db.execute(
                    text(
                        """
                        INSERT INTO cost_centers
                            (tenant_id, code, name_ar, name_en, center_type, is_active)
                        VALUES
                            (:tenant_id, :code, :name_ar, :name_en, :center_type, :is_active)
                        RETURNING id, code, name_ar, name_en, center_type, is_active, created_at, updated_at
                        """
                    ),
                    {
                        "tenant_id": tenant["id"],
                        "code": payload.code,
                        "name_ar": payload.name_ar,
                        "name_en": payload.name_en,
                        "center_type": payload.center_type,
                        "is_active": payload.is_active,
                    },
                )
            )
            .mappings()
            .one()
        )
    except IntegrityError as exc:
        await db.rollback()
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if constraint == "uq_cost_centers_tenant_code":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cost center code already exists in this store",
            ) from exc
        raise

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],  # type: ignore[arg-type]
        entity_type="cost_center",
        entity_id=str(row["id"]),
        action="cost_center_created",
        actor=auth.actor_id,
        notes=f"{payload.code} ({payload.center_type})",
        details={"code": payload.code, "center_type": payload.center_type, "is_active": payload.is_active},
    )
    await db.commit()
    return _serialize_cost_center(row)


@router.patch("/cost-centers/{cost_center_id}", response_model=CostCenterOut)
async def update_cost_center(
    slug: str,
    cost_center_id: str,
    payload: CostCenterUpdateIn,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> CostCenterOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    cc_uuid = _uuid_or_422(cost_center_id, "cost_center_id")
    updates: list[str] = ["updated_at = NOW()"]
    params: dict[str, object] = {"tenant_id": tenant["id"], "id": cc_uuid}
    if payload.name_ar is not None:
        updates.append("name_ar = :name_ar")
        params["name_ar"] = payload.name_ar
    if payload.name_en is not None:
        updates.append("name_en = :name_en")
        params["name_en"] = payload.name_en
    if payload.center_type is not None:
        updates.append("center_type = :center_type")
        params["center_type"] = payload.center_type
    if payload.is_active is not None:
        updates.append("is_active = :is_active")
        params["is_active"] = payload.is_active

    row = (
        (
            await db.execute(
                text(
                    f"""
                    UPDATE cost_centers
                    SET {", ".join(updates)}
                    WHERE tenant_id = :tenant_id AND id = :id
                    RETURNING id, code, name_ar, name_en, center_type, is_active, created_at, updated_at
                    """
                ),
                params,
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cost center not found")

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],  # type: ignore[arg-type]
        entity_type="cost_center",
        entity_id=str(row["id"]),
        action="cost_center_updated",
        actor=auth.actor_id,
        notes=str(row["code"]),
        details={"is_active": bool(row["is_active"]), "center_type": str(row["center_type"])},
    )
    await db.commit()
    return _serialize_cost_center(row)


@router.get("/budgets", response_model=list[BudgetLineOut])
async def list_budgets(
    slug: str,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period: str | None = Query(default=None),
    cost_center_id: str | None = Query(default=None),
    account_code: str | None = Query(default=None),
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> list[BudgetLineOut]:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:read",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    clauses = ["b.tenant_id = :tenant_id"]
    params: dict[str, object] = {"tenant_id": tenant["id"]}
    if period is not None and period.strip():
        clean_period = period.strip()
        _period_bounds(clean_period)
        clauses.append("b.period_code = :period_code")
        params["period_code"] = clean_period
    if cost_center_id is not None and cost_center_id.strip():
        clauses.append("b.cost_center_id = :cost_center_id")
        params["cost_center_id"] = _uuid_or_422(cost_center_id, "cost_center_id")
    if account_code is not None and account_code.strip():
        clean_acct = LEGACY_CODE_MAP.get(account_code.strip(), account_code.strip())
        clauses.append("b.account_code = :account_code")
        params["account_code"] = clean_acct

    where_sql = " AND ".join(clauses)
    rows = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT b.id, b.cost_center_id,
                           cc.code AS cost_center_code,
                           cc.name_ar AS cost_center_name_ar,
                           cc.name_en AS cost_center_name_en,
                           cc.center_type,
                           b.account_code,
                           a.name_ar AS account_name_ar,
                           a.name_en AS account_name_en,
                           a.category AS account_category,
                           b.period_code, b.budget_amount, b.currency_code, b.notes,
                           b.created_at, b.updated_at
                    FROM budget_lines b
                    JOIN cost_centers cc
                      ON cc.tenant_id = b.tenant_id AND cc.id = b.cost_center_id
                    JOIN accounting_accounts a
                      ON a.tenant_id = b.tenant_id AND a.code = b.account_code
                    WHERE {where_sql}
                    ORDER BY b.period_code DESC, cc.code ASC, b.account_code ASC
                    """
                ),
                params,
            )
        )
        .mappings()
        .all()
    )
    return [_serialize_budget_line(row) for row in rows]


@router.post("/budgets", response_model=BudgetLineOut)
async def upsert_budget_line(
    slug: str,
    payload: BudgetLineUpsertIn,
    response: Response,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> BudgetLineOut:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:post",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    cc_uuid = _uuid_or_422(payload.cost_center_id, "cost_center_id")
    cc = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, code, name_ar, name_en, center_type, is_active
                    FROM cost_centers
                    WHERE tenant_id = :tenant_id AND id = :cc_id
                    """
                ),
                {"tenant_id": tenant["id"], "cc_id": cc_uuid},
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
            detail="Cannot set a budget on an inactive cost center",
        )

    acct = (
        (
            await db.execute(
                text(
                    """
                    SELECT code, name_ar, name_en, category, is_active, is_postable
                    FROM accounting_accounts
                    WHERE tenant_id = :tenant_id AND code = :account_code
                    """
                ),
                {"tenant_id": tenant["id"], "account_code": payload.account_code},
            )
        )
        .mappings()
        .first()
    )
    if not acct or not acct["is_active"]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Account {payload.account_code} not found or inactive in this store",
        )
    if not acct["is_postable"]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Account {payload.account_code} is a summary account; select a postable account",
        )

    currency = (payload.currency_code or str(tenant["default_currency"] or "YER")).strip().upper()
    if currency not in _VALID_CURRENCIES:
        currency = "YER"
    amount = _q(payload.budget_amount)
    clean_notes = payload.notes.strip() if payload.notes and payload.notes.strip() else None

    saved = (
        (
            await db.execute(
                text(
                    """
                    INSERT INTO budget_lines
                        (tenant_id, cost_center_id, account_code, period_code,
                         budget_amount, currency_code, notes)
                    VALUES
                        (:tenant_id, :cost_center_id, :account_code, :period_code,
                         :budget_amount, :currency_code, :notes)
                    ON CONFLICT (tenant_id, cost_center_id, account_code, period_code)
                    DO UPDATE SET
                        budget_amount = EXCLUDED.budget_amount,
                        currency_code = EXCLUDED.currency_code,
                        notes = EXCLUDED.notes,
                        updated_at = NOW()
                    RETURNING id, created_at, updated_at, (xmax = 0) AS inserted
                    """
                ),
                {
                    "tenant_id": tenant["id"],
                    "cost_center_id": cc["id"],
                    "account_code": str(acct["code"]),
                    "period_code": payload.period_code,
                    "budget_amount": amount,
                    "currency_code": currency,
                    "notes": clean_notes,
                },
            )
        )
        .mappings()
        .one()
    )
    inserted = bool(saved["inserted"])
    response.status_code = status.HTTP_201_CREATED if inserted else status.HTTP_200_OK

    await write_governance_audit(
        db,
        tenant_id=tenant["id"],  # type: ignore[arg-type]
        entity_type="budget_line",
        entity_id=str(saved["id"]),
        action="budget_line_created" if inserted else "budget_line_updated",
        actor=auth.actor_id,
        notes=f"{cc['code']} {acct['code']} {payload.period_code} = {_fmt(amount)} {currency}",
        details={
            "cost_center_id": str(cc["id"]),
            "account_code": str(acct["code"]),
            "period_code": payload.period_code,
            "budget_amount": _fmt(amount),
            "currency_code": currency,
        },
    )
    await db.commit()
    return BudgetLineOut(
        id=str(saved["id"]),
        cost_center_id=str(cc["id"]),
        cost_center_code=str(cc["code"]),
        cost_center_name_ar=str(cc["name_ar"]),
        cost_center_name_en=str(cc["name_en"]),
        center_type=cc["center_type"],  # type: ignore[arg-type]
        account_code=str(acct["code"]),
        account_name_ar=str(acct["name_ar"]),
        account_name_en=str(acct["name_en"]),
        account_category=str(acct["category"]),
        period_code=payload.period_code,
        budget_amount=_fmt(amount),
        currency_code=currency,
        notes=clean_notes,
        created_at=_iso(saved["created_at"]),  # type: ignore[arg-type]
        updated_at=_iso(saved["updated_at"]),  # type: ignore[arg-type]
    )


def _compute_variance_metrics(
    *,
    budget_amt: Decimal,
    actual_amt: Decimal,
    normal_balance: str,
    is_unbudgeted: bool,
) -> tuple[Decimal, Decimal, Decimal, Decimal, VarianceStatus]:
    variance_amt = (budget_amt - actual_amt).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    over_under_amt = (actual_amt - budget_amt).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
    if budget_amt > Decimal("0.00"):
        variance_pct = ((variance_amt * _HUNDRED) / budget_amt).quantize(
            POSTED_QUANT, rounding=ROUND_HALF_UP
        )
        utilization_pct = ((actual_amt * _HUNDRED) / budget_amt).quantize(
            POSTED_QUANT, rounding=ROUND_HALF_UP
        )
    else:
        variance_pct = Decimal("0.00") if actual_amt == Decimal("0.00") else Decimal("-100.00")
        utilization_pct = Decimal("0.00") if actual_amt == Decimal("0.00") else Decimal("100.00")

    if is_unbudgeted and actual_amt != Decimal("0.00"):
        v_status: VarianceStatus = "UNBUDGETED"
    elif actual_amt == budget_amt:
        v_status = "ON_BUDGET"
    elif normal_balance == "credit":
        v_status = "ABOVE_TARGET" if actual_amt > budget_amt else "BELOW_TARGET"
    else:
        v_status = "OVER_BUDGET" if actual_amt > budget_amt else "UNDER_BUDGET"

    return variance_amt, over_under_amt, variance_pct, utilization_pct, v_status


@router.get("/budgets/variance", response_model=BudgetVarianceReportOut)
async def get_budget_variance(
    slug: str,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    period: str = Query(..., description="Monthly accounting period YYYY-MM"),
    cost_center_id: str | None = Query(default=None),
    format: Literal["json", "csv"] = Query(default="json"),
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> BudgetVarianceReportOut | Response:
    tenant = await _authorize_store_erp(
        db,
        slug=slug,
        required_permission="treasury:read",
        auth=auth,
        x_tenant_slug=x_tenant_slug,
    )
    clean_period = period.strip()
    period_start, period_end = _period_bounds(clean_period)
    base_currency = str(tenant["default_currency"] or "YER").strip().upper()
    cc_filter = _uuid_or_422(cost_center_id, "cost_center_id") if cost_center_id and cost_center_id.strip() else None

    budget_params: dict[str, object] = {"tenant_id": tenant["id"], "period_code": clean_period}
    budget_cc_sql = ""
    if cc_filter is not None:
        budget_cc_sql = " AND b.cost_center_id = :cc_id"
        budget_params["cc_id"] = cc_filter

    budget_rows = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT b.cost_center_id,
                           cc.code AS cost_center_code,
                           cc.name_ar AS cost_center_name_ar,
                           cc.name_en AS cost_center_name_en,
                           cc.center_type,
                           b.account_code,
                           a.name_ar AS account_name_ar,
                           a.name_en AS account_name_en,
                           a.category AS account_category,
                           a.normal_balance,
                           b.budget_amount,
                           b.currency_code,
                           b.notes
                    FROM budget_lines b
                    JOIN cost_centers cc
                      ON cc.tenant_id = b.tenant_id AND cc.id = b.cost_center_id
                    JOIN accounting_accounts a
                      ON a.tenant_id = b.tenant_id AND a.code = b.account_code
                    WHERE b.tenant_id = :tenant_id AND b.period_code = :period_code
                    {budget_cc_sql}
                    ORDER BY cc.code ASC, b.account_code ASC
                    """
                ),
                budget_params,
            )
        )
        .mappings()
        .all()
    )

    actual_params: dict[str, object] = {
        "tenant_id": tenant["id"],
        "period_start": period_start,
        "period_end": period_end,
    }
    actual_cc_sql = ""
    if cc_filter is not None:
        actual_cc_sql = " AND l.cost_center_id = :cc_id"
        actual_params["cc_id"] = cc_filter

    actual_rows = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT l.cost_center_id,
                           cc.code AS cost_center_code,
                           cc.name_ar AS cost_center_name_ar,
                           cc.name_en AS cost_center_name_en,
                           cc.center_type,
                           a.code AS account_code,
                           a.name_ar AS account_name_ar,
                           a.name_en AS account_name_en,
                           a.category AS account_category,
                           a.normal_balance,
                           UPPER(COALESCE(NULLIF(e.currency_code, ''), e.currency, :base_currency)) AS txn_currency,
                           COALESCE(SUM(COALESCE(l.base_debit, l.debit, 0)), 0)::numeric(14,2) AS sum_base_debit,
                           COALESCE(SUM(COALESCE(l.base_credit, l.credit, 0)), 0)::numeric(14,2) AS sum_base_credit,
                           COALESCE(SUM(COALESCE(l.debit, 0)), 0)::numeric(14,2) AS sum_txn_debit,
                           COALESCE(SUM(COALESCE(l.credit, 0)), 0)::numeric(14,2) AS sum_txn_credit
                    FROM accounting_journal_lines l
                    JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                    JOIN cost_centers cc
                      ON cc.tenant_id = l.tenant_id AND cc.id = l.cost_center_id
                    JOIN accounting_accounts a
                      ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                    WHERE l.tenant_id = :tenant_id
                      AND l.cost_center_id IS NOT NULL
                      AND e.status = 'posted'
                      AND e.entry_date BETWEEN :period_start AND :period_end
                      {actual_cc_sql}
                    GROUP BY l.cost_center_id, cc.code, cc.name_ar, cc.name_en, cc.center_type,
                             a.code, a.name_ar, a.name_en, a.category, a.normal_balance,
                             UPPER(COALESCE(NULLIF(e.currency_code, ''), e.currency, :base_currency))
                    ORDER BY cc.code ASC, a.code ASC
                    """
                ),
                {**actual_params, "base_currency": base_currency},
            )
        )
        .mappings()
        .all()
    )

    budget_map: dict[tuple[str, str], Mapping[str, object]] = {}
    meta_map: dict[tuple[str, str], Mapping[str, object]] = {}
    for brow in budget_rows:
        key = (str(brow["cost_center_id"]), str(brow["account_code"]))
        budget_map[key] = brow
        meta_map[key] = brow

    actual_by_pair: dict[tuple[str, str], list[Mapping[str, object]]] = {}
    for arow in actual_rows:
        key = (str(arow["cost_center_id"]), str(arow["account_code"]))
        actual_by_pair.setdefault(key, []).append(arow)
        if key not in meta_map:
            meta_map[key] = arow

    sorted_keys = sorted(
        meta_map.keys(),
        key=lambda k: (str(meta_map[k]["cost_center_code"]), str(meta_map[k]["account_code"])),
    )

    items: list[BudgetVarianceRowOut] = []
    rollup_acc: dict[str, dict[str, object]] = {}
    grand_budget = Decimal("0.00")
    grand_actual = Decimal("0.00")
    over_budget_count = 0
    unbudgeted_count = 0

    for key in sorted_keys:
        meta = meta_map[key]
        brow = budget_map.get(key)
        is_unbudgeted = brow is None
        line_currency = str(brow["currency_code"]).upper() if brow else base_currency
        budget_amt = _q(brow["budget_amount"]) if brow else Decimal("0.00")
        normal_balance = str(meta["normal_balance"])

        sum_dr = Decimal("0.00")
        sum_cr = Decimal("0.00")
        for arow in actual_by_pair.get(key, ()):
            if line_currency == base_currency:
                sum_dr += _q(arow["sum_base_debit"])
                sum_cr += _q(arow["sum_base_credit"])
            elif str(arow["txn_currency"]).upper() == line_currency:
                sum_dr += _q(arow["sum_txn_debit"])
                sum_cr += _q(arow["sum_txn_credit"])

        actual_amt = (
            (sum_cr - sum_dr) if normal_balance == "credit" else (sum_dr - sum_cr)
        ).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

        variance_amt, over_under_amt, variance_pct, utilization_pct, v_status = _compute_variance_metrics(
            budget_amt=budget_amt,
            actual_amt=actual_amt,
            normal_balance=normal_balance,
            is_unbudgeted=is_unbudgeted,
        )

        if v_status == "OVER_BUDGET":
            over_budget_count += 1
        if v_status == "UNBUDGETED":
            unbudgeted_count += 1

        if line_currency == base_currency:
            grand_budget += budget_amt
            grand_actual += actual_amt

        cc_id_str = str(meta["cost_center_id"])
        cc_bucket = rollup_acc.setdefault(
            cc_id_str,
            {
                "cost_center_id": cc_id_str,
                "cost_center_code": str(meta["cost_center_code"]),
                "cost_center_name_ar": str(meta["cost_center_name_ar"]),
                "cost_center_name_en": str(meta["cost_center_name_en"]),
                "center_type": meta["center_type"],
                "currency_code": base_currency,
                "budget_total": Decimal("0.00"),
                "actual_total": Decimal("0.00"),
                "line_count": 0,
                "over_budget_count": 0,
            },
        )
        cc_bucket["line_count"] = int(cc_bucket["line_count"]) + 1  # type: ignore[arg-type]
        if v_status == "OVER_BUDGET":
            cc_bucket["over_budget_count"] = int(cc_bucket["over_budget_count"]) + 1  # type: ignore[arg-type]
        if line_currency == base_currency:
            cc_bucket["budget_total"] = Decimal(cc_bucket["budget_total"]) + budget_amt  # type: ignore[arg-type]
            cc_bucket["actual_total"] = Decimal(cc_bucket["actual_total"]) + actual_amt  # type: ignore[arg-type]

        items.append(
            BudgetVarianceRowOut(
                cost_center_id=cc_id_str,
                cost_center_code=str(meta["cost_center_code"]),
                cost_center_name_ar=str(meta["cost_center_name_ar"]),
                cost_center_name_en=str(meta["cost_center_name_en"]),
                center_type=meta["center_type"],  # type: ignore[arg-type]
                account_code=str(meta["account_code"]),
                account_name_ar=str(meta["account_name_ar"]),
                account_name_en=str(meta["account_name_en"]),
                account_category=str(meta["account_category"]),
                normal_balance="credit" if normal_balance == "credit" else "debit",
                period_code=clean_period,
                currency_code=line_currency,
                budget_amount=_fmt(budget_amt),
                actual_amount=_fmt(actual_amt),
                variance_amount=_fmt(variance_amt),
                over_under_amount=_fmt(over_under_amt),
                variance_pct=_fmt(variance_pct),
                utilization_pct=_fmt(utilization_pct),
                variance_status=v_status,
                is_unbudgeted=is_unbudgeted,
                notes=str(brow["notes"]) if brow and brow["notes"] is not None else None,
            )
        )

    by_cost_center: list[CostCenterVarianceRollupOut] = []
    for bucket in sorted(rollup_acc.values(), key=lambda b: str(b["cost_center_code"])):
        b_tot = _q(bucket["budget_total"])
        a_tot = _q(bucket["actual_total"])
        v_tot, _, v_pct, u_pct, _ = _compute_variance_metrics(
            budget_amt=b_tot,
            actual_amt=a_tot,
            normal_balance="debit",
            is_unbudgeted=False,
        )
        by_cost_center.append(
            CostCenterVarianceRollupOut(
                cost_center_id=str(bucket["cost_center_id"]),
                cost_center_code=str(bucket["cost_center_code"]),
                cost_center_name_ar=str(bucket["cost_center_name_ar"]),
                cost_center_name_en=str(bucket["cost_center_name_en"]),
                center_type=bucket["center_type"],  # type: ignore[arg-type]
                currency_code=str(bucket["currency_code"]),
                budget_total=_fmt(b_tot),
                actual_total=_fmt(a_tot),
                variance_total=_fmt(v_tot),
                variance_pct=_fmt(v_pct),
                utilization_pct=_fmt(u_pct),
                line_count=int(bucket["line_count"]),  # type: ignore[arg-type]
                over_budget_count=int(bucket["over_budget_count"]),  # type: ignore[arg-type]
            )
        )

    grand_var, _, grand_var_pct, grand_util_pct, _ = _compute_variance_metrics(
        budget_amt=_q(grand_budget),
        actual_amt=_q(grand_actual),
        normal_balance="debit",
        is_unbudgeted=False,
    )

    report = BudgetVarianceReportOut(
        store_slug=str(tenant["slug"]),
        period=clean_period,
        period_start=period_start.isoformat(),
        period_end=period_end.isoformat(),
        base_currency=base_currency,
        totals=BudgetVarianceTotalsOut(
            currency_code=base_currency,
            total_budget=_fmt(_q(grand_budget)),
            total_actual=_fmt(_q(grand_actual)),
            total_variance=_fmt(grand_var),
            total_variance_pct=_fmt(grand_var_pct),
            total_utilization_pct=_fmt(grand_util_pct),
            line_count=len(items),
            over_budget_count=over_budget_count,
            unbudgeted_count=unbudgeted_count,
        ),
        by_cost_center=by_cost_center,
        items=items,
    )

    if format == "csv":
        buf = io.StringIO()
        buf.write("\ufeff")
        writer = csv.writer(buf)
        writer.writerow(
            [
                "Period",
                "Cost Center Code",
                "Cost Center (AR)",
                "Cost Center (EN)",
                "Type",
                "Account Code",
                "Account (AR)",
                "Account (EN)",
                "Currency",
                "Budget Amount",
                "Actual Amount",
                "Variance Amount",
                "Variance %",
                "Utilization %",
                "Status",
                "Notes",
            ]
        )
        for row_item in report.items:
            writer.writerow(
                [
                    sanitize_csv_text(row_item.period_code),
                    sanitize_csv_text(row_item.cost_center_code),
                    sanitize_csv_text(row_item.cost_center_name_ar),
                    sanitize_csv_text(row_item.cost_center_name_en),
                    sanitize_csv_text(row_item.center_type),
                    sanitize_csv_text(row_item.account_code),
                    sanitize_csv_text(row_item.account_name_ar),
                    sanitize_csv_text(row_item.account_name_en),
                    sanitize_csv_text(row_item.currency_code),
                    row_item.budget_amount,
                    row_item.actual_amount,
                    row_item.variance_amount,
                    row_item.variance_pct,
                    row_item.utilization_pct,
                    sanitize_csv_text(row_item.variance_status),
                    sanitize_csv_text(row_item.notes or ""),
                ]
            )
        filename = f"budget_variance_{tenant['slug']}_{clean_period}.csv"
        return Response(
            content=buf.getvalue().encode("utf-8"),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    return report
