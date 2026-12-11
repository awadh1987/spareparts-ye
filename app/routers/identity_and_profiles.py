from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import smtplib
import ssl
import uuid
import warnings
from email.message import EmailMessage
from io import BytesIO
from pathlib import Path
from typing import Annotated, Any
from uuid import UUID
from xml.etree import ElementTree as ET

from fastapi import APIRouter, Depends, File, Header, HTTPException, Request, UploadFile, status
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

router = APIRouter(tags=["identity-and-profiles"])
logger = logging.getLogger("spmp.identity")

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
MIN_PASSWORD_LENGTH = 8
RESET_TOKEN_TTL_MINUTES = 15
RESET_TOKENS_PER_HOUR = 5
PRIVILEGED_PLATFORM_ROLES = {"PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT", "FINANCE_ADMIN"}
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,63}$")
GENERIC_FORGOT_MESSAGE = (
    "If an active account matches, password reset instructions have been issued. "
    "إذا كان هناك حساب نشط مطابق فقد تم إصدار تعليمات إعادة تعيين كلمة المرور."
)
# Pre-computed hash used to equalise timing when a login identifier does not exist.
_DUMMY_PASSWORD_HASH = (
    "pbkdf2_sha256$120000$00000000000000000000000000000000$"
    + "0" * 64
)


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


def _extract_raw_token(authorization: str | None, x_api_key: str | None) -> str:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization.split(" ", 1)[1].strip()
    if x_api_key:
        return x_api_key.strip()
    return ""


async def _lookup_session_user(
    factory: async_sessionmaker[AsyncSession], raw_token: str
) -> dict[str, Any] | None:
    if not raw_token:
        return None
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    async with factory() as db:
        row = (
            await db.execute(
                text("""
                    SELECT u.user_id, u.email, u.username, u.full_name, u.platform_role, u.is_active,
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
    return dict(row) if row else None


async def _current_user_row(
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    raw_token = _extract_raw_token(authorization, x_api_key)
    if not raw_token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Authentication token required")
    row = await _lookup_session_user(factory, raw_token)
    if not row:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired session")
    return row


async def _optional_user_row(
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any] | None:
    return await _lookup_session_user(factory, _extract_raw_token(authorization, x_api_key))


class LoginIn(BaseModel):
    """Accepts ``identifier`` (username or e-mail) or the legacy ``email`` / ``username`` keys."""

    identifier: str | None = Field(default=None, max_length=255)
    username: str | None = Field(default=None, max_length=255)
    email: str | None = Field(default=None, max_length=255)
    password: str = Field(..., min_length=1, max_length=256)

    @model_validator(mode="after")
    def _require_identifier(self) -> LoginIn:
        if not self.login_identifier:
            raise ValueError("identifier (username or email) is required")
        return self

    @property
    def login_identifier(self) -> str:
        for value in (self.identifier, self.username, self.email):
            if value and value.strip():
                return value.strip().lower()
        return ""


class ChangePasswordIn(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=256)
    new_password: str = Field(..., min_length=MIN_PASSWORD_LENGTH, max_length=256)


class ForgotPasswordIn(BaseModel):
    identifier: str | None = Field(default=None, max_length=255)
    email: str | None = Field(default=None, max_length=255)
    username: str | None = Field(default=None, max_length=255)

    @property
    def lookup(self) -> str:
        for value in (self.identifier, self.email, self.username):
            if value and value.strip():
                return value.strip().lower()
        return ""


class ResetPasswordIn(BaseModel):
    token: str = Field(..., min_length=16, max_length=256)
    new_password: str = Field(..., min_length=MIN_PASSWORD_LENGTH, max_length=256)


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
    username: str | None = Field(default=None, min_length=3, max_length=64)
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
    identifier = payload.login_identifier
    async with factory() as db:
        user = (
            await db.execute(
                text("""
                    SELECT user_id, email, username, full_name, platform_role, is_active,
                           phone, whatsapp, city, job_title, avatar_url, bio,
                           preferred_lang, preferred_currency, password_hash
                    FROM platform_users
                    WHERE lower(email) = :ident OR lower(username) = :ident
                    ORDER BY (lower(email) = :ident) DESC
                    LIMIT 1
                """),
                {"ident": identifier},
            )
        ).mappings().first()

        if not user:
            # Equalise timing so unknown identifiers are not distinguishable from bad passwords.
            verify_password(payload.password, _DUMMY_PASSWORD_HASH)
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid username/email or password")
        if not user["is_active"] or not verify_password(payload.password, user["password_hash"]):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid username/email or password")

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


def _validate_new_password(password: str) -> None:
    if len(password) < MIN_PASSWORD_LENGTH:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"Password must be at least {MIN_PASSWORD_LENGTH} characters",
        )
    if not password.strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Password cannot be blank")


def _smtp_settings() -> dict[str, Any] | None:
    host = os.environ.get("SMTP_HOST", "").strip()
    if not host:
        return None
    return {
        "host": host,
        "port": int(os.environ.get("SMTP_PORT", "587") or 587),
        "username": os.environ.get("SMTP_USERNAME", "").strip(),
        "password": os.environ.get("SMTP_PASSWORD", ""),
        "sender": os.environ.get("SMTP_FROM", "").strip() or os.environ.get("SMTP_USERNAME", "").strip(),
        "use_ssl": os.environ.get("SMTP_USE_SSL", "").strip().lower() in {"1", "true", "yes"},
        "use_starttls": os.environ.get("SMTP_STARTTLS", "1").strip().lower() in {"1", "true", "yes"},
    }


def _env_flag(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _public_base_url(request: Request) -> str:
    configured = os.environ.get("PUBLIC_BASE_URL", "").strip().rstrip("/")
    if configured:
        return configured
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}".rstrip("/")


def _send_reset_email(settings: dict[str, Any], recipient: str, full_name: str, reset_url: str) -> None:
    message = EmailMessage()
    message["Subject"] = "SPMP password reset / إعادة تعيين كلمة المرور"
    message["From"] = settings["sender"]
    message["To"] = recipient
    message.set_content(
        f"Hello {full_name},\n\n"
        f"Use the link below to reset your SPMP password. It expires in {RESET_TOKEN_TTL_MINUTES} minutes "
        "and can be used once.\n\n"
        f"{reset_url}\n\n"
        "If you did not request this, you can ignore this e-mail.\n\n"
        "—\n"
        f"مرحباً {full_name}،\n"
        f"استخدم الرابط أعلاه لإعادة تعيين كلمة المرور. صالح لمدة {RESET_TOKEN_TTL_MINUTES} دقيقة ولمرة واحدة فقط.\n"
        "إذا لم تطلب ذلك يمكنك تجاهل هذه الرسالة.\n"
    )
    context = ssl.create_default_context()
    if settings["use_ssl"]:
        with smtplib.SMTP_SSL(settings["host"], settings["port"], context=context, timeout=15) as smtp:
            if settings["username"]:
                smtp.login(settings["username"], settings["password"])
            smtp.send_message(message)
        return
    with smtplib.SMTP(settings["host"], settings["port"], timeout=15) as smtp:
        if settings["use_starttls"]:
            smtp.starttls(context=context)
        if settings["username"]:
            smtp.login(settings["username"], settings["password"])
        smtp.send_message(message)


@router.post("/api/v1/auth/change-password")
async def change_password(
    payload: ChangePasswordIn,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    _validate_new_password(payload.new_password)
    if payload.new_password == payload.current_password:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "New password must differ from the current password")
    async with factory() as db:
        stored = await db.scalar(
            text("SELECT password_hash FROM platform_users WHERE user_id = :uid FOR UPDATE"),
            {"uid": user["user_id"]},
        )
        if not verify_password(payload.current_password, stored):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Current password is incorrect")
        await db.execute(
            text("UPDATE platform_users SET password_hash = :ph, updated_at = NOW() WHERE user_id = :uid"),
            {"ph": hash_password(payload.new_password), "uid": user["user_id"]},
        )
        revoked = await db.execute(
            text("""
                UPDATE platform_user_sessions SET revoked_at = NOW()
                WHERE user_id = :uid AND session_id <> :sid AND revoked_at IS NULL
            """),
            {"uid": user["user_id"], "sid": user["session_id"]},
        )
        await db.execute(
            text("UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = :uid AND used_at IS NULL"),
            {"uid": user["user_id"]},
        )
        await db.commit()
    return {"status": "password_changed", "revoked_other_sessions": revoked.rowcount or 0}


@router.post("/api/v1/auth/forgot-password")
async def forgot_password(payload: ForgotPasswordIn, request: Request) -> dict[str, Any]:
    """Issue a 15-minute single-use reset token.

    With SMTP configured the link is e-mailed and never returned. Without SMTP the
    token is returned in the response (so self-hosted store owners can recover
    access) unless ``PASSWORD_RESET_EXPOSE_TOKEN=0``. Privileged platform roles only
    receive an exposed token when ``PASSWORD_RESET_EXPOSE_TOKEN_FOR_ADMINS=1``.
    """
    generic: dict[str, Any] = {"status": "ok", "message": GENERIC_FORGOT_MESSAGE, "delivery": "generic"}
    lookup = payload.lookup
    if not lookup:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "email or username is required")

    factory = _session_factory(request)
    smtp = _smtp_settings()
    async with factory() as db:
        user = (
            await db.execute(
                text("""
                    SELECT user_id, email, full_name, platform_role
                    FROM platform_users
                    WHERE (lower(email) = :ident OR lower(username) = :ident) AND is_active = TRUE
                    ORDER BY (lower(email) = :ident) DESC
                    LIMIT 1
                """),
                {"ident": lookup},
            )
        ).mappings().first()
        if not user:
            return generic

        recent = await db.scalar(
            text("""
                SELECT count(*) FROM password_reset_tokens
                WHERE user_id = :uid AND created_at > NOW() - INTERVAL '1 hour'
            """),
            {"uid": user["user_id"]},
        )
        if int(recent or 0) >= RESET_TOKENS_PER_HOUR:
            logger.warning("password reset rate limit hit for user %s", user["user_id"])
            return generic

        raw_token = secrets.token_urlsafe(32)
        await db.execute(
            text("UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = :uid AND used_at IS NULL"),
            {"uid": user["user_id"]},
        )
        await db.execute(
            text("""
                INSERT INTO password_reset_tokens(user_id, token_hash, expires_at)
                VALUES (:uid, :th, NOW() + make_interval(mins => :ttl))
            """),
            {
                "uid": user["user_id"],
                "th": hashlib.sha256(raw_token.encode("utf-8")).hexdigest(),
                "ttl": RESET_TOKEN_TTL_MINUTES,
            },
        )
        await db.commit()

    reset_url = f"{_public_base_url(request)}/app?reset_token={raw_token}"
    if smtp:
        try:
            await asyncio.to_thread(_send_reset_email, smtp, user["email"], user["full_name"], reset_url)
            logger.info("password reset e-mail dispatched for user %s", user["user_id"])
        except Exception:  # noqa: BLE001 - never leak SMTP failures or the token to the caller
            logger.exception("password reset e-mail failed for user %s", user["user_id"])
        return {**generic, "delivery": "email"}

    privileged = str(user["platform_role"] or "").upper() in PRIVILEGED_PLATFORM_ROLES
    expose = _env_flag("PASSWORD_RESET_EXPOSE_TOKEN", True) and (
        not privileged or _env_flag("PASSWORD_RESET_EXPOSE_TOKEN_FOR_ADMINS", False)
    )
    logger.warning(
        "password reset issued without SMTP for user %s (token exposed=%s)", user["user_id"], expose
    )
    if not expose:
        return generic
    return {
        **generic,
        "delivery": "inline",
        "reset_token": raw_token,
        "reset_url": reset_url,
        "expires_in_seconds": RESET_TOKEN_TTL_MINUTES * 60,
    }


@router.post("/api/v1/auth/reset-password")
async def reset_password(payload: ResetPasswordIn, request: Request) -> dict[str, Any]:
    _validate_new_password(payload.new_password)
    factory = _session_factory(request)
    token_hash = hashlib.sha256(payload.token.strip().encode("utf-8")).hexdigest()
    async with factory() as db:
        token_row = (
            await db.execute(
                text("""
                    SELECT t.id, t.user_id
                    FROM password_reset_tokens t
                    JOIN platform_users u ON u.user_id = t.user_id
                    WHERE t.token_hash = :th AND t.used_at IS NULL AND t.expires_at > NOW()
                      AND u.is_active = TRUE
                    FOR UPDATE OF t
                """),
                {"th": token_hash},
            )
        ).mappings().first()
        if not token_row:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Reset token is invalid, expired, or already used")
        await db.execute(
            text("UPDATE platform_users SET password_hash = :ph, updated_at = NOW() WHERE user_id = :uid"),
            {"ph": hash_password(payload.new_password), "uid": token_row["user_id"]},
        )
        await db.execute(
            text("UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = :uid AND used_at IS NULL"),
            {"uid": token_row["user_id"]},
        )
        await db.execute(
            text("UPDATE platform_user_sessions SET revoked_at = NOW() WHERE user_id = :uid AND revoked_at IS NULL"),
            {"uid": token_row["user_id"]},
        )
        await db.commit()
    return {"status": "password_reset", "message": "Password updated. Please sign in with your new password."}


@router.get("/api/v1/auth/me")
async def get_me_route(
    user: dict[str, Any] | None = Depends(_optional_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    """Session probe: returns ``{authenticated: false}`` (HTTP 200) instead of a noisy 401.

    Protected mutations keep using ``_current_user_row`` and stay strictly 401/403.
    """
    if user is None:
        return {"authenticated": False, "memberships": []}
    return await get_me(user=user, factory=factory)


async def get_me(
    user: dict[str, Any],
    factory: async_sessionmaker[AsyncSession],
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
    out["authenticated"] = True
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


async def _resolve_new_username(db: AsyncSession, requested: str | None, email: str) -> str:
    """Validate an explicit username, or derive a unique one from the e-mail local part."""
    if requested and requested.strip():
        candidate = requested.strip().lower()
        if not USERNAME_RE.match(candidate):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Username must be 3-64 chars: a-z, 0-9, '.', '_' or '-', starting with a letter or digit",
            )
        if await db.scalar(text("SELECT 1 FROM platform_users WHERE lower(username) = :u"), {"u": candidate}):
            raise HTTPException(status.HTTP_409_CONFLICT, "Username already exists")
        return candidate
    local = re.sub(r"[^a-z0-9._-]", "", email.split("@", 1)[0].lower())
    base = re.sub(r"^[^a-z0-9]+", "", local)[:56]
    if len(base) < 3:
        base = (f"user{base}" if base else "user").ljust(3, "0")
    candidate, n = base, 1
    while await db.scalar(text("SELECT 1 FROM platform_users WHERE lower(username) = :u"), {"u": candidate}):
        n += 1
        candidate = f"{base}_{n}"
    return candidate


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
                    SELECT user_id, email, username, full_name, platform_role, is_active,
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

        username = await _resolve_new_username(db, payload.username, email_norm)

        created = (
            await db.execute(
                text("""
                    INSERT INTO platform_users(
                        email, username, full_name, platform_role, is_active,
                        phone, whatsapp, city, job_title, password_hash
                    )
                    VALUES (
                        :email, :username, :full_name, :role, :is_active,
                        :phone, :whatsapp, :city, :job_title, :pw_hash
                    )
                    RETURNING user_id, email, username, full_name, platform_role, is_active,
                              phone, whatsapp, city, job_title, created_at
                """),
                {
                    "email": email_norm,
                    "username": username,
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
