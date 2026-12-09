from __future__ import annotations

import json
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.governance_audit import write_governance_audit
from app.main import (
    AuthVerifyOut,
    get_db,
    require_admin_token,
    require_staff_token,
    require_tenant_id,
)
from app.media import validate_tenant_slug

router = APIRouter(prefix="/api/v1", tags=["governance"])


class GovernanceRequestIn(BaseModel):
    entity_type: Literal["part", "stock_adjustment", "order", "tenant", "plan", "payment"]
    entity_id: str | None = Field(default=None, max_length=128)
    requested_action: Literal[
        "create", "update", "adjust", "status_change", "plan_change", "payment_review"
    ]
    status: Literal["draft", "pending_approval"] = "pending_approval"
    payload: dict[str, object]


class GovernanceReviewIn(BaseModel):
    decision: Literal["approved", "rejected"]
    notes: str = Field(min_length=2, max_length=2000)


class GovernanceRequestOut(BaseModel):
    id: str
    tenant_slug: str | None
    entity_type: str
    entity_id: str | None
    requested_action: str
    payload: dict[str, object]
    status: str
    submitted_by: str
    submitted_at: str
    reviewed_by: str | None = None
    reviewed_at: str | None = None
    review_notes: str | None = None


class GovernanceAuditOut(BaseModel):
    id: str
    tenant_slug: str | None
    entity_type: str
    entity_id: str | None
    action: str
    actor: str
    notes: str | None = None
    details: dict[str, object]
    created_at: str


def _json_value(value: object) -> dict[str, object]:
    if isinstance(value, dict):
        return value
    if isinstance(value, str):
        decoded = json.loads(value)
        if isinstance(decoded, dict):
            return decoded
    return {}


def _request_out(row: Mapping[str, object]) -> GovernanceRequestOut:
    return GovernanceRequestOut(
        id=str(row["id"]),
        tenant_slug=row["tenant_slug"],
        entity_type=str(row["entity_type"]),
        entity_id=row["entity_id"],
        requested_action=str(row["requested_action"]),
        payload=_json_value(row["payload"]),
        status=str(row["status"]),
        submitted_by=str(row["submitted_by"]),
        submitted_at=str(row["submitted_at"]),
        reviewed_by=row["reviewed_by"],
        reviewed_at=str(row["reviewed_at"]) if row["reviewed_at"] else None,
        review_notes=row["review_notes"],
    )


@router.post(
    "/governance/requests",
    response_model=GovernanceRequestOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_governance_request(
    payload: GovernanceRequestIn,
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> GovernanceRequestOut:
    safe_tenant = validate_tenant_slug(tenant_slug)
    tenant = (
        (
            await db.execute(
                text("SELECT id FROM tenants WHERE slug = :slug AND is_active = TRUE"),
                {"slug": safe_tenant},
            )
        )
        .mappings()
        .first()
    )
    if not tenant:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tenant not found")

    request_id = uuid.uuid4()
    actor = "platform_admin" if auth.is_admin else "tenant_staff"
    row = (
        (
            await db.execute(
                text(
                    """
                INSERT INTO governance_requests
                    (id, tenant_id, entity_type, entity_id, requested_action, payload,
                     status, submitted_by)
                VALUES
                    (:id, :tenant_id, :entity_type, :entity_id, :requested_action,
                     CAST(:payload AS JSON), :status, :submitted_by)
                RETURNING id::text AS id, entity_type, entity_id, requested_action, payload,
                          status, submitted_by,
                          to_char(submitted_at AT TIME ZONE 'UTC',
                                  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
                          reviewed_by, reviewed_at, review_notes
                """
                ),
                {
                    "id": request_id,
                    "tenant_id": tenant["id"],
                    "entity_type": payload.entity_type,
                    "entity_id": payload.entity_id,
                    "requested_action": payload.requested_action,
                    "payload": json.dumps(payload.payload),
                    "status": payload.status,
                    "submitted_by": actor,
                },
            )
        )
        .mappings()
        .one()
    )
    await write_governance_audit(
        db,
        tenant_id=tenant["id"],
        entity_type=payload.entity_type,
        entity_id=payload.entity_id or str(request_id),
        action="draft_saved" if payload.status == "draft" else "submitted_for_approval",
        actor=actor,
        notes=None,
        details={"request_id": str(request_id), "requested_action": payload.requested_action},
    )
    await db.commit()
    return _request_out({**row, "tenant_slug": safe_tenant})


@router.get("/governance/requests", response_model=list[GovernanceRequestOut])
async def list_tenant_governance_requests(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    _: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    db: Annotated[AsyncSession, Depends(get_db)],
    status_filter: str | None = Query(default=None, alias="status"),
) -> list[GovernanceRequestOut]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    if status_filter and status_filter not in {
        "draft",
        "pending_approval",
        "approved",
        "rejected",
    }:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid status")
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT r.id::text AS id, t.slug AS tenant_slug, r.entity_type, r.entity_id,
                       r.requested_action, r.payload, r.status, r.submitted_by,
                       to_char(r.submitted_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
                       r.reviewed_by,
                       to_char(r.reviewed_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at,
                       r.review_notes
                FROM governance_requests r
                JOIN tenants t ON t.id = r.tenant_id
                WHERE t.slug = :tenant_slug
                  AND (CAST(:status AS TEXT) IS NULL OR r.status = :status)
                ORDER BY r.submitted_at DESC
                LIMIT 200
                """
                ),
                {"tenant_slug": safe_tenant, "status": status_filter},
            )
        )
        .mappings()
        .all()
    )
    return [_request_out(row) for row in rows]


@router.get(
    "/admin/governance/requests",
    response_model=list[GovernanceRequestOut],
    dependencies=[Depends(require_admin_token)],
)
async def list_platform_governance_requests(
    db: Annotated[AsyncSession, Depends(get_db)],
    status_filter: str | None = Query(default="pending_approval", alias="status"),
    tenant_slug: str | None = Query(default=None),
) -> list[GovernanceRequestOut]:
    if status_filter and status_filter not in {
        "draft",
        "pending_approval",
        "approved",
        "rejected",
    }:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid status")
    safe_tenant = validate_tenant_slug(tenant_slug) if tenant_slug else None
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT r.id::text AS id, t.slug AS tenant_slug, r.entity_type, r.entity_id,
                       r.requested_action, r.payload, r.status, r.submitted_by,
                       to_char(r.submitted_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
                       r.reviewed_by,
                       to_char(r.reviewed_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at,
                       r.review_notes
                FROM governance_requests r
                LEFT JOIN tenants t ON t.id = r.tenant_id
                WHERE (CAST(:status AS TEXT) IS NULL OR r.status = :status)
                  AND (CAST(:tenant_slug AS TEXT) IS NULL OR t.slug = :tenant_slug)
                ORDER BY r.submitted_at DESC
                LIMIT 500
                """
                ),
                {"status": status_filter, "tenant_slug": safe_tenant},
            )
        )
        .mappings()
        .all()
    )
    return [_request_out(row) for row in rows]


@router.post(
    "/admin/governance/requests/{request_id}/review",
    response_model=GovernanceRequestOut,
    dependencies=[Depends(require_admin_token)],
)
async def review_governance_request(
    request_id: str,
    payload: GovernanceReviewIn,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[AuthVerifyOut, Depends(require_admin_token)],
) -> GovernanceRequestOut:
    try:
        parsed_id = uuid.UUID(request_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid request ID"
        ) from exc

    now = datetime.now(UTC)
    row = (
        (
            await db.execute(
                text(
                    """
                UPDATE governance_requests
                SET status = :decision, reviewed_by = :reviewed_by,
                    reviewed_at = :reviewed_at, review_notes = :review_notes
                WHERE id = :id AND status = 'pending_approval'
                RETURNING id::text AS id, tenant_id, entity_type, entity_id, requested_action,
                          payload, status, submitted_by,
                          to_char(submitted_at AT TIME ZONE 'UTC',
                                  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
                          reviewed_by,
                          to_char(reviewed_at AT TIME ZONE 'UTC',
                                  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at,
                          review_notes
                """
                ),
                {
                    "decision": payload.decision,
                    "reviewed_by": "platform_admin",
                    "reviewed_at": now,
                    "review_notes": payload.notes.strip(),
                    "id": parsed_id,
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Request is not awaiting approval",
        )
    tenant_slug = (
        await db.execute(text("SELECT slug FROM tenants WHERE id = :id"), {"id": row["tenant_id"]})
    ).scalar_one_or_none()
    await write_governance_audit(
        db,
        tenant_id=row["tenant_id"],
        entity_type=str(row["entity_type"]),
        entity_id=row["entity_id"] or str(row["id"]),
        action=str(row["status"]),
        actor="platform_admin" if auth.is_admin else auth.role,
        notes=payload.notes.strip(),
        details={"request_id": str(row["id"]), "requested_action": row["requested_action"]},
    )
    await db.commit()
    return _request_out({**row, "tenant_slug": tenant_slug})


@router.get("/governance/audit", response_model=list[GovernanceAuditOut])
async def list_governance_audit(
    tenant_slug: Annotated[str, Depends(require_tenant_id)],
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[AuthVerifyOut, Depends(require_staff_token)],
    entity_type: str | None = Query(default=None, max_length=48),
    action: str | None = Query(default=None, max_length=48),
    limit: int = Query(default=100, ge=1, le=500),
) -> list[GovernanceAuditOut]:
    safe_tenant = validate_tenant_slug(tenant_slug)
    rows = (
        (
            await db.execute(
                text(
                    """
                SELECT a.id::text AS id, t.slug AS tenant_slug, a.entity_type, a.entity_id,
                       a.action, a.actor, a.notes, a.details,
                       to_char(a.created_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
                FROM governance_audit_log a
                LEFT JOIN tenants t ON t.id = a.tenant_id
                WHERE (:is_admin = TRUE OR t.slug = :tenant_slug)
                  AND (CAST(:entity_type AS TEXT) IS NULL OR a.entity_type = :entity_type)
                  AND (CAST(:action AS TEXT) IS NULL OR a.action = :action)
                ORDER BY a.created_at DESC
                LIMIT :limit
                """
                ),
                {
                    "is_admin": auth.is_admin,
                    "tenant_slug": safe_tenant,
                    "entity_type": entity_type,
                    "action": action,
                    "limit": limit,
                },
            )
        )
        .mappings()
        .all()
    )
    return [
        GovernanceAuditOut(
            id=str(row["id"]),
            tenant_slug=row["tenant_slug"],
            entity_type=str(row["entity_type"]),
            entity_id=row["entity_id"],
            action=str(row["action"]),
            actor=str(row["actor"]),
            notes=row["notes"],
            details=_json_value(row["details"]),
            created_at=str(row["created_at"]),
        )
        for row in rows
    ]
