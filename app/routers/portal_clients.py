"""Store-scoped workshop client portal auth + self-registration (/api/v1/stores/{slug}/portal/*)."""

from __future__ import annotations

import hashlib as _h
import os
import re
import secrets
import time
from collections import defaultdict, deque
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import provision_subledger_account
from app.main import get_db
from app.routers.identity_and_profiles import hash_password, verify_password

router = APIRouter(prefix="/api/v1/stores/{slug}/portal", tags=["workshop-portal"])

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,120}\.[^@\s]{2,}$")
SESSION_TTL_HOURS = 12
TOKEN_PREFIX = "spmp_portal_"
_DUMMY_HASH = hash_password(secrets.token_hex(8))

# Per-process brute-force throttle: 8 failures / 15 min per (slug, identifier) and per (slug, ip).
_FAILS: dict[str, deque[float]] = defaultdict(deque)
_WINDOW, _MAX_FAILS = 900.0, 8


def _throttled(keys: list[str]) -> bool:
    now = time.monotonic()
    for k in keys:
        q = _FAILS[k]
        while q and now - q[0] > _WINDOW:
            q.popleft()
        if len(q) >= _MAX_FAILS:
            return True
    return False


def _record_fail(keys: list[str]) -> None:
    now = time.monotonic()
    for k in keys:
        _FAILS[k].append(now)


def norm_phone(raw: str | None) -> str | None:
    digits = re.sub(r"\D", "", raw or "")
    if digits.startswith("00"):
        digits = digits[2:]
    if digits.startswith("967") and len(digits) > 9:
        digits = digits[3:]
    digits = digits.lstrip("0")
    return digits if 7 <= len(digits) <= 15 else None


def _hash_token(raw: str) -> str:
    return _h.sha256(raw.encode("utf-8")).hexdigest()


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for") or (request.client.host if request.client else "")
    return fwd.split(",")[0].strip()[:64]


async def _require_store(db: AsyncSession, slug: str) -> str:
    clean = slug.strip().lower()
    if not SLUG_RE.match(clean):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Store not found")
    ok = (
        await db.execute(text("SELECT 1 FROM tenants WHERE slug = :s AND is_active = TRUE"), {"s": clean})
    ).first()
    if not ok:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Store not found")
    return clean


def _safe_client(row: Any) -> dict[str, Any]:
    """Portal-safe projection: no password hash, no internal cost/margin fields."""
    credit_ok = row["credit_status"] == "APPROVED"
    limit = row["credit_limit"]
    return {
        "id": str(row["id"]),
        "store_slug": row["store_slug"],
        "client_code": row["client_code"],
        "workshop_name": row["workshop_name"],
        "contact_name": row["contact_name"],
        "phone": row["phone"],
        "email": row["email"],
        "status": row["status"],
        "credit_status": row["credit_status"],
        "credit_limit": str(limit),
        "available_credit": str(limit if credit_ok else 0),
        "currency": row["currency"],
        "coa_account_code": row["coa_account_code"],
        "created_at": row["created_at"].isoformat(),
    }


_CLIENT_COLS = (
    "id, store_slug, client_code, workshop_name, contact_name, phone, email, status, credit_status, "
    "credit_limit, currency, coa_account_code, created_at"
)


async def _issue_session(db: AsyncSession, client_id: Any, slug: str, request: Request) -> dict[str, Any]:
    raw = TOKEN_PREFIX + secrets.token_urlsafe(32)
    row = (
        await db.execute(
            text("""
                INSERT INTO portal_client_sessions(client_id, store_slug, token_hash, expires_at, ip_address, user_agent)
                VALUES (:cid, :slug, :th, NOW() + make_interval(hours => :h), :ip, :ua)
                RETURNING id, expires_at
            """),
            {
                "cid": client_id,
                "slug": slug,
                "th": _hash_token(raw),
                "h": SESSION_TTL_HOURS,
                "ip": _client_ip(request) or None,
                "ua": (request.headers.get("user-agent") or "")[:500] or None,
            },
        )
    ).mappings().one()
    return {
        "access_token": raw,
        "token_type": "bearer",
        "session_id": str(row["id"]),
        "expires_at": row["expires_at"].isoformat(),
        "expires_in_seconds": SESSION_TTL_HOURS * 3600,
    }


class RegisterIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    workshop_name: str = Field(
        validation_alias=AliasChoices("workshop_name", "name_ar", "name_en"), min_length=2, max_length=160
    )
    contact_name: str | None = Field(default=None, max_length=160)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=160)
    password: str = Field(
        validation_alias=AliasChoices("password", "pin_code", "pin"), min_length=6, max_length=128
    )


class LoginIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    identifier: str = Field(
        validation_alias=AliasChoices("identifier", "email", "phone"), min_length=3, max_length=160
    )
    password: str = Field(
        validation_alias=AliasChoices("password", "pin_code", "pin"), min_length=1, max_length=128
    )


@router.post("/register", status_code=status.HTTP_201_CREATED)
async def portal_register(
    slug: str, payload: RegisterIn, request: Request, db: Annotated[AsyncSession, Depends(get_db)]
) -> dict[str, Any]:
    store = await _require_store(db, slug)
    email = (payload.email or "").strip().lower() or None
    if email and not EMAIL_RE.match(email):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid email address")
    phone = norm_phone(payload.phone) if (payload.phone or "").strip() else None
    if payload.phone and (payload.phone or "").strip() and not phone:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid phone number")
    if not email and not phone:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Phone or email is required")
    pwd_hash = hash_password(payload.password)
    tenant_row = (
        await db.execute(
            text("SELECT id, default_currency FROM tenants WHERE slug = :s"),
            {"s": store},
        )
    ).mappings().one()
    tenant_id = tenant_row["id"]
    currency = tenant_row["default_currency"]

    for _ in range(5):
        seq = (
            await db.execute(text("SELECT COUNT(*) FROM portal_clients WHERE store_slug = :s"), {"s": store})
        ).scalar_one() + 1 + secrets.randbelow(3)
        try:
            async with db.begin_nested():
                row = (
                    await db.execute(
                        text(f"""
                            INSERT INTO portal_clients(store_slug, client_code, workshop_name, contact_name,
                                phone, email, password_hash, status, credit_status, credit_limit, currency)
                            VALUES (:s, :code, :wn, :cn, :ph, :em, :pw, 'ACTIVE', 'PENDING', 0, :cur)
                            RETURNING {_CLIENT_COLS}
                        """),
                        {
                            "s": store,
                            "code": f"CUS-{seq:05d}",
                            "wn": payload.workshop_name.strip(),
                            "cn": (payload.contact_name or "").strip() or None,
                            "ph": phone,
                            "em": email,
                            "pw": pwd_hash,
                            "cur": currency,
                        },
                    )
                ).mappings().one()
            break
        except IntegrityError as exc:
            msg = str(exc.orig)
            if "uq_portal_clients_email" in msg or "uq_portal_clients_phone" in msg:
                raise HTTPException(status.HTTP_409_CONFLICT, "An account with this phone or email already exists") from exc
            if "uq_portal_clients_code" not in msg:
                raise
    else:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Could not allocate client code, retry")
    sub_account = await provision_subledger_account(
        db,
        tenant_id=tenant_id,
        subledger_type="customer",
        partner_ref=str(row["id"]),
        name_en=f"Customer AR: {payload.workshop_name.strip()}",
        name_ar=f"ذمة العميل: {payload.workshop_name.strip()}",
    )
    row = (
        await db.execute(
            text(f"UPDATE portal_clients SET coa_account_code = :code WHERE id = :cid RETURNING {_CLIENT_COLS}"),
            {"code": str(sub_account["code"]), "cid": row["id"]},
        )
    ).mappings().one()
    session = await _issue_session(db, row["id"], store, request)
    await db.commit()
    return {"ok": True, "client": _safe_client(row), "session": session, **session}


async def _login(slug: str, payload: LoginIn, request: Request, db: AsyncSession) -> dict[str, Any]:
    store = await _require_store(db, slug)
    ident = payload.identifier.strip().lower()
    keys = [f"{store}|id|{ident}", f"{store}|ip|{_client_ip(request)}"]
    if _throttled(keys):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many attempts, try again later")
    if "@" in ident:
        where, val = "lower(email) = :v", ident
    else:
        where, val = "phone = :v", norm_phone(ident) or "-"
    row = (
        await db.execute(
            text(f"SELECT {_CLIENT_COLS}, password_hash FROM portal_clients WHERE store_slug = :s AND {where}"),
            {"s": store, "v": val},
        )
    ).mappings().first()
    ok = verify_password(payload.password, row["password_hash"] if row else _DUMMY_HASH)
    if not row or not ok or row["status"] != "ACTIVE":
        _record_fail(keys)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid workshop credentials")
    session = await _issue_session(db, row["id"], store, request)
    await db.commit()
    return {"ok": True, "client": _safe_client(row), "session": session, **session}


@router.post("/login")
async def portal_login(
    slug: str, payload: LoginIn, request: Request, db: Annotated[AsyncSession, Depends(get_db)]
) -> dict[str, Any]:
    return await _login(slug, payload, request, db)


@router.post("/auth", include_in_schema=False)
async def portal_auth_alias(
    slug: str, payload: LoginIn, request: Request, db: Annotated[AsyncSession, Depends(get_db)]
) -> dict[str, Any]:
    """Legacy path used by the existing frontend; identical to /login."""
    return await _login(slug, payload, request, db)


async def _portal_session(
    slug: str,
    db: AsyncSession,
    authorization: str | None,
) -> tuple[Any, str]:
    store = await _require_store(db, slug)
    raw = (authorization or "").split(" ", 1)[1].strip() if (authorization or "").lower().startswith("bearer ") else ""
    if not raw.startswith(TOKEN_PREFIX):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Portal session required")
    row = (
        await db.execute(
            text(f"""
                SELECT s.id AS session_id, {', '.join('c.' + c.strip() for c in _CLIENT_COLS.split(','))}
                FROM portal_client_sessions s JOIN portal_clients c ON c.id = s.client_id
                WHERE s.token_hash = :th AND s.store_slug = :s AND c.store_slug = :s
                  AND s.revoked_at IS NULL AND s.expires_at > NOW() AND c.status = 'ACTIVE'
            """),
            {"th": _hash_token(raw), "s": store},
        )
    ).mappings().first()
    if not row:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired portal session")
    return row, store


@router.get("/me")
async def portal_me(
    slug: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    row, _ = await _portal_session(slug, db, authorization)
    return {"client": _safe_client(row)}


@router.post("/logout")
async def portal_logout(
    slug: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    row, _ = await _portal_session(slug, db, authorization)
    await db.execute(
        text("UPDATE portal_client_sessions SET revoked_at = NOW() WHERE id = :i"), {"i": row["session_id"]}
    )
    await db.commit()
    return {"status": "logged_out"}


@router.get("/demo-clients")
async def portal_demo_clients(slug: str, db: Annotated[AsyncSession, Depends(get_db)]) -> dict[str, Any]:
    if os.environ.get("PORTAL_ENABLE_DEMO_CARDS", "").strip().lower() not in {"1", "true", "yes"}:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    store = await _require_store(db, slug)
    # Non-sensitive hints only: never credentials.
    return {
        "store_slug": store,
        "clients": [
            {"workshop_name": "Demo Workshop (retail)", "login_hint": "Register a new workshop account to try the portal"},
        ],
    }
