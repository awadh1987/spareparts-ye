"""Public brand image endpoints: /api/v1/brand/platform/* and /api/v1/brand/stores/{slug}/*.

Serves a store's uploaded logo/favicon (local uploads only; no remote fetching) and falls back to the
repository's platform logo files. Exposes images only: no hashes, costs, margins or config values.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.branding import OG_MIN_SIDE, raster_dimensions
from app.main import get_db

router = APIRouter(prefix="/api/v1/brand", tags=["brand-assets"])

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
ASSET_RE = re.compile(r"^(logo|favicon|og)\.(svg|png|webp|ico)$")
MEDIA = {
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
}
RASTER = {".png", ".webp", ".jpg", ".jpeg", ".gif"}
HEADERS = {
    "Cache-Control": "public, max-age=300",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
}


def _repo_logo(ext: str) -> Path:
    from app import main as m

    name = f"logo{ext if ext in MEDIA else '.png'}"
    for candidate in (m.FRONTEND_DIST / name, m.APP_STATIC_DIR / name):
        if candidate.is_file():
            return candidate
    raise HTTPException(status.HTTP_404_NOT_FOUND, "Platform logo missing")


def _file(path: Path) -> FileResponse:
    return FileResponse(path, media_type=MEDIA.get(path.suffix.lower(), "application/octet-stream"), headers=HEADERS)


def _platform_file(asset: str) -> Path:
    kind, ext = asset.split(".")
    if kind == "og" or ext == "ico":
        return _repo_logo(".png")
    return _repo_logo(f".{ext}")


def _local_upload(url: str | None) -> Path | None:
    """Map a stored /uploads/... or /static/uploads/... URL to a file strictly inside the uploads dir."""
    if not url:
        return None
    from app import main as m

    path = urlsplit(url.strip()).path
    for prefix in ("/static/uploads/", "/uploads/"):
        if path.startswith(prefix):
            rel = path[len(prefix):]
            break
    else:
        return None
    root = m.UPLOADS_DIR.resolve()
    candidate = (root / rel).resolve()
    if root not in candidate.parents or candidate.suffix.lower() not in MEDIA or not candidate.is_file():
        return None
    return candidate


@router.get("/platform/{asset}")
async def platform_asset(asset: str) -> Response:
    if not ASSET_RE.match(asset):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown brand asset")
    return _file(_platform_file(asset))


@router.get("/stores/{slug}/{asset}")
async def store_asset(slug: str, asset: str, db: Annotated[AsyncSession, Depends(get_db)]) -> Response:
    if not ASSET_RE.match(asset):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown brand asset")
    clean = slug.strip().lower()
    row = None
    if SLUG_RE.match(clean):
        row = (
            await db.execute(
                text("""
                    SELECT b.logo_url, b.favicon_url
                    FROM tenants t LEFT JOIN tenant_branding b ON b.tenant_id = t.id
                    WHERE t.slug = :s AND t.is_active = TRUE
                """),
                {"s": clean},
            )
        ).mappings().first()
    kind, ext = asset.split(".")
    if row:
        urls = [row["favicon_url"], row["logo_url"]] if kind == "favicon" else [row["logo_url"]]
        for url in urls:
            path = _local_upload(url)
            if not path:
                continue
            suffix = path.suffix.lower()
            # og/png/ico requests need a raster image; svg requests accept svg or raster.
            if kind == "og":
                dims = raster_dimensions(path)
                if dims and min(dims) >= OG_MIN_SIDE:
                    return _file(path)
            elif ext in {"png", "ico", "webp"}:
                if suffix in RASTER:
                    return _file(path)
            else:
                return _file(path)
    return _file(_platform_file(asset))
