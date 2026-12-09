from __future__ import annotations

import re
import uuid
from pathlib import Path

from fastapi import HTTPException, status

MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB

MAGIC_SIGNATURES: list[tuple[bytes, str, str]] = [
    (b"\x89PNG\r\n\x1a\n", "image/png", ".png"),
    (b"\xff\xd8\xff", "image/jpeg", ".jpg"),
]

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")
SAFE_FILENAME_RE = re.compile(r"^[a-f0-9]{12,64}\.(png|jpg|webp)$")
SAFE_TOKEN_RE = re.compile(r"[^a-z0-9_-]+")


def validate_and_detect_image(data: bytes) -> tuple[str, str]:
    """Validate image bytes and return (content_type, extension)."""
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image must be non-empty and at most 5 MB",
        )

    for magic, mime, ext in MAGIC_SIGNATURES:
        if data.startswith(magic):
            return mime, ext

    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp", ".webp"

    raise HTTPException(
        status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
        detail="Unsupported image format; only PNG, JPEG, and WEBP are allowed",
    )


def validate_tenant_slug(tenant_slug: str) -> str:
    cleaned = tenant_slug.strip().lower()
    if not SLUG_RE.fullmatch(cleaned):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid tenant slug",
        )
    return cleaned


def build_storage_filename(ext: str) -> str:
    return f"{uuid.uuid4().hex}{ext}"


def resolve_media_file(media_root: Path, tenant_slug: str, filename: str) -> Path:
    safe_tenant = validate_tenant_slug(tenant_slug)
    clean_name = filename.strip().lower()
    if not SAFE_FILENAME_RE.fullmatch(clean_name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid media filename",
        )

    base_dir = (media_root / safe_tenant).resolve()
    target = (base_dir / clean_name).resolve()
    if base_dir not in target.parents or not target.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media file not found",
        )
    return target


def build_download_filename(sku: str, name: str, ext: str) -> str:
    sku_part = SAFE_TOKEN_RE.sub("-", sku.strip().lower()).strip("-") or "part"
    name_part = SAFE_TOKEN_RE.sub("-", name.strip().lower()).strip("-")[:48] or "item"
    safe_ext = ext if ext in {".png", ".jpg", ".webp"} else ".jpg"
    return f"{sku_part}-{name_part}{safe_ext}"
