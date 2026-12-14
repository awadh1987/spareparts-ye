from __future__ import annotations

import hashlib
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.router import StoreConnectionRouter, StoreUnavailableError
from app.store_rbac import ROLE_PERMISSIONS as _SHARED_ROLE_PERMISSIONS
from app.store_rbac import ROLE_RANK, effective_permissions

# ruff: noqa: B008

# Re-exported for backwards compatibility; the catalog lives in app.store_rbac.
ROLE_PERMISSIONS = _SHARED_ROLE_PERMISSIONS


def platform_factory(request: Request) -> async_sessionmaker[AsyncSession]:
    factory = getattr(request.app.state, "platform_session_factory", None)
    if factory is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Platform database is not configured"
        )
    return factory


def store_router(request: Request) -> StoreConnectionRouter:
    router = getattr(request.app.state, "store_connection_router", None)
    if router is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Isolated store routing is not configured"
        )
    return router


async def require_platform_user(
    request: Request,
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
    factory: async_sessionmaker[AsyncSession] = Depends(platform_factory),
) -> UUID:
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Platform bearer session required")
    token_hash = hashlib.sha256(token.strip().encode()).hexdigest()
    async with factory() as db:
        row = (
            await db.execute(
                text("""
                  SELECT s.user_id FROM platform_user_sessions s
                  JOIN platform_users u ON u.user_id=s.user_id
                  WHERE s.token_hash=:token_hash AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_active
                """),
                {"token_hash": token_hash},
            )
        ).first()
    if not row:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Platform session is invalid or expired")
    return row[0]


async def require_platform_admin(
    user_id: UUID = Depends(require_platform_user),
    factory: async_sessionmaker[AsyncSession] = Depends(platform_factory),
) -> UUID:
    async with factory() as db:
        role = await db.scalar(
            text("SELECT platform_role FROM platform_users WHERE user_id=:id"), {"id": user_id}
        )
    if role not in {"PLATFORM_ADMIN", "OPS_SUPPORT", "FINANCE_ADMIN"}:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Platform administrator role required")
    return user_id


async def resolve_store_uuid(db: AsyncSession, store_ref: str) -> UUID:
    cleaned = store_ref.strip()
    try:
        return UUID(cleaned)
    except ValueError:
        pass
    resolved = await db.scalar(
        text("SELECT store_id FROM stores WHERE lower(slug) = lower(:slug) LIMIT 1"),
        {"slug": cleaned},
    )
    if resolved is None:
        resolved = await db.scalar(
            text("SELECT id FROM tenants WHERE lower(slug) = lower(:slug) LIMIT 1"),
            {"slug": cleaned},
        )
    if resolved is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Store not found")
    return resolved


def store_membership(required_permission: str | None = None, *, allow_slug: bool = False):
    async def _resolve_membership(
        store_ref: str,
        user_id: UUID,
        factory: async_sessionmaker[AsyncSession],
    ) -> dict[str, object]:
        async with factory() as db:
            resolved_store_id = await resolve_store_uuid(db, store_ref)
            row = (
                await db.execute(
                    text("""
                      SELECT role_code, permissions FROM store_memberships
                      WHERE store_id=:store_id AND user_id=:user_id AND is_active
                    """),
                    {"store_id": resolved_store_id, "user_id": user_id},
                )
            ).all()
            if not row:
                platform_role = await db.scalar(
                    text("SELECT platform_role FROM platform_users WHERE user_id=:id AND is_active"),
                    {"id": user_id},
                )
                if platform_role == "PLATFORM_ADMIN":
                    row = [("STORE_OWNER", [])]
        if not row:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Active store membership required")
        # Deterministic primary role (highest privilege) + union of every active grant.
        ordered = sorted(row, key=lambda r: ROLE_RANK.get(r[0], 99))
        role = ordered[0][0]
        permissions: set[str] = set()
        for role_code, custom in ordered:
            permissions |= effective_permissions(role_code, custom if isinstance(custom, list) else [])
        if required_permission and required_permission not in permissions:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Store permission denied")
        return {
            "user_id": user_id,
            "store_id": resolved_store_id,
            "role_code": role,
            "permissions": sorted(permissions),
        }

    if allow_slug:
        async def dependency_slug(
            store_id: str,
            user_id: UUID = Depends(require_platform_user),
            factory: async_sessionmaker[AsyncSession] = Depends(platform_factory),
        ) -> dict[str, object]:
            return await _resolve_membership(store_id, user_id, factory)

        return dependency_slug

    async def dependency(
        store_id: UUID,
        user_id: UUID = Depends(require_platform_user),
        factory: async_sessionmaker[AsyncSession] = Depends(platform_factory),
    ) -> dict[str, object]:
        return await _resolve_membership(str(store_id), user_id, factory)

    return dependency


async def enforce_store_writable(
    router: StoreConnectionRouter,
    store_id: UUID,
    *,
    check_period: bool = False,
    actor_id: UUID | None = None,
    actor_role: str | None = None,
) -> None:
    conflict: tuple[int, str] | None = None
    async with router.store_session(store_id) as (db, store_status):
        if store_status != "ACTIVE":
            conflict = (status.HTTP_409_CONFLICT, "Store is read-only")
        else:
            row = (
                await db.execute(text("SELECT is_write_locked FROM store_settings LIMIT 1"))
            ).first()
            if not row:
                raise StoreUnavailableError("Store settings are not initialized")
            if row[0]:
                conflict = (status.HTTP_409_CONFLICT, "Store writes are locked")
        period_code = None
        if not conflict and check_period:
            period_code = await db.scalar(text("SELECT to_char(current_date,'YYYY-MM')"))
            closed = await db.scalar(
                text("SELECT is_closed FROM period_locks WHERE period_code=:period"),
                {"period": period_code},
            )
            if closed:
                conflict = (status.HTTP_409_CONFLICT, f"accounting_period_locked:{period_code}")
        if conflict and actor_id:
            await write_store_audit(
                db,
                actor_id=actor_id,
                actor_role=actor_role or "UNKNOWN",
                action="STORE_WRITE_REJECTED",
                target_type="store",
                target_id=str(store_id),
                metadata={"reason": conflict[1], "period_code": period_code},
            )
    if conflict:
        if conflict[1].startswith("accounting_period_locked:"):
            raise HTTPException(
                conflict[0],
                {"code": "accounting_period_locked", "period_code": conflict[1].split(":", 1)[1]},
            )
        raise HTTPException(conflict[0], conflict[1])


async def write_store_audit(
    db: AsyncSession,
    *,
    actor_id: UUID,
    actor_role: str,
    action: str,
    target_type: str,
    target_id: str | None = None,
    metadata: dict[str, object] | None = None,
) -> None:
    await db.execute(
        text("""
          INSERT INTO store_audit_logs(actor_user_id,actor_role,action_code,target_type,target_id,metadata_json)
          VALUES (:actor,:role,:action,:target_type,:target_id,CAST(:metadata AS jsonb))
        """),
        {
            "actor": actor_id,
            "role": actor_role,
            "action": action,
            "target_type": target_type,
            "target_id": target_id,
            "metadata": __import__("json").dumps(metadata or {}, separators=(",", ":")),
        },
    )


async def write_platform_audit(
    db: AsyncSession,
    *,
    actor_id: UUID | None,
    actor_role: str,
    action: str,
    target_type: str,
    target_id: str | None = None,
    metadata: dict[str, object] | None = None,
) -> None:
    import json

    await db.execute(
        text("""
          INSERT INTO platform_audit_logs(actor_user_id,actor_role,action_code,target_type,target_id,metadata_json)
          VALUES (:actor,:role,:action,:target_type,:target_id,CAST(:metadata AS jsonb))
        """),
        {
            "actor": actor_id,
            "role": actor_role,
            "action": action,
            "target_type": target_type,
            "target_id": target_id,
            "metadata": json.dumps(metadata or {}, separators=(",", ":")),
        },
    )
