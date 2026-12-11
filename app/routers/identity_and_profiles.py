from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import uuid
import warnings
from io import BytesIO
from pathlib import Path
from typing import Annotated, Any
from uuid import UUID
from xml.etree import ElementTree as ET

from fastapi import APIRouter, Depends, File, Header, HTTPException, Request, UploadFile, status
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

router = APIRouter(tags=["identity-and-profiles"])

MAX_PROFILE_IMAGE_BYTES = 2 * 1024 * 1024
MAX_PROFILE_IMAGE_PIXELS = 25_000_000
UPLOADS_DIR = Path(__file__).resolve().parents[1] / "static" / "uploads"
LOGOS_DIR = UPLOADS_DIR / "logos"
AVATARS_DIR = UPLOADS_DIR / "avatars"
_IMAGE_SIGNATURES = {
    b"\x89PNG\r\n\x1a\n": ("png", "image/png", "PNG"),
    b"\xff\xd8\xff": ("jpg", "image/jpeg", "JPEG"),
}
_SVG_NS = "http://www.w3.org/2000/svg"
ET.register_namespace("", _SVG_NS)

PBKDF2_ITERATIONS = 120_000


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    if not stored_hash or not password:
        return False
    try:
        algo, iters_s, salt, expected_hex = stored_hash.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), salt.encode("utf-8"), int(iters_s)
        )
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


async def _read_profile_image(file: UploadFile, *, allow_svg: bool) -> tuple[bytes, str, str]:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(min(64 * 1024, MAX_PROFILE_IMAGE_BYTES + 1 - total))
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_PROFILE_IMAGE_BYTES:
            raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Image must be 2 MB or smaller")
        chunks.append(chunk)
    content = b"".join(chunks)
    if not content:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Image file is empty")

    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        ext, mime, expected_format = "png", "image/png", "PNG"
    elif content.startswith(b"\xff\xd8\xff"):
        ext, mime, expected_format = "jpg", "image/jpeg", "JPEG"
    elif len(content) >= 12 and content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        ext, mime, expected_format = "webp", "image/webp", "WEBP"
    elif allow_svg and _looks_like_svg(content):
        return _sanitize_svg(content), "svg", "image/svg+xml"
    else:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "Upload a PNG, JPEG, WEBP" + (", or SVG logo" if allow_svg else "") )

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(content)) as image:
                if image.format != expected_format:
                    raise ValueError("Image signature and format do not match")
                if image.width * image.height > MAX_PROFILE_IMAGE_PIXELS:
                    raise ValueError("Image dimensions are too large")
                image.verify()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "Image file is invalid or unsupported") from exc
    return content, ext, mime


def _looks_like_svg(content: bytes) -> bool:
    if re.search(rb"<!\s*(DOCTYPE|ENTITY)", content, flags=re.IGNORECASE):
        return False
    start = content.lstrip(b"\xef\xbb\xbf\x00\t\r\n ")[:512].lower()
    return b"<svg" in start


def _sanitize_svg(content: bytes) -> bytes:
    safe_tags = {
        "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
        "defs", "linearGradient", "radialGradient", "stop", "clipPath", "mask", "title", "desc",
    }
    safe_attrs = {
        "viewBox", "width", "height", "x", "y", "cx", "cy", "r", "rx", "ry", "x1", "x2",
        "y1", "y2", "points", "d", "fill", "fill-opacity", "fill-rule", "stroke",
        "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-opacity", "transform", "id",
        "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform", "clip-path", "mask",
    }
    try:
        source_root = ET.fromstring(content)
    except ET.ParseError as exc:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "SVG file is invalid") from exc

    def local_name(tag: str) -> str:
        return tag.rsplit("}", 1)[-1]

    if local_name(source_root.tag).lower() != "svg":
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "SVG root element is required")
    root = ET.Element(f"{{{_SVG_NS}}}svg")
    node_count = 0

    def copy_safe(source: ET.Element, target: ET.Element) -> None:
        nonlocal node_count
        node_count += 1
        if node_count > 10000:
            raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "SVG contains too many elements")
        for key, value in source.attrib.items():
            attr = local_name(key)
            if attr not in safe_attrs or re.search(r"url\s*\(|javascript:|https?:|data:", value, re.IGNORECASE):
                continue
            target.set(attr, value)
        if local_name(source.tag) in {"title", "desc"} and source.text:
            target.text = source.text[:500]
        for child in list(source):
            tag = local_name(child.tag)
            if tag not in safe_tags or tag == "svg":
                continue
            safe_child = ET.SubElement(target, f"{{{_SVG_NS}}}{tag}")
            copy_safe(child, safe_child)

    copy_safe(source_root, root)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def _save_profile_image(directory: Path, content: bytes, extension: str, category: str) -> str:
    directory.mkdir(mode=0o750, parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.{extension}"
    path = directory / filename
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    descriptor = os.open(path, flags, 0o640)
    with os.fdopen(descriptor, "wb") as target:
        target.write(content)
    return f"/uploads/{category}/{filename}"


def _session_factory(request: Request) -> async_sessionmaker[AsyncSession]:
    factory = (
        getattr(request.app.state, "platform_session_factory", None)
        or getattr(request.app.state, "session_factory", None)
    )
    if factory is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Database session factory unavailable")
    return factory


async def _current_user_row(
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    raw_token = ""
    if authorization and authorization.lower().startswith("bearer "):
        raw_token = authorization.split(" ", 1)[1].strip()
    elif x_api_key:
        raw_token = x_api_key.strip()

    if not raw_token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Authentication token required")

    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    async with factory() as db:
        row = (
            await db.execute(
                text("""
                    SELECT u.user_id, u.email, u.full_name, u.platform_role, u.is_active,
                           u.phone, u.whatsapp, u.city, u.job_title, u.avatar_url, u.bio,
                           u.preferred_lang, u.preferred_currency, s.session_id
                    FROM platform_user_sessions s
                    JOIN platform_users u ON u.user_id = s.user_id
                    WHERE s.token_hash = :th
                      AND s.revoked_at IS NULL
                      AND s.expires_at > NOW()
                      AND u.is_active = TRUE
                """),
                {"th": token_hash},
            )
        ).mappings().first()
    if not row:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired session")
    return dict(row)


class LoginIn(BaseModel):
    email: str = Field(..., min_length=3, max_length=160)
    password: str = Field(..., min_length=1, max_length=256)


class ProfileUpdateIn(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=160)
    phone: str | None = Field(default=None, max_length=40)
    whatsapp: str | None = Field(default=None, max_length=40)
    city: str | None = Field(default=None, max_length=100)
    job_title: str | None = Field(default=None, max_length=120)
    avatar_url: str | None = Field(default=None, max_length=2000)
    bio: str | None = Field(default=None, max_length=2000)
    preferred_lang: str | None = Field(default=None, pattern="^(ar|en)$")
    preferred_currency: str | None = Field(default=None, pattern="^(YER|SAR|USD)$")


class AdminUserCreateIn(BaseModel):
    email: str = Field(..., min_length=3, max_length=160)
    full_name: str = Field(..., min_length=2, max_length=160)
    password: str = Field(..., min_length=6, max_length=256)
    platform_role: str = Field(default="STORE_USER", max_length=40)
    phone: str | None = None
    whatsapp: str | None = None
    city: str | None = None
    job_title: str | None = None
    is_active: bool = True


class AdminUserPatchIn(BaseModel):
    full_name: str | None = None
    platform_role: str | None = None
    phone: str | None = None
    whatsapp: str | None = None
    city: str | None = None
    job_title: str | None = None
    bio: str | None = None
    is_active: bool | None = None
    password: str | None = Field(default=None, min_length=6, max_length=256)


class StoreProfilePatchIn(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=160)
    brand_name_ar: str | None = None
    brand_name_en: str | None = None
    tagline_ar: str | None = None
    tagline_en: str | None = None
    city: str | None = None
    phone: str | None = None
    whatsapp: str | None = None
    support_email: str | None = None
    address_ar: str | None = None
    address_en: str | None = None
    working_hours: str | None = None
    tax_or_cr_number: str | None = None
    custom_domain: str | None = None
    subdomain_host: str | None = None
    logo_url: str | None = None
    brand_color: str | None = None
    accent_theme: str | None = None
    default_currency: str | None = Field(default=None, pattern="^(YER|SAR|USD)$")
    marketplace_opt_in: bool | None = None


class StoreMemberUpsertIn(BaseModel):
    user_id: UUID
    role_code: str = Field(default="STORE_MANAGER", max_length=40)
    title_label: str | None = Field(default=None, max_length=120)
    permissions: list[str] = Field(default_factory=list)
    is_active: bool = True


@router.post("/api/v1/auth/login")
async def login(payload: LoginIn, request: Request) -> dict[str, Any]:
    factory = _session_factory(request)
    email_norm = payload.email.strip().lower()
    async with factory() as db:
        user = (
            await db.execute(
                text("""
                    SELECT user_id, email, full_name, platform_role, is_active,
                           phone, whatsapp, city, job_title, avatar_url, bio,
                           preferred_lang, preferred_currency, password_hash
                    FROM platform_users
                    WHERE lower(email) = :email
                """),
                {"email": email_norm},
            )
        ).mappings().first()

        if not user or not user["is_active"] or not verify_password(payload.password, user["password_hash"]):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid email or password")

        raw_token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        await db.execute(
            text("""
                INSERT INTO platform_user_sessions(session_id, user_id, token_hash, expires_at)
                VALUES (:sid, :uid, :th, NOW() + INTERVAL '7 days')
            """),
            {"sid": str(uuid.uuid4()), "uid": user["user_id"], "th": token_hash},
        )

        memberships = (
            await db.execute(
                text("""
                    SELECT m.membership_id, m.store_id, s.slug, s.display_name AS name,
                           m.role_code, m.title_label, m.permissions, m.is_active
                    FROM store_memberships m
                    JOIN stores s ON s.store_id = m.store_id
                    WHERE m.user_id = :uid AND m.is_active = TRUE
                """),
                {"uid": user["user_id"]},
            )
        ).mappings().all()
        await db.commit()

    clean_user = {k: v for k, v in dict(user).items() if k != "password_hash"}
    clean_user["user_id"] = str(clean_user["user_id"])
    return {
        "access_token": raw_token,
        "token_type": "bearer",
        "expires_in_seconds": 7 * 86400,
        "user": clean_user,
        "memberships": [
            {**dict(m), "membership_id": str(m["membership_id"]), "tenant_id": str(m["store_id"])}
            for m in memberships
        ],
    }


@router.post("/api/v1/auth/logout")
async def logout(
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    async with factory() as db:
        await db.execute(
            text("UPDATE platform_user_sessions SET revoked_at = NOW() WHERE session_id = :sid"),
            {"sid": user["session_id"]},
        )
        await db.commit()
    return {"status": "logged_out"}


@router.get("/api/v1/auth/me")
async def get_me(
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    async with factory() as db:
        memberships = (
            await db.execute(
                text("""
                    SELECT m.membership_id, m.store_id, s.slug, s.display_name AS name,
                           m.role_code, m.title_label, m.permissions, m.is_active
                    FROM store_memberships m
                    JOIN stores s ON s.store_id = m.store_id
                    WHERE m.user_id = :uid
                """),
                {"uid": user["user_id"]},
            )
        ).mappings().all()
    out = {k: (str(v) if isinstance(v, UUID) else v) for k, v in user.items() if k != "session_id"}
    out["memberships"] = [
        {**dict(m), "membership_id": str(m["membership_id"]), "tenant_id": str(m["store_id"])}
        for m in memberships
    ]
    return out


@router.post("/api/v1/users/me/avatar")
async def upload_my_avatar(
    file: UploadFile = File(...),
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, str]:
    content, extension, _ = await _read_profile_image(file, allow_svg=False)
    avatar_url = _save_profile_image(content=content, directory=AVATARS_DIR, extension=extension, category="avatars")
    saved_path = AVATARS_DIR / Path(avatar_url).name
    try:
        async with factory() as db:
            result = await db.execute(
                text("UPDATE platform_users SET avatar_url = :url, updated_at = NOW() WHERE user_id = :uid"),
                {"url": avatar_url, "uid": user["user_id"]},
            )
            if result.rowcount != 1:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found")
            await db.commit()
    except Exception:
        saved_path.unlink(missing_ok=True)
        raise
    return {"avatar_url": avatar_url}


@router.post("/api/v1/stores/{slug}/logo")
async def upload_store_logo(
    slug: str,
    file: UploadFile = File(...),
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, str]:
    content, extension, _ = await _read_profile_image(file, allow_svg=True)
    async with factory() as db:
        tenant = (
            await db.execute(
                text("SELECT id, slug, name FROM tenants WHERE lower(slug) = :slug"),
                {"slug": slug.strip().lower()},
            )
        ).mappings().first()
        if not tenant:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Store not found")

        is_platform_admin = user.get("platform_role") in {"PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"}
        if not is_platform_admin:
            membership = (
                await db.execute(
                    text("""
                        SELECT role_code FROM store_memberships
                        WHERE store_id = :store_id AND user_id = :user_id AND is_active = TRUE
                          AND role_code IN ('STORE_OWNER', 'STORE_MANAGER')
                    """),
                    {"store_id": tenant["id"], "user_id": user["user_id"]},
                )
            ).mappings().first()
            if not membership:
                raise HTTPException(status.HTTP_403_FORBIDDEN, "Store owner or manager access required")

    logo_url = _save_profile_image(content=content, directory=LOGOS_DIR, extension=extension, category="logos")
    saved_path = LOGOS_DIR / Path(logo_url).name
    try:
        async with factory() as db:
            await db.execute(
                text("""
                    INSERT INTO tenant_branding(tenant_id, brand_name_ar, brand_name_en, logo_url, updated_at)
                    VALUES (:tid, :name, :name, :url, NOW())
                    ON CONFLICT (tenant_id) DO UPDATE
                      SET logo_url = EXCLUDED.logo_url, updated_at = NOW()
                """),
                {"tid": tenant["id"], "name": tenant["name"], "url": logo_url},
            )
            await db.commit()
    except Exception:
        saved_path.unlink(missing_ok=True)
        raise
    return {"logo_url": logo_url}


@router.patch("/api/v1/auth/me")
async def update_me(
    payload: ProfileUpdateIn,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    updates = {k: v for k, v in payload.model_dump(exclude_unset=True).items()}
    if not updates:
        return await get_me(user=user, factory=factory)

    set_clauses = [f"{col} = :{col}" for col in updates]
    set_clauses.append("updated_at = NOW()")
    params = {**updates, "uid": user["user_id"]}

    async with factory() as db:
        await db.execute(
            text(f"UPDATE platform_users SET {', '.join(set_clauses)} WHERE user_id = :uid"),
            params,
        )
        await db.commit()
    return await get_me(user=user, factory=factory)


def _require_admin(user: dict[str, Any]) -> None:
    if user.get("platform_role") not in {"PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"}:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Platform administrator access required")


@router.get("/api/v1/admin/users")
async def list_platform_users(
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> list[dict[str, Any]]:
    _require_admin(user)
    async with factory() as db:
        rows = (
            await db.execute(
                text("""
                    SELECT user_id, email, full_name, platform_role, is_active,
                           phone, whatsapp, city, job_title, avatar_url, bio,
                           preferred_lang, preferred_currency, created_at, updated_at
                    FROM platform_users
                    ORDER BY created_at DESC
                """)
            )
        ).mappings().all()
    return [{**dict(r), "user_id": str(r["user_id"])} for r in rows]


@router.post("/api/v1/admin/users", status_code=status.HTTP_201_CREATED)
async def create_platform_user(
    payload: AdminUserCreateIn,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    _require_admin(user)
    email_norm = payload.email.strip().lower()
    async with factory() as db:
        existing = await db.scalar(
            text("SELECT user_id FROM platform_users WHERE lower(email) = :e"),
            {"e": email_norm},
        )
        if existing:
            raise HTTPException(status.HTTP_409_CONFLICT, "User email already exists")

        created = (
            await db.execute(
                text("""
                    INSERT INTO platform_users(
                        email, full_name, platform_role, is_active,
                        phone, whatsapp, city, job_title, password_hash
                    )
                    VALUES (
                        :email, :full_name, :role, :is_active,
                        :phone, :whatsapp, :city, :job_title, :pw_hash
                    )
                    RETURNING user_id, email, full_name, platform_role, is_active,
                              phone, whatsapp, city, job_title, created_at
                """),
                {
                    "email": email_norm,
                    "full_name": payload.full_name.strip(),
                    "role": payload.platform_role.strip(),
                    "is_active": payload.is_active,
                    "phone": payload.phone,
                    "whatsapp": payload.whatsapp,
                    "city": payload.city,
                    "job_title": payload.job_title,
                    "pw_hash": hash_password(payload.password),
                },
            )
        ).mappings().first()
        await db.commit()
    return {**dict(created), "user_id": str(created["user_id"])}


@router.patch("/api/v1/admin/users/{target_user_id}")
async def patch_platform_user(
    target_user_id: UUID,
    payload: AdminUserPatchIn,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    _require_admin(user)
    raw = payload.model_dump(exclude_unset=True)
    if "password" in raw and raw["password"]:
        raw["password_hash"] = hash_password(raw.pop("password"))
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "No fields to update")

    set_clauses = [f"{k} = :{k}" for k in raw]
    set_clauses.append("updated_at = NOW()")
    async with factory() as db:
        updated = (
            await db.execute(
                text(f"""
                    UPDATE platform_users
                    SET {', '.join(set_clauses)}
                    WHERE user_id = :uid
                    RETURNING user_id, email, full_name, platform_role, is_active,
                              phone, whatsapp, city, job_title, updated_at
                """),
                {**raw, "uid": target_user_id},
            )
        ).mappings().first()
        if not updated:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found")
        await db.commit()
    return {**dict(updated), "user_id": str(updated["user_id"])}


@router.get("/api/v1/stores/{slug}/profile")
async def get_store_profile(
    slug: str,
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    async with factory() as db:
        row = (
            await db.execute(
                text("""
                    SELECT t.id AS tenant_id, t.slug, t.name, t.default_currency,
                           t.marketplace_opt_in, t.is_active,
                           b.brand_name_ar, b.brand_name_en, b.tagline_ar, b.tagline_en,
                           b.city, b.phone, b.whatsapp, b.support_email,
                           b.address_ar, b.address_en, b.working_hours, b.tax_or_cr_number,
                           b.custom_domain,
                           COALESCE(b.subdomain_host, t.slug || '.spareparts-ye.online') AS subdomain_host,
                           b.logo_url,
                           b.brand_color, b.accent_theme, b.plan_tier, b.billing_cycle, b.billing_status
                    FROM tenants t
                    LEFT JOIN tenant_branding b ON b.tenant_id = t.id
                    WHERE lower(t.slug) = :slug
                """),
                {"slug": slug.strip().lower()},
            )
        ).mappings().first()
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Store not found")
    out = dict(row)
    out["tenant_id"] = str(out["tenant_id"])
    out["subdomain_host"] = out.get("subdomain_host") or f"{out['slug']}.spareparts-ye.online"
    return out


@router.patch("/api/v1/stores/{slug}/profile")
async def update_store_profile(
    slug: str,
    payload: StoreProfilePatchIn,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    data = payload.model_dump(exclude_unset=True)
    async with factory() as db:
        tenant = (
            await db.execute(
                text("SELECT id, slug FROM tenants WHERE lower(slug) = :slug"),
                {"slug": slug.strip().lower()},
            )
        ).mappings().first()
        if not tenant:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Store not found")

        is_admin = user.get("platform_role") in {"PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"}
        if not is_admin:
            mem = (
                await db.execute(
                    text("""
                        SELECT role_code FROM store_memberships
                        WHERE store_id = :tid AND user_id = :uid AND is_active = TRUE
                    """),
                    {"tid": tenant["id"], "uid": user["user_id"]},
                )
            ).mappings().first()
            if not mem or mem["role_code"] not in {"STORE_OWNER", "STORE_MANAGER", "STORE_ADMIN"}:
                raise HTTPException(status.HTTP_403_FORBIDDEN, "Store manager/owner access required")

        tenant_fields = {}
        for k in ("name", "default_currency", "marketplace_opt_in"):
            if k in data:
                tenant_fields[k] = data.pop(k)
        if tenant_fields:
            t_clauses = [f"{k} = :{k}" for k in tenant_fields] + ["updated_at = NOW()"]
            await db.execute(
                text(f"UPDATE tenants SET {', '.join(t_clauses)} WHERE id = :tid"),
                {**tenant_fields, "tid": tenant["id"]},
            )

        if data:
            branding_columns = {
                "brand_name_ar", "brand_name_en", "tagline_ar", "tagline_en",
                "city", "phone", "whatsapp", "support_email", "address_ar",
                "address_en", "working_hours", "tax_or_cr_number", "custom_domain",
                "subdomain_host", "logo_url", "brand_color", "accent_theme",
            }
            unsupported = set(data) - branding_columns
            if unsupported:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "Unsupported store profile fields: " + ", ".join(sorted(unsupported)),
                )
            b_clauses = [f"{k} = :{k}" for k in data] + ["updated_at = NOW()"]
            await db.execute(
                text(f"UPDATE tenant_branding SET {', '.join(b_clauses)} WHERE tenant_id = :tid"),
                {**data, "tid": tenant["id"]},
            )
        await db.commit()

    return await get_store_profile(slug=slug, factory=factory)


@router.get("/api/v1/stores/{slug}/members")
async def list_store_members(
    slug: str,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> list[dict[str, Any]]:
    async with factory() as db:
        tenant = (
            await db.execute(
                text("SELECT id FROM tenants WHERE lower(slug) = :slug"),
                {"slug": slug.strip().lower()},
            )
        ).mappings().first()
        if not tenant:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Store not found")

        rows = (
            await db.execute(
                text("""
                    SELECT m.membership_id, m.user_id, u.email, u.full_name, u.phone, u.job_title,
                           m.role_code, m.title_label, m.permissions, m.is_active, m.created_at
                    FROM store_memberships m
                    JOIN platform_users u ON u.user_id = m.user_id
                    WHERE m.store_id = :tid
                    ORDER BY m.created_at DESC
                """),
                {"tid": tenant["id"]},
            )
        ).mappings().all()
    return [
        {**dict(r), "membership_id": str(r["membership_id"]), "user_id": str(r["user_id"])}
        for r in rows
    ]


@router.post("/api/v1/stores/{slug}/members", status_code=status.HTTP_201_CREATED)
async def upsert_store_member(
    slug: str,
    payload: StoreMemberUpsertIn,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    async with factory() as db:
        tenant = (
            await db.execute(
                text("SELECT id FROM tenants WHERE lower(slug) = :slug"),
                {"slug": slug.strip().lower()},
            )
        ).mappings().first()
        if not tenant:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Store not found")

        is_admin = user.get("platform_role") in {"PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"}
        if not is_admin:
            mem = (
                await db.execute(
                    text("""
                        SELECT role_code FROM store_memberships
                        WHERE store_id = :tid AND user_id = :uid AND is_active = TRUE
                    """),
                    {"tid": tenant["id"], "uid": user["user_id"]},
                )
            ).mappings().first()
            if not mem or mem["role_code"] not in {"STORE_OWNER", "STORE_MANAGER", "STORE_ADMIN"}:
                raise HTTPException(status.HTTP_403_FORBIDDEN, "Store manager/owner access required")

        row = (
            await db.execute(
                text("""
                    INSERT INTO store_memberships(user_id, store_id, role_code, title_label, permissions, is_active)
                    VALUES (:uid, :tid, :role, :title, CAST(:perms AS jsonb), :active)
                    ON CONFLICT (user_id, store_id, role_code) DO UPDATE
                      SET role_code = EXCLUDED.role_code,
                          title_label = EXCLUDED.title_label,
                          permissions = EXCLUDED.permissions,
                          is_active = EXCLUDED.is_active,
                          updated_at = NOW()
                    RETURNING membership_id, user_id, store_id, role_code, title_label, permissions, is_active
                """),
                {
                    "uid": payload.user_id,
                    "tid": tenant["id"],
                    "role": payload.role_code,
                    "title": payload.title_label,
                    "perms": json.dumps(payload.permissions),
                    "active": payload.is_active,
                },
            )
        ).mappings().first()
        await db.commit()
    return {
        **dict(row),
        "membership_id": str(row["membership_id"]),
        "user_id": str(row["user_id"]),
        "tenant_id": str(row["store_id"]),
    }
