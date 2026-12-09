from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "spareparts-ye Marketplace & ERP"
    app_env: str = "development"
    host: str = "127.0.0.1"
    port: int = 8010
    database_url: str = "postgresql+asyncpg://spareparts:spareparts@127.0.0.1:5432/spareparts_ye"
    media_root: Path = Path("/var/www/spareparts-ye/data/item-images")
    cors_origins: list[str] = ["https://spareparts-ye.online", "http://localhost:3000"]
    api_write_token: str | None = None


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


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings.media_root.mkdir(parents=True, exist_ok=True)
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    logger.info("spareparts-ye started; media_root=%s", settings.media_root)
    try:
        yield
    finally:
        await engine.dispose()
        logger.info("spareparts-ye disposed database engine")


app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    lifespan=lifespan,
)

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


async def require_staff_token(
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
) -> None:
    if settings.app_env.strip().lower() == "test" or not settings.api_write_token:
        return
    if not x_api_key or x_api_key != settings.api_write_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid X-API-Key required for write operations",
        )


class PartOut(BaseModel):
    id: str
    tenant_slug: str
    sku: str
    oem_part_number: str
    name: str
    vertical: str
    condition_grade: str
    currency: str = Field(default="YER")
    unit_price: str
    on_hand_qty: str
    image_url: str | None = None


STATIC_INDEX = Path(__file__).resolve().parent / "static" / "index.html"


@app.get("/", include_in_schema=False)
async def catalog_ui() -> FileResponse:
    return FileResponse(path=STATIC_INDEX, media_type="text/html; charset=utf-8")


@app.get("/healthz")
async def healthz(db: Annotated[AsyncSession, Depends(get_db)]) -> dict[str, str]:
    await db.execute(text("SELECT 1"))
    return {"status": "ok", "service": "spareparts-ye"}


@app.get("/api/v1/parts", response_model=list[PartOut])
async def list_parts(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    q: str | None = Query(default=None, min_length=1, max_length=120),
    vertical: str | None = Query(default=None),
    condition_grade: str | None = Query(default=None),
    marketplace: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
) -> list[PartOut]:
    sql = """
        SELECT
            p.id::text AS id,
            t.slug AS tenant_slug,
            p.sku,
            p.oem_part_number,
            p.name,
            p.vertical,
            p.condition_grade,
            p.currency,
            p.unit_price::text AS unit_price,
            COALESCE(SUM(s.qty_on_hand), 0)::text AS on_hand_qty,
            p.image_url
        FROM spare_parts p
        JOIN tenants t ON t.id = p.tenant_id
        LEFT JOIN warehouse_stock s ON s.part_id = p.id AND s.tenant_id = p.tenant_id
        WHERE t.is_active = TRUE
          AND p.is_published = TRUE
          AND (
              (:marketplace = TRUE AND t.marketplace_opt_in = TRUE)
              OR (:marketplace = FALSE AND t.slug = :tenant_slug)
          )
    """
    params: dict[str, object] = {
        "tenant_slug": tenant_slug,
        "marketplace": marketplace,
        "limit": limit,
    }

    if vertical:
        sql += " AND p.vertical = :vertical"
        params["vertical"] = vertical

    if condition_grade:
        sql += " AND p.condition_grade = :condition_grade"
        params["condition_grade"] = condition_grade

    if q:
        sql += """
          AND (
              p.sku ILIKE :pattern
              OR p.oem_part_number ILIKE :pattern
              OR p.name ILIKE :pattern
              OR EXISTS (
                  SELECT 1 FROM part_cross_references cr
                  WHERE cr.part_id = p.id AND cr.reference_number ILIKE :pattern
              )
              OR EXISTS (
                  SELECT 1 FROM part_fitments f
                  WHERE f.part_id = p.id
                    AND (f.make ILIKE :pattern OR f.model ILIKE :pattern OR f.equipment_spec ILIKE :pattern)
              )
          )
        """
        params["pattern"] = f"%{q.strip()}%"

    sql += """
        GROUP BY p.id, t.slug
        ORDER BY p.updated_at DESC
        LIMIT :limit
    """

    rows = (await db.execute(text(sql), params)).mappings().all()
    return [PartOut(**row) for row in rows]


@app.exception_handler(Exception)
async def unhandled_exception_handler(_, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled error: %s", exc)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Internal server error"},
    )


from app.routers import (  # noqa: E402
    erp_and_marketplace,
    orders_and_threads,
    parts_and_media,
    saas_admin,
    stock_and_fitment,
)

app.mount("/static", StaticFiles(directory="app/static"), name="static")

app.include_router(parts_and_media.router)
app.include_router(orders_and_threads.router)
app.include_router(stock_and_fitment.router)
app.include_router(erp_and_marketplace.router)
app.include_router(saas_admin.router)
