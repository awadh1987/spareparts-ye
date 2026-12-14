from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Literal, TypedDict

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


class PlanLimits(TypedDict):
    parts: int | None
    warehouses: int | None


class PlanPrice(TypedDict, total=False):
    currency: str
    amount: str
    alternate_currency: str
    alternate_amount: str


class PlanDefinition(TypedDict):
    name_en: str
    name_ar: str
    limits: PlanLimits
    prices: dict[str, PlanPrice]


PLAN_CATALOG: dict[str, PlanDefinition] = {
    "free": {
        "name_en": "Free",
        "name_ar": "المجانية",
        "limits": {"parts": None, "warehouses": None},
        "prices": {
            "free": {
                "currency": "YER",
                "amount": "0.00",
                "alternate_currency": "USD",
                "alternate_amount": "0.00",
            },
        },
    },
    "starter": {
        "name_en": "Starter",
        "name_ar": "البداية",
        "limits": {"parts": 500, "warehouses": 1},
        "prices": {
            "monthly": {
                "currency": "YER",
                "amount": "15000.00",
                "alternate_currency": "USD",
                "alternate_amount": "29.00",
            },
            "annual": {
                "currency": "YER",
                "amount": "180000.00",
                "alternate_currency": "USD",
                "alternate_amount": "348.00",
            },
        },
    },
    "pro": {
        "name_en": "Pro",
        "name_ar": "الاحترافية",
        "limits": {"parts": 5000, "warehouses": 5},
        "prices": {
            "monthly": {
                "currency": "YER",
                "amount": "35000.00",
                "alternate_currency": "USD",
                "alternate_amount": "69.00",
            },
            "annual": {
                "currency": "YER",
                "amount": "420000.00",
                "alternate_currency": "USD",
                "alternate_amount": "828.00",
            },
        },
    },
    "enterprise": {
        "name_en": "Enterprise",
        "name_ar": "المؤسسات",
        "limits": {"parts": None, "warehouses": None},
        "prices": {
            "monthly": {"currency": "USD", "amount": "149.00"},
            "annual": {"currency": "USD", "amount": "1788.00"},
        },
    },
}

PLAN_LIMITS: dict[str, dict[str, int | None]] = {
    tier: plan["limits"] for tier, plan in PLAN_CATALOG.items()
}

BILLING_CYCLE_DAYS = {
    "monthly": 30,
    "quarterly": 90,
    "annual": 365,
    "yearly": 365,
}

ResourceName = Literal["parts", "warehouses"]


def plan_limits_for(tier: str) -> dict[str, int | None]:
    limits = PLAN_LIMITS.get(tier)
    if limits is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "invalid_plan_tier", "plan_tier": tier},
        )
    return limits


def plan_capacity(used: int, limit: int | None) -> dict[str, int | None]:
    return {
        "used": used,
        "limit": limit,
        "remaining": max(0, limit - used) if limit is not None else None,
    }


async def tenant_resource_usage(db: AsyncSession, tenant_id: object) -> dict[str, int]:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT
                        (SELECT count(*) FROM spare_parts WHERE tenant_id = :tenant_id) AS parts,
                        (SELECT count(*) FROM warehouses WHERE tenant_id = :tenant_id) AS warehouses
                    """
                ),
                {"tenant_id": tenant_id},
            )
        )
        .mappings()
        .one()
    )
    return {"parts": int(row["parts"]), "warehouses": int(row["warehouses"])}


async def enforce_tenant_write_quota(
    db: AsyncSession,
    tenant_id: object,
    resource: ResourceName,
) -> None:
    tenant = (
        (
            await db.execute(
                text(
                    """
                    SELECT t.slug,
                           COALESCE(b.plan_tier, 'pro') AS plan_tier,
                           COALESCE(b.billing_status, 'active') AS billing_status,
                           b.subscription_expires_at
                    FROM tenants t
                    LEFT JOIN tenant_branding b ON b.tenant_id = t.id
                    WHERE t.id = :tenant_id AND t.is_active = TRUE
                    FOR UPDATE OF t
                    """
                ),
                {"tenant_id": tenant_id},
            )
        )
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")

    billing_status = str(tenant["billing_status"])
    expiry = tenant["subscription_expires_at"]
    now = datetime.now(UTC)
    if billing_status not in {"active", "trial"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "billing_inactive",
                "billing_status": billing_status,
                "message": "An active subscription is required for this operation",
            },
        )
    if expiry is not None and expiry <= now:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "subscription_expired",
                "subscription_expires_at": expiry.isoformat(),
                "message": "Renew the subscription to continue",
            },
        )

    limits = plan_limits_for(str(tenant["plan_tier"]))
    limit = limits[resource]
    if limit is None:
        return

    table = "spare_parts" if resource == "parts" else "warehouses"
    used = int(
        await db.scalar(
            text(f"SELECT count(*) FROM {table} WHERE tenant_id = :tenant_id"),
            {"tenant_id": tenant_id},
        )
        or 0
    )
    if used >= limit:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "quota_exceeded",
                "resource": resource,
                "used": used,
                "limit": limit,
                "plan_tier": tenant["plan_tier"],
            },
        )


def next_subscription_expiry(
    current_expiry: datetime | None,
    billing_cycle: str,
    *,
    now: datetime | None = None,
) -> datetime:
    days = BILLING_CYCLE_DAYS.get(billing_cycle)
    if days is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid billing_cycle; allowed values are monthly, quarterly, annual, yearly",
        )
    now_utc = now or datetime.now(UTC)
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=UTC)
    expiry = current_expiry
    if expiry is not None and expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=UTC)
    anchor = max(now_utc, expiry) if expiry is not None else now_utc
    return anchor + timedelta(days=days)
