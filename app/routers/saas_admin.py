from __future__ import annotations

import re
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import get_db, require_staff_token, settings

router = APIRouter(prefix="/api/v1", tags=["saas-admin"])

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
ALLOWED_ACCENTS = {"trading_emerald", "slate_dark", "light_crisp", "warm_sand"}
ALLOWED_TIERS = {"starter", "pro", "enterprise"}
ALLOWED_PAY_METHODS = {"kuraimi", "jawali", "onecash", "bank_transfer", "card_usd", "cash"}


class TenantBrandingOut(BaseModel):
    tenant_slug: str
    tenant_name: str
    brand_name_ar: str
    brand_name_en: str
    tagline_ar: str | None = None
    city: str | None = None
    phone: str | None = None
    accent_theme: str = "trading_emerald"
    plan_tier: str = "pro"
    billing_status: str = "active"
    payment_method: str = "kuraimi"
    default_currency: str = "YER"
    marketplace_opt_in: bool = True
    is_active: bool = True


class TenantBrandingUpdateIn(BaseModel):
    brand_name_ar: str = Field(min_length=2, max_length=160)
    brand_name_en: str = Field(min_length=2, max_length=160)
    tagline_ar: str | None = Field(default=None, max_length=240)
    city: str | None = Field(default=None, max_length=100)
    phone: str | None = Field(default=None, max_length=64)
    accent_theme: str = Field(default="trading_emerald")
    plan_tier: str = Field(default="pro")
    billing_status: str = Field(default="active")
    payment_method: str = Field(default="kuraimi")
    default_currency: str = Field(default="YER", min_length=3, max_length=8)
    marketplace_opt_in: bool = True
    is_active: bool = True


class TenantCreateIn(BaseModel):
    slug: str = Field(min_length=2, max_length=63)
    name: str = Field(min_length=2, max_length=160)
    brand_name_ar: str | None = Field(default=None, max_length=160)
    brand_name_en: str | None = Field(default=None, max_length=160)
    tagline_ar: str | None = Field(default=None, max_length=240)
    city: str | None = Field(default="صنعاء", max_length=100)
    phone: str | None = Field(default=None, max_length=64)
    accent_theme: str = Field(default="trading_emerald")
    plan_tier: str = Field(default="starter")
    payment_method: str = Field(default="kuraimi")
    default_currency: str = Field(default="YER", min_length=3, max_length=8)
    marketplace_opt_in: bool = True


class PaymentRecordIn(BaseModel):
    tenant_slug: str
    plan_tier: str = "pro"
    amount: str = "25000.00"
    currency: str = "YER"
    payment_method: str = "kuraimi"
    reference_no: str = Field(min_length=2, max_length=120)


class PaymentRecordOut(BaseModel):
    id: str
    tenant_slug: str
    plan_tier: str
    amount: str
    currency: str
    payment_method: str
    reference_no: str
    status: str
    created_at: str


class PlatformSummaryOut(BaseModel):
    total_tenants: int
    active_tenants: int
    marketplace_tenants: int
    total_parts: int
    published_parts: int
    total_orders: int
    parts_with_images: int


async def ensure_saas_tables(db: AsyncSession) -> None:
    await db.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS tenant_branding (
                tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
                brand_name_ar varchar(160) NOT NULL,
                brand_name_en varchar(160) NOT NULL,
                tagline_ar varchar(240),
                city varchar(100),
                phone varchar(64),
                accent_theme varchar(32) NOT NULL DEFAULT 'trading_emerald',
                plan_tier varchar(32) NOT NULL DEFAULT 'pro',
                billing_status varchar(32) NOT NULL DEFAULT 'active',
                payment_method varchar(32) NOT NULL DEFAULT 'kuraimi',
                updated_at timestamptz NOT NULL DEFAULT now()
            )
            """
        )
    )
    await db.execute(
        text("ALTER TABLE tenant_branding ADD COLUMN IF NOT EXISTS tagline_ar varchar(240)")
    )
    await db.execute(
        text(
            "ALTER TABLE tenant_branding ADD COLUMN IF NOT EXISTS plan_tier varchar(32) NOT NULL DEFAULT 'pro'"
        )
    )
    await db.execute(
        text(
            "ALTER TABLE tenant_branding ADD COLUMN IF NOT EXISTS billing_status varchar(32) NOT NULL DEFAULT 'active'"
        )
    )
    await db.execute(
        text(
            "ALTER TABLE tenant_branding ADD COLUMN IF NOT EXISTS payment_method varchar(32) NOT NULL DEFAULT 'kuraimi'"
        )
    )

    await db.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS saas_payments (
                id uuid PRIMARY KEY,
                tenant_slug varchar(64) NOT NULL,
                plan_tier varchar(32) NOT NULL,
                amount numeric(14,2) NOT NULL,
                currency varchar(8) NOT NULL,
                payment_method varchar(32) NOT NULL,
                reference_no varchar(120) NOT NULL,
                status varchar(32) NOT NULL DEFAULT 'paid',
                created_at timestamptz NOT NULL DEFAULT now()
            )
            """
        )
    )
    await db.execute(
        text(
            """
            INSERT INTO tenant_branding (tenant_id, brand_name_ar, brand_name_en, tagline_ar, city, accent_theme, plan_tier, payment_method)
            SELECT
                t.id,
                CASE WHEN t.slug = 'yemen-power-gen' THEN 'مؤسسة اليمن للطاقة والمولدات' ELSE 'مؤسسة صنعاء لقطع الغيار الأصلية' END,
                t.name,
                CASE WHEN t.slug = 'yemen-power-gen'
                     THEN 'قطع غيار بيركنز وكاتربيلر وفلاتر المولدات الصناعية'
                     ELSE 'قطع غيار تويوتا وهيونداي الأصلية والبديلة مع التوصيل السريع'
                END,
                CASE WHEN t.slug = 'yemen-power-gen' THEN 'صنعاء / عدن' ELSE 'صنعاء' END,
                CASE WHEN t.slug = 'yemen-power-gen' THEN 'slate_dark' ELSE 'trading_emerald' END,
                CASE WHEN t.slug = 'yemen-power-gen' THEN 'enterprise' ELSE 'pro' END,
                CASE WHEN t.slug = 'yemen-power-gen' THEN 'bank_transfer' ELSE 'kuraimi' END
            FROM tenants t
            ON CONFLICT (tenant_id) DO NOTHING
            """
        )
    )


@router.get("/platform/summary", response_model=PlatformSummaryOut)
async def platform_summary(db: Annotated[AsyncSession, Depends(get_db)]) -> PlatformSummaryOut:
    await ensure_saas_tables(db)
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
    await db.commit()
    return PlatformSummaryOut(**row)


@router.get("/tenants", response_model=list[TenantBrandingOut])
async def list_tenants(db: Annotated[AsyncSession, Depends(get_db)]) -> list[TenantBrandingOut]:
    await ensure_saas_tables(db)
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT
                    t.slug AS tenant_slug,
                    t.name AS tenant_name,
                    COALESCE(b.brand_name_ar, t.name) AS brand_name_ar,
                    COALESCE(b.brand_name_en, t.slug) AS brand_name_en,
                    b.tagline_ar,
                    b.city,
                    b.phone,
                    COALESCE(b.accent_theme, 'trading_emerald') AS accent_theme,
                    COALESCE(b.plan_tier, 'pro') AS plan_tier,
                    COALESCE(b.billing_status, 'active') AS billing_status,
                    COALESCE(b.payment_method, 'kuraimi') AS payment_method,
                    t.default_currency,
                    t.marketplace_opt_in,
                    t.is_active
                FROM tenants t
                LEFT JOIN tenant_branding b ON b.tenant_id = t.id
                ORDER BY t.slug ASC
                """
                )
            )
        )
        .mappings()
        .all()
    )
    await db.commit()
    return [TenantBrandingOut(**r) for r in rows]


@router.post(
    "/tenants",
    response_model=TenantBrandingOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_staff_token)],
)
async def create_tenant(
    payload: TenantCreateIn,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TenantBrandingOut:
    slug = payload.slug.strip().lower()
    if not SLUG_RE.match(slug):
        raise HTTPException(status_code=400, detail="Invalid slug")
    if payload.accent_theme not in ALLOWED_ACCENTS:
        raise HTTPException(status_code=400, detail="Invalid accent_theme")
    if payload.plan_tier not in ALLOWED_TIERS:
        raise HTTPException(status_code=400, detail="Invalid plan_tier")

    await ensure_saas_tables(db)
    exists = (
        (await db.execute(text("SELECT id FROM tenants WHERE slug = :slug"), {"slug": slug}))
        .mappings()
        .first()
    )
    if exists:
        raise HTTPException(status_code=409, detail="Tenant slug already exists")

    tid = uuid.uuid4()
    currency = payload.default_currency.strip().upper()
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
                tenant_id, brand_name_ar, brand_name_en, tagline_ar, city, phone,
                accent_theme, plan_tier, billing_status, payment_method
            )
            VALUES (:tid, :ar_name, :en_name, :tagline, :city, :phone, :accent, :tier, 'active', :pm)
            """
        ),
        {
            "tid": tid,
            "ar_name": ar_name,
            "en_name": en_name,
            "tagline": payload.tagline_ar.strip() if payload.tagline_ar else None,
            "city": payload.city.strip() if payload.city else None,
            "phone": payload.phone.strip() if payload.phone else None,
            "accent": payload.accent_theme,
            "tier": payload.plan_tier,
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
    await db.commit()
    _ = settings
    return TenantBrandingOut(
        tenant_slug=slug,
        tenant_name=name_clean,
        brand_name_ar=ar_name,
        brand_name_en=en_name,
        tagline_ar=payload.tagline_ar,
        city=payload.city,
        phone=payload.phone,
        accent_theme=payload.accent_theme,
        plan_tier=payload.plan_tier,
        billing_status="active",
        payment_method=payload.payment_method,
        default_currency=currency,
        marketplace_opt_in=payload.marketplace_opt_in,
        is_active=True,
    )


@router.patch(
    "/tenants/{tenant_slug}/branding",
    response_model=TenantBrandingOut,
    dependencies=[Depends(require_staff_token)],
)
async def update_tenant_branding(
    tenant_slug: str,
    payload: TenantBrandingUpdateIn,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TenantBrandingOut:
    slug = tenant_slug.strip().lower()
    if payload.accent_theme not in ALLOWED_ACCENTS:
        raise HTTPException(status_code=400, detail="Invalid accent_theme")
    if payload.plan_tier not in ALLOWED_TIERS:
        raise HTTPException(status_code=400, detail="Invalid plan_tier")

    await ensure_saas_tables(db)
    tenant = (
        (await db.execute(text("SELECT id, name FROM tenants WHERE slug = :slug"), {"slug": slug}))
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    currency = payload.default_currency.strip().upper()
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
            "opt_in": payload.marketplace_opt_in,
            "is_active": payload.is_active,
        },
    )
    await db.execute(
        text(
            """
            INSERT INTO tenant_branding (
                tenant_id, brand_name_ar, brand_name_en, tagline_ar, city, phone,
                accent_theme, plan_tier, billing_status, payment_method, updated_at
            )
            VALUES (:tid, :ar_name, :en_name, :tagline, :city, :phone, :accent, :tier, :bstatus, :pm, now())
            ON CONFLICT (tenant_id) DO UPDATE
            SET brand_name_ar = EXCLUDED.brand_name_ar,
                brand_name_en = EXCLUDED.brand_name_en,
                tagline_ar = EXCLUDED.tagline_ar,
                city = EXCLUDED.city,
                phone = EXCLUDED.phone,
                accent_theme = EXCLUDED.accent_theme,
                plan_tier = EXCLUDED.plan_tier,
                billing_status = EXCLUDED.billing_status,
                payment_method = EXCLUDED.payment_method,
                updated_at = now()
            """
        ),
        {
            "tid": tenant["id"],
            "ar_name": payload.brand_name_ar.strip(),
            "en_name": payload.brand_name_en.strip(),
            "tagline": payload.tagline_ar.strip() if payload.tagline_ar else None,
            "city": payload.city.strip() if payload.city else None,
            "phone": payload.phone.strip() if payload.phone else None,
            "accent": payload.accent_theme,
            "tier": payload.plan_tier,
            "bstatus": payload.billing_status,
            "pm": payload.payment_method,
        },
    )
    await db.commit()

    return TenantBrandingOut(
        tenant_slug=slug,
        tenant_name=tenant["name"],
        brand_name_ar=payload.brand_name_ar.strip(),
        brand_name_en=payload.brand_name_en.strip(),
        tagline_ar=payload.tagline_ar,
        city=payload.city,
        phone=payload.phone,
        accent_theme=payload.accent_theme,
        plan_tier=payload.plan_tier,
        billing_status=payload.billing_status,
        payment_method=payload.payment_method,
        default_currency=currency,
        marketplace_opt_in=payload.marketplace_opt_in,
        is_active=payload.is_active,
    )


@router.get("/saas/payments", response_model=list[PaymentRecordOut])
async def list_saas_payments(
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[PaymentRecordOut]:
    await ensure_saas_tables(db)
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT id::text AS id, tenant_slug, plan_tier, amount::text AS amount,
                       currency, payment_method, reference_no, status, created_at::text AS created_at
                FROM saas_payments
                ORDER BY created_at DESC
                LIMIT 50
                """
                )
            )
        )
        .mappings()
        .all()
    )
    await db.commit()
    return [PaymentRecordOut(**r) for r in rows]


@router.post(
    "/saas/payments",
    response_model=PaymentRecordOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_staff_token)],
)
async def record_saas_payment(
    payload: PaymentRecordIn,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PaymentRecordOut:
    if payload.plan_tier not in ALLOWED_TIERS:
        raise HTTPException(status_code=400, detail="Invalid plan_tier")
    if payload.payment_method not in ALLOWED_PAY_METHODS:
        raise HTTPException(status_code=400, detail="Invalid payment_method")

    await ensure_saas_tables(db)
    pid = uuid.uuid4()
    slug = payload.tenant_slug.strip().lower()
    row = (
        (
            await db.execute(
                text(
                    """
                INSERT INTO saas_payments (id, tenant_slug, plan_tier, amount, currency, payment_method, reference_no, status)
                VALUES (:id, :slug, :tier, CAST(:amt AS numeric(14,2)), :curr, :pm, :ref, 'paid')
                RETURNING id::text AS id, tenant_slug, plan_tier, amount::text AS amount,
                          currency, payment_method, reference_no, status, created_at::text AS created_at
                """
                ),
                {
                    "id": pid,
                    "slug": slug,
                    "tier": payload.plan_tier,
                    "amt": payload.amount,
                    "curr": payload.currency.strip().upper(),
                    "pm": payload.payment_method,
                    "ref": payload.reference_no.strip(),
                },
            )
        )
        .mappings()
        .one()
    )

    await db.execute(
        text(
            """
            UPDATE tenant_branding
            SET plan_tier = :tier, billing_status = 'active', payment_method = :pm, updated_at = now()
            WHERE tenant_id = (SELECT id FROM tenants WHERE slug = :slug)
            """
        ),
        {"tier": payload.plan_tier, "pm": payload.payment_method, "slug": slug},
    )
    await db.commit()
    return PaymentRecordOut(**row)
