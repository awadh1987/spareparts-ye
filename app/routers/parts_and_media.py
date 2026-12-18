from __future__ import annotations

import json
import uuid
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import get_db, require_staff_token, require_tenant_id, settings
from app.media import (
    MAX_GALLERY_IMAGES,
    MAX_IMAGE_BYTES,
    MAX_RAW_VIDEO_UPLOAD_BYTES,
    MAX_VIDEO_BYTES,
    build_download_filename,
    build_storage_filename,
    compress_video_hd_first,
    is_ffmpeg_available,
    is_safe_media_url,
    normalize_media_gallery,
    parse_local_media_url,
    resolve_media_file,
    validate_and_detect_image,
    validate_and_detect_video,
    validate_tenant_slug,
)

router = APIRouter(prefix="/api/v1", tags=["parts-and-media"])

EXT_TO_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
}


class PartImageUploadOut(BaseModel):
    part_id: str
    tenant_slug: str
    image_url: str
    content_type: str
    size_bytes: int


class PartMediaStateOut(BaseModel):
    part_id: str
    tenant_slug: str
    image_url: str | None = None
    media_gallery: list[dict[str, Any]] = Field(default_factory=list)
    short_video_url: str | None = None
    video_poster_url: str | None = None
    video_duration_sec: float | None = None
    uploaded_url: str | None = None
    content_type: str | None = None
    size_bytes: int | None = None
    url: str | None = None
    posterUrl: str | None = None
    durationSec: float | None = None
    width: int | None = None
    height: int | None = None
    originalSizeBytes: int | None = None
    sizeBytes: int | None = None
    compressionProfile: str | None = None


class PartMediaUpdateIn(BaseModel):
    media_gallery: list[dict[str, Any]] = Field(default_factory=list)
    image_url: str | None = None
    short_video_url: str | None = None
    video_poster_url: str | None = None
    video_duration_sec: float | None = Field(default=None, ge=0, le=15)


async def _fetch_part_media_row(db: AsyncSession, part_id: str, safe_tenant: str):
    row = (
        (
            await db.execute(
                text(
                    """
                SELECT p.id::text AS id, p.image_url, p.media_gallery,
                       p.short_video_url, p.video_poster_url, p.video_duration_sec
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
    return row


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
    row = await _fetch_part_media_row(db, part_id, safe_tenant)

    payload = await file.read(MAX_IMAGE_BYTES + 1)
    content_type, ext = validate_and_detect_image(payload)

    tenant_dir = (settings.media_root / safe_tenant).resolve()
    tenant_dir.mkdir(parents=True, exist_ok=True)

    filename = build_storage_filename(ext)
    (tenant_dir / filename).write_bytes(payload)

    image_url = f"/api/v1/media/{safe_tenant}/{filename}"

    existing_gallery = normalize_media_gallery(row["media_gallery"])
    imgs = [m for m in existing_gallery if m["type"] == "image"]
    vids = [m for m in existing_gallery if m["type"] == "video"]
    for img in imgs:
        img["isPrimary"] = False
    new_entry = {
        "id": f"img_{uuid.uuid4().hex[:10]}",
        "url": image_url,
        "type": "image",
        "isPrimary": True,
        "sortOrder": 0,
        "mimeType": content_type,
        "sizeBytes": len(payload),
        "isPublic": True,
    }
    next_gallery = normalize_media_gallery([new_entry, *imgs[: MAX_GALLERY_IMAGES - 1], *vids])

    await db.execute(
        text(
            """
            UPDATE spare_parts
            SET image_url = :image_url,
                media_gallery = CAST(:media_gallery AS jsonb),
                updated_at = now()
            WHERE id::text = :part_id
            """
        ),
        {
            "image_url": image_url,
            "media_gallery": json.dumps(next_gallery),
            "part_id": part_id,
        },
    )
    await db.commit()

    return PartImageUploadOut(
        part_id=part_id,
        tenant_slug=safe_tenant,
        image_url=image_url,
        content_type=content_type,
        size_bytes=len(payload),
    )


@router.post(
    "/parts/{part_id}/media/images",
    response_model=PartMediaStateOut,
    dependencies=[Depends(require_staff_token)],
)
async def upload_part_gallery_image(
    part_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    file: Annotated[UploadFile, File(...)],
    is_public: Annotated[bool, Form()] = True,
    set_primary: Annotated[bool, Form()] = False,
    alt: Annotated[str | None, Form()] = None,
) -> PartMediaStateOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    row = await _fetch_part_media_row(db, part_id, safe_tenant)

    existing_gallery = normalize_media_gallery(row["media_gallery"])
    imgs = [m for m in existing_gallery if m["type"] == "image"]
    vids = [m for m in existing_gallery if m["type"] == "video"]
    if not imgs and row["image_url"]:
        imgs.append(
            {
                "id": f"img_{uuid.uuid4().hex[:10]}",
                "url": row["image_url"],
                "type": "image",
                "isPrimary": not set_primary,
                "sortOrder": 0,
                "isPublic": True,
            }
        )
    if len(imgs) >= MAX_GALLERY_IMAGES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"الحد الأقصى هو {MAX_GALLERY_IMAGES} صور لكل قطعة / Maximum {MAX_GALLERY_IMAGES} images per part",
        )

    payload = await file.read(MAX_IMAGE_BYTES + 1)
    content_type, ext = validate_and_detect_image(payload)

    tenant_dir = (settings.media_root / safe_tenant).resolve()
    tenant_dir.mkdir(parents=True, exist_ok=True)
    filename = build_storage_filename(ext)
    (tenant_dir / filename).write_bytes(payload)
    uploaded_url = f"/api/v1/media/{safe_tenant}/{filename}"

    if set_primary or not imgs:
        for img in imgs:
            img["isPrimary"] = False
    new_entry: dict[str, Any] = {
        "id": f"img_{uuid.uuid4().hex[:10]}",
        "url": uploaded_url,
        "type": "image",
        "isPrimary": bool(set_primary or not imgs),
        "sortOrder": len(imgs),
        "mimeType": content_type,
        "sizeBytes": len(payload),
        "isPublic": bool(is_public),
    }
    if alt and alt.strip():
        new_entry["alt"] = alt.strip()[:160]

    next_gallery = normalize_media_gallery([*imgs, new_entry, *vids])
    primary_img = next((m["url"] for m in next_gallery if m["type"] == "image" and m.get("isPrimary")), uploaded_url)

    await db.execute(
        text(
            """
            UPDATE spare_parts
            SET image_url = :image_url,
                media_gallery = CAST(:media_gallery AS jsonb),
                updated_at = now()
            WHERE id::text = :part_id
            """
        ),
        {
            "image_url": primary_img,
            "media_gallery": json.dumps(next_gallery),
            "part_id": part_id,
        },
    )
    await db.commit()

    return PartMediaStateOut(
        part_id=part_id,
        tenant_slug=safe_tenant,
        image_url=primary_img,
        media_gallery=next_gallery,
        short_video_url=row["short_video_url"],
        video_poster_url=row["video_poster_url"],
        video_duration_sec=row["video_duration_sec"],
        uploaded_url=uploaded_url,
        content_type=content_type,
        size_bytes=len(payload),
    )


@router.post(
    "/parts/{part_id}/media/images/{media_id}/replace",
    response_model=PartMediaStateOut,
    dependencies=[Depends(require_staff_token)],
)
async def replace_part_gallery_image(
    part_id: str,
    media_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    file: Annotated[UploadFile, File(...)],
) -> PartMediaStateOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    row = await _fetch_part_media_row(db, part_id, safe_tenant)

    payload = await file.read(MAX_IMAGE_BYTES + 1)
    content_type, ext = validate_and_detect_image(payload)

    tenant_dir = (settings.media_root / safe_tenant).resolve()
    tenant_dir.mkdir(parents=True, exist_ok=True)
    filename = build_storage_filename(ext)
    (tenant_dir / filename).write_bytes(payload)
    uploaded_url = f"/api/v1/media/{safe_tenant}/{filename}"

    existing_gallery = normalize_media_gallery(row["media_gallery"])
    imgs = [m for m in existing_gallery if m["type"] == "image"]
    vids = [m for m in existing_gallery if m["type"] == "video"]
    if not imgs and row["image_url"]:
        imgs.append(
            {
                "id": media_id or "legacy-primary",
                "url": row["image_url"],
                "type": "image",
                "isPrimary": True,
                "sortOrder": 0,
                "isPublic": True,
            }
        )

    replaced = False
    for img in imgs:
        if img["id"] == media_id:
            img["url"] = uploaded_url
            img["mimeType"] = content_type
            img["sizeBytes"] = len(payload)
            replaced = True
            break

    if not replaced:
        imgs.append(
            {
                "id": media_id or f"img_{uuid.uuid4().hex[:10]}",
                "url": uploaded_url,
                "type": "image",
                "isPrimary": len(imgs) == 0,
                "sortOrder": len(imgs),
                "mimeType": content_type,
                "sizeBytes": len(payload),
                "isPublic": True,
            }
        )

    next_gallery = normalize_media_gallery([*imgs[:MAX_GALLERY_IMAGES], *vids])
    primary_img = next(
        (m["url"] for m in next_gallery if m["type"] == "image" and m.get("isPrimary")),
        uploaded_url,
    )

    await db.execute(
        text(
            """
            UPDATE spare_parts
            SET image_url = :image_url,
                media_gallery = CAST(:media_gallery AS jsonb),
                updated_at = now()
            WHERE id::text = :part_id
            """
        ),
        {
            "image_url": primary_img,
            "media_gallery": json.dumps(next_gallery),
            "part_id": part_id,
        },
    )
    await db.commit()

    return PartMediaStateOut(
        part_id=part_id,
        tenant_slug=safe_tenant,
        image_url=primary_img,
        media_gallery=next_gallery,
        short_video_url=row["short_video_url"],
        video_poster_url=row["video_poster_url"],
        video_duration_sec=row["video_duration_sec"],
        uploaded_url=uploaded_url,
        url=uploaded_url,
        content_type=content_type,
        size_bytes=len(payload),
        sizeBytes=len(payload),
    )


@router.post(
    "/parts/{part_id}/media/video-poster",
    response_model=PartMediaStateOut,
    dependencies=[Depends(require_staff_token)],
)
async def upload_part_video_poster(
    part_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    file: Annotated[UploadFile, File(...)],
) -> PartMediaStateOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    row = await _fetch_part_media_row(db, part_id, safe_tenant)

    payload = await file.read(MAX_IMAGE_BYTES + 1)
    content_type, ext = validate_and_detect_image(payload)

    tenant_dir = (settings.media_root / safe_tenant).resolve()
    tenant_dir.mkdir(parents=True, exist_ok=True)
    filename = build_storage_filename(ext)
    (tenant_dir / filename).write_bytes(payload)
    poster_url = f"/api/v1/media/{safe_tenant}/{filename}"

    await db.execute(
        text(
            """
            UPDATE spare_parts
            SET video_poster_url = :video_poster_url,
                updated_at = now()
            WHERE id::text = :part_id
            """
        ),
        {
            "video_poster_url": poster_url,
            "part_id": part_id,
        },
    )
    await db.commit()

    return PartMediaStateOut(
        part_id=part_id,
        tenant_slug=safe_tenant,
        image_url=row["image_url"],
        media_gallery=normalize_media_gallery(row["media_gallery"]),
        short_video_url=row["short_video_url"],
        video_poster_url=poster_url,
        posterUrl=poster_url,
        video_duration_sec=row["video_duration_sec"],
        durationSec=row["video_duration_sec"],
        uploaded_url=poster_url,
        content_type=content_type,
        size_bytes=len(payload),
        sizeBytes=len(payload),
    )


@router.post(
    "/parts/{part_id}/media/video",
    response_model=PartMediaStateOut,
    dependencies=[Depends(require_staff_token)],
)
async def upload_part_short_video(
    part_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    file: Annotated[UploadFile, File(...)],
    duration_sec: Annotated[float | None, Form()] = None,
    is_public: Annotated[bool, Form()] = True,
    compress: Annotated[bool, Form()] = False,
    poster: Annotated[UploadFile | None, File()] = None,
    original_size_bytes: Annotated[int | None, Form()] = None,
    compression_profile: Annotated[str | None, Form()] = None,
    width: Annotated[int | None, Form()] = None,
    height: Annotated[int | None, Form()] = None,
) -> PartMediaStateOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    row = await _fetch_part_media_row(db, part_id, safe_tenant)

    allow_raw = bool(compress and is_ffmpeg_available())
    read_cap = MAX_RAW_VIDEO_UPLOAD_BYTES if allow_raw else MAX_VIDEO_BYTES
    payload = await file.read(read_cap + 1)
    content_type, ext, validated_dur = validate_and_detect_video(
        payload,
        client_duration_sec=duration_sec,
        allow_raw_pre_compress=allow_raw,
    )

    final_bytes = payload
    final_mime = content_type
    final_ext = ext
    final_dur = validated_dur
    final_width = width if width and width > 0 else None
    final_height = height if height and height > 0 else None
    orig_size = original_size_bytes if original_size_bytes and original_size_bytes > 0 else len(payload)
    profile = compression_profile.strip()[:64] if compression_profile and compression_profile.strip() else None
    poster_bytes: bytes | None = None
    poster_ext = ".jpg"

    if poster is not None:
        p_raw = await poster.read(MAX_IMAGE_BYTES + 1)
        if p_raw:
            _, p_ext = validate_and_detect_image(p_raw)
            poster_bytes = p_raw
            poster_ext = p_ext

    if compress and is_ffmpeg_available():
        comp = compress_video_hd_first(payload, ext)
        final_bytes = comp["data"]
        final_mime = comp["mime_type"]
        final_ext = comp["ext"]
        final_dur = comp["duration_sec"] if comp["duration_sec"] is not None else final_dur
        final_width = comp["width"]
        final_height = comp["height"]
        orig_size = comp["original_size_bytes"]
        profile = comp["compression_profile"]
        if poster_bytes is None and comp.get("poster_data"):
            poster_bytes = comp["poster_data"]
            poster_ext = ".jpg"

    if len(final_bytes) > MAX_VIDEO_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="حجم الفيديو النهائي يتجاوز 5 ميجابايت — فعّل ضغط HD-First / Final video exceeds hard 5 MB limit",
        )

    tenant_dir = (settings.media_root / safe_tenant).resolve()
    tenant_dir.mkdir(parents=True, exist_ok=True)
    filename = build_storage_filename(final_ext)
    (tenant_dir / filename).write_bytes(final_bytes)
    video_url = f"/api/v1/media/{safe_tenant}/{filename}"

    next_poster_url = row["video_poster_url"]
    if poster_bytes:
        p_filename = build_storage_filename(poster_ext)
        (tenant_dir / p_filename).write_bytes(poster_bytes)
        next_poster_url = f"/api/v1/media/{safe_tenant}/{p_filename}"

    existing_gallery = normalize_media_gallery(row["media_gallery"])
    imgs = [m for m in existing_gallery if m["type"] == "image"]
    if not imgs and row["image_url"]:
        imgs.append(
            {
                "id": f"img_{uuid.uuid4().hex[:10]}",
                "url": row["image_url"],
                "type": "image",
                "isPrimary": True,
                "sortOrder": 0,
                "isPublic": True,
            }
        )
    vid_entry: dict[str, Any] = {
        "id": f"vid_{uuid.uuid4().hex[:10]}",
        "url": video_url,
        "type": "video",
        "isPrimary": False,
        "sortOrder": len(imgs),
        "mimeType": final_mime,
        "sizeBytes": len(final_bytes),
        "isPublic": bool(is_public),
    }
    if final_dur is not None:
        vid_entry["durationSec"] = final_dur
    if final_width:
        vid_entry["width"] = final_width
    if final_height:
        vid_entry["height"] = final_height
    if orig_size:
        vid_entry["originalSizeBytes"] = orig_size
    if profile:
        vid_entry["compressionProfile"] = profile

    next_gallery = normalize_media_gallery([*imgs, vid_entry])

    await db.execute(
        text(
            """
            UPDATE spare_parts
            SET media_gallery = CAST(:media_gallery AS jsonb),
                short_video_url = :short_video_url,
                video_poster_url = :video_poster_url,
                video_duration_sec = :video_duration_sec,
                updated_at = now()
            WHERE id::text = :part_id
            """
        ),
        {
            "media_gallery": json.dumps(next_gallery),
            "short_video_url": video_url,
            "video_poster_url": next_poster_url,
            "video_duration_sec": final_dur,
            "part_id": part_id,
        },
    )
    await db.commit()

    return PartMediaStateOut(
        part_id=part_id,
        tenant_slug=safe_tenant,
        image_url=row["image_url"],
        media_gallery=next_gallery,
        short_video_url=video_url,
        video_poster_url=next_poster_url,
        video_duration_sec=final_dur,
        uploaded_url=video_url,
        content_type=final_mime,
        size_bytes=len(final_bytes),
        url=video_url,
        posterUrl=next_poster_url,
        durationSec=final_dur,
        width=final_width,
        height=final_height,
        originalSizeBytes=orig_size,
        sizeBytes=len(final_bytes),
        compressionProfile=profile,
    )


@router.post(
    "/parts/{part_id}/media/video/recompress",
    response_model=PartMediaStateOut,
    dependencies=[Depends(require_staff_token)],
)
async def recompress_part_short_video(
    part_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PartMediaStateOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    row = await _fetch_part_media_row(db, part_id, safe_tenant)
    current_video_url = row["short_video_url"]
    if not current_video_url:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="لا يوجد فيديو قصير لإعادة ضغطه / No short video attached to re-compress",
        )
    parsed = parse_local_media_url(current_video_url)
    if not parsed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="لا يمكن إعادة ضغط رابط فيديو خارجي / External video URL cannot be re-compressed on server",
        )
    src_tenant, src_filename = parsed
    target_path = resolve_media_file(settings.media_root, src_tenant, src_filename)
    comp = compress_video_hd_first(target_path.read_bytes(), target_path.suffix)

    tenant_dir = (settings.media_root / safe_tenant).resolve()
    tenant_dir.mkdir(parents=True, exist_ok=True)
    new_filename = build_storage_filename(comp["ext"])
    (tenant_dir / new_filename).write_bytes(comp["data"])
    video_url = f"/api/v1/media/{safe_tenant}/{new_filename}"

    next_poster_url = row["video_poster_url"]
    if not next_poster_url and comp.get("poster_data"):
        p_filename = build_storage_filename(".jpg")
        (tenant_dir / p_filename).write_bytes(comp["poster_data"])
        next_poster_url = f"/api/v1/media/{safe_tenant}/{p_filename}"

    existing_gallery = normalize_media_gallery(row["media_gallery"])
    imgs = [m for m in existing_gallery if m["type"] == "image"]
    old_vid = next((m for m in existing_gallery if m["type"] == "video"), None)
    vid_entry: dict[str, Any] = {
        "id": old_vid["id"] if old_vid else f"vid_{uuid.uuid4().hex[:10]}",
        "url": video_url,
        "type": "video",
        "isPrimary": False,
        "sortOrder": len(imgs),
        "mimeType": comp["mime_type"],
        "sizeBytes": comp["size_bytes"],
        "originalSizeBytes": comp["original_size_bytes"],
        "compressionProfile": comp["compression_profile"],
        "isPublic": False if (old_vid and old_vid.get("isPublic") is False) else True,
    }
    if comp["duration_sec"] is not None:
        vid_entry["durationSec"] = comp["duration_sec"]
    if comp["width"]:
        vid_entry["width"] = comp["width"]
    if comp["height"]:
        vid_entry["height"] = comp["height"]

    next_gallery = normalize_media_gallery([*imgs, vid_entry])

    await db.execute(
        text(
            """
            UPDATE spare_parts
            SET media_gallery = CAST(:media_gallery AS jsonb),
                short_video_url = :short_video_url,
                video_poster_url = :video_poster_url,
                video_duration_sec = :video_duration_sec,
                updated_at = now()
            WHERE id::text = :part_id
            """
        ),
        {
            "media_gallery": json.dumps(next_gallery),
            "short_video_url": video_url,
            "video_poster_url": next_poster_url,
            "video_duration_sec": comp["duration_sec"],
            "part_id": part_id,
        },
    )
    await db.commit()

    return PartMediaStateOut(
        part_id=part_id,
        tenant_slug=safe_tenant,
        image_url=row["image_url"],
        media_gallery=next_gallery,
        short_video_url=video_url,
        video_poster_url=next_poster_url,
        video_duration_sec=comp["duration_sec"],
        uploaded_url=video_url,
        content_type=comp["mime_type"],
        size_bytes=comp["size_bytes"],
        url=video_url,
        posterUrl=next_poster_url,
        durationSec=comp["duration_sec"],
        width=comp["width"],
        height=comp["height"],
        originalSizeBytes=comp["original_size_bytes"],
        sizeBytes=comp["size_bytes"],
        compressionProfile=comp["compression_profile"],
    )


@router.put(
    "/parts/{part_id}/media",
    response_model=PartMediaStateOut,
    dependencies=[Depends(require_staff_token)],
)
async def update_part_media_gallery(
    part_id: str,
    body: PartMediaUpdateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PartMediaStateOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    row = await _fetch_part_media_row(db, part_id, safe_tenant)

    normalized = normalize_media_gallery(body.media_gallery)
    primary_img = next(
        (m["url"] for m in normalized if m["type"] == "image" and m.get("isPrimary")),
        next((m["url"] for m in normalized if m["type"] == "image"), is_safe_media_url(body.image_url)),
    )
    vid_entry = next((m for m in normalized if m["type"] == "video"), None)
    next_video_url = (
        is_safe_media_url(body.short_video_url)
        if body.short_video_url is not None
        else (vid_entry["url"] if vid_entry else None)
    )
    next_poster = is_safe_media_url(body.video_poster_url) if next_video_url else None
    next_dur = (
        body.video_duration_sec
        if body.video_duration_sec is not None
        else (vid_entry.get("durationSec") if vid_entry else (row["video_duration_sec"] if next_video_url else None))
    )

    await db.execute(
        text(
            """
            UPDATE spare_parts
            SET image_url = :image_url,
                media_gallery = CAST(:media_gallery AS jsonb),
                short_video_url = :short_video_url,
                video_poster_url = :video_poster_url,
                video_duration_sec = :video_duration_sec,
                updated_at = now()
            WHERE id::text = :part_id
            """
        ),
        {
            "image_url": primary_img,
            "media_gallery": json.dumps(normalized),
            "short_video_url": next_video_url,
            "video_poster_url": next_poster,
            "video_duration_sec": next_dur,
            "part_id": part_id,
        },
    )
    await db.commit()

    return PartMediaStateOut(
        part_id=part_id,
        tenant_slug=safe_tenant,
        image_url=primary_img,
        media_gallery=normalized,
        short_video_url=next_video_url,
        video_poster_url=next_poster,
        video_duration_sec=next_dur,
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
                       OR short_video_url = :rel_url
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
