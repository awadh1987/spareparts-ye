from __future__ import annotations

import uuid
from collections.abc import Mapping
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import (
    AuthVerifyOut,
    get_db,
    require_admin_token,
    require_staff_token,
    require_tenant_id,
)
from app.media import validate_tenant_slug
from app.routers.orders_and_threads import _public_order_for_token
from app.routers.portal_clients import _portal_session

router = APIRouter(prefix="/api/v1", tags=["notifications"])


class NotificationOut(BaseModel):
    id: str
    tenant_slug: str | None
    recipient_scope: str
    category: str
    title_en: str
    title_ar: str
    body_en: str
    body_ar: str
    entity_type: str | None
    entity_id: str | None
    severity: str = "info"
    target_route: str | None = None
    is_read: bool
    archived_at: str | None = None
    created_at: str


class UnreadCountOut(BaseModel):
    unread_count: int


class ArchiveOut(BaseModel):
    archived_count: int


class MarkReadOut(BaseModel):
    id: str
    is_read: bool


class DispatchPreviewOut(BaseModel):
    notification_id: str
    channel: str
    locale: str
    whatsapp_url: str
    webhook_payload: dict[str, object]


def _notification_out(row: Mapping[str, object]) -> NotificationOut:
    return NotificationOut(
        id=str(row["id"]),
        tenant_slug=row["tenant_slug"],
        recipient_scope=str(row["recipient_scope"]),
        category=str(row["category"]),
        title_en=str(row["title_en"]),
        title_ar=str(row["title_ar"]),
        body_en=str(row["body_en"]),
        body_ar=str(row["body_ar"]),
        entity_type=row["entity_type"],
        entity_id=row["entity_id"],
        severity=str(row.get("severity") or "info"),
        target_route=row.get("target_route"),
        is_read=bool(row["is_read"]),
        archived_at=str(row["archived_at"]) if row.get("archived_at") else None,
        created_at=str(row["created_at"]),
    )


async def _tenant_id(db: AsyncSession, slug: str) -> object:
    safe_slug = validate_tenant_slug(slug)
    tenant_id = await db.scalar(
        text("SELECT id FROM tenants WHERE slug = :slug"),
        {"slug": safe_slug},
    )
    if tenant_id is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")
    return tenant_id


def _parse_notification_id(notification_id: str) -> uuid.UUID:
    try:
        return uuid.UUID(notification_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid notification ID",
        ) from exc


def _scope_predicate(auth: AuthVerifyOut, tenant_id: object) -> tuple[str, dict[str, object]]:
    if auth.is_admin:
        return (
            "n.tenant_id = :tenant_id AND n.recipient_scope IN ('staff', 'admin')",
            {"tenant_id": tenant_id},
        )
    return (
        "n.tenant_id = :tenant_id AND n.recipient_scope = 'staff'",
        {"tenant_id": tenant_id},
    )


async def _list_notifications(
    db: AsyncSession,
    *,
    where: str,
    params: dict[str, object],
    category: str | None,
    limit: int,
) -> list[NotificationOut]:
    rows = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT n.id, t.slug AS tenant_slug, n.recipient_scope, n.category,
                           n.title_en, n.title_ar, n.body_en, n.body_ar, n.entity_type,
                           n.entity_id, n.severity, n.target_route, n.is_read,
                           to_char(n.archived_at AT TIME ZONE 'UTC',
                                   'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS archived_at,
                           to_char(n.created_at AT TIME ZONE 'UTC',
                                   'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                    FROM notifications n
                    LEFT JOIN tenants t ON t.id = n.tenant_id
                    WHERE {where}
                      AND n.archived_at IS NULL
                      AND (CAST(:category AS TEXT) IS NULL OR n.category = :category)
                    ORDER BY n.created_at DESC
                    LIMIT :limit
                    """
                ),
                {**params, "category": category, "limit": limit},
            )
        )
        .mappings()
        .all()
    )
    return [_notification_out(row) for row in rows]


async def _unread_count(
    db: AsyncSession, *, where: str, params: dict[str, object], category: str | None
) -> UnreadCountOut:
    count = await db.scalar(
        text(
            f"""
            SELECT count(*) FROM notifications n
            WHERE {where} AND n.is_read = FALSE AND n.archived_at IS NULL
              AND (CAST(:category AS TEXT) IS NULL OR n.category = :category)
            """
        ),
        {**params, "category": category},
    )
    return UnreadCountOut(unread_count=int(count or 0))


async def _mark_read(
    db: AsyncSession,
    *,
    notification_id: uuid.UUID,
    where: str,
    params: dict[str, object],
) -> MarkReadOut:
    row = (
        (
            await db.execute(
                text(
                    f"""
                    UPDATE notifications n SET is_read = TRUE
                    WHERE n.id = :notification_id AND n.archived_at IS NULL AND {where}
                    RETURNING n.id::text AS id, n.is_read
                    """
                ),
                {"notification_id": notification_id, **params},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification not found")
    await db.commit()
    return MarkReadOut(**row)


async def _mark_all_read(
    db: AsyncSession, *, where: str, params: dict[str, object]
) -> UnreadCountOut:
    result = await db.execute(
        text(
            f"UPDATE notifications n SET is_read = TRUE WHERE {where} AND n.is_read = FALSE AND n.archived_at IS NULL"
        ),
        params,
    )
    await db.commit()
    return UnreadCountOut(unread_count=int(result.rowcount or 0))


async def _archive_read(
    db: AsyncSession, *, where: str, params: dict[str, object]
) -> ArchiveOut:
    result = await db.execute(
        text(
            f"UPDATE notifications n SET archived_at = NOW() WHERE {where} AND n.is_read = TRUE AND n.archived_at IS NULL"
        ),
        params,
    )
    await db.commit()
    return ArchiveOut(archived_count=int(result.rowcount or 0))


async def _admin_notification_predicate(
    db: AsyncSession, tenant_slug: str | None
) -> tuple[str, dict[str, object]]:
    if tenant_slug is None:
        return "n.recipient_scope = 'admin'", {}
    tenant_id = await _tenant_id(db, tenant_slug)
    return (
        "n.recipient_scope = 'admin' AND (n.tenant_id IS NULL OR n.tenant_id = :tenant_id)",
        {"tenant_id": tenant_id},
    )


async def _dispatch_preview(
    db: AsyncSession,
    *,
    notification_id: uuid.UUID,
    where: str,
    params: dict[str, object],
    locale: Literal["ar", "en"],
) -> DispatchPreviewOut:
    row = (
        (
            await db.execute(
                text(
                    f"""
                    SELECT n.id, t.slug AS tenant_slug, n.recipient_scope, n.category,
                           n.title_en, n.title_ar, n.body_en, n.body_ar, n.entity_type,
                           n.entity_id, n.created_at
                    FROM notifications n
                    LEFT JOIN tenants t ON t.id = n.tenant_id
                    WHERE n.id = :notification_id AND {where}
                    """
                ),
                {"notification_id": notification_id, **params},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification not found")
    title = row["title_ar"] if locale == "ar" else row["title_en"]
    body = row["body_ar"] if locale == "ar" else row["body_en"]
    text_value = f"{title}\n{body}"
    if row["tenant_slug"]:
        text_value += f"\nhttps://spareparts-ye.online/app/{row['tenant_slug']}"
    payload: dict[str, object] = {
        "id": str(row["id"]),
        "tenant_slug": row["tenant_slug"],
        "recipient_scope": row["recipient_scope"],
        "category": row["category"],
        "title": title,
        "body": body,
        "entity_type": row["entity_type"],
        "entity_id": row["entity_id"],
        "created_at": str(row["created_at"]),
    }
    return DispatchPreviewOut(
        notification_id=str(row["id"]),
        channel="whatsapp_and_webhook_preview",
        locale=locale,
        whatsapp_url=f"https://wa.me/?text={quote(text_value)}",
        webhook_payload=payload,
    )


@router.get("/notifications", response_model=list[NotificationOut])
async def list_tenant_notifications(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    category: str | None = Query(default=None, max_length=48),
    limit: int = Query(default=50, ge=1, le=200),
) -> list[NotificationOut]:
    tenant_id = await _tenant_id(db, tenant_slug)
    where, params = _scope_predicate(auth, tenant_id)
    return await _list_notifications(db, where=where, params=params, category=category, limit=limit)


@router.get("/notifications/unread-count", response_model=UnreadCountOut)
async def tenant_unread_notification_count(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    category: str | None = Query(default=None, max_length=48),
) -> UnreadCountOut:
    tenant_id = await _tenant_id(db, tenant_slug)
    where, params = _scope_predicate(auth, tenant_id)
    return await _unread_count(db, where=where, params=params, category=category)


@router.patch("/notifications/{notification_id}/read", response_model=MarkReadOut)
async def mark_tenant_notification_read(
    notification_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> MarkReadOut:
    tenant_id = await _tenant_id(db, tenant_slug)
    where, params = _scope_predicate(auth, tenant_id)
    return await _mark_read(
        db,
        notification_id=_parse_notification_id(notification_id),
        where=where,
        params=params,
    )


@router.post("/notifications/read-all", response_model=UnreadCountOut)
async def mark_all_tenant_notifications_read(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> UnreadCountOut:
    tenant_id = await _tenant_id(db, tenant_slug)
    where, params = _scope_predicate(auth, tenant_id)
    return await _mark_all_read(db, where=where, params=params)


@router.post("/notifications/archive-read", response_model=ArchiveOut)
async def archive_read_tenant_notifications(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ArchiveOut:
    tenant_id = await _tenant_id(db, tenant_slug)
    where, params = _scope_predicate(auth, tenant_id)
    return await _archive_read(db, where=where, params=params)


@router.get(
    "/notifications/{notification_id}/dispatch-preview",
    response_model=DispatchPreviewOut,
)
async def tenant_notification_dispatch_preview(
    notification_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    locale: Literal["ar", "en"] = Query(default="ar"),
) -> DispatchPreviewOut:
    tenant_id = await _tenant_id(db, tenant_slug)
    where, params = _scope_predicate(auth, tenant_id)
    return await _dispatch_preview(
        db,
        notification_id=_parse_notification_id(notification_id),
        where=where,
        params=params,
        locale=locale,
    )


@router.get("/admin/notifications", response_model=list[NotificationOut])
async def list_admin_notifications(
    db: Annotated[AsyncSession, Depends(get_db)],
    _: Annotated[AuthVerifyOut, Depends(require_admin_token)],
    tenant_slug: str | None = Query(default=None),
    category: str | None = Query(default=None, max_length=48),
    limit: int = Query(default=50, ge=1, le=200),
) -> list[NotificationOut]:
    where, params = await _admin_notification_predicate(db, tenant_slug)
    return await _list_notifications(db, where=where, params=params, category=category, limit=limit)


@router.get("/admin/notifications/unread-count", response_model=UnreadCountOut)
async def admin_unread_notification_count(
    db: Annotated[AsyncSession, Depends(get_db)],
    _: Annotated[AuthVerifyOut, Depends(require_admin_token)],
    tenant_slug: str | None = Query(default=None),
    category: str | None = Query(default=None, max_length=48),
) -> UnreadCountOut:
    where, params = await _admin_notification_predicate(db, tenant_slug)
    return await _unread_count(db, where=where, params=params, category=category)


@router.patch("/admin/notifications/{notification_id}/read", response_model=MarkReadOut)
async def mark_admin_notification_read(
    notification_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    _: Annotated[AuthVerifyOut, Depends(require_admin_token)],
) -> MarkReadOut:
    return await _mark_read(
        db,
        notification_id=_parse_notification_id(notification_id),
        where="n.recipient_scope = 'admin'",
        params={},
    )


@router.post("/admin/notifications/read-all", response_model=UnreadCountOut)
async def mark_all_admin_notifications_read(
    db: Annotated[AsyncSession, Depends(get_db)],
    _: Annotated[AuthVerifyOut, Depends(require_admin_token)],
    tenant_slug: str | None = Query(default=None),
) -> UnreadCountOut:
    where, params = await _admin_notification_predicate(db, tenant_slug)
    return await _mark_all_read(db, where=where, params=params)


@router.post("/admin/notifications/archive-read", response_model=ArchiveOut)
async def archive_read_admin_notifications(
    db: Annotated[AsyncSession, Depends(get_db)],
    _: Annotated[AuthVerifyOut, Depends(require_admin_token)],
    tenant_slug: str | None = Query(default=None),
) -> ArchiveOut:
    where, params = await _admin_notification_predicate(db, tenant_slug)
    return await _archive_read(db, where=where, params=params)


@router.get(
    "/admin/notifications/{notification_id}/dispatch-preview",
    response_model=DispatchPreviewOut,
)
async def admin_notification_dispatch_preview(
    notification_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    _: Annotated[AuthVerifyOut, Depends(require_admin_token)],
    locale: Literal["ar", "en"] = Query(default="ar"),
) -> DispatchPreviewOut:
    return await _dispatch_preview(
        db,
        notification_id=_parse_notification_id(notification_id),
        where="n.recipient_scope = 'admin'",
        params={},
        locale=locale,
    )


async def _portal_context(
    order_id: str,
    tenant_slug: str,
    access_token: str | None,
    db: AsyncSession,
) -> Mapping[str, object]:
    return await _public_order_for_token(order_id, tenant_slug, access_token, db)


def _portal_where(order_id: str, tenant_id: object) -> tuple[str, dict[str, object]]:
    return (
        "n.tenant_id = :tenant_id AND n.recipient_scope IN ('portal', 'client') "
        "AND n.entity_type = 'order' AND n.entity_id = :order_id",
        {"tenant_id": tenant_id, "order_id": order_id},
    )


async def _portal_client_scope(
    db: AsyncSession,
    *,
    x_tenant_slug: str | None,
    tenant_slug_query: str | None,
    authorization: str | None,
) -> tuple[str, dict[str, object]]:
    raw_slug = (x_tenant_slug or tenant_slug_query or "").strip()
    if not raw_slug:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="X-Tenant-Slug header or tenant_slug query parameter is required",
        )
    client_row, store = await _portal_session(raw_slug, db, authorization)
    tenant_id = await _tenant_id(db, store)
    return (
        "n.tenant_id = :tenant_id AND n.recipient_scope IN ('client', 'portal') "
        "AND (n.portal_client_id = :client_id OR ("
        "n.entity_type = 'order' AND n.entity_id IN ("
        "SELECT id::text FROM orders WHERE tenant_id = :tenant_id AND portal_client_id = :client_id"
        ")))",
        {"tenant_id": tenant_id, "client_id": client_row["id"]},
    )


@router.get("/portal/notifications", response_model=list[NotificationOut])
async def list_portal_client_notifications(
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
    tenant_slug: str | None = Query(default=None),
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
    category: str | None = Query(default=None, max_length=48),
    limit: int = Query(default=50, ge=1, le=200),
) -> list[NotificationOut]:
    where, params = await _portal_client_scope(
        db, x_tenant_slug=x_tenant_slug, tenant_slug_query=tenant_slug, authorization=authorization
    )
    return await _list_notifications(db, where=where, params=params, category=category, limit=limit)


@router.get("/portal/notifications/unread-count", response_model=UnreadCountOut)
async def portal_client_unread_notification_count(
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
    tenant_slug: str | None = Query(default=None),
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
    category: str | None = Query(default=None, max_length=48),
) -> UnreadCountOut:
    where, params = await _portal_client_scope(
        db, x_tenant_slug=x_tenant_slug, tenant_slug_query=tenant_slug, authorization=authorization
    )
    return await _unread_count(db, where=where, params=params, category=category)


@router.patch("/portal/notifications/{notification_id}/read", response_model=MarkReadOut)
async def mark_portal_client_notification_read(
    notification_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
    tenant_slug: str | None = Query(default=None),
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
) -> MarkReadOut:
    where, params = await _portal_client_scope(
        db, x_tenant_slug=x_tenant_slug, tenant_slug_query=tenant_slug, authorization=authorization
    )
    return await _mark_read(
        db,
        notification_id=_parse_notification_id(notification_id),
        where=where,
        params=params,
    )


@router.post("/portal/notifications/read-all", response_model=UnreadCountOut)
async def mark_all_portal_client_notifications_read(
    db: Annotated[AsyncSession, Depends(get_db)],
    x_tenant_slug: Annotated[str | None, Header(alias="X-Tenant-Slug")] = None,
    tenant_slug: str | None = Query(default=None),
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
) -> UnreadCountOut:
    where, params = await _portal_client_scope(
        db, x_tenant_slug=x_tenant_slug, tenant_slug_query=tenant_slug, authorization=authorization
    )
    return await _mark_all_read(db, where=where, params=params)


@router.get("/public/portal/orders/{order_id}/notifications", response_model=list[NotificationOut])
async def list_portal_order_notifications(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
    limit: int = Query(default=50, ge=1, le=100),
) -> list[NotificationOut]:
    order = await _portal_context(order_id, tenant_slug, x_portal_access_token, db)
    where, params = _portal_where(order_id, order["tenant_id"])
    return await _list_notifications(db, where=where, params=params, category=None, limit=limit)


@router.get(
    "/public/portal/orders/{order_id}/notifications/unread-count",
    response_model=UnreadCountOut,
)
async def portal_order_unread_notification_count(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
) -> UnreadCountOut:
    order = await _portal_context(order_id, tenant_slug, x_portal_access_token, db)
    where, params = _portal_where(order_id, order["tenant_id"])
    return await _unread_count(db, where=where, params=params, category=None)


@router.patch(
    "/public/portal/orders/{order_id}/notifications/{notification_id}/read",
    response_model=MarkReadOut,
)
async def mark_portal_order_notification_read(
    order_id: str,
    notification_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
) -> MarkReadOut:
    order = await _portal_context(order_id, tenant_slug, x_portal_access_token, db)
    where, params = _portal_where(order_id, order["tenant_id"])
    return await _mark_read(
        db,
        notification_id=_parse_notification_id(notification_id),
        where=where,
        params=params,
    )


@router.post(
    "/public/portal/orders/{order_id}/notifications/read-all",
    response_model=UnreadCountOut,
)
async def mark_all_portal_order_notifications_read(
    order_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
) -> UnreadCountOut:
    order = await _portal_context(order_id, tenant_slug, x_portal_access_token, db)
    where, params = _portal_where(order_id, order["tenant_id"])
    return await _mark_all_read(db, where=where, params=params)


@router.get(
    "/public/portal/orders/{order_id}/notifications/{notification_id}/dispatch-preview",
    response_model=DispatchPreviewOut,
)
async def portal_notification_dispatch_preview(
    order_id: str,
    notification_id: str,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_portal_access_token: Annotated[str | None, Header(alias="X-Portal-Access-Token")] = None,
    locale: Literal["ar", "en"] = Query(default="ar"),
) -> DispatchPreviewOut:
    order = await _portal_context(order_id, tenant_slug, x_portal_access_token, db)
    where, params = _portal_where(order_id, order["tenant_id"])
    return await _dispatch_preview(
        db,
        notification_id=_parse_notification_id(notification_id),
        where=where,
        params=params,
        locale=locale,
    )
