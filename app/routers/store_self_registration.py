"""Public self-service store registration with merchant-chosen username/password."""

from __future__ import annotations

import re
import time
import uuid
from collections import defaultdict, deque
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import ensure_default_accounts
from app.governance_audit import write_governance_audit
from app.notifications import emit_notification
from app.trial_lifecycle import apply_30d_trial_on_registration
from app.main import get_db
from app.routers.identity_and_profiles import PLATFORM_HOST_SUFFIX, hash_password

router = APIRouter(prefix="/api/v1", tags=["store-self-registration"])

SLUG_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,60}[a-z0-9])$")
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,31}$")
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,120}\.[^@\s]{2,}$")
RESERVED = {
    "admin", "api", "app", "auth", "login", "portal", "static", "uploads", "www", "marketplace",
    "mail", "cdn", "store", "stores", "platform", "root", "support",
}
RESERVED_USERNAMES = {"admin", "root", "administrator", "system", "support", "platform"}
TIERS = {"starter", "pro", "enterprise"}
CYCLES = {"monthly", "quarterly", "annual", "yearly"}
CURRENCIES = {"YER", "SAR", "USD"}

_HITS: dict[str, deque[float]] = defaultdict(deque)  # per-process; 5 registrations / hour / IP


def validate_username(raw: str) -> str:
    name = raw.strip().lower()
    if not USERNAME_RE.match(name) or name in RESERVED_USERNAMES or ".." in name:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Username must be 3-32 chars: letters, digits, '.', '_' or '-', starting with a letter/digit",
        )
    return name


def validate_password(password: str, username: str, email: str) -> None:
    if len(password) < 8 or len(password) > 128:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Password must be 8-128 characters")
    if not re.search(r"[A-Za-z]", password) or not re.search(r"\d", password):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Password must contain letters and digits")
    low = password.lower()
    if low in {username, email.lower(), email.split("@")[0].lower()} or low in {"password1", "12345678a"}:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Password is too easy to guess")


class InstantProvisionIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    slug: str = Field(min_length=3, max_length=62)
    brand_name_ar: str = Field(min_length=2, max_length=160)
    brand_name_en: str | None = Field(default=None, max_length=160)
    owner_name: str = Field(default="مدير المتجر", max_length=160)
    phone: str | None = Field(default=None, max_length=40)
    email: str = Field(max_length=160)
    city: str | None = Field(default=None, max_length=80)
    plan_tier: str = "starter"
    billing_cycle: str = "monthly"
    default_currency: str = "YER"
    username: str = Field(min_length=3, max_length=32)
    password: str = Field(validation_alias=AliasChoices("password", "custom_password"), max_length=128)


@router.post("/public/stores/instant-provision", status_code=status.HTTP_201_CREATED)
async def instant_provision_store(
    payload: InstantProvisionIn, request: Request, db: Annotated[AsyncSession, Depends(get_db)]
) -> dict[str, Any]:
    ip = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "")).split(",")[0].strip()
    now = time.monotonic()
    hits = _HITS[ip]
    while hits and now - hits[0] > 3600:
        hits.popleft()
    if len(hits) >= 5:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many registrations, try later")

    slug = payload.slug.strip().lower()
    if not SLUG_RE.match(slug) or slug in RESERVED:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid or reserved store address")
    username = validate_username(payload.username)
    email = payload.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid email address")
    validate_password(payload.password, username, email)
    tier = payload.plan_tier if payload.plan_tier in TIERS else "starter"
    cycle = payload.billing_cycle if payload.billing_cycle in CYCLES else "monthly"
    currency = payload.default_currency.upper() if payload.default_currency.upper() in CURRENCIES else "YER"
    name_ar = payload.brand_name_ar.strip()
    name_en = (payload.brand_name_en or "").strip() or slug

    taken = (
        await db.execute(
            text("""
                SELECT (SELECT 1 FROM tenants WHERE lower(slug) = :s) AS t,
                       (SELECT 1 FROM stores WHERE lower(slug) = :s) AS st,
                       (SELECT 1 FROM platform_users WHERE lower(username) = :u) AS u,
                       (SELECT 1 FROM platform_users WHERE lower(email) = :e) AS e
            """),
            {"s": slug, "u": username, "e": email},
        )
    ).mappings().one()
    if taken["t"] or taken["st"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "Store address is already taken")
    if taken["u"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "Username is already taken")
    if taken["e"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "An account with this email already exists")

    tid, uid = uuid.uuid4(), uuid.uuid4()
    host = f"{slug}{PLATFORM_HOST_SUFFIX}"
    try:
        await db.execute(
            text("""
                INSERT INTO platform_users(user_id, email, username, full_name, platform_role, is_active,
                                           phone, city, password_hash)
                VALUES (:uid, :email, :username, :full, 'BUYER', TRUE, :phone, :city, :pw)
            """),
            {"uid": uid, "email": email, "username": username, "full": payload.owner_name.strip() or username,
             "phone": (payload.phone or "").strip() or None, "city": (payload.city or "").strip() or None,
             "pw": hash_password(payload.password)},
        )
        await db.execute(
            text("""INSERT INTO tenants(id, slug, name, default_currency, marketplace_opt_in, is_active)
                    VALUES (:id, :slug, :name, :cur, FALSE, TRUE)"""),
            {"id": tid, "slug": slug, "name": name_ar, "cur": currency},
        )
        await db.execute(
            text("""
                INSERT INTO tenant_branding(tenant_id, brand_name_ar, brand_name_en, city, phone, accent_theme,
                                            plan_tier, billing_cycle, billing_status, subdomain_host)
                VALUES (:tid, :ar, :en, :city, :phone, 'trading_emerald', :tier, :cycle, 'trial', :host)
            """),
            {"tid": tid, "ar": name_ar, "en": name_en, "city": (payload.city or "").strip() or None,
             "phone": (payload.phone or "").strip() or None, "tier": tier, "cycle": cycle, "host": host},
        )
        await db.execute(
            text("INSERT INTO warehouses(id, tenant_id, code, name, city, is_active) VALUES (:w, :t, 'WH-MAIN', :n, :c, TRUE)"),
            {"w": uuid.uuid4(), "t": tid, "n": f"المستودع الرئيسي — {name_ar}", "c": (payload.city or "").strip() or None},
        )
        # Platform-level store record shares the tenant id so membership/RBAC resolve consistently.
        await db.execute(
            text("""
                INSERT INTO stores(store_id, slug, display_name, db_name, currency_code, status, provisioning_state)
                VALUES (:id, :slug, :name, :db, :cur, 'ACTIVE', 'PROVISIONING')
            """),
            {"id": tid, "slug": slug, "name": name_ar, "db": f"spmp_store_{slug}", "cur": currency},
        )
        await db.execute(
            text("""INSERT INTO store_memberships(user_id, store_id, role_code, is_active, permissions)
                    VALUES (:u, :s, 'STORE_OWNER', TRUE, '[]'::jsonb)"""),
            {"u": uid, "s": tid},
        )
        await ensure_default_accounts(db, tid)
        await apply_30d_trial_on_registration(db, tenant_id=tid, slug=slug, selected_plan=tier)
        await write_governance_audit(
            db, tenant_id=tid, entity_type="tenant", entity_id=slug, action="tenant_self_registered",
            actor=f"self:{username}", notes=None, details={"plan_tier": tier, "billing_cycle": cycle},
        )
        await emit_notification(
            db,
            tenant_id=tid,
            recipient_scope="admin",
            category="governance",
            title_en=f"New store registered: {name_en} ({slug})",
            title_ar=f"تسجيل متجر جديد: {name_ar} ({slug})",
            body_en=f"Owner @{username} opened a 30-day {tier} trial workspace.",
            body_ar=f"تم تسجيل متجر {name_ar} عبر المالك @{username} (خطة {tier}).",
            entity_type="tenant",
            entity_id=slug,
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Username, email or store address was just taken") from exc
    hits.append(now)
    return {
        "ok": True,
        "slug": slug,
        "store_url": f"https://{host}",
        "login_url": f"https://{host}/",
        "admin_username": username,
        "admin_email": email,
        "store_name_ar": name_ar,
        "store_name_en": name_en,
    }
