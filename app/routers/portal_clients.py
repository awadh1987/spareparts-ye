"""Store-scoped workshop client portal auth + self-registration (/api/v1/stores/{slug}/portal/*)."""

from __future__ import annotations

import hashlib as _h
import os
import re
import secrets
import time
import uuid
from collections import defaultdict, deque
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.accounting import (
    PostingEngine,
    convert_money,
    get_account_posted_base_balance,
    get_tenant_base_currency,
    provision_subledger_account,
    resolve_spot_fx_rate,
)
from app.governance_audit import write_governance_audit
from app.main import AuthVerifyOut, get_db, require_staff_token, require_tenant_id, validate_currency
from app.media import validate_tenant_slug
from app.routers.identity_and_profiles import hash_password, verify_password

router = APIRouter(prefix="/api/v1/stores/{slug}/portal", tags=["workshop-portal"])
staff_router = APIRouter(prefix="/api/v1", tags=["portal-clients-staff"])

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


async def compute_portal_client_credit_summary(
    db: AsyncSession,
    *,
    tenant_id: object,
    client_row: Any,
) -> dict[str, str]:
    credit_ok = str(client_row["credit_status"]).upper() == "APPROVED" and str(client_row["status"]).upper() == "ACTIVE"
    limit_doc = Decimal(str(client_row["credit_limit"] or 0)).quantize(Decimal("0.01"))
    base_curr = await get_tenant_base_currency(db, tenant_id)
    client_curr = str(client_row["currency"] or base_curr).strip().upper()
    fx_to_base, _, _ = await resolve_spot_fx_rate(
        db, tenant_id=tenant_id, from_currency=client_curr, to_currency=base_curr
    )
    limit_base = convert_money(limit_doc, fx_to_base)

    ar_posted_base = Decimal("0.00")
    if client_row["coa_account_code"]:
        acc_id = await db.scalar(
            text("SELECT id FROM accounting_accounts WHERE tenant_id = :tid AND code = :code"),
            {"tid": tenant_id, "code": str(client_row["coa_account_code"])},
        )
        if acc_id:
            ar_posted_base = await get_account_posted_base_balance(
                db, tenant_id=tenant_id, account_id=acc_id
            )
    uninvoiced_base = Decimal(
        str(
            await db.scalar(
                text(
                    """
                    SELECT COALESCE(SUM(
                        CASE WHEN o.base_total_amount > 0 THEN o.base_total_amount
                             ELSE ROUND(o.total_amount * COALESCE(o.fx_rate_to_base, 1), 2)
                        END
                    ), 0)
                    FROM orders o
                    WHERE o.tenant_id = :tid
                      AND o.portal_client_id = :cid
                      AND o.invoiced_at IS NULL
                      AND o.status::text IN ('draft', 'submitted', 'confirmed')
                    """
                ),
                {"tid": tenant_id, "cid": client_row["id"]},
            )
            or 0
        )
    ).quantize(Decimal("0.01"))

    exposure_base = max(Decimal("0.00"), (ar_posted_base + uninvoiced_base).quantize(Decimal("0.01")))
    available_base = max(Decimal("0.00"), limit_base - exposure_base) if credit_ok else Decimal("0.00")
    if client_curr == base_curr:
        used_doc = exposure_base
        available_doc = available_base
    else:
        inv_fx, _, _ = await resolve_spot_fx_rate(
            db, tenant_id=tenant_id, from_currency=base_curr, to_currency=client_curr
        )
        used_doc = convert_money(exposure_base, inv_fx)
        available_doc = max(Decimal("0.00"), limit_doc - used_doc) if credit_ok else Decimal("0.00")

    return {
        "available_credit": f"{available_doc:.2f}",
        "used_credit": f"{used_doc:.2f}",
        "open_ar_base": f"{ar_posted_base:.2f}",
        "uninvoiced_orders_base": f"{uninvoiced_base:.2f}",
    }


def _safe_client(row: Any, credit_summary: dict[str, str] | None = None) -> dict[str, Any]:
    """Portal-safe projection: no password hash, no internal cost/margin fields."""
    credit_ok = row["credit_status"] == "APPROVED"
    limit = row["credit_limit"]
    summary = credit_summary or {
        "available_credit": str(limit if credit_ok else 0),
        "used_credit": "0.00",
        "open_ar_base": "0.00",
        "uninvoiced_orders_base": "0.00",
    }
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
        "available_credit": summary["available_credit"],
        "used_credit": summary["used_credit"],
        "open_ar_base": summary["open_ar_base"],
        "uninvoiced_orders_base": summary["uninvoiced_orders_base"],
        "currency": row["currency"],
        "coa_account_code": row["coa_account_code"],
        "tax_exempt": bool(row.get("tax_exempt", False)),
        "tax_exemption_reason": row.get("tax_exemption_reason"),
        "tax_number": row.get("tax_number"),
        "created_at": row["created_at"].isoformat(),
    }


_CLIENT_COLS = (
    "id, store_slug, client_code, workshop_name, contact_name, phone, email, status, credit_status, "
    "credit_limit, currency, coa_account_code, COALESCE(tax_exempt, FALSE) AS tax_exempt, "
    "tax_exemption_reason, tax_number, created_at"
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
        validation_alias=AliasChoices("workshop_name", "full_name", "name_ar", "name_en"),
        min_length=2,
        max_length=160,
    )
    contact_name: str | None = Field(
        default=None,
        validation_alias=AliasChoices("contact_name", "contact_person", "full_name"),
        max_length=160,
    )
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=160)
    password: str = Field(
        validation_alias=AliasChoices("password", "pin_code", "pin"),
        min_length=4,
        max_length=128,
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
    summary = await compute_portal_client_credit_summary(db, tenant_id=tenant_id, client_row=row)
    await db.commit()
    return {"ok": True, "client": _safe_client(row, summary), "session": session, **session}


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
    tenant_id = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": store})
    summary = await compute_portal_client_credit_summary(db, tenant_id=tenant_id, client_row=row)
    session = await _issue_session(db, row["id"], store, request)
    await db.commit()
    return {"ok": True, "client": _safe_client(row, summary), "session": session, **session}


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
                SELECT s.id AS session_id,
                       c.id, c.store_slug, c.client_code, c.workshop_name, c.contact_name, c.phone, c.email,
                       c.status, c.credit_status, c.credit_limit, c.currency, c.coa_account_code,
                       COALESCE(c.tax_exempt, FALSE) AS tax_exempt, c.tax_exemption_reason, c.tax_number,
                       c.created_at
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
    row, store = await _portal_session(slug, db, authorization)
    tenant_id = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s"), {"s": store})
    summary = await compute_portal_client_credit_summary(db, tenant_id=tenant_id, client_row=row)
    return {"client": _safe_client(row, summary)}


@staff_router.get("/portal/me")
async def portal_me_probe(
    db: Annotated[AsyncSession, Depends(get_db)],
    authorization: Annotated[str | None, Header()] = None,
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
    store_slug: str | None = None,
) -> dict[str, Any]:
    """Soft portal session probe returning HTTP 200 for unauthenticated/expired sessions."""
    auth_raw = (authorization or "").strip()
    raw = auth_raw.split(" ", 1)[1].strip() if auth_raw.lower().startswith("bearer ") else ""
    if not raw.startswith(TOKEN_PREFIX):
        return {"authenticated": False, "client": None}

    clean_slug = (x_tenant_slug or store_slug or "").strip().lower()
    if clean_slug and not SLUG_RE.match(clean_slug):
        return {"authenticated": False, "client": None}

    params: dict[str, Any] = {"th": _hash_token(raw)}
    store_filter = ""
    if clean_slug:
        store_filter = " AND s.store_slug = :s AND c.store_slug = :s"
        params["s"] = clean_slug

    row = (
        await db.execute(
            text(f"""
                SELECT t.id AS tenant_id,
                       c.id, c.store_slug, c.client_code, c.workshop_name, c.contact_name, c.phone, c.email,
                       c.status, c.credit_status, c.credit_limit, c.currency, c.coa_account_code,
                       COALESCE(c.tax_exempt, FALSE) AS tax_exempt, c.tax_exemption_reason, c.tax_number,
                       c.created_at
                FROM portal_client_sessions s
                JOIN portal_clients c ON c.id = s.client_id
                JOIN tenants t ON t.slug = c.store_slug AND t.is_active = TRUE
                WHERE s.token_hash = :th
                  AND s.revoked_at IS NULL
                  AND s.expires_at > NOW()
                  AND c.status = 'ACTIVE'
                  {store_filter}
                LIMIT 1
            """),
            params,
        )
    ).mappings().first()
    if not row:
        return {"authenticated": False, "client": None}

    summary = await compute_portal_client_credit_summary(db, tenant_id=row["tenant_id"], client_row=row)
    return {
        "authenticated": True,
        "store_slug": str(row["store_slug"]),
        "client": _safe_client(row, summary),
    }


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


class PortalOrderLineIn(BaseModel):
    part_id: str
    quantity: Decimal = Field(gt=Decimal("0"), allow_inf_nan=False)
    unit_label: str | None = Field(default=None, max_length=32)


class PortalOrderIn(BaseModel):
    currency: str | None = Field(default=None, max_length=16)
    notes: str | None = Field(default=None, max_length=2000)
    reserved_warehouse_id: str | None = Field(default=None, max_length=64)
    items: list[PortalOrderLineIn] = Field(min_length=1)


@router.post("/orders", status_code=status.HTTP_201_CREATED)
async def portal_create_order(
    slug: str,
    payload: PortalOrderIn,
    db: Annotated[AsyncSession, Depends(get_db)],
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    from app.routers.orders_and_threads import CreateOrderIn, OrderLineIn, create_order

    client_row, store = await _portal_session(slug, db, authorization)
    order_out = await create_order(
        CreateOrderIn(
            currency=payload.currency or str(client_row["currency"] or "YER"),
            customer_name=str(client_row["workshop_name"]),
            customer_phone=client_row["phone"],
            notes=payload.notes,
            reserved_warehouse_id=payload.reserved_warehouse_id,
            portal_client_id=str(client_row["id"]),
            items=[
                OrderLineIn(part_id=ln.part_id, quantity=ln.quantity, unit_label=ln.unit_label)
                for ln in payload.items
            ],
        ),
        tenant_slug=store,
        db=db,
    )
    return order_out.model_dump()


class StaffClientCreateIn(BaseModel):
    workshop_name: str = Field(min_length=2, max_length=160)
    contact_name: str | None = Field(default=None, max_length=160)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=160)
    password: str | None = Field(default=None, min_length=6, max_length=128)
    credit_status: Literal["PENDING", "APPROVED", "SUSPENDED", "REJECTED"] = "APPROVED"
    credit_limit: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"), allow_inf_nan=False)
    currency: str | None = Field(default=None, max_length=8)
    opening_balance: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"), allow_inf_nan=False)
    tax_exempt: bool = False
    tax_exemption_reason: str | None = Field(default=None, max_length=240)
    tax_number: str | None = Field(default=None, max_length=64)


class StaffClientPatchIn(BaseModel):
    status: Literal["ACTIVE", "INACTIVE", "SUSPENDED"] | None = None
    credit_status: Literal["PENDING", "APPROVED", "SUSPENDED", "REJECTED"] | None = None
    credit_limit: Decimal | None = Field(default=None, ge=Decimal("0.00"), allow_inf_nan=False)
    currency: str | None = Field(default=None, max_length=8)
    tax_exempt: bool | None = None
    tax_exemption_reason: str | None = Field(default=None, max_length=240)
    tax_number: str | None = Field(default=None, max_length=64)


@staff_router.get("/portal-clients", dependencies=[Depends(require_staff_token)])
async def staff_list_portal_clients(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[dict[str, Any]]:
    store = validate_tenant_slug(tenant_slug)
    tenant_id = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s AND is_active = TRUE"), {"s": store})
    if not tenant_id:
        raise HTTPException(status_code=404, detail="Tenant not found")
    rows = (
        (
            await db.execute(
                text(f"SELECT {_CLIENT_COLS} FROM portal_clients WHERE store_slug = :s ORDER BY created_at DESC LIMIT 300"),
                {"s": store},
            )
        )
        .mappings()
        .all()
    )
    out = []
    for r in rows:
        summary = await compute_portal_client_credit_summary(db, tenant_id=tenant_id, client_row=r)
        out.append(_safe_client(r, summary))
    return out


@staff_router.post(
    "/portal-clients",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_staff_token)],
)
async def staff_create_portal_client(
    payload: StaffClientCreateIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    store = validate_tenant_slug(tenant_slug)
    tenant = (
        (
            await db.execute(
                text("SELECT id, default_currency FROM tenants WHERE slug = :s AND is_active = TRUE"),
                {"s": store},
            )
        )
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    curr = validate_currency(payload.currency, fallback=str(tenant["default_currency"] or "YER"))
    email = (payload.email or "").strip().lower() or None
    if email and not EMAIL_RE.match(email):
        raise HTTPException(status_code=422, detail="Invalid email address")
    phone = norm_phone(payload.phone) if (payload.phone or "").strip() else None
    if not email and not phone:
        raise HTTPException(status_code=422, detail="Phone or email is required")
    pwd_hash = hash_password(payload.password or secrets.token_urlsafe(12))

    seq = (
        await db.execute(text("SELECT COUNT(*) FROM portal_clients WHERE store_slug = :s"), {"s": store})
    ).scalar_one() + 1
    row = (
        (
            await db.execute(
                text(
                    f"""
                    INSERT INTO portal_clients(
                        store_slug, client_code, workshop_name, contact_name,
                        phone, email, password_hash, status, credit_status, credit_limit, currency,
                        tax_exempt, tax_exemption_reason, tax_number
                    )
                    VALUES (:s, :code, :wn, :cn, :ph, :em, :pw, 'ACTIVE', :cs, :cl, :cur, :tex, :ter, :tno)
                    RETURNING {_CLIENT_COLS}
                    """
                ),
                {
                    "s": store,
                    "code": f"CUS-{seq:05d}",
                    "wn": payload.workshop_name.strip(),
                    "cn": (payload.contact_name or "").strip() or None,
                    "ph": phone,
                    "em": email,
                    "pw": pwd_hash,
                    "cs": payload.credit_status,
                    "cl": payload.credit_limit.quantize(Decimal("0.01")),
                    "cur": curr,
                    "tex": payload.tax_exempt,
                    "ter": (payload.tax_exemption_reason or "").strip() or None,
                    "tno": (payload.tax_number or "").strip() or None,
                },
            )
        )
        .mappings()
        .one()
    )
    sub = await provision_subledger_account(
        db,
        tenant_id=tenant["id"],
        subledger_type="customer",
        partner_ref=str(row["id"]),
        name_en=f"Customer AR: {payload.workshop_name.strip()}",
        name_ar=f"ذمة العميل: {payload.workshop_name.strip()}",
    )
    row = (
        (
            await db.execute(
                text(f"UPDATE portal_clients SET coa_account_code = :code WHERE id = :cid RETURNING {_CLIENT_COLS}"),
                {"code": str(sub["code"]), "cid": row["id"]},
            )
        )
        .mappings()
        .one()
    )
    opening_bal = payload.opening_balance.quantize(Decimal("0.01"))
    if opening_bal > Decimal("0.00"):
        await PostingEngine.create_journal(
            db,
            tenant_id=tenant["id"],
            actor=auth.actor_id,
            entry_date=datetime.now(UTC).date(),
            currency=curr,
            description=f"Opening AR balance for {payload.workshop_name.strip()} ({row['client_code']})",
            lines=(
                {
                    "account_id": str(sub["id"]),
                    "debit": opening_bal,
                    "credit": Decimal("0.00"),
                    "description": f"Opening AR {row['client_code']}",
                },
                {
                    "account_code": "311111",
                    "debit": Decimal("0.00"),
                    "credit": opening_bal,
                    "description": f"Opening equity offset {row['client_code']}",
                },
            ),
            status_target="posted",
            allow_control_accounts=True,
            source_type="customer_opening_balance",
            source_id=str(row["id"]),
            counterparty_type="client",
            counterparty_ref=str(row["client_code"]),
            idempotency_key=f"customer_open:{row['id']}",
        )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type="portal_client",
        entity_id=str(row["id"]),
        action="portal_client_created",
        actor=auth.role,
        notes=str(row["client_code"]),
        details={"credit_limit": str(payload.credit_limit), "opening_balance": str(opening_bal)},
    )
    summary = await compute_portal_client_credit_summary(db, tenant_id=tenant["id"], client_row=row)
    await db.commit()
    return _safe_client(row, summary)


@staff_router.patch("/portal-clients/{client_id}", dependencies=[Depends(require_staff_token)])
async def staff_update_portal_client(
    client_id: str,
    payload: StaffClientPatchIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    store = validate_tenant_slug(tenant_slug)
    tenant_id = await db.scalar(text("SELECT id FROM tenants WHERE slug = :s AND is_active = TRUE"), {"s": store})
    if not tenant_id:
        raise HTTPException(status_code=404, detail="Tenant not found")
    try:
        cid = uuid.UUID(client_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid client_id") from exc

    existing = (
        (
            await db.execute(
                text(f"SELECT {_CLIENT_COLS} FROM portal_clients WHERE id = :cid AND store_slug = :s FOR UPDATE"),
                {"cid": cid, "s": store},
            )
        )
        .mappings()
        .first()
    )
    if not existing:
        raise HTTPException(status_code=404, detail="Portal client not found")

    next_status = payload.status or str(existing["status"])
    next_cs = payload.credit_status or str(existing["credit_status"])
    next_cl = (
        payload.credit_limit.quantize(Decimal("0.01"))
        if payload.credit_limit is not None
        else Decimal(str(existing["credit_limit"]))
    )
    next_curr = validate_currency(payload.currency) if payload.currency else str(existing["currency"])
    next_tex = payload.tax_exempt if payload.tax_exempt is not None else bool(existing["tax_exempt"])
    next_ter = (
        (payload.tax_exemption_reason or "").strip() or None
        if payload.tax_exemption_reason is not None
        else existing["tax_exemption_reason"]
    )
    next_tno = (
        (payload.tax_number or "").strip() or None
        if payload.tax_number is not None
        else existing["tax_number"]
    )

    updated = (
        (
            await db.execute(
                text(
                    f"""
                    UPDATE portal_clients
                    SET status = :st, credit_status = :cs, credit_limit = :cl, currency = :cur,
                        tax_exempt = :tex, tax_exemption_reason = :ter, tax_number = :tno, updated_at = now()
                    WHERE id = :cid
                    RETURNING {_CLIENT_COLS}
                    """
                ),
                {
                    "st": next_status,
                    "cs": next_cs,
                    "cl": next_cl,
                    "cur": next_curr,
                    "tex": next_tex,
                    "ter": next_ter,
                    "tno": next_tno,
                    "cid": cid,
                },
            )
        )
        .mappings()
        .one()
    )
    summary = await compute_portal_client_credit_summary(db, tenant_id=tenant_id, client_row=updated)
    await db.commit()
    return _safe_client(updated, summary)
