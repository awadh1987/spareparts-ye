"""Session revocation, platform config, and public document verification (/api/v1)."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.main import get_db
from app.routers.identity_and_profiles import (
    _current_user_row,
    _extract_raw_token,
    _require_admin,
    _session_factory,
)

router = APIRouter(prefix="/api/v1", tags=["sessions-config-verify"])

_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
_CONFIG_KEY = "landing_studio"
_MAX_CONFIG_BYTES = 64 * 1024


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


def _hash(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _raw_token(request: Request) -> str:
    return _extract_raw_token(request.headers.get("authorization"), request.headers.get("x-api-key"))


# ---------------------------------------------------------------- own sessions
@router.get("/auth/sessions")
async def list_my_sessions(
    request: Request,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    current_hash = _hash(_raw_token(request))
    async with factory() as db:
        rows = (
            await db.execute(
                text("""
                    SELECT session_id::text AS session_id, token_hash, user_agent, ip_address,
                           created_at, COALESCE(last_seen_at, created_at) AS last_seen_at, expires_at
                    FROM platform_user_sessions
                    WHERE user_id = :uid AND revoked_at IS NULL AND expires_at > NOW()
                    ORDER BY created_at DESC
                """),
                {"uid": user["user_id"]},
            )
        ).mappings().all()
    sessions = [
        {
            "session_id": r["session_id"],
            "is_current": r["token_hash"] == current_hash,
            "user_agent": r["user_agent"],
            "ip_address": r["ip_address"],
            "created_at": _iso(r["created_at"]),
            "last_seen_at": _iso(r["last_seen_at"]),
            "expires_at": _iso(r["expires_at"]),
        }
        for r in rows
    ]
    sessions.sort(key=lambda s: (not s["is_current"], s["last_seen_at"] or ""), reverse=False)
    return {"sessions": sessions}


@router.delete("/auth/sessions/{session_id}")
async def revoke_my_session(
    session_id: str,
    request: Request,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    target = session_id.strip()
    async with factory() as db:
        if target == "others":
            res = await db.execute(
                text("""
                    UPDATE platform_user_sessions SET revoked_at = NOW()
                    WHERE user_id = :uid AND revoked_at IS NULL AND session_id <> :cur
                """),
                {"uid": user["user_id"], "cur": user["session_id"]},
            )
            await db.commit()
            return {"ok": True, "revoked_count": res.rowcount or 0}
        try:
            import uuid as _uuid

            sid = str(_uuid.UUID(target))
        except ValueError as exc:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Session not found") from exc
        res = await db.execute(
            text("""
                UPDATE platform_user_sessions SET revoked_at = NOW()
                WHERE session_id = :sid AND user_id = :uid AND revoked_at IS NULL
            """),
            {"sid": sid, "uid": user["user_id"]},
        )
        await db.commit()
    if not res.rowcount:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Session not found")
    return {"ok": True, "revoked": True, "session_id": sid, "was_current": sid == str(user["session_id"])}


# -------------------------------------------------------------- admin sessions
@router.get("/admin/global-sessions")
async def list_global_sessions(
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
    limit: int = Query(200, ge=1, le=500),
) -> dict[str, Any]:
    _require_admin(user)
    async with factory() as db:
        rows = (
            await db.execute(
                text("""
                    SELECT s.session_id::text AS session_id, s.user_id::text AS user_id, u.email,
                           u.full_name, u.platform_role, s.ip_address, s.user_agent, s.created_at,
                           COALESCE(s.last_seen_at, s.created_at) AS last_seen_at
                    FROM platform_user_sessions s
                    JOIN platform_users u ON u.user_id = s.user_id
                    WHERE s.revoked_at IS NULL AND s.expires_at > NOW()
                    ORDER BY s.created_at DESC
                    LIMIT :lim
                """),
                {"lim": limit},
            )
        ).mappings().all()
    return {
        "sessions": [
            {**dict(r), "created_at": _iso(r["created_at"]), "last_seen_at": _iso(r["last_seen_at"])}
            for r in rows
        ]
    }


@router.delete("/admin/global-sessions/{session_id}")
async def revoke_global_session(
    session_id: str,
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    _require_admin(user)
    import uuid as _uuid

    try:
        sid = str(_uuid.UUID(session_id.strip()))
    except ValueError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Session not found") from exc
    async with factory() as db:
        res = await db.execute(
            text("UPDATE platform_user_sessions SET revoked_at = NOW() WHERE session_id = :sid AND revoked_at IS NULL"),
            {"sid": sid},
        )
        await db.commit()
    if not res.rowcount:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Session not found")
    return {"ok": True, "revoked": sid}


# --------------------------------------------------------------- platform config
@router.get("/platform/config")
async def get_platform_config(
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    async with factory() as db:
        row = (
            await db.execute(
                text("SELECT config_value, updated_by, updated_at FROM platform_config WHERE config_key = :k"),
                {"k": _CONFIG_KEY},
            )
        ).mappings().first()
    if not row:
        return {}
    value = dict(row["config_value"] or {})
    value["updatedAt"] = _iso(row["updated_at"])
    value["updatedBy"] = row["updated_by"]
    return value


@router.patch("/platform/config")
async def patch_platform_config(
    payload: dict[str, Any],
    user: dict[str, Any] = Depends(_current_user_row),
    factory: async_sessionmaker[AsyncSession] = Depends(_session_factory),
) -> dict[str, Any]:
    _require_admin(user)
    patch = {k: v for k, v in payload.items() if k not in {"updatedAt", "updatedBy"}}
    async with factory() as db:
        row = (
            await db.execute(
                text("SELECT config_value FROM platform_config WHERE config_key = :k FOR UPDATE"),
                {"k": _CONFIG_KEY},
            )
        ).mappings().first()
        merged = {**dict(row["config_value"] or {}), **patch} if row else patch
        if len(json.dumps(merged, ensure_ascii=False).encode("utf-8")) > _MAX_CONFIG_BYTES:
            raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Config too large")
        await db.execute(
            text("""
                INSERT INTO platform_config(config_key, config_value, updated_by, updated_at)
                VALUES (:k, CAST(:v AS jsonb), :by, NOW())
                ON CONFLICT (config_key) DO UPDATE
                SET config_value = EXCLUDED.config_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
            """),
            {"k": _CONFIG_KEY, "v": json.dumps(merged, ensure_ascii=False), "by": user["email"]},
        )
        await db.commit()
    return {**merged, "updatedBy": user["email"]}


# ----------------------------------------------------- public document verifier
def _mask_name(name: str | None) -> str:
    clean = (name or "").strip()
    if not clean:
        return "عميل معتمد"
    return clean[0] + "*" * min(max(len(clean) - 1, 2), 6)


def _qr_token(secret: str, slug: str, ref: str) -> str:
    return hmac.new(secret.encode(), f"INV|{slug}|{ref.upper()}".encode(), hashlib.sha256).hexdigest()[:16].upper()


@router.get("/public/verify/{code}")
async def public_verify_document(
    code: str,
    store_slug: str = Query(..., min_length=2, max_length=63),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Tenant-scoped, redacted verification. Never returns cost/margin/contact data.

    A bare order number confirms existence/status only; the amount is disclosed
    only when the code is the signed QR token printed on the document.
    """
    from app.main import settings

    slug = store_slug.strip().lower()
    q = code.strip().upper()
    if not _SLUG_RE.match(slug) or not q or len(q) > 96:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Valid document code and store required")
    secret = str(settings.api_admin_token or settings.api_write_token or "")
    if not secret:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Verification unavailable")
    if True:
        rows = (
            await db.execute(
                text("""
                    SELECT o.id::text AS order_id, o.tenant_id::text AS tenant_id,
                           o.order_number, o.status::text AS status, o.currency,
                           o.total_amount::numeric(14,2) AS amount, o.customer_name,
                           to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS issued_at,
                           t.slug, COALESCE(b.brand_name_ar, t.name) AS name_ar,
                           COALESCE(b.brand_name_en, t.name) AS name_en,
                           EXISTS (
                               SELECT 1
                               FROM accounting_journal_entries je
                               JOIN accounting_journal_lines jl
                                 ON jl.tenant_id = je.tenant_id AND jl.journal_entry_id = je.id
                               WHERE je.tenant_id = o.tenant_id
                                 AND je.status = 'posted'
                                 AND je.reverses_entry_id IS NULL
                                 AND NOT EXISTS (
                                     SELECT 1
                                     FROM accounting_journal_entries rev
                                     WHERE rev.tenant_id = je.tenant_id
                                       AND rev.reverses_entry_id = je.id
                                 )
                                 AND je.source_type IN ('order', 'sales_invoice', 'invoice')
                                 AND (je.source_id = o.id::text OR UPPER(je.source_id) = UPPER(o.order_number))
                               GROUP BY je.id
                               HAVING COUNT(*) >= 2
                                  AND COALESCE(SUM(jl.debit), 0) > 0
                                  AND COALESCE(SUM(jl.debit), 0) = COALESCE(SUM(jl.credit), 0)
                           ) AS gl_posted
                    FROM orders o
                    JOIN tenants t ON t.id = o.tenant_id AND t.is_active = TRUE
                    LEFT JOIN tenant_branding b ON b.tenant_id = t.id
                    WHERE t.slug = :slug
                      AND (UPPER(o.order_number) = :q OR UPPER(o.order_number) LIKE :pfx)
                    ORDER BY o.created_at DESC LIMIT 50
                """),
                {"slug": slug, "q": q, "pfx": q[:12] + "%" if len(q) >= 6 else q},
            )
        ).mappings().all()
    for r in rows:
        ref = str(r["order_number"]).upper()
        by_token = hmac.compare_digest(q, _qr_token(secret, slug, ref))
        if q != ref and not by_token:
            continue
        is_gl_posted = bool(r["gl_posted"])
        amount_decimal = Decimal(str(r["amount"])).quantize(Decimal("0.01"))
        return {
            "verified": True,
            "verify_code": _qr_token(secret, slug, ref) if by_token else ref,
            "doc_kind": "INV",
            "reference_number": ref,
            "store_slug": slug,
            "store_name_ar": r["name_ar"],
            "store_name_en": r["name_en"],
            "subdomain_host": f"https://{slug}.spareparts-ye.online",
            "counterparty_masked": _mask_name(r["customer_name"]),
            "amount": str(amount_decimal) if by_token else None,
            "currency": r["currency"],
            "status_en": r["status"],
            "status_ar": "مسجل ومرحّل محاسبياً" if is_gl_posted else "مسجل على المنصة (غير مرحّل في الأستاذ العام)",
            "issued_at": r["issued_at"],
            "gl_posted": is_gl_posted,
        }
    raise HTTPException(status.HTTP_404_NOT_FOUND, "Document code not found")
