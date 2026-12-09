from __future__ import annotations

from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import get_db, require_staff_token, require_tenant_id, settings
from app.media import (
    MAX_IMAGE_BYTES,
    build_download_filename,
    build_storage_filename,
    resolve_media_file,
    validate_and_detect_image,
    validate_tenant_slug,
)

router = APIRouter(prefix="/api/v1", tags=["parts-and-media"])

EXT_TO_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
}


class PartImageUploadOut(BaseModel):
    part_id: str
    tenant_slug: str
    image_url: str
    content_type: str
    size_bytes: int


@router.post(
    "/parts/{part_id}/image",
    response_model=PartImageUploadOut,
    dependencies=[Depends(require_staff_token)],
)
async def upload_part_image(
    part_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    file: Annotated[UploadFile, File(...)],
) -> PartImageUploadOut:
    safe_tenant = validate_tenant_slug(tenant_slug)

    row = (
        (
            await db.execute(
                text(
                    """
                SELECT p.id::text AS id, p.image_url
                FROM spare_parts p
                JOIN tenants t ON t.id = p.tenant_id
                WHERE p.id::text = :part_id
                  AND t.slug = :tenant_slug
                  AND t.is_active = TRUE
                """
                ),
                {"part_id": part_id, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )

    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Spare part not found for tenant",
        )

    payload = await file.read(MAX_IMAGE_BYTES + 1)
    content_type, ext = validate_and_detect_image(payload)

    tenant_dir = (settings.media_root / safe_tenant).resolve()
    tenant_dir.mkdir(parents=True, exist_ok=True)

    filename = build_storage_filename(ext)
    destination = tenant_dir / filename
    destination.write_bytes(payload)

    image_url = f"/api/v1/media/{safe_tenant}/{filename}"

    await db.execute(
        text(
            """
            UPDATE spare_parts
            SET image_url = :image_url, updated_at = now()
            WHERE id::text = :part_id
            """
        ),
        {"image_url": image_url, "part_id": part_id},
    )
    await db.commit()

    return PartImageUploadOut(
        part_id=part_id,
        tenant_slug=safe_tenant,
        image_url=image_url,
        content_type=content_type,
        size_bytes=len(payload),
    )


@router.get("/media/{tenant_slug}/{filename}")
async def serve_media(
    tenant_slug: str,
    filename: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    download: bool = Query(default=False),
) -> FileResponse:
    target = resolve_media_file(settings.media_root, tenant_slug, filename)
    ext = target.suffix.lower()
    media_type = EXT_TO_MIME.get(ext, "application/octet-stream")

    headers = {"Cache-Control": "public, max-age=86400"}
    if download:
        rel_url = f"/api/v1/media/{validate_tenant_slug(tenant_slug)}/{target.name}"
        part_row = (
            (
                await db.execute(
                    text(
                        """
                    SELECT sku, name
                    FROM spare_parts
                    WHERE image_url = :rel_url
                    LIMIT 1
                    """
                    ),
                    {"rel_url": rel_url},
                )
            )
            .mappings()
            .first()
        )

        dl_name = (
            build_download_filename(part_row["sku"], part_row["name"], ext)
            if part_row
            else target.name
        )
        headers["Content-Disposition"] = (
            f"attachment; filename=\"{dl_name}\"; filename*=UTF-8''{quote(dl_name)}"
        )

    return FileResponse(path=target, media_type=media_type, headers=headers)
