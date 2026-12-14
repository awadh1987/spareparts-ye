from __future__ import annotations

import re
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, UploadFile, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import ensure_default_accounts
from app.branding import parse_hex_color, resolve_branding_asset
from app.governance_audit import write_governance_audit
from app.main import (
    AuthVerifyOut,
    get_db,
    require_admin_token,
    require_staff_token,
    settings,
    validate_currency,
)
from app.media import (
    MAX_IMAGE_BYTES,
    SAFE_FILENAME_RE,
    build_storage_filename,
    validate_and_detect_image,
    validate_tenant_slug,
)
from app.notifications import notify_payment_reviewed, notify_payment_submitted
from app.plans import (
    PLAN_CATALOG,
    next_subscription_expiry,
    plan_capacity,
    plan_limits_for,
)
from app.routers.identity_and_profiles import PLATFORM_HOST_SUFFIX, hash_password
from app.routers.orders_and_threads import MAX_MONEY_AMOUNT

router = APIRouter(prefix="/api/v1", tags=["saas-admin"])

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")

ALLOWED_ACCENTS = {
    "trading_emerald",
    "emerald",
    "cobalt",
    "amber",
    "teal",
    "indigo",
    "violet",
    "rose",
    "light",
    "light_crisp",
    "dark",
    "slate_dark",
    "warm_sand",
    "royal",
}
ALLOWED_TIERS = {"free", "starter", "pro", "enterprise"}
ALLOWED_BILLING_CYCLES = {"free", "monthly", "quarterly", "annual", "yearly"}
ALLOWED_BILLING_STATUSES = {"active", "trial", "past_due", "suspended", "cancelled"}
ALLOWED_PAY_METHODS = {
    "none",
    "kuraimi",
    "jawali",
    "onecash",
    "jeeb",
    "bank_transfer",
    "cash",
    "wallet_other",
    "card_usd",
}


def _parse_optional_timestamptz(raw: str | None) -> datetime | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    normalized = cleaned[:-1] + "+00:00" if cleaned.endswith("Z") else cleaned
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid subscription_expires_at ISO-8601 timestamp",
        ) from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt


def _clean_brand_color(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    parsed = parse_hex_color(cleaned)
    if not parsed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid brand_color; expected hex color such as #10b981 or #09f",
        )
    return parsed[3]


class TenantBrandingOut(BaseModel):
    id: str | None = None
    tenant_slug: str
    tenant_name: str
    brand_name_ar: str
    brand_name_en: str
    tagline_ar: str | None = None
    tagline_en: str | None = None
    logo_url: str | None = None
    favicon_url: str | None = None
    city: str | None = None
    phone: str | None = None
    whatsapp: str | None = None
    brand_color: str | None = None
    primary_color: str | None = None
    secondary_color: str | None = None
    accent_theme: str = "trading_emerald"
    plan_tier: str = "pro"
    billing_cycle: str = "monthly"
    billing_status: str = "active"
    payment_method: str = "kuraimi"
    payment_status: str = "not_required"
    status: str = "active"
    subscription_status: str = "active"
    subscription_expires_at: str | None = None
    plan_limits: dict[str, int | None] = Field(default_factory=dict)
    usage: dict[str, dict[str, int | None]] = Field(default_factory=dict)
    default_currency: str = "YER"
    marketplace_opt_in: bool = True
    is_active: bool = True


class PublicTenantOut(BaseModel):
    id: str | None = None
    tenant_slug: str
    tenant_name: str
    brand_name_ar: str
    brand_name_en: str
    tagline_ar: str | None = None
    tagline_en: str | None = None
    logo_url: str | None = None
    favicon_url: str | None = None
    city: str | None = None
    phone: str | None = None
    whatsapp: str | None = None
    brand_color: str | None = None
    primary_color: str | None = None
    secondary_color: str | None = None
    accent_theme: str = "trading_emerald"
    default_currency: str = "YER"
    marketplace_opt_in: bool = True


class TenantBrandingUpdateIn(BaseModel):
    brand_name_ar: str | None = Field(default=None, min_length=2, max_length=160)
    brand_name_en: str | None = Field(default=None, min_length=2, max_length=160)
    tagline_ar: str | None = Field(default=None, max_length=240)
    tagline_en: str | None = Field(default=None, max_length=240)
    logo_url: str | None = Field(default=None, max_length=500)
    favicon_url: str | None = Field(default=None, max_length=500)
    city: str | None = Field(default=None, max_length=100)
    phone: str | None = Field(default=None, max_length=64)
    whatsapp: str | None = Field(default=None, max_length=64)
    brand_color: str | None = Field(default=None, max_length=32)
    primary_color: str | None = Field(default=None, max_length=32)
    secondary_color: str | None = Field(default=None, max_length=32)
    accent_theme: str = Field(default="trading_emerald")
    plan_tier: str = Field(default="pro")
    billing_cycle: str = Field(default="monthly")
    billing_status: str = Field(default="active")
    payment_method: str = Field(default="kuraimi")
    subscription_expires_at: str | None = Field(default=None, max_length=64)
    default_currency: str = Field(default="YER", max_length=16)
    marketplace_opt_in: bool = True
    is_active: bool = True


class TenantCreateIn(BaseModel):
    slug: str = Field(min_length=2, max_length=63)
    name: str = Field(min_length=2, max_length=160)
    brand_name_ar: str | None = Field(default=None, max_length=160)
    brand_name_en: str | None = Field(default=None, max_length=160)
    tagline_ar: str | None = Field(default=None, max_length=240)
    tagline_en: str | None = Field(default=None, max_length=240)
    logo_url: str | None = Field(default=None, max_length=500)
    favicon_url: str | None = Field(default=None, max_length=500)
    city: str | None = Field(default="صنعاء", max_length=100)
    phone: str | None = Field(default=None, max_length=64)
    whatsapp: str | None = Field(default=None, max_length=64)
    brand_color: str | None = Field(default=None, max_length=32)
    accent_theme: str = Field(default="trading_emerald")
    plan_tier: str = Field(default="starter")
    billing_cycle: str = Field(default="monthly")
    payment_method: str = Field(default="kuraimi")
    default_currency: str = Field(default="YER", max_length=16)
    marketplace_opt_in: bool = True


class PaymentRecordIn(BaseModel):
    tenant_slug: str = Field(min_length=2, max_length=63)
    plan_tier: str = "pro"
    billing_cycle: str = "monthly"
    amount: Decimal = Field(
        default=Decimal("25000.00"),
        gt=Decimal("0.00"),
        le=MAX_MONEY_AMOUNT,
        allow_inf_nan=False,
    )
    currency: str = Field(default="YER", max_length=16)
    payment_method: str = "kuraimi"
    reference_no: str = Field(min_length=2, max_length=120)
    payer_name: str | None = Field(default=None, max_length=160)
    proof_url: str | None = Field(default=None, max_length=500)
    notes: str | None = Field(default=None, max_length=2000)

    @field_validator("reference_no")
    @classmethod
    def normalize_reference(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("reference_no must not be blank")
        return cleaned

    @field_validator("proof_url")
    @classmethod
    def validate_proof_url(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        cleaned = value.strip()
        try:
            parsed_url = urlsplit(cleaned)
        except ValueError as exc:
            raise ValueError("proof_url must be an HTTPS URL or a tenant media URL") from exc
        if (
            parsed_url.scheme == "https"
            and parsed_url.hostname
            and not parsed_url.username
            and not parsed_url.password
            and not any(char.isspace() for char in cleaned)
        ):
            return cleaned
        if cleaned.startswith("/api/v1/media/"):
            parts = cleaned.removeprefix("/api/v1/media/").split("/")
            if (
                len(parts) == 2
                and SLUG_RE.fullmatch(parts[0])
                and SAFE_FILENAME_RE.fullmatch(parts[1])
            ):
                return cleaned
        raise ValueError("proof_url must be an HTTPS URL or a tenant media URL")


class PaymentRecordOut(BaseModel):
    id: str
    tenant_slug: str
    plan_tier: str
    billing_cycle: str = "monthly"
    amount: str
    currency: str
    payment_method: str
    reference_no: str
    payer_name: str | None = None
    proof_url: str | None = None
    status: str
    notes: str | None = None
    reviewed_at: str | None = None
    reviewed_by: str | None = None
    created_at: str


class PaymentReviewIn(BaseModel):
    status: Literal["approved", "rejected"]
    notes: str | None = Field(default=None, max_length=2000)


class SaasPlanOut(BaseModel):
    plan_tier: str
    name_en: str
    name_ar: str
    limits: dict[str, int | None]
    prices: dict[str, dict[str, str]]


class PlatformSummaryOut(BaseModel):
    total_tenants: int
    active_tenants: int
    marketplace_tenants: int
    total_parts: int
    published_parts: int
    total_orders: int
    parts_with_images: int


class TenantLogoUploadOut(BaseModel):
    tenant_slug: str
    logo_url: str
    favicon_url: str
    content_type: str
    size_bytes: int


def _build_tenant_branding_out(row: Mapping[str, object]) -> TenantBrandingOut:
    data = dict(row)
    parts_used = int(data.pop("parts_used", 0) or 0)
    warehouses_used = int(data.pop("warehouses_used", 0) or 0)
    raw_logo = str(data.get("logo_url") or "").strip() or None
    raw_favicon = str(data.get("favicon_url") or "").strip() or raw_logo
    logo_href, _ = resolve_branding_asset(raw_logo, media_root=settings.media_root)
    favicon_href, _ = resolve_branding_asset(raw_favicon, media_root=settings.media_root)
    data["logo_url"] = logo_href
    data["favicon_url"] = favicon_href
    plan_limits = plan_limits_for(str(data.get("plan_tier") or "pro"))
    data["plan_limits"] = plan_limits
    data["usage"] = {
        "parts": plan_capacity(parts_used, plan_limits["parts"]),
        "warehouses": plan_capacity(warehouses_used, plan_limits["warehouses"]),
    }
    return TenantBrandingOut(**data)


TENANT_BRANDING_SELECT_SQL = """
    SELECT
        t.id::text AS id,
        t.slug AS tenant_slug,
        t.name AS tenant_name,
        COALESCE(b.brand_name_ar, t.name) AS brand_name_ar,
        COALESCE(b.brand_name_en, t.slug) AS brand_name_en,
        b.tagline_ar,
        b.tagline_en,
        b.logo_url,
        b.favicon_url,
        b.city,
        b.phone,
        b.whatsapp,
        COALESCE(b.brand_color, b.primary_color) AS brand_color,
        COALESCE(b.primary_color, b.brand_color) AS primary_color,
        b.secondary_color,
        COALESCE(b.accent_theme, 'trading_emerald') AS accent_theme,
        COALESCE(b.plan_tier, 'pro') AS plan_tier,
        COALESCE(b.billing_cycle, 'monthly') AS billing_cycle,
        COALESCE(b.billing_status, 'active') AS billing_status,
        COALESCE(b.payment_method, 'kuraimi') AS payment_method,
        COALESCE(b.payment_status, t.payment_status, 'not_required') AS payment_status,
        COALESCE(t.status, 'active') AS status,
        LOWER(COALESCE(t.subscription_status, 'active')) AS subscription_status,
        CASE
            WHEN b.subscription_expires_at IS NOT NULL
            THEN to_char(b.subscription_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
            ELSE NULL
        END AS subscription_expires_at,
        t.default_currency,
        t.marketplace_opt_in,
        t.is_active,
        (SELECT count(*) FROM spare_parts p WHERE p.tenant_id = t.id)::int AS parts_used,
        (SELECT count(*) FROM warehouses w WHERE w.tenant_id = t.id)::int AS warehouses_used
    FROM tenants t
    LEFT JOIN tenant_branding b ON b.tenant_id = t.id
"""


@router.get("/platform/summary", response_model=PlatformSummaryOut)
async def platform_summary(db: Annotated[AsyncSession, Depends(get_db)]) -> PlatformSummaryOut:
    row = (
        (
            await db.execute(
                text(
                    """
                SELECT
                    (SELECT count(*) FROM tenants)::int AS total_tenants,
                    (SELECT count(*) FROM tenants WHERE is_active = TRUE)::int AS active_tenants,
                    (SELECT count(*) FROM tenants WHERE is_active = TRUE AND marketplace_opt_in = TRUE)::int AS marketplace_tenants,
                    (SELECT count(*) FROM spare_parts)::int AS total_parts,
                    (SELECT count(*) FROM spare_parts WHERE is_published = TRUE)::int AS published_parts,
                    (SELECT count(*) FROM orders)::int AS total_orders,
                    (SELECT count(*) FROM spare_parts WHERE image_url IS NOT NULL)::int AS parts_with_images
                """
                )
            )
        )
        .mappings()
        .one()
    )
    return PlatformSummaryOut(**row)


@router.get("/saas/plans", response_model=list[SaasPlanOut])
async def list_saas_plans() -> list[SaasPlanOut]:
    return [SaasPlanOut(plan_tier=tier, **definition) for tier, definition in PLAN_CATALOG.items()]


@router.get("/tenants", response_model=list[TenantBrandingOut])
async def list_tenants(
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[TenantBrandingOut]:
    if auth.auth_source == "session" and not auth.is_admin and auth.user_id:
        rows = (
            (
                await db.execute(
                    text(
                        f"""
                        {TENANT_BRANDING_SELECT_SQL}
                        WHERE t.is_active = TRUE
                          AND EXISTS (
                              SELECT 1
                              FROM store_memberships sm
                              LEFT JOIN stores st ON st.slug = t.slug
                              WHERE sm.user_id = :uid
                                AND sm.is_active = TRUE
                                AND (sm.store_id = t.id OR (st.store_id IS NOT NULL AND sm.store_id = st.store_id))
                          )
                        ORDER BY t.slug ASC
                        """
                    ),
                    {"uid": uuid.UUID(auth.user_id)},
                )
            )
            .mappings()
            .all()
        )
        return [_build_tenant_branding_out(r) for r in rows]

    rows = (
        (await db.execute(text(f"{TENANT_BRANDING_SELECT_SQL} ORDER BY t.slug ASC")))
        .mappings()
        .all()
    )
    return [_build_tenant_branding_out(r) for r in rows]


@router.get("/public/tenants", response_model=list[PublicTenantOut])
async def list_public_tenants(
    db: Annotated[AsyncSession, Depends(get_db)],
    tenant_slug: str | None = Query(default=None, min_length=2, max_length=63),
) -> list[PublicTenantOut]:
    if tenant_slug and not SLUG_RE.fullmatch(tenant_slug):
        return []
    public_tenant_sql = """
        SELECT
            t.id::text AS id,
            t.slug AS tenant_slug,
            t.name AS tenant_name,
            COALESCE(b.brand_name_ar, t.name) AS brand_name_ar,
            COALESCE(b.brand_name_en, t.slug) AS brand_name_en,
            b.tagline_ar,
            b.tagline_en,
            b.logo_url,
            b.favicon_url,
            b.city,
            b.phone,
            b.whatsapp,
            COALESCE(b.brand_color, b.primary_color) AS brand_color,
            COALESCE(b.primary_color, b.brand_color) AS primary_color,
            b.secondary_color,
            COALESCE(b.accent_theme, 'trading_emerald') AS accent_theme,
            t.default_currency,
            t.marketplace_opt_in
        FROM tenants t
        LEFT JOIN tenant_branding b ON b.tenant_id = t.id
        WHERE t.is_active = TRUE
    """
    params: dict[str, str] = {}
    if tenant_slug:
        public_tenant_sql += " AND t.slug = :tenant_slug"
        params["tenant_slug"] = tenant_slug
    else:
        public_tenant_sql += " AND t.marketplace_opt_in = TRUE"
    public_tenant_sql += " ORDER BY t.slug ASC"
    rows = (
        (
            await db.execute(
                text(public_tenant_sql),
                params,
            )
        )
        .mappings()
        .all()
    )
    return [PublicTenantOut(**row) for row in rows]


@router.post(
    "/tenants",
    response_model=TenantBrandingOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_admin_token)],
)
async def create_tenant(
    payload: TenantCreateIn,
    auth: Annotated[AuthVerifyOut, Depends(require_admin_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TenantBrandingOut:
    slug = payload.slug.strip().lower()
    if not SLUG_RE.match(slug):
        raise HTTPException(status_code=400, detail="Invalid slug")
    if payload.accent_theme not in ALLOWED_ACCENTS:
        raise HTTPException(status_code=400, detail="Invalid accent_theme")
    if payload.plan_tier not in ALLOWED_TIERS or payload.plan_tier == "free":
        raise HTTPException(status_code=400, detail="Invalid plan_tier")
    if payload.billing_cycle not in ALLOWED_BILLING_CYCLES or payload.billing_cycle == "free":
        raise HTTPException(status_code=400, detail="Invalid billing_cycle")
    if payload.payment_method not in ALLOWED_PAY_METHODS or payload.payment_method == "none":
        raise HTTPException(status_code=400, detail="Invalid payment_method")

    currency = validate_currency(payload.default_currency)
    brand_color = _clean_brand_color(payload.brand_color)

    exists = (
        (await db.execute(text("SELECT id FROM tenants WHERE slug = :slug"), {"slug": slug}))
        .mappings()
        .first()
    )
    if exists:
        raise HTTPException(status_code=409, detail="Tenant slug already exists")

    tid = uuid.uuid4()
    name_clean = payload.name.strip()
    ar_name = (payload.brand_name_ar or name_clean).strip()
    en_name = (payload.brand_name_en or slug).strip()

    await db.execute(
        text(
            """
            INSERT INTO tenants (id, slug, name, default_currency, marketplace_opt_in, is_active)
            VALUES (:id, :slug, :name, :currency, :opt_in, TRUE)
            """
        ),
        {
            "id": tid,
            "slug": slug,
            "name": name_clean,
            "currency": currency,
            "opt_in": payload.marketplace_opt_in,
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO tenant_branding (
                tenant_id, brand_name_ar, brand_name_en, tagline_ar, tagline_en,
                logo_url, favicon_url, city, phone, whatsapp, brand_color,
                accent_theme, plan_tier, billing_cycle, billing_status, payment_method
            )
            VALUES (
                :tid, :ar_name, :en_name, :tagline_ar, :tagline_en,
                :logo_url, :favicon_url, :city, :phone, :whatsapp, :brand_color,
                :accent, :tier, :bcycle, 'active', :pm
            )
            """
        ),
        {
            "tid": tid,
            "ar_name": ar_name,
            "en_name": en_name,
            "tagline_ar": payload.tagline_ar.strip() if payload.tagline_ar else None,
            "tagline_en": payload.tagline_en.strip() if payload.tagline_en else None,
            "logo_url": payload.logo_url.strip() if payload.logo_url else None,
            "favicon_url": payload.favicon_url.strip() if payload.favicon_url else None,
            "city": payload.city.strip() if payload.city else None,
            "phone": payload.phone.strip() if payload.phone else None,
            "whatsapp": payload.whatsapp.strip() if payload.whatsapp else None,
            "brand_color": brand_color,
            "accent": payload.accent_theme,
            "tier": payload.plan_tier,
            "bcycle": payload.billing_cycle,
            "pm": payload.payment_method,
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO warehouses (id, tenant_id, code, name, city, is_active)
            VALUES (:wid, :tid, 'WH-MAIN', :wname, :city, TRUE)
            """
        ),
        {
            "wid": uuid.uuid4(),
            "tid": tid,
            "wname": f"المستودع الرئيسي — {ar_name}",
            "city": payload.city.strip() if payload.city else None,
        },
    )
    await write_governance_audit(
        db,
        tenant_id=tid,
        entity_type="tenant",
        entity_id=slug,
        action="tenant_created",
        actor="platform_admin" if auth.is_admin else auth.role,
        notes=None,
        details={
            "plan_tier": payload.plan_tier,
            "billing_cycle": payload.billing_cycle,
            "marketplace_opt_in": payload.marketplace_opt_in,
        },
    )
    await db.commit()

    created = (
        (
            await db.execute(
                text(f"{TENANT_BRANDING_SELECT_SQL} WHERE t.id = :tid"),
                {"tid": tid},
            )
        )
        .mappings()
        .one()
    )
    return _build_tenant_branding_out(created)


@router.get(
    "/tenants/{tenant_slug}/branding",
    response_model=TenantBrandingOut,
    dependencies=[Depends(require_staff_token)],
)
async def get_tenant_branding(
    tenant_slug: str,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TenantBrandingOut:
    slug = tenant_slug.strip().lower()
    if not SLUG_RE.fullmatch(slug):
        raise HTTPException(status_code=400, detail="Invalid tenant slug")
    row = (
        (
            await db.execute(
                text(f"{TENANT_BRANDING_SELECT_SQL} WHERE t.slug = :slug"),
                {"slug": slug},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return _build_tenant_branding_out(row)


@router.patch(
    "/tenants/{tenant_slug}/branding",
    response_model=TenantBrandingOut,
    dependencies=[Depends(require_staff_token)],
)
async def update_tenant_branding(
    tenant_slug: str,
    payload: TenantBrandingUpdateIn,
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TenantBrandingOut:
    slug = tenant_slug.strip().lower()
    fields_set = payload.model_fields_set
    if "accent_theme" in fields_set and payload.accent_theme not in ALLOWED_ACCENTS:
        raise HTTPException(status_code=400, detail="Invalid accent_theme")
    if "plan_tier" in fields_set and payload.plan_tier not in ALLOWED_TIERS:
        raise HTTPException(status_code=400, detail="Invalid plan_tier")
    if "billing_cycle" in fields_set and payload.billing_cycle not in ALLOWED_BILLING_CYCLES:
        raise HTTPException(status_code=400, detail="Invalid billing_cycle")
    if "billing_status" in fields_set and payload.billing_status not in ALLOWED_BILLING_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid billing_status")
    if "payment_method" in fields_set and payload.payment_method not in ALLOWED_PAY_METHODS:
        raise HTTPException(status_code=400, detail="Invalid payment_method")

    brand_color = _clean_brand_color(payload.brand_color) if "brand_color" in fields_set else None
    primary_color = _clean_brand_color(payload.primary_color) if "primary_color" in fields_set else None
    secondary_color = _clean_brand_color(payload.secondary_color) if "secondary_color" in fields_set else None
    expires_at = (
        _parse_optional_timestamptz(payload.subscription_expires_at)
        if "subscription_expires_at" in fields_set
        else None
    )

    tenant = (
        (
            await db.execute(
                text(
                    """
                    SELECT t.id, t.name, t.slug,
                           t.default_currency, t.marketplace_opt_in, t.is_active,
                           b.brand_name_ar, b.brand_name_en,
                           b.tagline_ar, b.tagline_en, b.logo_url, b.favicon_url,
                           b.city, b.phone, b.whatsapp,
                           b.brand_color, b.primary_color, b.secondary_color,
                           b.accent_theme, b.plan_tier, b.billing_cycle, b.billing_status,
                           b.payment_method, b.subscription_expires_at
                    FROM tenants t
                    LEFT JOIN tenant_branding b ON b.tenant_id = t.id
                    WHERE t.slug = :slug
                    """
                ),
                {"slug": slug},
            )
        )
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    existing_tier = tenant["plan_tier"] or "pro"
    existing_cycle = tenant["billing_cycle"] or "monthly"
    existing_bstatus = tenant["billing_status"] or "active"
    existing_pm = tenant["payment_method"] or "kuraimi"
    existing_expires = tenant["subscription_expires_at"]

    billing_changed = any(
        [
            "plan_tier" in fields_set and payload.plan_tier != existing_tier,
            "billing_cycle" in fields_set and payload.billing_cycle != existing_cycle,
            "billing_status" in fields_set and payload.billing_status != existing_bstatus,
            "payment_method" in fields_set and payload.payment_method != existing_pm,
            "subscription_expires_at" in fields_set and expires_at != existing_expires,
        ]
    )
    if not auth.is_admin and billing_changed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only administrators can change subscription billing state",
        )

    currency = (
        validate_currency(payload.default_currency)
        if "default_currency" in fields_set
        else (tenant["default_currency"] or "YER")
    )
    next_marketplace_opt_in = (
        payload.marketplace_opt_in
        if "marketplace_opt_in" in fields_set
        else (tenant["marketplace_opt_in"] if tenant["marketplace_opt_in"] is not None else True)
    )
    next_is_active = (
        payload.is_active
        if "is_active" in fields_set
        else (tenant["is_active"] if tenant["is_active"] is not None else True)
    )
    next_ar_name = (
        payload.brand_name_ar.strip()
        if "brand_name_ar" in fields_set and payload.brand_name_ar
        else (tenant["brand_name_ar"] or tenant["name"] or slug)
    )
    next_en_name = (
        payload.brand_name_en.strip()
        if "brand_name_en" in fields_set and payload.brand_name_en
        else (tenant["brand_name_en"] or tenant["slug"] or slug)
    )
    next_tagline_ar = (
        (payload.tagline_ar.strip() if payload.tagline_ar else None)
        if "tagline_ar" in fields_set
        else tenant["tagline_ar"]
    )
    next_tagline_en = (
        (payload.tagline_en.strip() if payload.tagline_en else None)
        if "tagline_en" in fields_set
        else tenant["tagline_en"]
    )
    next_logo_url = (
        (payload.logo_url.strip() if payload.logo_url else None)
        if "logo_url" in fields_set
        else tenant["logo_url"]
    )
    next_favicon_url = (
        (payload.favicon_url.strip() if payload.favicon_url else None)
        if "favicon_url" in fields_set
        else tenant["favicon_url"]
    )
    next_city = (
        (payload.city.strip() if payload.city else None)
        if "city" in fields_set
        else tenant["city"]
    )
    next_phone = (
        (payload.phone.strip() if payload.phone else None)
        if "phone" in fields_set
        else tenant["phone"]
    )
    next_whatsapp = (
        (payload.whatsapp.strip() if payload.whatsapp else None)
        if "whatsapp" in fields_set
        else tenant["whatsapp"]
    )
    next_primary_color = (
        primary_color
        if "primary_color" in fields_set
        else (brand_color if "brand_color" in fields_set else (tenant["primary_color"] or tenant["brand_color"]))
    )
    next_brand_color = (
        brand_color
        if "brand_color" in fields_set
        else (primary_color if "primary_color" in fields_set else (tenant["brand_color"] or tenant["primary_color"]))
    )
    next_secondary_color = (
        secondary_color if "secondary_color" in fields_set else tenant["secondary_color"]
    )
    next_accent_theme = (
        payload.accent_theme
        if "accent_theme" in fields_set
        else (tenant["accent_theme"] or "trading_emerald")
    )
    next_billing_cycle = (
        payload.billing_cycle if "billing_cycle" in fields_set else existing_cycle
    )
    next_plan_tier = (
        payload.plan_tier if "plan_tier" in fields_set else existing_tier
    )
    next_billing_status = (
        payload.billing_status if "billing_status" in fields_set else existing_bstatus
    )
    next_payment_method = (
        payload.payment_method if "payment_method" in fields_set else existing_pm
    )
    next_expires_at = (
        expires_at if "subscription_expires_at" in fields_set else existing_expires
    )

    await db.execute(
        text(
            """
            UPDATE tenants
            SET default_currency = :currency,
                marketplace_opt_in = :opt_in,
                is_active = :is_active,
                updated_at = now()
            WHERE id = :tid
            """
        ),
        {
            "tid": tenant["id"],
            "currency": currency,
            "opt_in": next_marketplace_opt_in,
            "is_active": next_is_active,
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO tenant_branding (
                tenant_id, brand_name_ar, brand_name_en, tagline_ar, tagline_en,
                logo_url, favicon_url, city, phone, whatsapp,
                brand_color, primary_color, secondary_color,
                accent_theme, plan_tier, billing_cycle, billing_status,
                payment_method, subscription_expires_at, updated_at
            )
            VALUES (
                :tid, :ar_name, :en_name, :tagline_ar, :tagline_en,
                :logo_url, :favicon_url, :city, :phone, :whatsapp,
                :brand_color, :primary_color, :secondary_color,
                :accent, :tier, :bcycle, :bstatus, :pm, :expires_at, now()
            )
            ON CONFLICT (tenant_id) DO UPDATE
            SET brand_name_ar = EXCLUDED.brand_name_ar,
                brand_name_en = EXCLUDED.brand_name_en,
                tagline_ar = EXCLUDED.tagline_ar,
                tagline_en = EXCLUDED.tagline_en,
                logo_url = EXCLUDED.logo_url,
                favicon_url = EXCLUDED.favicon_url,
                city = EXCLUDED.city,
                phone = EXCLUDED.phone,
                whatsapp = EXCLUDED.whatsapp,
                brand_color = EXCLUDED.brand_color,
                primary_color = EXCLUDED.primary_color,
                secondary_color = EXCLUDED.secondary_color,
                accent_theme = EXCLUDED.accent_theme,
                plan_tier = EXCLUDED.plan_tier,
                billing_cycle = EXCLUDED.billing_cycle,
                billing_status = EXCLUDED.billing_status,
                payment_method = EXCLUDED.payment_method,
                subscription_expires_at = EXCLUDED.subscription_expires_at,
                updated_at = now()
            """
        ),
        {
            "tid": tenant["id"],
            "ar_name": next_ar_name,
            "en_name": next_en_name,
            "tagline_ar": next_tagline_ar,
            "tagline_en": next_tagline_en,
            "logo_url": next_logo_url,
            "favicon_url": next_favicon_url,
            "city": next_city,
            "phone": next_phone,
            "whatsapp": next_whatsapp,
            "brand_color": next_brand_color,
            "primary_color": next_primary_color,
            "secondary_color": next_secondary_color,
            "accent": next_accent_theme,
            "tier": next_plan_tier,
            "bcycle": next_billing_cycle,
            "bstatus": next_billing_status,
            "pm": next_payment_method,
            "expires_at": next_expires_at,
        },
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="plan" if billing_changed else "tenant",
        entity_id=slug,
        action="plan_quota_changed" if billing_changed else "tenant_settings_updated",
        actor="platform_admin" if auth.is_admin else auth.role,
        notes=None,
        details={
            "changed_fields": sorted(fields_set),
            "plan_tier": next_plan_tier,
            "billing_cycle": next_billing_cycle,
            "billing_status": next_billing_status,
            "is_active": next_is_active,
            "marketplace_opt_in": next_marketplace_opt_in,
        },
    )
    await db.commit()

    updated = (
        (
            await db.execute(
                text(f"{TENANT_BRANDING_SELECT_SQL} WHERE t.id = :tid"),
                {"tid": tenant["id"]},
            )
        )
        .mappings()
        .one()
    )
    return _build_tenant_branding_out(updated)


@router.post(
    "/tenants/{tenant_slug}/logo",
    response_model=TenantLogoUploadOut,
    dependencies=[Depends(require_staff_token)],
)
async def upload_tenant_logo(
    tenant_slug: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    file: Annotated[UploadFile, File(...)],
) -> TenantLogoUploadOut:
    safe_tenant = validate_tenant_slug(tenant_slug)

    tenant = (
        (
            await db.execute(
                text("SELECT id, name, slug FROM tenants WHERE slug = :slug"),
                {"slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Tenant not found",
        )

    payload = await file.read(MAX_IMAGE_BYTES + 1)
    content_type, ext = validate_and_detect_image(payload)

    tenant_dir = (settings.media_root / safe_tenant).resolve()
    tenant_dir.mkdir(parents=True, exist_ok=True)

    filename = build_storage_filename(ext)
    destination = tenant_dir / filename
    destination.write_bytes(payload)

    logo_url = f"/api/v1/media/{safe_tenant}/{filename}"

    await db.execute(
        text(
            """
            INSERT INTO tenant_branding (
                tenant_id, brand_name_ar, brand_name_en, logo_url, favicon_url, updated_at
            )
            VALUES (:tid, :ar_name, :en_name, :logo_url, :logo_url, now())
            ON CONFLICT (tenant_id) DO UPDATE
            SET logo_url = EXCLUDED.logo_url,
                favicon_url = EXCLUDED.favicon_url,
                updated_at = now()
            """
        ),
        {
            "tid": tenant["id"],
            "ar_name": tenant["name"],
            "en_name": tenant["slug"],
            "logo_url": logo_url,
        },
    )
    await db.commit()

    return TenantLogoUploadOut(
        tenant_slug=safe_tenant,
        logo_url=logo_url,
        favicon_url=logo_url,
        content_type=content_type,
        size_bytes=len(payload),
    )


@router.get("/saas/payments", response_model=list[PaymentRecordOut])
async def list_saas_payments(
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    tenant_slug: str | None = Query(default=None, min_length=2, max_length=63),
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> list[PaymentRecordOut]:
    if not auth.is_admin and not tenant_slug:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="tenant_slug is required for staff payment listing",
        )
    slug = tenant_slug.strip().lower() if tenant_slug else None
    if slug:
        slug = validate_tenant_slug(slug)
    if not auth.is_admin:
        header_slug = validate_tenant_slug(x_tenant_slug or "")
        if slug != header_slug:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Staff may only list payments for the selected tenant",
            )
    where_clause = "WHERE tenant_slug = :tenant_slug" if slug else ""
    rows = (
        (
            await db.execute(
                text(
                    f"""
                SELECT
                    id::text AS id,
                    tenant_slug,
                    plan_tier,
                    billing_cycle,
                    amount::text AS amount,
                    currency,
                    payment_method,
                    reference_no,
                    payer_name,
                    proof_url,
                    status,
                    notes,
                    CASE
                        WHEN reviewed_at IS NOT NULL
                        THEN to_char(reviewed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                        ELSE NULL
                    END AS reviewed_at,
                    created_at::text AS created_at
                FROM saas_payments
                {where_clause}
                ORDER BY created_at DESC
                LIMIT 50
                """
                ),
                {"tenant_slug": slug} if slug else {},
            )
        )
        .mappings()
        .all()
    )
    return [PaymentRecordOut(**r) for r in rows]


@router.post(
    "/saas/payments",
    response_model=PaymentRecordOut,
    status_code=status.HTTP_201_CREATED,
)
async def record_saas_payment(
    payload: PaymentRecordIn,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
) -> PaymentRecordOut:
    if payload.plan_tier not in ALLOWED_TIERS or payload.plan_tier == "free":
        raise HTTPException(status_code=400, detail="Invalid plan_tier")
    if payload.billing_cycle not in ALLOWED_BILLING_CYCLES or payload.billing_cycle == "free":
        raise HTTPException(status_code=400, detail="Invalid billing_cycle")
    if payload.payment_method not in ALLOWED_PAY_METHODS or payload.payment_method == "none":
        raise HTTPException(status_code=400, detail="Invalid payment_method")

    currency = validate_currency(payload.currency)
    amount = payload.amount.quantize(Decimal("0.01"))
    slug = validate_tenant_slug(payload.tenant_slug)
    if not auth.is_admin:
        header_slug = validate_tenant_slug(x_tenant_slug or "")
        if slug != header_slug:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Staff may only submit payments for the selected tenant",
            )
    if payload.proof_url and payload.proof_url.startswith("/api/v1/media/"):
        proof_slug = payload.proof_url.removeprefix("/api/v1/media/").split("/", 1)[0]
        if proof_slug != slug:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Payment proof media must belong to the payment tenant",
            )

    tenant = (
        (await db.execute(text("SELECT id FROM tenants WHERE slug = :slug"), {"slug": slug}))
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    pid = uuid.uuid4()
    row = (
        (
            await db.execute(
                text(
                    """
                INSERT INTO saas_payments (
                    id, tenant_slug, plan_tier, billing_cycle, amount, currency,
                    payment_method, reference_no, payer_name, proof_url, status,
                    notes
                )
                VALUES (
                    :id, :slug, :tier, :bcycle, :amt, :curr,
                    :pm, :ref, :payer_name, :proof_url, 'pending',
                    :notes
                )
                RETURNING
                    id::text AS id,
                    tenant_slug,
                    plan_tier,
                    billing_cycle,
                    amount::text AS amount,
                    currency,
                    payment_method,
                    reference_no,
                    payer_name,
                    proof_url,
                    status,
                    notes,
                    NULL AS reviewed_at,
                    created_at::text AS created_at
                """
                ),
                {
                    "id": pid,
                    "slug": slug,
                    "tier": payload.plan_tier,
                    "bcycle": payload.billing_cycle,
                    "amt": amount,
                    "curr": currency,
                    "pm": payload.payment_method,
                    "ref": payload.reference_no.strip(),
                    "payer_name": payload.payer_name.strip() if payload.payer_name else None,
                    "proof_url": payload.proof_url.strip() if payload.proof_url else None,
                    "notes": payload.notes.strip() if payload.notes else None,
                },
            )
        )
        .mappings()
        .one()
    )

    await notify_payment_submitted(
        db,
        tenant_id=tenant["id"],
        payment_id=pid,
        tenant_slug=slug,
        plan_tier=payload.plan_tier,
    )
    await db.commit()
    return PaymentRecordOut(**row)


@router.post(
    "/saas/payments/{payment_id}/review",
    response_model=PaymentRecordOut,
    dependencies=[Depends(require_admin_token)],
)
async def review_saas_payment(
    payment_id: str,
    payload: PaymentReviewIn,
    auth: Annotated[AuthVerifyOut, Depends(require_admin_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PaymentRecordOut:
    if payload.status == "rejected" and not (payload.notes and payload.notes.strip()):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Review notes are required when rejecting a payment proof",
        )
    payment = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, tenant_slug, plan_tier, billing_cycle, payment_method, status
                    FROM saas_payments
                    WHERE id::text = :payment_id
                    FOR UPDATE
                    """
                ),
                {"payment_id": payment_id},
            )
        )
        .mappings()
        .first()
    )
    if not payment:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Payment not found")
    if payment["status"] != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only pending payments can be reviewed",
        )

    now_utc = datetime.now(UTC)
    if payload.status == "approved":
        tenant = (
            (
                await db.execute(
                    text(
                        """
                        SELECT t.id, b.subscription_expires_at
                        FROM tenants t
                        LEFT JOIN tenant_branding b ON b.tenant_id = t.id
                        WHERE t.slug = :slug
                        FOR UPDATE OF t
                        """
                    ),
                    {"slug": payment["tenant_slug"]},
                )
            )
            .mappings()
            .first()
        )
        if not tenant:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Payment tenant not found",
            )
        expiry = next_subscription_expiry(
            tenant["subscription_expires_at"],
            str(payment["billing_cycle"]),
            now=now_utc,
        )
        await db.execute(
            text(
                """
                INSERT INTO tenant_branding (
                    tenant_id, brand_name_ar, brand_name_en, plan_tier,
                    billing_cycle, billing_status, payment_method,
                    subscription_expires_at, updated_at
                )
                SELECT id, name, slug, :tier, :billing_cycle, 'active', :payment_method, :expires_at, now()
                FROM tenants
                WHERE id = :tenant_id
                ON CONFLICT (tenant_id) DO UPDATE
                SET plan_tier = EXCLUDED.plan_tier,
                    billing_cycle = EXCLUDED.billing_cycle,
                    billing_status = 'active',
                    payment_method = EXCLUDED.payment_method,
                    subscription_expires_at = EXCLUDED.subscription_expires_at,
                    updated_at = now()
                """
            ),
            {
                "tenant_id": tenant["id"],
                "tier": payment["plan_tier"],
                "billing_cycle": payment["billing_cycle"],
                "payment_method": payment["payment_method"],
                "expires_at": expiry,
            },
        )

    row = (
        (
            await db.execute(
                text(
                    """
                    UPDATE saas_payments
                    SET status = :review_status,
                        reviewed_at = :reviewed_at,
                        reviewed_by = :reviewed_by,
                        notes = COALESCE(:notes, notes)
                    WHERE id = :payment_id
                    RETURNING
                        id::text AS id,
                        tenant_slug,
                        plan_tier,
                        billing_cycle,
                        amount::text AS amount,
                        currency,
                        payment_method,
                        reference_no,
                        payer_name,
                        proof_url,
                        status,
                        notes,
                        to_char(reviewed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at,
                        reviewed_by,
                        created_at::text AS created_at
                    """
                ),
                {
                    "review_status": payload.status,
                    "reviewed_at": now_utc,
                    "reviewed_by": "platform_admin" if auth.is_admin else auth.role,
                    "notes": payload.notes.strip() if payload.notes else None,
                    "payment_id": payment["id"],
                },
            )
        )
        .mappings()
        .one()
    )
    tenant_id = (
        await db.execute(
            text("SELECT id FROM tenants WHERE slug = :slug"),
            {"slug": payment["tenant_slug"]},
        )
    ).scalar_one_or_none()
    await write_governance_audit(
        db,
        tenant_id=tenant_id,
        entity_type="payment",
        entity_id=str(payment["id"]),
        action=f"payment_{payload.status}",
        actor="platform_admin" if auth.is_admin else auth.role,
        notes=payload.notes.strip() if payload.notes else None,
        details={
            "tenant_slug": payment["tenant_slug"],
            "plan_tier": payment["plan_tier"],
            "billing_cycle": payment["billing_cycle"],
        },
    )
    await notify_payment_reviewed(
        db,
        tenant_id=tenant_id,
        payment_id=payment["id"],
        tenant_slug=str(payment["tenant_slug"]),
        decision=payload.status,
    )
    await db.commit()
    return PaymentRecordOut(**row)


class MerchantRegistrationRequestIn(BaseModel):
    slug: str = Field(min_length=2, max_length=63)
    name: str = Field(min_length=2, max_length=160)
    brand_name_ar: str | None = Field(default=None, max_length=160)
    brand_name_en: str | None = Field(default=None, max_length=160)
    contact_name: str = Field(min_length=2, max_length=160)
    contact_email: str | None = Field(default=None, max_length=160)
    city: str | None = Field(default="صنعاء", max_length=100)
    phone: str | None = Field(default=None, max_length=64)
    whatsapp: str | None = Field(default=None, max_length=64)
    default_currency: str = Field(default="YER", max_length=16)
    plan_tier: str = Field(default="free")
    billing_cycle: str = Field(default="free")
    payment_method: str = Field(default="none")
    accent_theme: str = Field(default="trading_emerald")
    brand_color: str | None = Field(default=None, max_length=32)
    tagline_ar: str | None = Field(default=None, max_length=240)
    tagline_en: str | None = Field(default=None, max_length=240)
    marketplace_opt_in: bool = True
    notes: str | None = Field(default=None, max_length=2000)
    website: str | None = Field(default=None, max_length=240)
    username: str | None = Field(default=None, max_length=32)
    password: str | None = Field(default=None, max_length=128)


class MerchantRegistrationRequestOut(BaseModel):
    id: uuid.UUID
    slug: str
    name: str
    brand_name_ar: str | None = None
    brand_name_en: str | None = None
    contact_name: str
    contact_email: str | None = None
    city: str | None = None
    phone: str | None = None
    whatsapp: str | None = None
    default_currency: str
    plan_tier: str
    billing_cycle: str
    payment_method: str
    accent_theme: str
    brand_color: str | None = None
    tagline_ar: str | None = None
    tagline_en: str | None = None
    marketplace_opt_in: bool
    notes: str | None = None
    status: str
    review_notes: str | None = None
    reviewed_by: str | None = None
    reviewed_at: datetime | None = None
    provisioned_tenant_id: uuid.UUID | None = None
    created_at: datetime


class MerchantRegistrationReviewIn(BaseModel):
    decision: Literal["approve", "reject"]
    review_notes: str | None = Field(default=None, max_length=1000)


@router.post(
    "/public/merchant-registrations",
    response_model=MerchantRegistrationRequestOut,
    status_code=status.HTTP_201_CREATED,
)
async def submit_merchant_registration(
    payload: MerchantRegistrationRequestIn,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> MerchantRegistrationRequestOut:
    if payload.website and payload.website.strip():
        raise HTTPException(status_code=400, detail="Invalid submission")

    slug = payload.slug.strip().lower()
    if not SLUG_RE.match(slug):
        raise HTTPException(status_code=400, detail="Invalid slug")
    if payload.accent_theme not in ALLOWED_ACCENTS:
        raise HTTPException(status_code=400, detail="Invalid accent_theme")
    if payload.plan_tier not in ALLOWED_TIERS:
        raise HTTPException(status_code=400, detail="Invalid plan_tier")
    if payload.billing_cycle not in ALLOWED_BILLING_CYCLES:
        raise HTTPException(status_code=400, detail="Invalid billing_cycle")
    if payload.payment_method not in ALLOWED_PAY_METHODS:
        raise HTTPException(status_code=400, detail="Invalid payment_method")

    currency = validate_currency(payload.default_currency)
    brand_color = _clean_brand_color(payload.brand_color)

    tenant_exists = (
        (
            await db.execute(
                text(
                    "SELECT id FROM tenants WHERE lower(slug) = :slug UNION ALL SELECT store_id AS id FROM stores WHERE lower(slug) = :slug LIMIT 1"
                ),
                {"slug": slug},
            )
        )
        .mappings()
        .first()
    )
    if tenant_exists:
        raise HTTPException(status_code=409, detail="Tenant slug already exists")

    req_id = uuid.uuid4()
    tid = uuid.uuid4()
    now = datetime.now(UTC)
    name_clean = payload.name.strip()
    ar_name = (payload.brand_name_ar.strip() if payload.brand_name_ar else name_clean)
    en_name = (payload.brand_name_en.strip() if payload.brand_name_en else slug)
    city_clean = payload.city.strip() if payload.city else None
    phone_clean = payload.phone.strip() if payload.phone else None
    whatsapp_clean = (payload.whatsapp.strip() if payload.whatsapp else None) or phone_clean
    email_clean = payload.contact_email.strip().lower() if payload.contact_email else None
    host = f"{slug}{PLATFORM_HOST_SUFFIX}"

    await db.execute(
        text(
            """
            INSERT INTO tenants (
                id, slug, name, default_currency, marketplace_opt_in, is_active,
                status, subscription_status, selected_plan, payment_status
            )
            VALUES (
                :id, :slug, :name, :currency, :opt_in, TRUE,
                'active', 'active', 'free', 'not_required'
            )
            """
        ),
        {
            "id": tid,
            "slug": slug,
            "name": name_clean,
            "currency": currency,
            "opt_in": payload.marketplace_opt_in,
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO tenant_branding (
                tenant_id, brand_name_ar, brand_name_en, tagline_ar, tagline_en,
                logo_url, favicon_url, city, phone, whatsapp, support_email, brand_color,
                accent_theme, plan_tier, billing_cycle, billing_status,
                payment_method, payment_status, subdomain_host
            )
            VALUES (
                :tid, :ar_name, :en_name, :tagline_ar, :tagline_en,
                NULL, NULL, :city, :phone, :whatsapp, :email, :brand_color,
                :accent, 'free', 'free', 'active',
                'none', 'not_required', :host
            )
            """
        ),
        {
            "tid": tid,
            "ar_name": ar_name,
            "en_name": en_name,
            "tagline_ar": payload.tagline_ar.strip() if payload.tagline_ar else None,
            "tagline_en": payload.tagline_en.strip() if payload.tagline_en else None,
            "city": city_clean,
            "phone": phone_clean,
            "whatsapp": whatsapp_clean,
            "email": email_clean,
            "brand_color": brand_color,
            "accent": payload.accent_theme,
            "host": host,
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO stores (store_id, slug, display_name, db_name, currency_code, status, provisioning_state)
            VALUES (:id, :slug, :name, :db, :cur, 'ACTIVE', 'SHARED')
            """
        ),
        {"id": tid, "slug": slug, "name": ar_name, "db": f"spmp_store_{slug}", "cur": currency},
    )
    await db.execute(
        text(
            """
            INSERT INTO warehouses (id, tenant_id, code, name, city, is_active)
            VALUES (:wid, :tid, 'WH-MAIN', :wname, :city, TRUE)
            """
        ),
        {
            "wid": uuid.uuid4(),
            "tid": tid,
            "wname": f"المستودع الرئيسي — {ar_name}",
            "city": city_clean,
        },
    )
    await ensure_default_accounts(db, tid)

    if payload.username and payload.password and email_clean:
        uname = payload.username.strip().lower()
        existing_user = await db.scalar(
            text(
                "SELECT 1 FROM platform_users WHERE lower(email) = :e OR lower(username) = :u LIMIT 1"
            ),
            {"e": email_clean, "u": uname},
        )
        if existing_user:
            raise HTTPException(
                status_code=409, detail="Username or email already exists"
            )
        uid = uuid.uuid4()
        await db.execute(
            text(
                """
                INSERT INTO platform_users (
                    user_id, email, username, full_name, platform_role, is_active,
                    phone, whatsapp, city, preferred_currency, password_hash
                )
                VALUES (
                    :uid, :email, :username, :full_name, 'STORE_USER', TRUE,
                    :phone, :whatsapp, :city, :cur, :pw
                )
                """
            ),
            {
                "uid": uid,
                "email": email_clean,
                "username": uname,
                "full_name": payload.contact_name.strip(),
                "phone": phone_clean,
                "whatsapp": whatsapp_clean,
                "city": city_clean,
                "cur": currency,
                "pw": hash_password(payload.password),
            },
        )
        await db.execute(
            text(
                """
                INSERT INTO store_memberships (membership_id, user_id, store_id, role_code, is_active, permissions)
                VALUES (:mid, :uid, :tid, 'STORE_OWNER', TRUE, '[]'::jsonb)
                """
            ),
            {"mid": uuid.uuid4(), "uid": uid, "tid": tid},
        )

    await write_governance_audit(
        db,
        tenant_id=tid,
        entity_type="tenant",
        entity_id=slug,
        action="tenant_self_registered",
        actor="self:merchant_registration",
        notes=None,
        details={
            "plan_tier": "free",
            "billing_cycle": "free",
            "payment_method": "none",
            "payment_status": "not_required",
            "marketplace_opt_in": payload.marketplace_opt_in,
        },
    )

    row = (
        (
            await db.execute(
                text(
                    """
                    INSERT INTO merchant_registration_requests (
                        id, slug, name, brand_name_ar, brand_name_en,
                        contact_name, contact_email, city, phone, whatsapp,
                        default_currency, plan_tier, billing_cycle, payment_method,
                        accent_theme, brand_color, tagline_ar, tagline_en,
                        marketplace_opt_in, notes, status, reviewed_by, reviewed_at,
                        provisioned_tenant_id
                    )
                    VALUES (
                        :id, :slug, :name, :ar_name, :en_name,
                        :contact_name, :contact_email, :city, :phone, :whatsapp,
                        :currency, 'free', 'free', 'none',
                        :accent, :brand_color, :tagline_ar, :tagline_en,
                        :opt_in, :notes, 'approved', 'instant_auto_active', :now,
                        :tid
                    )
                    RETURNING *
                    """
                ),
                {
                    "id": req_id,
                    "slug": slug,
                    "name": name_clean,
                    "ar_name": ar_name,
                    "en_name": en_name,
                    "contact_name": payload.contact_name.strip(),
                    "contact_email": email_clean,
                    "city": city_clean,
                    "phone": phone_clean,
                    "whatsapp": whatsapp_clean,
                    "currency": currency,
                    "accent": payload.accent_theme,
                    "brand_color": brand_color,
                    "tagline_ar": payload.tagline_ar.strip() if payload.tagline_ar else None,
                    "tagline_en": payload.tagline_en.strip() if payload.tagline_en else None,
                    "opt_in": payload.marketplace_opt_in,
                    "notes": payload.notes.strip() if payload.notes else None,
                    "now": now,
                    "tid": tid,
                },
            )
        )
        .mappings()
        .one()
    )
    await db.commit()
    return MerchantRegistrationRequestOut(**row)


@router.get(
    "/admin/merchant-registrations",
    response_model=list[MerchantRegistrationRequestOut],
    dependencies=[Depends(require_admin_token)],
)
async def list_merchant_registrations(
    db: Annotated[AsyncSession, Depends(get_db)],
    status_filter: str | None = None,
) -> list[MerchantRegistrationRequestOut]:
    if status_filter and status_filter not in {"pending", "approved", "rejected"}:
        raise HTTPException(status_code=400, detail="Invalid status filter")

    if status_filter:
        rows = (
            (
                await db.execute(
                    text(
                        """
                        SELECT * FROM merchant_registration_requests
                        WHERE status = :status
                        ORDER BY created_at DESC
                        """
                    ),
                    {"status": status_filter},
                )
            )
            .mappings()
            .all()
        )
    else:
        rows = (
            (
                await db.execute(
                    text("SELECT * FROM merchant_registration_requests ORDER BY created_at DESC")
                )
            )
            .mappings()
            .all()
        )
    return [MerchantRegistrationRequestOut(**r) for r in rows]


@router.post(
    "/admin/merchant-registrations/{request_id}/review",
    response_model=MerchantRegistrationRequestOut,
    dependencies=[Depends(require_admin_token)],
)
async def review_merchant_registration(
    request_id: uuid.UUID,
    payload: MerchantRegistrationReviewIn,
    auth: Annotated[AuthVerifyOut, Depends(require_admin_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> MerchantRegistrationRequestOut:
    req_row = (
        (
            await db.execute(
                text("SELECT * FROM merchant_registration_requests WHERE id = :id"),
                {"id": request_id},
            )
        )
        .mappings()
        .first()
    )
    if not req_row:
        raise HTTPException(status_code=404, detail="Registration request not found")
    if req_row["status"] != "pending":
        raise HTTPException(status_code=409, detail=f"Request is already {req_row['status']}")

    now = datetime.now(UTC)
    actor = "platform_admin" if auth.is_admin else auth.role

    if payload.decision == "reject":
        updated = (
            (
                await db.execute(
                    text(
                        """
                        UPDATE merchant_registration_requests
                        SET status = 'rejected',
                            review_notes = :notes,
                            reviewed_by = :actor,
                            reviewed_at = :now,
                            updated_at = :now
                        WHERE id = :id
                        RETURNING *
                        """
                    ),
                    {
                        "id": request_id,
                        "notes": payload.review_notes.strip() if payload.review_notes else None,
                        "actor": actor,
                        "now": now,
                    },
                )
            )
            .mappings()
            .one()
        )
        await db.commit()
        return MerchantRegistrationRequestOut(**updated)

    slug = str(req_row["slug"]).strip().lower()
    existing_tenant = (
        (await db.execute(text("SELECT id FROM tenants WHERE slug = :slug"), {"slug": slug}))
        .mappings()
        .first()
    )
    if existing_tenant:
        raise HTTPException(status_code=409, detail="Tenant slug already exists")

    tid = uuid.uuid4()
    ar_name = str(req_row["brand_name_ar"] or req_row["name"]).strip()
    en_name = str(req_row["brand_name_en"] or slug).strip()

    await db.execute(
        text(
            """
            INSERT INTO tenants (id, slug, name, default_currency, marketplace_opt_in, is_active)
            VALUES (:id, :slug, :name, :currency, :opt_in, TRUE)
            """
        ),
        {
            "id": tid,
            "slug": slug,
            "name": str(req_row["name"]).strip(),
            "currency": req_row["default_currency"],
            "opt_in": bool(req_row["marketplace_opt_in"]),
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO tenant_branding (
                tenant_id, brand_name_ar, brand_name_en, tagline_ar, tagline_en,
                logo_url, favicon_url, city, phone, whatsapp, brand_color,
                accent_theme, plan_tier, billing_cycle, billing_status, payment_method
            )
            VALUES (
                :tid, :ar_name, :en_name, :tagline_ar, :tagline_en,
                NULL, NULL, :city, :phone, :whatsapp, :brand_color,
                :accent, :tier, :bcycle, 'active', :pm
            )
            """
        ),
        {
            "tid": tid,
            "ar_name": ar_name,
            "en_name": en_name,
            "tagline_ar": req_row["tagline_ar"],
            "tagline_en": req_row["tagline_en"],
            "city": req_row["city"],
            "phone": req_row["phone"],
            "whatsapp": req_row["whatsapp"],
            "brand_color": req_row["brand_color"],
            "accent": req_row["accent_theme"],
            "tier": req_row["plan_tier"],
            "bcycle": req_row["billing_cycle"],
            "pm": req_row["payment_method"],
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO warehouses (id, tenant_id, code, name, city, is_active)
            VALUES (:wid, :tid, 'WH-MAIN', :wname, :city, TRUE)
            """
        ),
        {
            "wid": uuid.uuid4(),
            "tid": tid,
            "wname": f"المستودع الرئيسي — {ar_name}",
            "city": req_row["city"],
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO stores (store_id, slug, display_name, db_name, currency_code, status, provisioning_state)
            VALUES (:id, :slug, :name, :db, :cur, 'ACTIVE', 'SHARED')
            ON CONFLICT (store_id) DO NOTHING
            """
        ),
        {
            "id": tid,
            "slug": slug,
            "name": ar_name,
            "db": f"spmp_store_{slug}",
            "cur": req_row["default_currency"],
        },
    )
    await ensure_default_accounts(db, tid)
    await write_governance_audit(
        db,
        tenant_id=tid,
        entity_type="tenant",
        entity_id=slug,
        action="tenant_created_from_registration",
        actor=actor,
        notes=payload.review_notes,
        details={
            "registration_request_id": str(request_id),
            "plan_tier": req_row["plan_tier"],
            "billing_cycle": req_row["billing_cycle"],
            "marketplace_opt_in": bool(req_row["marketplace_opt_in"]),
        },
    )

    updated = (
        (
            await db.execute(
                text(
                    """
                    UPDATE merchant_registration_requests
                    SET status = 'approved',
                        review_notes = :notes,
                        reviewed_by = :actor,
                        reviewed_at = :now,
                        updated_at = :now,
                        provisioned_tenant_id = :tid
                    WHERE id = :id
                    RETURNING *
                    """
                ),
                {
                    "id": request_id,
                    "notes": payload.review_notes.strip() if payload.review_notes else None,
                    "actor": actor,
                    "now": now,
                    "tid": tid,
                },
            )
        )
        .mappings()
        .one()
    )
    await db.commit()
    return MerchantRegistrationRequestOut(**updated)
