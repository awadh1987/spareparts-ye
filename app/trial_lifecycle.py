from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

TRIAL_DURATION_DAYS = 30
TRIAL_EXPIRED_CODE = "TRIAL_EXPIRED_PAYMENT_REQUIRED"

EXEMPT_PATH_PREFIXES = (
    "/api/health",
    "/api/auth",
    "/api/billing",
    "/api/subscriptions",
    "/api/payments",
    "/api/public/subscriptions",
    "/api/public/payments",
    "/api/self-register",
    "/docs",
    "/redoc",
    "/openapi.json",
)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


async def apply_30d_trial_on_registration(
    db: AsyncSession,
    *,
    tenant_id: Any,
    slug: str,
    selected_plan: str | None = None,
) -> dict[str, Any]:
    norm_slug = (slug or "").strip().lower()
    now = _utcnow()
    trial_ends = now + timedelta(days=TRIAL_DURATION_DAYS)

    existing = (
        await db.execute(
            text("""
                SELECT id, slug, subscription_status, trial_started_at, trial_ends_at, trial_used_at
                FROM tenants
                WHERE lower(slug) = :slug
                LIMIT 1
            """),
            {"slug": norm_slug},
        )
    ).mappings().first()

    if existing and (existing["trial_used_at"] is not None or existing["trial_started_at"] is not None):
        await enforce_trial_expiration(db, slug=norm_slug)
        return {
            "started": False,
            "already_used_trial": True,
            "trial_started_at": existing["trial_started_at"],
            "trial_ends_at": existing["trial_ends_at"],
            "subscription_status": existing["subscription_status"],
        }

    await db.execute(
        text("""
            UPDATE tenants
            SET subscription_status = 'TRIALING',
                trial_started_at = :now,
                trial_ends_at = :trial_ends,
                trial_used_at = :now,
                selected_plan = COALESCE(:selected_plan, selected_plan),
                suspended_at = NULL,
                suspension_reason = NULL,
                is_active = TRUE,
                updated_at = :now
            WHERE id = :tid
        """),
        {
            "tid": tenant_id,
            "now": now,
            "trial_ends": trial_ends,
            "selected_plan": selected_plan,
        },
    )
    return {
        "started": True,
        "already_used_trial": False,
        "trial_started_at": now,
        "trial_ends_at": trial_ends,
        "subscription_status": "TRIALING",
    }


async def enforce_trial_expiration(db: AsyncSession, *, slug: str) -> str:
    norm_slug = (slug or "").strip().lower()
    if not norm_slug:
        return "ACTIVE"

    row = (
        await db.execute(
            text("""
                SELECT id, subscription_status, trial_ends_at, suspended_at, suspension_reason
                FROM tenants
                WHERE lower(slug) = :slug
                LIMIT 1
            """),
            {"slug": norm_slug},
        )
    ).mappings().first()

    if not row:
        return "ACTIVE"

    now = _utcnow()
    sub_status = (row["subscription_status"] or "TRIALING").upper()
    trial_ends = row["trial_ends_at"]

    if sub_status == "TRIALING" and trial_ends is not None and now >= trial_ends:
        await db.execute(
            text("""
                UPDATE tenants
                SET subscription_status = 'SUSPENDED',
                    suspended_at = COALESCE(suspended_at, :now),
                    suspension_reason = COALESCE(suspension_reason, :reason),
                    updated_at = :now
                WHERE id = :tid
            """),
            {"tid": row["id"], "now": now, "reason": TRIAL_EXPIRED_CODE},
        )
        return "SUSPENDED"

    return sub_status


async def activate_tenant_after_payment(
    db: AsyncSession,
    *,
    slug: str,
    plan_id: str | None = None,
) -> None:
    norm_slug = (slug or "").strip().lower()
    if not norm_slug:
        return
    now = _utcnow()
    await db.execute(
        text("""
            UPDATE tenants
            SET subscription_status = 'ACTIVE',
                selected_plan = COALESCE(:plan_id, selected_plan),
                suspended_at = NULL,
                suspension_reason = NULL,
                is_active = TRUE,
                updated_at = :now
            WHERE lower(slug) = :slug
        """),
        {"slug": norm_slug, "plan_id": plan_id, "now": now},
    )


async def guard_tenant_trial_status(db: AsyncSession, request: Request, slug: str | None) -> None:
    path = request.url.path or ""
    if any(path.startswith(prefix) for prefix in EXEMPT_PATH_PREFIXES):
        return
    if not slug:
        return
    status_val = await enforce_trial_expiration(db, slug=slug)
    if status_val == "SUSPENDED":
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail={
                "code": TRIAL_EXPIRED_CODE,
                "message": "30-day free trial has expired. Please select a plan and complete payment to reactivate.",
            },
        )
