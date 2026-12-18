""".spmpbak snapshot export, guarded restore and controlled reset (/api/v1/stores/{slug}/backups/*)."""

from __future__ import annotations

import json
import os
import re
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import get_db
from app.routers.identity_and_profiles import _current_user_row, _store_actor, _tenant_for_slug

router = APIRouter(prefix="/api/v1/stores/{slug}/backups", tags=["store-backups"])

MAX_RESTORE_BYTES = 25 * 1024 * 1024
FORMAT, VERSION = "spmpbak", 1

# Fields never exported or restored, in any table.
_SECRET_RE = re.compile(r"(password|token|secret|api_key|apikey|hash)", re.I)

_BRANDING_RESTORABLE = (
    "brand_name_ar", "brand_name_en", "city", "phone", "accent_theme", "tagline_ar", "tagline_en",
    "whatsapp", "support_email", "address_ar", "address_en", "working_hours", "tax_or_cr_number",
    "primary_color", "secondary_color", "invoice_footer_ar", "invoice_footer_en",
)
_PART_COLS = (
    "sku", "oem_part_number", "brand", "name", "vertical", "condition_grade", "unit_label", "currency",
    "unit_price", "warranty_notes", "image_url", "media_gallery", "short_video_url", "video_poster_url",
    "video_duration_sec", "is_published", "base_unit_label", "pack_multiplier", "reorder_qty",
)
_WH_COLS = ("code", "name", "city", "is_active")


def _json_default(o: Any) -> Any:
    if isinstance(o, Decimal):
        return str(o)
    if isinstance(o, (datetime, date)):
        return o.isoformat()
    if isinstance(o, uuid.UUID):
        return str(o)
    return str(o)


def _clean(row: Any, drop: tuple[str, ...] = ()) -> dict[str, Any]:
    out = {}
    for k, v in dict(row).items():
        if k in drop or _SECRET_RE.search(k):
            continue
        out[k] = json.loads(json.dumps(v, default=_json_default))
    return out


async def _rows(db: AsyncSession, sql: str, tid: Any, drop: tuple[str, ...] = ("tenant_id",)) -> list[dict[str, Any]]:
    res = (await db.execute(text(sql), {"t": tid})).mappings().all()
    return [_clean(r, drop) for r in res]


async def build_snapshot(db: AsyncSession, tenant: dict[str, Any], actor_email: str) -> dict[str, Any]:
    tid, slug = tenant["id"], tenant["slug"]
    branding = await _rows(db, "SELECT * FROM tenant_branding WHERE tenant_id = :t", tid)
    parts = await _rows(db, "SELECT * FROM spare_parts WHERE tenant_id = :t ORDER BY sku", tid)
    tiers = await _rows(db, "SELECT * FROM part_unit_tiers WHERE tenant_id = :t", tid)
    warehouses = await _rows(db, "SELECT * FROM warehouses WHERE tenant_id = :t ORDER BY code", tid)
    stock = await _rows(db, "SELECT * FROM warehouse_stock WHERE tenant_id = :t", tid)
    accounts = await _rows(db, "SELECT * FROM accounting_accounts WHERE tenant_id = :t ORDER BY code", tid)
    ledger = await _rows(
        db,
        """
        SELECT a.code, COUNT(DISTINCT l.journal_entry_id) AS entries,
               COALESCE(SUM(l.debit),0) AS total_debit, COALESCE(SUM(l.credit),0) AS total_credit
        FROM accounting_accounts a
        LEFT JOIN accounting_journal_lines l ON l.account_id = a.id AND l.tenant_id = a.tenant_id
        WHERE a.tenant_id = :t GROUP BY a.code ORDER BY a.code
        """,
        tid,
    )
    orders = await _rows(db, "SELECT * FROM orders WHERE tenant_id = :t ORDER BY created_at", tid)
    items = await _rows(
        db,
        "SELECT i.* FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.tenant_id = :t",
        tid,
        drop=(),
    )
    payments = await _rows(db, "SELECT * FROM payment_transactions WHERE tenant_id = :t ORDER BY created_at", tid)
    clients = await _rows(
        db,
        "SELECT id, client_code, workshop_name, contact_name, phone, email, status, credit_status, credit_limit, "
        "currency, coa_account_code, created_at FROM portal_clients WHERE store_slug = (SELECT slug FROM tenants WHERE id = :t)",
        tid,
        drop=(),
    )
    counts = {}
    for name, table in (("notifications", "notifications"), ("rfq_requests", "rfq_requests"),
                        ("stock_movements", "stock_movements"), ("journal_entries", "accounting_journal_entries")):
        counts[name] = (
            await db.execute(text(f"SELECT COUNT(*) FROM {table} WHERE tenant_id = :t"), {"t": tid})  # noqa: S608
        ).scalar_one()
    members = (
        await db.execute(
            text("SELECT COUNT(*) FROM store_memberships m JOIN stores s ON s.store_id = m.store_id WHERE s.slug = :s"),
            {"s": slug},
        )
    ).scalar_one()
    snapshot = {
        "format": FORMAT,
        "version": VERSION,
        "store_slug": slug,
        "exported_at": datetime.now(UTC).isoformat(),
        "exported_by": actor_email,
        "store": {"name": tenant["name"], "is_active": tenant["is_active"]},
        "branding": branding[0] if branding else None,
        "catalog": {"parts": parts, "unit_tiers": tiers},
        "inventory": {"warehouses": warehouses, "stock": stock},
        "accounting": {"accounts": accounts, "ledger_summary": ledger},
        "orders": {"orders": orders, "items": items, "payments": payments},
        "portal_clients": clients,
        "counts": {
            "parts": len(parts), "warehouses": len(warehouses), "orders": len(orders),
            "portal_clients": len(clients), "team_members": members, **counts,
        },
    }
    # Defence in depth: no secret-looking keys anywhere in the payload.
    _assert_no_secrets(snapshot)
    return snapshot


def _assert_no_secrets(obj: Any, path: str = "") -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if _SECRET_RE.search(str(k)):
                raise RuntimeError(f"secret-like key in snapshot: {path}/{k}")
            _assert_no_secrets(v, f"{path}/{k}")
    elif isinstance(obj, list):
        for v in obj:
            _assert_no_secrets(v, path)


async def _record(db: AsyncSession, slug: str, kind: str, by: str, payload: dict[str, Any]) -> str:
    sid = (
        await db.execute(
            text("""
                INSERT INTO store_backup_snapshots(store_slug, kind, created_by, payload_json)
                VALUES (:s, :k, :by, CAST(:p AS jsonb)) RETURNING id
            """),
            {"s": slug, "k": kind, "by": by, "p": json.dumps(payload, default=_json_default)},
        )
    ).scalar_one()
    return str(sid)


async def _authorize(
    db: AsyncSession, slug: str, user: dict[str, Any], *, owner_only: bool
) -> dict[str, Any]:
    tenant = await _tenant_for_slug(db, slug)
    actor = await _store_actor(db, tenant["id"], user)
    if owner_only and not (actor["is_owner"] or actor["is_platform_admin"]):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Store owner or platform admin access required")
    return tenant


async def _export(slug: str, user: dict[str, Any], db: AsyncSession) -> Response:
    tenant = await _authorize(db, slug, user, owner_only=False)
    snap = await build_snapshot(db, tenant, user["email"])
    snap_id = await _record(db, tenant["slug"], "manual_export", user["email"], snap)
    await db.commit()
    body = json.dumps({**snap, "snapshot_id": snap_id}, ensure_ascii=False, default=_json_default)
    return Response(
        content=body,
        media_type="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="{tenant["slug"]}-snapshot.spmpbak"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/export")
async def export_backup(
    slug: str, user: Annotated[dict[str, Any], Depends(_current_user_row)], db: Annotated[AsyncSession, Depends(get_db)]
) -> Response:
    return await _export(slug, user, db)


@router.post("/export")
async def export_backup_post(
    slug: str, user: Annotated[dict[str, Any], Depends(_current_user_row)], db: Annotated[AsyncSession, Depends(get_db)]
) -> Response:
    return await _export(slug, user, db)


@router.get("")
async def list_snapshots(
    slug: str, user: Annotated[dict[str, Any], Depends(_current_user_row)], db: Annotated[AsyncSession, Depends(get_db)]
) -> dict[str, Any]:
    tenant = await _authorize(db, slug, user, owner_only=False)
    rows = (
        await db.execute(
            text("""
                SELECT id::text AS id, kind, created_by, created_at,
                       octet_length(payload_json::text) AS size_bytes
                FROM store_backup_snapshots WHERE store_slug = :s ORDER BY created_at DESC LIMIT 100
            """),
            {"s": tenant["slug"]},
        )
    ).mappings().all()
    return {"snapshots": [{**dict(r), "created_at": r["created_at"].isoformat()} for r in rows]}


class RestoreIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    confirm: bool = False
    payload: dict[str, Any]


def _validate_payload(p: dict[str, Any], slug: str) -> None:
    if p.get("format") != FORMAT or p.get("version") != VERSION:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unsupported snapshot format/version")
    if str(p.get("store_slug") or "").lower() != slug:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Snapshot store_slug does not match this store")
    for key in ("catalog", "inventory"):
        if key in p and not isinstance(p[key], dict):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Malformed section: {key}")
    try:
        _assert_no_secrets(p)
    except RuntimeError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Snapshot contains secret-like fields") from exc


def _uuid_or_422(v: Any) -> str:
    try:
        return str(uuid.UUID(str(v)))
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid id in snapshot") from exc


@router.post("/restore")
async def restore_backup(
    slug: str,
    request: Request,
    user: Annotated[dict[str, Any], Depends(_current_user_row)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    declared = int(request.headers.get("content-length") or 0)
    if declared > MAX_RESTORE_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Snapshot too large")
    raw = await request.body()
    if len(raw) > MAX_RESTORE_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Snapshot too large")
    try:
        body = RestoreIn.model_validate_json(raw)
    except Exception as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Body must be {confirm, payload}") from exc
    tenant = await _authorize(db, slug, user, owner_only=True)
    if body.confirm is not True:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Explicit confirm=true required")
    _validate_payload(body.payload, tenant["slug"])
    tid, s = tenant["id"], tenant["slug"]

    safety_id = await _record(
        db, s, "pre_restore_safety", user["email"], await build_snapshot(db, tenant, user["email"])
    )
    restored = {"branding": 0, "parts": 0, "warehouses": 0}
    try:
        br = body.payload.get("branding")
        if isinstance(br, dict):
            sets = [f"{c} = :{c}" for c in _BRANDING_RESTORABLE if c in br]
            if sets:
                res = await db.execute(
                    text(f"UPDATE tenant_branding SET {', '.join(sets)}, updated_at = NOW() WHERE tenant_id = :t"),  # noqa: S608
                    {"t": tid, **{c: br[c] for c in _BRANDING_RESTORABLE if c in br}},
                )
                restored["branding"] = res.rowcount or 0
        for w in (body.payload.get("inventory") or {}).get("warehouses") or []:
            vals = {c: w.get(c) for c in _WH_COLS}
            if not vals["code"] or not vals["name"]:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Warehouse requires code and name")
            vals["is_active"] = True if vals["is_active"] is None else bool(vals["is_active"])
            res = await db.execute(
                text("""
                    INSERT INTO warehouses(id, tenant_id, code, name, city, is_active)
                    VALUES (:id, :t, :code, :name, :city, :is_active)
                    ON CONFLICT (id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name,
                        city = EXCLUDED.city, is_active = EXCLUDED.is_active
                    WHERE warehouses.tenant_id = EXCLUDED.tenant_id
                """),
                {"id": _uuid_or_422(w.get("id")), "t": tid, **vals},
            )
            if not res.rowcount:
                raise HTTPException(status.HTTP_409_CONFLICT, "Snapshot id belongs to another store")
            restored["warehouses"] += 1
        for part in (body.payload.get("catalog") or {}).get("parts") or []:
            vals = {c: part.get(c) for c in _PART_COLS}
            cols = [c for c in _PART_COLS if vals[c] is not None]
            if "sku" not in cols or "name" not in cols:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Part requires sku and name")
            ins_cols = ", ".join(["id", "tenant_id", *cols])
            ins_vals = ", ".join([":id", ":t", *[f":{c}" for c in cols]])
            upd = ", ".join(f"{c} = EXCLUDED.{c}" for c in cols if c != "sku") or "sku = EXCLUDED.sku"
            res = await db.execute(
                text(f"""
                    INSERT INTO spare_parts({ins_cols}) VALUES ({ins_vals})
                    ON CONFLICT (id) DO UPDATE SET {upd}, updated_at = NOW()
                    WHERE spare_parts.tenant_id = EXCLUDED.tenant_id
                """),  # noqa: S608
                {"id": _uuid_or_422(part.get("id")), "t": tid, **{c: vals[c] for c in cols}},
            )
            if not res.rowcount:
                raise HTTPException(status.HTTP_409_CONFLICT, "Snapshot id belongs to another store")
            restored["parts"] += 1
        await _record(
            db, s, "restored_from", user["email"],
            {"source_exported_at": body.payload.get("exported_at"), "source_counts": body.payload.get("counts"),
             "restored": restored, "pre_restore_safety_snapshot_id": safety_id},
        )
        await db.commit()
    except HTTPException:
        await db.rollback()
        raise
    except DBAPIError as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Snapshot data rejected by database constraints") from exc
    return {
        "ok": True,
        "restored": restored,
        "skipped_sections": ["orders", "payments", "accounting", "portal_clients", "stock", "unit_tiers"],
        "safety_snapshot_id": safety_id,
    }


class ResetIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    confirm: bool = False
    mode: Literal["transactions_only", "full"]
    confirm_slug: str | None = None


# Operational/transactional rows. The accounting ledger is immutable by DB trigger and is never deleted.
_TXN_STEPS = (
    "DELETE FROM payment_events WHERE tenant_id = :t",
    "DELETE FROM payment_transactions WHERE tenant_id = :t",
    "DELETE FROM order_thread_messages WHERE tenant_id = :t",
    "DELETE FROM notifications WHERE tenant_id = :t",
    "DELETE FROM stock_movements WHERE tenant_id = :t",
    "DELETE FROM rfq_requests WHERE tenant_id = :t",
    "DELETE FROM orders WHERE tenant_id = :t",
    "UPDATE warehouse_stock SET qty_reserved = 0, qty_staged = 0, updated_at = NOW() WHERE tenant_id = :t",
)
_FULL_STEPS = (
    "DELETE FROM warehouse_stock WHERE tenant_id = :t",
    "DELETE FROM part_unit_tiers WHERE tenant_id = :t",
    "DELETE FROM spare_parts WHERE tenant_id = :t",
    "DELETE FROM portal_clients WHERE store_slug = :s",
)


async def run_reset(db: AsyncSession, tenant: dict[str, Any], mode: str) -> dict[str, int]:
    steps = _TXN_STEPS + (_FULL_STEPS if mode == "full" else ())
    affected: dict[str, int] = {}
    for sql in steps:
        res = await db.execute(text(sql), {"t": tenant["id"], "s": tenant["slug"]})
        table = re.search(r"(?:FROM|UPDATE)\s+(\w+)", sql).group(1)  # type: ignore[union-attr]
        key = table if sql.startswith("DELETE") else f"{table}_reset"
        affected[key] = res.rowcount or 0
    return affected


@router.post("/reset")
async def reset_store(
    slug: str,
    body: ResetIn,
    user: Annotated[dict[str, Any], Depends(_current_user_row)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    from app.main import settings

    tenant = await _authorize(db, slug, user, owner_only=True)
    if body.confirm is not True:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Explicit confirm=true required")
    if body.mode == "full" and (body.confirm_slug or "").strip().lower() != tenant["slug"]:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Full reset requires confirm_slug equal to the store slug")
    if settings.app_env.strip().lower() in {"production", "prod"} and os.environ.get("SPMP_ALLOW_STORE_RESET", "").strip() != "1":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Destructive store reset is disabled in production to protect financial audit integrity",
        )
    await db.execute(text("SELECT id FROM tenants WHERE id = :t FOR UPDATE"), {"t": tenant["id"]})
    journal_count = int(
        (
            await db.scalar(
                text("SELECT COUNT(*) FROM accounting_journal_entries WHERE tenant_id = :t"),
                {"t": tenant["id"]},
            )
        )
        or 0
    )
    if journal_count > 0:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Reset blocked: {journal_count} posted General Ledger entries exist and cannot be orphaned",
        )
    try:
        safety_id = await _record(
            db, tenant["slug"], "pre_reset_safety", user["email"], await build_snapshot(db, tenant, user["email"])
        )
        affected = await run_reset(db, tenant, body.mode)
        await db.commit()
    except DBAPIError as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Reset blocked by database constraints; nothing was changed") from exc
    return {
        "ok": True,
        "mode": body.mode,
        "safety_snapshot_id": safety_id,
        "affected": affected,
        "ledger_preserved": True,
    }
