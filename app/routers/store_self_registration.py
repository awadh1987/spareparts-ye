"""Public self-service store registration with instant free activation and auto-authenticated session."""

from __future__ import annotations

import hashlib
import re
import secrets
import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import ensure_default_accounts
from app.governance_audit import write_governance_audit
from app.main import get_db, settings
from app.notifications import emit_notification
from app.routers.identity_and_profiles import (
    PLATFORM_HOST_SUFFIX,
    RESERVED_SUBDOMAINS,
    hash_password,
)

router = APIRouter(prefix="/api/v1", tags=["store-self-registration"])

SLUG_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,60}[a-z0-9])$")
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,31}$")
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,120}\.[^@\s]{2,}$")
RESERVED = RESERVED_SUBDOMAINS | {
    "admin",
    "api",
    "app",
    "auth",
    "login",
    "portal",
    "static",
    "uploads",
    "www",
    "marketplace",
    "mail",
    "cdn",
    "store",
    "stores",
    "platform",
    "root",
    "support",
}
RESERVED_USERNAMES = {"admin", "root", "administrator", "system", "support", "platform"}
CURRENCIES = {"YER", "SAR", "USD"}
REGISTRATION_MODES = {"trial_30d", "paid_permanent"}
TRIAL_PLAN_TIERS = {"starter", "pro", "enterprise", "free"}
PAID_PLAN_TIERS = {"starter", "pro", "enterprise"}
ALLOWED_BILLING_CYCLES = {"monthly", "yearly", "annual", "free", "trial_30d"}
ALLOWED_PAYMENT_METHODS = {"kuraimi", "bank_transfer", "cash", "jawali", "floosak", "mobile_money", "card"}

PLAN_PRICING: dict[str, dict[str, dict[str, int]]] = {
    "starter": {
        "monthly": {"USD": 19, "SAR": 75, "YER": 10000},
        "yearly": {"USD": 190, "SAR": 750, "YER": 100000},
    },
    "pro": {
        "monthly": {"USD": 49, "SAR": 185, "YER": 25000},
        "yearly": {"USD": 490, "SAR": 1850, "YER": 250000},
    },
    "enterprise": {
        "monthly": {"USD": 129, "SAR": 485, "YER": 65000},
        "yearly": {"USD": 1290, "SAR": 4850, "YER": 650000},
    },
}

_HITS: dict[str, deque[float]] = defaultdict(deque)  # per-process; 10 registrations / hour / IP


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
    brand_name_ar: str | None = Field(default=None, max_length=160)
    brand_name_en: str | None = Field(default=None, max_length=160)
    owner_name: str = Field(
        default="مدير المتجر",
        validation_alias=AliasChoices("owner_name", "full_name"),
        max_length=160,
    )
    phone: str | None = Field(default=None, max_length=40)
    whatsapp: str | None = Field(default=None, max_length=40)
    email: str = Field(max_length=160)
    city: str | None = Field(default=None, max_length=80)
    marketplace_opt_in: bool = Field(default=True)
    default_currency: str = "YER"
    registration_mode: str = Field(default="trial_30d", max_length=32)
    plan_tier: str | None = Field(default=None, max_length=32)
    billing_cycle: str | None = Field(default=None, max_length=32)
    payment_method: str | None = Field(default=None, max_length=32)
    payment_reference: str | None = Field(
        default=None,
        validation_alias=AliasChoices("payment_reference", "transfer_reference"),
        max_length=120,
    )
    payment_amount: float | None = Field(
        default=None,
        validation_alias=AliasChoices("payment_amount", "amount"),
        ge=0,
    )
    username: str = Field(min_length=3, max_length=32)
    password: str = Field(validation_alias=AliasChoices("password", "custom_password"), max_length=128)


@router.get("/public/stores/check-availability")
async def check_store_availability(
    db: Annotated[AsyncSession, Depends(get_db)],
    slug: str | None = Query(default=None, max_length=80),
    username: str | None = Query(default=None, max_length=80),
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "slug": None,
        "slug_valid": None,
        "slug_available": None,
        "slug_reason": None,
        "preview_host": None,
        "username": None,
        "username_valid": None,
        "username_available": None,
        "username_reason": None,
    }

    if slug is not None:
        cleaned_slug = slug.strip().lower()
        result["slug"] = cleaned_slug
        if not SLUG_RE.match(cleaned_slug):
            result["slug_valid"] = False
            result["slug_available"] = False
            result["slug_reason"] = "invalid_format"
        elif cleaned_slug in RESERVED:
            result["slug_valid"] = False
            result["slug_available"] = False
            result["slug_reason"] = "reserved"
        else:
            host = f"{cleaned_slug}{PLATFORM_HOST_SUFFIX}"
            result["slug_valid"] = True
            result["preview_host"] = host
            taken = await db.scalar(
                text("""
                    SELECT EXISTS(
                        SELECT 1 FROM tenants WHERE lower(slug) = :s
                        UNION ALL
                        SELECT 1 FROM stores WHERE lower(slug) = :s
                        UNION ALL
                        SELECT 1 FROM tenant_branding WHERE lower(subdomain_host) = :host
                    )
                """),
                {"s": cleaned_slug, "host": host},
            )
            result["slug_available"] = not bool(taken)
            result["slug_reason"] = "taken" if taken else None

    if username is not None:
        cleaned_username = username.strip().lower()
        result["username"] = cleaned_username
        if not USERNAME_RE.match(cleaned_username) or ".." in cleaned_username:
            result["username_valid"] = False
            result["username_available"] = False
            result["username_reason"] = "invalid_format"
        elif cleaned_username in RESERVED_USERNAMES:
            result["username_valid"] = False
            result["username_available"] = False
            result["username_reason"] = "reserved"
        else:
            result["username_valid"] = True
            taken_user = await db.scalar(
                text("SELECT EXISTS(SELECT 1 FROM platform_users WHERE lower(username) = :u)"),
                {"u": cleaned_username},
            )
            result["username_available"] = not bool(taken_user)
            result["username_reason"] = "taken" if taken_user else None

    return result


@router.post("/public/stores/instant-provision", status_code=status.HTTP_201_CREATED)
@router.post("/public/stores/register", status_code=status.HTTP_201_CREATED)
async def instant_provision_store(
    payload: InstantProvisionIn, request: Request, db: Annotated[AsyncSession, Depends(get_db)]
) -> dict[str, Any]:
    ip = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "")).split(",")[0].strip()
    now = time.monotonic()
    enforce_limit = settings.app_env != "test" or request.headers.get("x-enforce-rate-limit") == "1"
    hits = _HITS[ip]
    while hits and now - hits[0] > 3600:
        hits.popleft()
    if enforce_limit and len(hits) >= 10:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many registrations, try later")

    slug = payload.slug.strip().lower()
    if not SLUG_RE.match(slug) or slug in RESERVED:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid or reserved store address")

    raw_ar = (payload.brand_name_ar or "").strip()
    raw_en = (payload.brand_name_en or "").strip()
    if len(raw_ar) < 2 and len(raw_en) < 2:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Provide brand_name_ar or brand_name_en (at least 2 characters)",
        )
    name_ar = raw_ar or raw_en
    name_en = raw_en or raw_ar or slug

    username = validate_username(payload.username)
    email = payload.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid email address")
    validate_password(payload.password, username, email)

    currency = payload.default_currency.upper() if payload.default_currency.upper() in CURRENCIES else "YER"
    registration_mode = (payload.registration_mode or "trial_30d").strip().lower()
    if registration_mode not in REGISTRATION_MODES:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Invalid registration_mode; expected 'trial_30d' or 'paid_permanent'",
        )

    raw_cycle = (payload.billing_cycle or "").strip().lower()
    if raw_cycle and raw_cycle not in ALLOWED_BILLING_CYCLES:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Invalid billing_cycle; expected 'monthly', 'yearly', or 'annual'",
        )

    now_utc = datetime.now(timezone.utc)
    if registration_mode == "trial_30d":
        resolved_plan = (payload.plan_tier or "starter").strip().lower()
        if resolved_plan not in TRIAL_PLAN_TIERS:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Invalid plan_tier; expected 'starter', 'pro', or 'enterprise'",
            )
        resolved_cycle = "monthly" if raw_cycle in ("", "free", "trial_30d", "monthly") else "yearly"
        resolved_payment_method = "none"
        resolved_payment_status = "not_required"
        resolved_payment_ref: str | None = None
        resolved_sub_status = "trialing"
        resolved_billing_status = "trial"
        trial_started_at: datetime | None = now_utc
        trial_ends_at: datetime | None = now_utc + timedelta(days=30)
        sub_expires_at: datetime = trial_ends_at
        resolved_amount = 0.0
    else:
        resolved_plan = (payload.plan_tier or "pro").strip().lower()
        if resolved_plan not in PAID_PLAN_TIERS:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Invalid plan_tier for paid_permanent; expected 'starter', 'pro', or 'enterprise'",
            )
        resolved_cycle = "yearly" if raw_cycle in ("yearly", "annual") else "monthly"
        resolved_payment_method = (payload.payment_method or "kuraimi").strip().lower()
        if resolved_payment_method not in ALLOWED_PAYMENT_METHODS:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Invalid payment_method for paid_permanent",
            )
        resolved_payment_ref = (payload.payment_reference or "").strip() or None
        resolved_sub_status = "active"
        resolved_billing_status = "paid_pending_verification" if resolved_payment_ref else "active"
        resolved_payment_status = "pending_verification" if resolved_payment_ref else "paid"
        trial_started_at = None
        trial_ends_at = None
        sub_expires_at = now_utc + timedelta(days=365 if resolved_cycle == "yearly" else 30)
        default_fee = float(PLAN_PRICING[resolved_plan][resolved_cycle][currency])
        resolved_amount = float(payload.payment_amount) if payload.payment_amount and payload.payment_amount > 0 else default_fee

    phone = (payload.phone or "").strip() or None
    whatsapp = (payload.whatsapp or "").strip() or phone
    city = (payload.city or "").strip() or None
    owner_name = (payload.owner_name or "").strip() or username
    host = f"{slug}{PLATFORM_HOST_SUFFIX}"

    taken = (
        await db.execute(
            text("""
                SELECT (SELECT 1 FROM tenants WHERE lower(slug) = :s) AS t,
                       (SELECT 1 FROM stores WHERE lower(slug) = :s) AS st,
                       (SELECT 1 FROM tenant_branding WHERE lower(subdomain_host) = :host LIMIT 1) AS bh,
                       (SELECT 1 FROM platform_users WHERE lower(username) = :u) AS u,
                       (SELECT 1 FROM platform_users WHERE lower(email) = :e) AS e
            """),
            {"s": slug, "host": host, "u": username, "e": email},
        )
    ).mappings().one()
    if taken["t"] or taken["st"] or taken["bh"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "Store address is already taken")
    if taken["u"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "Username is already taken")
    if taken["e"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "An account with this email already exists")

    tid, uid, mid = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    raw_token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    sid = str(uuid.uuid4())
    ua = (request.headers.get("user-agent") or "")[:500] or None
    client_ip = (
        (request.headers.get("x-forwarded-for") or (request.client.host if request.client else ""))
        .split(",")[0]
        .strip()[:64]
        or None
    )

    try:
        await db.execute(
            text("""
                INSERT INTO platform_users(
                    user_id, email, username, full_name, platform_role, is_active,
                    phone, whatsapp, city, preferred_currency, password_hash, last_login_at
                )
                VALUES (
                    :uid, :email, :username, :full, 'STORE_USER', TRUE,
                    :phone, :whatsapp, :city, :cur, :pw, NOW()
                )
            """),
            {
                "uid": uid,
                "email": email,
                "username": username,
                "full": owner_name,
                "phone": phone,
                "whatsapp": whatsapp,
                "city": city,
                "cur": currency,
                "pw": hash_password(payload.password),
            },
        )
        await db.execute(
            text("""
                INSERT INTO tenants(
                    id, slug, name, default_currency, marketplace_opt_in, is_active,
                    status, subscription_status, selected_plan, payment_status,
                    trial_started_at, trial_ends_at, trial_used_at, suspended_at, suspension_reason
                )
                VALUES (
                    :id, :slug, :name, :cur, :opt_in, TRUE,
                    'active', :sub_status, :plan, :pay_status,
                    :trial_start, :trial_end, NULL, NULL, NULL
                )
            """),
            {
                "id": tid,
                "slug": slug,
                "name": name_ar,
                "cur": currency,
                "opt_in": payload.marketplace_opt_in,
                "sub_status": resolved_sub_status,
                "plan": resolved_plan,
                "pay_status": resolved_payment_status,
                "trial_start": trial_started_at,
                "trial_end": trial_ends_at,
            },
        )
        await db.execute(
            text("""
                INSERT INTO tenant_branding(
                    tenant_id, brand_name_ar, brand_name_en, city, phone, whatsapp,
                    support_email, accent_theme, plan_tier, billing_cycle, billing_status,
                    payment_method, payment_status, subscription_expires_at, subdomain_host
                )
                VALUES (
                    :tid, :ar, :en, :city, :phone, :whatsapp,
                    :email, 'trading_emerald', :plan, :cycle, :billing_status,
                    :pay_method, :pay_status, :sub_expires_at, :host
                )
            """),
            {
                "tid": tid,
                "ar": name_ar,
                "en": name_en,
                "city": city,
                "phone": phone,
                "whatsapp": whatsapp,
                "email": email,
                "plan": resolved_plan,
                "cycle": resolved_cycle,
                "billing_status": resolved_billing_status,
                "pay_method": resolved_payment_method,
                "pay_status": resolved_payment_status,
                "sub_expires_at": sub_expires_at,
                "host": host,
            },
        )
        if registration_mode == "paid_permanent" and resolved_payment_ref:
            has_saas_payments = await db.scalar(text("SELECT to_regclass('public.saas_payments')"))
            if has_saas_payments:
                await db.execute(
                    text("""
                        INSERT INTO saas_payments(
                            id, tenant_slug, plan_tier, amount, currency, payment_method,
                            reference_no, status, billing_cycle, payer_name, notes
                        )
                        VALUES (
                            :pid, :slug, :plan, :amt, :cur, :pm,
                            :ref, 'pending_verification', :cycle, :payer, :notes
                        )
                    """),
                    {
                        "pid": uuid.uuid4(),
                        "slug": slug,
                        "plan": resolved_plan,
                        "amt": resolved_amount,
                        "cur": currency,
                        "pm": resolved_payment_method,
                        "ref": resolved_payment_ref,
                        "cycle": resolved_cycle,
                        "payer": owner_name,
                        "notes": f"Direct permanent registration ({resolved_plan}/{resolved_cycle})",
                    },
                )
        await db.execute(
            text(
                "INSERT INTO warehouses(id, tenant_id, code, name, city, is_active) VALUES (:w, :t, 'WH-MAIN', :n, :c, TRUE)"
            ),
            {"w": uuid.uuid4(), "t": tid, "n": f"المستودع الرئيسي — {name_ar}", "c": city},
        )
        # Platform-level store record shares the tenant id and activates immediately in SHARED routing mode.
        await db.execute(
            text("""
                INSERT INTO stores(store_id, slug, display_name, db_name, currency_code, status, provisioning_state)
                VALUES (:id, :slug, :name, :db, :cur, 'ACTIVE', 'SHARED')
            """),
            {"id": tid, "slug": slug, "name": name_ar, "db": f"spmp_store_{slug}", "cur": currency},
        )
        await db.execute(
            text("""
                INSERT INTO store_memberships(membership_id, user_id, store_id, role_code, is_active, permissions)
                VALUES (:mid, :u, :s, 'STORE_OWNER', TRUE, '[]'::jsonb)
            """),
            {"mid": mid, "u": uid, "s": tid},
        )
        await ensure_default_accounts(db, tid)
        coa_count = int(
            await db.scalar(
                text("SELECT COUNT(*) FROM accounting_accounts WHERE tenant_id = :tid"),
                {"tid": tid},
            )
            or 0
        )
        await db.execute(
            text("""
                INSERT INTO platform_user_sessions(
                    session_id, user_id, token_hash, expires_at, user_agent, ip_address, last_seen_at
                )
                VALUES (:sid, :uid, :th, NOW() + INTERVAL '7 days', :ua, :ip, NOW())
            """),
            {"sid": sid, "uid": uid, "th": token_hash, "ua": ua, "ip": client_ip},
        )
        await write_governance_audit(
            db,
            tenant_id=tid,
            entity_type="tenant",
            entity_id=slug,
            action="tenant_self_registered",
            actor=f"self:{username}",
            notes=None,
            details={
                "registration_mode": registration_mode,
                "plan_tier": resolved_plan,
                "billing_cycle": resolved_cycle,
                "billing_status": resolved_billing_status,
                "payment_method": resolved_payment_method,
                "payment_status": resolved_payment_status,
                "payment_reference": resolved_payment_ref,
                "trial_ends_at": trial_ends_at.isoformat() if trial_ends_at else None,
                "marketplace_opt_in": payload.marketplace_opt_in,
            },
        )
        if registration_mode == "trial_30d":
            notif_body_en = f"Owner @{username} launched a 30-day free trial store workspace ({resolved_plan})."
            notif_body_ar = f"تم إنشاء وتفعيل متجر {name_ar} بتجربة مجانية 30 يوماً عبر المالك @{username}."
        else:
            notif_body_en = (
                f"Owner @{username} registered permanent store ({resolved_plan}/{resolved_cycle}, "
                f"{resolved_payment_method}, ref={resolved_payment_ref or 'none'})."
            )
            notif_body_ar = (
                f"تم تسجيل متجر دائم {name_ar} ({resolved_plan}/{resolved_cycle}) عبر المالك @{username} "
                f"بوسيلة دفع {resolved_payment_method}."
            )
        await emit_notification(
            db,
            tenant_id=tid,
            recipient_scope="admin",
            category="governance",
            title_en=f"New store activated: {name_en} ({slug})",
            title_ar=f"تم تفعيل متجر جديد: {name_ar} ({slug})",
            body_en=notif_body_en,
            body_ar=notif_body_ar,
            entity_type="tenant",
            entity_id=slug,
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Username, email or store address was just taken") from exc

    if enforce_limit:
        hits.append(now)

    workspace_url = f"/app/{slug}"
    storefront_url = f"https://{host}"
    portal_url = f"/portal/{slug}"

    return {
        "ok": True,
        "tenant_id": str(tid),
        "store_id": str(tid),
        "user_id": str(uid),
        "slug": slug,
        "status": "active",
        "is_active": True,
        "registration_mode": registration_mode,
        "subscription_status": resolved_sub_status,
        "plan_tier": resolved_plan,
        "billing_cycle": resolved_cycle,
        "billing_status": resolved_billing_status,
        "payment_method": resolved_payment_method,
        "payment_status": resolved_payment_status,
        "payment_reference": resolved_payment_ref,
        "trial_ends_at": trial_ends_at.isoformat() if trial_ends_at else None,
        "subscription_expires_at": sub_expires_at.isoformat(),
        "default_currency": currency,
        "marketplace_opt_in": payload.marketplace_opt_in,
        "store_name_ar": name_ar,
        "store_name_en": name_en,
        "owner_name": owner_name,
        "admin_username": username,
        "admin_email": email,
        "phone": phone,
        "whatsapp": whatsapp,
        "city": city,
        "warehouse_code": "WH-MAIN",
        "coa_accounts_seeded": coa_count,
        "access_token": raw_token,
        "token_type": "bearer",
        "expires_in_seconds": 7 * 86400,
        "workspace_url": workspace_url,
        "storefront_url": storefront_url,
        "portal_url": portal_url,
        "store_url": storefront_url,
        "login_url": f"{storefront_url}/",
        "user": {
            "user_id": str(uid),
            "email": email,
            "username": username,
            "full_name": owner_name,
            "platform_role": "STORE_USER",
            "is_active": True,
            "phone": phone,
            "whatsapp": whatsapp,
            "city": city,
            "preferred_lang": "ar",
            "preferred_currency": currency,
        },
        "memberships": [
            {
                "membership_id": str(mid),
                "store_id": str(tid),
                "tenant_id": str(tid),
                "slug": slug,
                "name": name_ar,
                "role_code": "STORE_OWNER",
                "title_label": None,
                "permissions": [],
                "is_active": True,
            }
        ],
    }
