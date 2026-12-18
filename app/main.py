from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
    RedirectResponse,
    Response,
)
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from app.branding import (
    DEFAULT_SITE_ORIGIN,
    PLATFORM_LEGAL_NAME_EN,
    PLATFORM_NAME_AR,
    PLATFORM_NAME_EN,
    format_currency,
    render_index_html_for_tenant,
    render_surface_bootstrap,
)
from app.db.router import StoreConnectionRouter, StoreUnavailableError, is_domain_sql_rejection
from app.media import SLUG_RE
from app.store_rbac import PERMISSION_CATALOG, ROLE_RANK, effective_permissions

ALLOWED_CURRENCIES = {"YER", "USD", "SAR"}
ALLOWED_VERTICALS = {"auto_vehicle", "industrial_generator_machinery"}
ALLOWED_GRADES = {"oem", "aftermarket", "refurbished", "used"}

__all__ = [
    "ALLOWED_CURRENCIES",
    "ALLOWED_GRADES",
    "ALLOWED_VERTICALS",
    "SessionLocal",
    "app",
    "engine",
    "format_currency",
    "get_db",
    "require_admin_token",
    "require_staff_token",
    "require_tenant_id",
    "settings",
    "validate_currency",
]


def validate_currency(raw_currency: str | None, fallback: str = "YER") -> str:
    cleaned = (raw_currency or fallback).strip().upper()
    if cleaned not in ALLOWED_CURRENCIES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid currency; allowed values are YER, USD, SAR",
        )
    return cleaned


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = f"SPMP | {PLATFORM_LEGAL_NAME_EN}"
    app_env: str = "development"
    host: str = "127.0.0.1"
    port: int = 8010
    database_url: str = "postgresql+asyncpg://spareparts:spareparts@127.0.0.1:5432/spareparts_ye"
    media_root: Path = Path("/var/www/spareparts-ye/data/item-images")
    cors_origins: list[str] = ["https://spareparts-ye.online", "http://localhost:3000"]
    api_write_token: str | None = None
    api_admin_token: str | None = None
    platform_database_url: str | None = Field(
        default=None, validation_alias="SPMP_PLATFORM_DATABASE_URL"
    )
    store_database_user: str = Field(
        default="spmp_store_user", validation_alias="SPMP_STORE_DATABASE_USER"
    )


settings = Settings()

logging.basicConfig(
    level=logging.INFO if settings.app_env != "development" else logging.DEBUG,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)
logger = logging.getLogger("spareparts_ye")

_is_test = settings.app_env.strip().lower() == "test"
engine: AsyncEngine = create_async_engine(
    settings.database_url,
    pool_pre_ping=True,
    **({"poolclass": NullPool} if _is_test else {"pool_size": 10, "max_overflow": 20}),
)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


def _has_dedicated_platform_db(database_url: str, platform_database_url: str | None) -> bool:
    if not platform_database_url:
        return False
    try:
        main_url = make_url(database_url)
        plat_url = make_url(platform_database_url)
        return (
            (plat_url.database or "") != (main_url.database or "")
            or (plat_url.host or "") != (main_url.host or "")
            or (plat_url.port or 5432) != (main_url.port or 5432)
        )
    except Exception:
        return False


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings.media_root.mkdir(parents=True, exist_ok=True)
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    if settings.platform_database_url:
        app.state.platform_engine = create_async_engine(
            settings.platform_database_url, pool_pre_ping=True
        )
        app.state.platform_session_factory = async_sessionmaker(
            app.state.platform_engine, expire_on_commit=False, class_=AsyncSession
        )

        async def resolve_store_secret(secret_ref: str) -> str:
            if not secret_ref.startswith("env://"):
                raise ValueError("Unsupported store secret reference")
            name = secret_ref.removeprefix("env://")
            value = os.environ.get(name)
            if not value:
                raise ValueError("Store credential reference is unavailable")
            return value

        app.state.store_connection_router = StoreConnectionRouter(
            app.state.platform_session_factory,
            resolve_store_secret,
            db_user=settings.store_database_user,
        )
        from app.isolated.workers import is_isolated_topology_ready, worker_loop

        isolated_workers_requested = (
            _has_dedicated_platform_db(settings.database_url, settings.platform_database_url)
            or os.environ.get("SPMP_ENABLE_ISOLATED_WORKERS", "").strip() == "1"
        )
        if isolated_workers_requested and await is_isolated_topology_ready(
            app.state.platform_session_factory
        ):
            app.state.isolated_worker_task = asyncio.create_task(
                worker_loop(app.state.platform_session_factory, app.state.store_connection_router)
            )
        else:
            logger.info(
                "Canonical single-DB mode active (%s); isolated outbox worker loop disabled.",
                make_url(settings.database_url).database,
            )
    logger.info("SPMP started; media_root=%s", settings.media_root)
    try:
        yield
    finally:
        worker_task = getattr(app.state, "isolated_worker_task", None)
        if worker_task:
            worker_task.cancel()
            try:
                await worker_task
            except asyncio.CancelledError:
                pass
        if getattr(app.state, "store_connection_router", None):
            await app.state.store_connection_router.close_all()
        if getattr(app.state, "platform_engine", None):
            await app.state.platform_engine.dispose()
        await engine.dispose()
        logger.info("SPMP disposed database engine")


app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    lifespan=lifespan,
)
app.state.session_factory = SessionLocal

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


async def get_db() -> AsyncSession:
    async with SessionLocal() as session:
        yield session


async def require_tenant_id(
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
    tenant: Annotated[str | None, Query()] = None,
) -> str:
    raw = (x_tenant_slug or tenant or "").strip().lower()
    if not raw:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Missing tenant identifier (provide X-Tenant-Slug header or tenant query param)",
        )
    return raw


def _token_matches(provided: str | None, expected: str | None) -> bool:
    if not provided or not expected:
        return False
    return secrets.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def _extract_api_key(
    x_api_key: str | None,
    x_admin_key: str | None,
    x_admin_token: str | None,
    authorization: str | None,
) -> str | None:
    for candidate in (x_admin_token, x_admin_key, x_api_key):
        if candidate and candidate.strip():
            return candidate.strip()
    if authorization:
        scheme, _, param = authorization.strip().partition(" ")
        if scheme.lower() == "bearer" and param.strip():
            return param.strip()
    return None


class AuthVerifyOut(BaseModel):
    authenticated: bool
    role: str
    is_admin: bool
    auth_configured: bool
    auth_source: str = "session"
    user_id: str | None = None
    actor_id: str = "staff"
    username: str | None = None
    email: str | None = None
    platform_role: str | None = None
    store_role: str | None = None
    permissions: list[str] = Field(default_factory=list)


def _extract_target_tenant_slug(request: Request | None) -> str | None:
    if request is None:
        return None
    for candidate in (
        request.headers.get("X-Tenant-Slug"),
        request.query_params.get("tenant"),
        request.query_params.get("tenant_slug"),
        request.path_params.get("tenant_slug"),
    ):
        if candidate and candidate.strip():
            return candidate.strip().lower()
    path = request.url.path or ""
    if "/stores/" in path or "/tenants/" in path:
        slug_param = request.path_params.get("slug")
        if slug_param and str(slug_param).strip():
            return str(slug_param).strip().lower()
    return None


def _required_permissions_for_request(method: str, path: str) -> set[str]:
    is_read = method.upper() in {"GET", "HEAD", "OPTIONS"}
    if path.startswith("/api/v1/accounting") or path.startswith("/api/v1/documents/ledger-audit"):
        return {"treasury:read", "treasury:post", "store:manage"} if is_read else {"treasury:post", "store:manage"}
    if path.startswith("/api/v1/treasury") or path.startswith("/api/v1/tax") or path.startswith("/api/v1/fiscal-years"):
        return {"treasury:read", "treasury:post", "store:manage"} if is_read else {"treasury:post", "store:manage"}
    if path.startswith("/api/v1/procurement"):
        return (
            {"inventory:read", "treasury:read", "procurement:receive", "store:manage"}
            if is_read
            else {"procurement:receive", "treasury:post", "inventory:write", "store:manage"}
        )
    if (
        path.startswith("/api/v1/rmas")
        or path.startswith("/api/v1/core-deposits")
        or ("/rmas" in path and path.startswith("/api/v1/orders"))
    ):
        return (
            {"sales:write", "inventory:read", "treasury:read", "store:manage"}
            if is_read
            else {"sales:write", "inventory:write", "treasury:post", "store:manage"}
        )
    if path.startswith("/api/v1/portal-clients"):
        return (
            {"sales:write", "treasury:read", "store:manage"}
            if is_read
            else {"sales:write", "treasury:post", "store:manage"}
        )
    if path.startswith("/api/v1/stock") or path.startswith("/api/v1/inventory"):
        return (
            {"inventory:read", "inventory:write", "catalog:read", "treasury:read"}
            if is_read
            else {"inventory:write", "procurement:receive", "dispatch:ship", "store:manage"}
        )
    if path.startswith("/api/v1/warehouses"):
        return {"inventory:read", "inventory:write", "catalog:read"} if is_read else {"inventory:write", "store:manage"}
    if path.startswith("/api/v1/parts"):
        return {"catalog:read", "catalog:write"} if is_read else {"catalog:write", "store:manage"}
    if (
        path.startswith("/api/v1/orders")
        or path.startswith("/api/v1/rfqs")
        or path.startswith("/api/v1/documents/orders")
        or path.startswith("/api/v1/documents/dispatch-notes")
    ):
        return (
            {"sales:write", "dispatch:read", "treasury:read", "catalog:read"}
            if is_read
            else {"sales:write", "dispatch:ship", "store:manage"}
        )
    if path.startswith("/api/v1/payments"):
        return {"treasury:read", "sales:write"} if is_read else {"treasury:post", "sales:write", "store:manage"}
    if path.startswith("/api/v1/backups"):
        return {"backup:manage", "store:manage"}
    if path.startswith("/api/v1/governance") or (path.startswith("/api/v1/tenants/") and "/branding" in path):
        return set() if is_read else {"store:manage", "rbac:manage", "treasury:post"}
    return set()


async def _authenticate_platform_session(
    provided: str,
    request: Request | None,
) -> AuthVerifyOut | None:
    token_hash = hashlib.sha256(provided.encode("utf-8")).hexdigest()
    async with SessionLocal() as db:
        user_row = (
            (
                await db.execute(
                    text(
                        """
                        SELECT u.user_id, u.email, u.username, u.full_name, u.platform_role
                        FROM platform_user_sessions s
                        JOIN platform_users u ON u.user_id = s.user_id
                        WHERE s.token_hash = :th
                          AND s.revoked_at IS NULL
                          AND s.expires_at > NOW()
                          AND u.is_active = TRUE
                        LIMIT 1
                        """
                    ),
                    {"th": token_hash},
                )
            )
            .mappings()
            .first()
        )
        if not user_row:
            return None

        user_id = str(user_row["user_id"])
        username = str(user_row["username"]) if user_row["username"] else None
        email = str(user_row["email"]) if user_row["email"] else None
        actor_id = (username or email or user_id)[:120]
        platform_role = str(user_row["platform_role"] or "BUYER").upper()

        if platform_role == "PLATFORM_ADMIN":
            return AuthVerifyOut(
                authenticated=True,
                role="PLATFORM_ADMIN",
                is_admin=True,
                auth_configured=True,
                auth_source="session",
                user_id=user_id,
                actor_id=actor_id,
                username=username,
                email=email,
                platform_role=platform_role,
                store_role="STORE_OWNER",
                permissions=sorted(PERMISSION_CATALOG),
            )

        target_slug = _extract_target_tenant_slug(request)
        if target_slug:
            memberships = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT sm.role_code, sm.permissions
                            FROM tenants t
                            LEFT JOIN stores st ON st.slug = t.slug
                            JOIN store_memberships sm
                              ON (sm.store_id = t.id OR (st.store_id IS NOT NULL AND sm.store_id = st.store_id))
                            WHERE t.slug = :slug
                              AND t.is_active = TRUE
                              AND sm.user_id = :uid
                              AND sm.is_active = TRUE
                            """
                        ),
                        {"slug": target_slug, "uid": user_row["user_id"]},
                    )
                )
                .mappings()
                .all()
            )
            if not memberships:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Cross-tenant access denied: user is not an active member of this store",
                )
            perms: set[str] = set()
            ranked_roles: list[tuple[int, str]] = []
            for m in memberships:
                role_code = str(m["role_code"] or "")
                custom = m["permissions"] if isinstance(m["permissions"], list) else []
                perms |= effective_permissions(role_code, custom)
                ranked_roles.append((ROLE_RANK.get(role_code, 999), role_code))
            ranked_roles.sort(key=lambda item: item[0])
            primary_role = ranked_roles[0][1] if ranked_roles else platform_role

            if request is not None:
                required = _required_permissions_for_request(request.method, request.url.path)
                if required and not (perms & required):
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="Insufficient store role permissions for this operation",
                    )

            return AuthVerifyOut(
                authenticated=True,
                role=primary_role,
                is_admin=False,
                auth_configured=True,
                auth_source="session",
                user_id=user_id,
                actor_id=actor_id,
                username=username,
                email=email,
                platform_role=platform_role,
                store_role=primary_role,
                permissions=sorted(perms),
            )

        return AuthVerifyOut(
            authenticated=True,
            role=platform_role,
            is_admin=False,
            auth_configured=True,
            auth_source="session",
            user_id=user_id,
            actor_id=actor_id,
            username=username,
            email=email,
            platform_role=platform_role,
            store_role=None,
            permissions=[],
        )


async def verify_api_token(
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
    x_admin_key: Annotated[str | None, Header(alias="X-Admin-Key")] = None,
    x_admin_token: Annotated[str | None, Header(alias="X-Admin-Token")] = None,
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
    request: Request | None = None,
) -> AuthVerifyOut:
    staff_token = (settings.api_write_token or "").strip() or None
    admin_token = (settings.api_admin_token or "").strip() or None
    is_prod = settings.app_env.strip().lower() in {"production", "prod"}

    provided = _extract_api_key(x_api_key, x_admin_key, x_admin_token, authorization)

    if provided:
        session_auth = await _authenticate_platform_session(provided, request)
        if session_auth is not None:
            return session_auth

    if not staff_token and not admin_token:
        if is_prod:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required",
            )
        return AuthVerifyOut(
            authenticated=True,
            role="admin",
            is_admin=True,
            auth_configured=False,
            auth_source="dev_bypass",
            actor_id="dev_admin",
            permissions=sorted(PERMISSION_CATALOG),
        )

    if not provided:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid session Bearer token or API key required",
        )

    matched_admin = _token_matches(provided, admin_token)
    matched_staff = _token_matches(provided, staff_token)

    if matched_admin:
        return AuthVerifyOut(
            authenticated=True,
            role="admin",
            is_admin=True,
            auth_configured=True,
            auth_source="api_key",
            actor_id="platform_admin_key",
            permissions=sorted(PERMISSION_CATALOG),
        )
    if matched_staff:
        allow_static_staff = (not is_prod) or (
            os.environ.get("SPMP_ALLOW_STATIC_STAFF_KEY", "").strip().lower() in {"1", "true"}
        )
        if not allow_static_staff:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Static staff API key is disabled in production; sign in with a user session token",
            )
        is_admin = admin_token is None
        return AuthVerifyOut(
            authenticated=True,
            role="admin" if is_admin else "staff",
            is_admin=is_admin,
            auth_configured=True,
            auth_source="api_key",
            actor_id="staff_api_key",
            permissions=sorted(PERMISSION_CATALOG),
        )

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Valid session Bearer token or API key required",
    )


async def require_staff_token(
    request: Request,
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
    x_admin_key: Annotated[str | None, Header(alias="X-Admin-Key")] = None,
    x_admin_token: Annotated[str | None, Header(alias="X-Admin-Token")] = None,
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
) -> AuthVerifyOut:
    return await verify_api_token(
        x_api_key=x_api_key,
        x_admin_key=x_admin_key,
        x_admin_token=x_admin_token,
        authorization=authorization,
        request=request,
    )


async def require_admin_token(
    request: Request,
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
    x_admin_key: Annotated[str | None, Header(alias="X-Admin-Key")] = None,
    x_admin_token: Annotated[str | None, Header(alias="X-Admin-Token")] = None,
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
) -> AuthVerifyOut:
    auth = await verify_api_token(
        x_api_key=x_api_key,
        x_admin_key=x_admin_key,
        x_admin_token=x_admin_token,
        authorization=authorization,
        request=request,
    )
    if not auth.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin API key required for platform administration",
        )
    return auth


class PartOut(BaseModel):
    id: str
    tenant_slug: str
    sku: str
    oem_part_number: str
    brand: str | None = None
    name: str
    vertical: str
    condition_grade: str
    unit_label: str = Field(default="piece")
    base_unit_label: str = Field(default="piece")
    pack_multiplier: str = Field(default="1.000")
    currency: str = Field(default="YER")
    unit_price: str
    unit_cost: str = Field(default="0.000000")
    core_deposit_amount: str = Field(default="0.00")
    tax_code: str | None = None
    tax_exempt: bool = False
    warranty_notes: str | None = None
    is_published: bool = True
    on_hand_qty: str
    qty_reserved: str = Field(default="0.000")
    qty_staged: str = Field(default="0.000")
    qty_damaged: str = Field(default="0.000")
    available_qty: str = Field(default="0.000")
    fitments_summary: str | None = None
    cross_refs: list[str] = Field(default_factory=list)
    image_url: str | None = None
    media_gallery: list[dict[str, Any]] = Field(default_factory=list)
    short_video_url: str | None = None
    video_poster_url: str | None = None
    video_duration_sec: float | None = None


STATIC_INDEX = Path(__file__).resolve().parent / "static" / "index.html"
FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
FRONTEND_INDEX = FRONTEND_DIST / "index.html"

STOREFRONT_TENANT_SQL = """
    SELECT
        t.slug AS tenant_slug,
        t.name AS tenant_name,
        COALESCE(b.brand_name_ar, t.name) AS brand_name_ar,
        COALESCE(b.brand_name_en, t.slug) AS brand_name_en,
        b.tagline_ar,
        b.tagline_en,
        b.logo_url,
        b.favicon_url,
        b.city,
        b.brand_color,
        COALESCE(b.accent_theme, 'trading_emerald') AS accent_theme,
        t.default_currency
    FROM tenants t
    LEFT JOIN tenant_branding b ON b.tenant_id = t.id
    WHERE t.slug = :slug
      AND t.is_active = TRUE
"""


def _request_origin(request: Request) -> str:
    proto = (
        (request.headers.get("x-forwarded-proto") or request.url.scheme or "https")
        .split(",")[0]
        .strip()
    )
    host = (
        (
            request.headers.get("x-forwarded-host")
            or request.headers.get("host")
            or request.url.netloc
        )
        .split(",")[0]
        .strip()
    )
    if not host:
        return DEFAULT_SITE_ORIGIN
    return f"{proto}://{host}"


def _request_host(request: Request) -> str:
    raw_host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(
        ","
    )[0]
    return raw_host.strip().split(":", 1)[0].rstrip(".").lower()


def _tenant_slug_from_host(request: Request) -> str | None:
    host = _request_host(request)
    suffix = ".spareparts-ye.online"
    if not host.endswith(suffix):
        return None
    label = host[: -len(suffix)]
    if (
        not label
        or "." in label
        or label
        in {
            "www",
            "adminportal",
            "app",
            "api",
            "mail",
            "static",
        }
    ):
        return None
    return label if SLUG_RE.fullmatch(label) else None


async def _fetch_active_tenant_branding(
    db: AsyncSession, raw_slug: str
) -> dict[str, object] | None:
    cleaned = raw_slug.strip().lower()
    if not SLUG_RE.fullmatch(cleaned):
        return None
    row = (await db.execute(text(STOREFRONT_TENANT_SQL), {"slug": cleaned})).mappings().first()
    return dict(row) if row else None


def _tenant_unavailable_response(surface: str) -> HTMLResponse:
    if surface == "portal":
        title = "بوابة العميل غير متاحة — SPMP Yemen"
        heading = "بوابة العميل غير متاحة"
        message = "لم نتمكن من العثور على هذه البوابة أو أنها غير نشطة."
    else:
        title = "المتجر غير متاح — SPMP Yemen"
        heading = "المتجر غير متاح"
        message = "لم نتمكن من العثور على هذا المتجر أو أنه غير نشط."

    content = f"""<!doctype html>
<html lang="ar" dir="rtl" data-surface="marketplace">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{title}</title>
  <style>
    body {{ margin: 0; min-height: 100vh; display: grid; place-items: center;
      padding: 1.5rem; box-sizing: border-box; background: #f3f7f5;
      color: #17352b; font-family: system-ui, sans-serif; }}
    main {{ max-width: 34rem; padding: 2rem; border: 1px solid #d5e2dc;
      border-radius: 1rem; background: #fff; text-align: center; }}
    a {{ display: inline-block; margin-top: 1rem; padding: .75rem 1rem;
      border-radius: .6rem; background: #087f5b; color: #fff;
      text-decoration: none; }}
  </style>
</head>
<body data-surface="marketplace">
  <main>
    <h1>{heading}</h1>
    <p>{message}</p>
    <p lang="en" dir="ltr">This store or portal is unavailable or inactive.</p>
    <a href="/marketplace">العودة إلى السوق المفتوح / Browse Marketplace</a>
  </main>
</body>
</html>"""
    return HTMLResponse(content=content, status_code=status.HTTP_404_NOT_FOUND)


async def _render_surface(
    request: Request,
    db: AsyncSession,
    *,
    surface: str,
    tenant_slug: str | None = None,
) -> Response:
    index_path = FRONTEND_INDEX if FRONTEND_INDEX.is_file() else STATIC_INDEX
    template_html = index_path.read_text(encoding="utf-8")
    canonical_path = request.url.path
    if surface in {"storefront", "portal"} and tenant_slug:
        canonical_path = f"/store/{tenant_slug}"
        if surface == "portal":
            canonical_path = f"/portal/{tenant_slug}"
    canonical_url = f"{DEFAULT_SITE_ORIGIN}{canonical_path}"

    tenant_row = (
        await _fetch_active_tenant_branding(db, tenant_slug)
        if tenant_slug and surface in {"storefront", "portal", "workspace"}
        else None
    )
    if surface in {"storefront", "portal"} and not tenant_row:
        return _tenant_unavailable_response(surface)
    if surface == "workspace" and tenant_slug and not tenant_row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Tenant workspace not found",
        )

    if tenant_row:
        rendered = render_index_html_for_tenant(
            template_html,
            tenant_row,
            base_origin=DEFAULT_SITE_ORIGIN,
            media_root=settings.media_root,
            surface=surface,
            canonical_url=canonical_url,
        )
    else:
        rendered = render_surface_bootstrap(
            template_html,
            surface=surface,
            tenant_slug=tenant_slug,
            canonical_url=canonical_url,
            title=(
                f"{PLATFORM_NAME_AR} | {PLATFORM_NAME_EN} — {PLATFORM_LEGAL_NAME_EN}"
                if surface == "landing"
                else f"{surface.title()} — {PLATFORM_NAME_EN}"
            ),
        )
    return HTMLResponse(content=rendered, media_type="text/html; charset=utf-8")


@app.get("/robots.txt", include_in_schema=False)
async def robots_txt(request: Request) -> PlainTextResponse:
    content = (
        "User-agent: *\n"
        "Allow: /\n"
        "Allow: /store/\n"
        "Allow: /marketplace\n"
        "Allow: /portal/\n"
        "Allow: /static/\n"
        "Disallow: /admin\n"
        "Disallow: /app\n"
        "Disallow: /api/v1/auth/\n"
        "Disallow: /api/v1/orders\n"
        "Disallow: /api/v1/governance/\n"
        "Disallow: /api/v1/saas/\n"
        f"Sitemap: {DEFAULT_SITE_ORIGIN}/sitemap.xml\n"
    )
    return PlainTextResponse(content=content, media_type="text/plain; charset=utf-8")


@app.get("/sitemap.xml", include_in_schema=False)
async def sitemap_xml(db: Annotated[AsyncSession, Depends(get_db)]) -> PlainTextResponse:
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT slug
                FROM tenants
                WHERE is_active = TRUE AND marketplace_opt_in = TRUE
                ORDER BY slug
                """
                )
            )
        )
        .scalars()
        .all()
    )
    urls = [f"{DEFAULT_SITE_ORIGIN}/", f"{DEFAULT_SITE_ORIGIN}/marketplace"]
    for slug in rows:
        if SLUG_RE.fullmatch(str(slug)):
            urls.extend(
                (f"{DEFAULT_SITE_ORIGIN}/store/{slug}", f"{DEFAULT_SITE_ORIGIN}/portal/{slug}")
            )
    entries = "".join(f"<url><loc>{url}</loc></url>" for url in urls)
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        f"{entries}</urlset>"
    )
    return PlainTextResponse(content=xml, media_type="application/xml; charset=utf-8")


@app.get("/", include_in_schema=False)
async def catalog_ui(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    tenant: str | None = Query(default=None),
) -> Response:
    if tenant and tenant.strip():
        cleaned = tenant.strip().lower()
        if not SLUG_RE.fullmatch(cleaned):
            raise HTTPException(status_code=404, detail="Tenant storefront not found")
        tenant_row = await _fetch_active_tenant_branding(db, cleaned)
        if not tenant_row:
            raise HTTPException(status_code=404, detail="Tenant storefront not found")
        return RedirectResponse(url=f"/store/{cleaned}", status_code=status.HTTP_302_FOUND)

    host_slug = _tenant_slug_from_host(request)
    host = _request_host(request)
    if host == "adminportal.spareparts-ye.online":
        return await _render_surface(request, db, surface="admin")
    if host == "app.spareparts-ye.online":
        return await _render_surface(request, db, surface="workspace")
    if host_slug:
        return await _render_surface(request, db, surface="storefront", tenant_slug=host_slug)
    return await _render_surface(request, db, surface="landing")


@app.get("/marketplace", include_in_schema=False)
async def marketplace_ui(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> HTMLResponse:
    return await _render_surface(request, db, surface="marketplace")


@app.get("/store", include_in_schema=False)
@app.get("/store/", include_in_schema=False)
async def store_picker_ui() -> RedirectResponse:
    return RedirectResponse(url="/marketplace", status_code=status.HTTP_302_FOUND)


@app.get("/store/{tenant_slug}", include_in_schema=False)
async def tenant_storefront_ui(
    tenant_slug: str,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> HTMLResponse:
    return await _render_surface(
        request,
        db,
        surface="storefront",
        tenant_slug=tenant_slug.strip().lower(),
    )


@app.get("/portal", include_in_schema=False)
@app.get("/portal/", include_in_schema=False)
async def portal_picker_ui() -> RedirectResponse:
    return RedirectResponse(url="/marketplace", status_code=status.HTTP_302_FOUND)


@app.get("/portal/{tenant_slug}", include_in_schema=False)
async def tenant_portal_ui(
    tenant_slug: str,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> HTMLResponse:
    cleaned = tenant_slug.strip().lower()
    if not SLUG_RE.fullmatch(cleaned):
        raise HTTPException(status_code=404, detail="Tenant portal not found")
    return await _render_surface(request, db, surface="portal", tenant_slug=cleaned)


@app.get("/app", include_in_schema=False)
async def workspace_ui(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> HTMLResponse:
    return await _render_surface(
        request,
        db,
        surface="workspace",
        tenant_slug=_tenant_slug_from_host(request),
    )


@app.get("/app/{tenant_slug}", include_in_schema=False)
async def tenant_workspace_ui(
    tenant_slug: str,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> HTMLResponse:
    cleaned = tenant_slug.strip().lower()
    if not SLUG_RE.fullmatch(cleaned):
        raise HTTPException(status_code=404, detail="Tenant workspace not found")
    return await _render_surface(
        request,
        db,
        surface="workspace",
        tenant_slug=cleaned,
    )


@app.get("/admin", include_in_schema=False)
async def platform_admin_ui(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> HTMLResponse:
    return await _render_surface(request, db, surface="admin")


@app.get("/healthz")
async def healthz(db: Annotated[AsyncSession, Depends(get_db)]) -> dict[str, str]:
    await db.execute(text("SELECT 1"))
    return {"status": "ok", "service": "spareparts-ye"}


@app.get("/api/v1/auth/verify", response_model=AuthVerifyOut, tags=["auth"])
async def auth_verify(
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    require_admin: bool = Query(default=False),
) -> AuthVerifyOut:
    if require_admin and not auth.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin API key required for platform administration",
        )
    return auth


@app.get("/api/v1/parts", response_model=list[PartOut])
async def list_parts(
    request: Request,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    q: str | None = Query(default=None, min_length=1, max_length=120),
    vertical: str | None = Query(default=None),
    condition_grade: str | None = Query(default=None),
    marketplace: bool = Query(default=False),
    filter_tenant_slug: str | None = Query(default=None, min_length=2, max_length=63),
    include_unpublished: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
    x_admin_key: Annotated[str | None, Header(alias="X-Admin-Key")] = None,
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
) -> list[PartOut]:
    if include_unpublished:
        await verify_api_token(
            x_api_key=x_api_key,
            x_admin_key=x_admin_key,
            authorization=authorization,
            request=request,
        )

    if vertical is not None and vertical not in ALLOWED_VERTICALS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid vertical")
    if condition_grade is not None and condition_grade not in ALLOWED_GRADES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid condition_grade",
        )
    if filter_tenant_slug is not None and not SLUG_RE.fullmatch(filter_tenant_slug):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid tenant filter")

    sql = """
        SELECT
            p.id::text AS id,
            t.slug AS tenant_slug,
            p.sku,
            p.oem_part_number,
            p.brand,
            p.name,
            p.vertical::text AS vertical,
            p.condition_grade::text AS condition_grade,
            p.unit_label,
            COALESCE(p.base_unit_label, 'piece') AS base_unit_label,
            COALESCE(p.pack_multiplier, 1.000)::numeric(14,3)::text AS pack_multiplier,
            p.currency,
            p.unit_price::text AS unit_price,
            COALESCE(p.unit_cost, 0.000000)::numeric(18,6)::text AS unit_cost,
            COALESCE(p.core_deposit_amount, 0.00)::numeric(14,2)::text AS core_deposit_amount,
            p.tax_code,
            COALESCE(p.tax_exempt, FALSE) AS tax_exempt,
            p.warranty_notes,
            p.is_published,
            COALESCE(st.on_hand_qty, 0.000)::numeric(14,3)::text AS on_hand_qty,
            COALESCE(st.qty_reserved, 0.000)::numeric(14,3)::text AS qty_reserved,
            COALESCE(st.qty_staged, 0.000)::numeric(14,3)::text AS qty_staged,
            COALESCE(st.qty_damaged, 0.000)::numeric(14,3)::text AS qty_damaged,
            GREATEST(
                COALESCE(st.on_hand_qty, 0.000)
                - COALESCE(st.qty_reserved, 0.000)
                - COALESCE(st.qty_staged, 0.000)
                - COALESCE(st.qty_damaged, 0.000),
                0.000
            )::numeric(14,3)::text AS available_qty,
            (
                SELECT STRING_AGG(
                    CONCAT_WS(
                        ' ',
                        NULLIF(CONCAT_WS(' ', f.make, f.model), ''),
                        CASE
                            WHEN f.year_from IS NOT NULL OR f.year_to IS NOT NULL
                            THEN '(' || COALESCE(f.year_from::text, '') || '-' || COALESCE(f.year_to::text, '') || ')'
                            ELSE NULL
                        END,
                        CASE
                            WHEN f.equipment_spec IS NOT NULL AND f.equipment_spec <> ''
                            THEN '[' || f.equipment_spec || ']'
                            ELSE NULL
                        END
                    ),
                    ' · '
                    ORDER BY f.make NULLS LAST, f.model NULLS LAST, f.year_from NULLS LAST
                )
                FROM part_fitments f
                WHERE f.part_id = p.id
            ) AS fitments_summary,
            COALESCE(
                ARRAY(
                    SELECT cr.reference_number
                    FROM part_cross_references cr
                    WHERE cr.part_id = p.id
                    ORDER BY cr.reference_number ASC
                ),
                ARRAY[]::text[]
            ) AS cross_refs,
            p.image_url,
            COALESCE(p.media_gallery, '[]'::jsonb) AS media_gallery,
            p.short_video_url,
            p.video_poster_url,
            p.video_duration_sec
        FROM spare_parts p
        JOIN tenants t ON t.id = p.tenant_id
        LEFT JOIN (
            SELECT
                part_id,
                tenant_id,
                SUM(qty_on_hand) AS on_hand_qty,
                SUM(qty_reserved) AS qty_reserved,
                SUM(qty_staged) AS qty_staged,
                SUM(qty_damaged) AS qty_damaged
            FROM warehouse_stock
            GROUP BY part_id, tenant_id
        ) st ON st.part_id = p.id AND st.tenant_id = p.tenant_id
        WHERE t.is_active = TRUE
          AND (
              p.is_published = TRUE
              OR (:include_unpublished = TRUE AND t.slug = :tenant_slug)
          )
          AND (
              (:marketplace = TRUE AND t.marketplace_opt_in = TRUE)
              OR (:marketplace = FALSE AND t.slug = :tenant_slug)
          )
          AND (CAST(:filter_tenant_slug AS TEXT) IS NULL OR t.slug = :filter_tenant_slug)
    """
    params: dict[str, object] = {
        "tenant_slug": tenant_slug,
        "marketplace": marketplace,
        "include_unpublished": include_unpublished,
        "filter_tenant_slug": filter_tenant_slug,
        "limit": limit,
    }

    if vertical:
        sql += " AND p.vertical = CAST(:vertical AS part_vertical)"
        params["vertical"] = vertical

    if condition_grade:
        sql += " AND p.condition_grade = CAST(:condition_grade AS condition_grade)"
        params["condition_grade"] = condition_grade

    if q:
        sql += """
          AND (
              p.sku ILIKE :pattern
              OR p.oem_part_number ILIKE :pattern
              OR (
                :normalized_pattern <> ''
                AND regexp_replace(lower(p.sku), '[^[:alnum:]]', '', 'g') LIKE :normalized_pattern
              )
              OR (
                :normalized_pattern <> ''
                AND regexp_replace(lower(p.oem_part_number), '[^[:alnum:]]', '', 'g') LIKE :normalized_pattern
              )
              OR COALESCE(p.brand, '') ILIKE :pattern
              OR p.name ILIKE :pattern
              OR EXISTS (
                  SELECT 1 FROM part_cross_references cr
                  WHERE cr.part_id = p.id AND (
                    cr.reference_number ILIKE :pattern
                    OR (
                      :normalized_pattern <> ''
                      AND regexp_replace(lower(cr.reference_number), '[^[:alnum:]]', '', 'g') LIKE :normalized_pattern
                    )
                  )
              )
              OR EXISTS (
                  SELECT 1 FROM part_fitments f
                  WHERE f.part_id = p.id
                    AND (f.make ILIKE :pattern OR f.model ILIKE :pattern OR f.equipment_spec ILIKE :pattern)
              )
          )
        """
        params["pattern"] = f"%{q.strip()}%"
        normalized_query = "".join(character for character in q.lower() if character.isalnum())
        params["normalized_pattern"] = f"%{normalized_query}%"

    sql += """
        ORDER BY p.updated_at DESC
        LIMIT :limit
    """

    from app.media import filter_public_media, normalize_media_gallery

    rows = (await db.execute(text(sql), params)).mappings().all()
    results: list[PartOut] = []
    for row in rows:
        rec = dict(row)
        if not include_unpublished:
            pub = filter_public_media(
                rec.get("image_url"),
                rec.get("media_gallery"),
                rec.get("short_video_url"),
                rec.get("video_poster_url"),
                rec.get("video_duration_sec"),
            )
            rec.update(pub)
        else:
            rec["media_gallery"] = normalize_media_gallery(rec.get("media_gallery"))
        results.append(PartOut(**rec))
    return results


@app.exception_handler(DBAPIError)
async def dbapi_exception_handler(_, exc: DBAPIError) -> JSONResponse:
    if is_domain_sql_rejection(exc):
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={"detail": "Operation rejected by database integrity or period-lock constraint"},
        )
    logger.exception("Database error: %s", type(exc).__name__)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Internal server error"},
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(_, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled error: %s", exc)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Internal server error"},
    )


@app.exception_handler(StoreUnavailableError)
async def store_unavailable_handler(_, exc: StoreUnavailableError) -> JSONResponse:
    logger.warning("Isolated store unavailable")
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"detail": "Store is temporarily unavailable"},
        headers={"Retry-After": "5"},
    )


from app.routers import identity_and_profiles  # noqa: E402
from app.routers import (  # noqa: E402
    accounting_and_rfq,
    brand_assets,
    cost_centers_and_budgets,
    erp_and_marketplace,
    financial_statements,
    fixed_assets_and_leases,
    governance,
    inventory_payments,
    notifications,
    orders_and_threads,
    parts_and_media,
    platform_admin_ops,
    portal_clients,
    procurement,
    rma_and_cores,
    saas_admin,
    session_config_verify,
    stock_and_fitment,
    store_backups,
    store_self_registration,
    tax_and_closing,
    treasury,
)

APP_STATIC_DIR = Path(__file__).resolve().parent / "static"
UPLOADS_DIR = APP_STATIC_DIR / "uploads"
UPLOADS_DIR.mkdir(mode=0o750, parents=True, exist_ok=True)
for _upload_category in ("logos", "avatars"):
    (UPLOADS_DIR / _upload_category).mkdir(mode=0o750, parents=True, exist_ok=True)

app.mount("/static", StaticFiles(directory=str(APP_STATIC_DIR)), name="static")
app.mount("/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="profile-uploads")

for _logo_name, _media_type in [
    ("logo.svg", "image/svg+xml"),
    ("logo.png", "image/png"),
    ("logo.webp", "image/webp"),
]:
    def _make_logo_handler(fname: str, mtype: str):
        async def _serve_logo():
            for candidate in (FRONTEND_DIST / fname, Path("app/static") / fname):
                if candidate.is_file():
                    return FileResponse(candidate, media_type=mtype)
            raise HTTPException(status_code=404, detail="Logo not found")
        return _serve_logo

    app.add_api_route(f"/{_logo_name}", _make_logo_handler(_logo_name, _media_type), methods=["GET", "HEAD"])

if (FRONTEND_DIST / "assets").is_dir():
    app.mount(
        "/assets",
        StaticFiles(directory=str(FRONTEND_DIST / "assets")),
        name="frontend-assets",
    )

app.include_router(parts_and_media.router)
app.include_router(identity_and_profiles.router)
if settings.platform_database_url:
    from app.isolated.workspace_admin import router as isolated_admin_router

    app.include_router(isolated_admin_router)
    if (
        _has_dedicated_platform_db(settings.database_url, settings.platform_database_url)
        or os.environ.get("SPMP_ENABLE_ISOLATED_ROUTERS", "").strip() == "1"
    ):
        from app.isolated.catalog_orders import router as isolated_orders_router
        from app.isolated.store_workflows import router as isolated_store_router

        app.include_router(isolated_orders_router)
        app.include_router(isolated_store_router)
        # The isolated order endpoints dispatch X-Tenant-Slug requests to the legacy
        # handlers above. Keep those legacy handlers routable while avoiding duplicate
        # OpenAPI operations for the same method/path.
        for legacy_route in orders_and_threads.router.routes:
            if getattr(legacy_route, "path", "") in {
                "/api/v1/orders",
                "/api/v1/orders/{order_id}",
            }:
                legacy_route.include_in_schema = False
app.include_router(orders_and_threads.router)
app.include_router(stock_and_fitment.router)
app.include_router(erp_and_marketplace.router)
app.include_router(procurement.router)
app.include_router(rma_and_cores.router)
app.include_router(treasury.router)
app.include_router(tax_and_closing.router)
app.include_router(cost_centers_and_budgets.router)
app.include_router(fixed_assets_and_leases.router)
app.include_router(saas_admin.router)
app.include_router(platform_admin_ops.router)
app.include_router(governance.router)
app.include_router(notifications.router)
app.include_router(inventory_payments.router)
app.include_router(accounting_and_rfq.router)
app.include_router(financial_statements.router)
app.include_router(session_config_verify.router)
app.include_router(portal_clients.router)
app.include_router(portal_clients.staff_router)
app.include_router(store_backups.router)
app.include_router(store_self_registration.router)
app.include_router(brand_assets.router)
from app.routers import ai_concierge as ai_concierge_router
from app.routers import workspace_webhooks_domains as workspace_webhooks_domains_router
app.include_router(ai_concierge_router.router)
app.include_router(workspace_webhooks_domains_router.router)
