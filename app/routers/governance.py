from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.governance_audit import write_governance_audit
from app.governance_execution import execute_governance_payload
from app.main import (
    AuthVerifyOut,
    get_db,
    require_admin_token,
    require_staff_token,
    require_tenant_id,
)
from app.media import validate_tenant_slug
from app.notifications import notify_governance_reviewed, notify_governance_submitted

router = APIRouter(prefix="/api/v1", tags=["governance"])
logger = logging.getLogger(__name__)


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
    execution_status: str | None = None
    execution_result: dict[str, object] | None = None
    execution_attempted_at: str | None = None
    executed_at: str | None = None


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
        execution_status=row.get("execution_status"),
        execution_result=(
            _json_value(row["execution_result"]) if row.get("execution_result") else None
        ),
        execution_attempted_at=(
            str(row["execution_attempted_at"]) if row.get("execution_attempted_at") else None
        ),
        executed_at=str(row["executed_at"]) if row.get("executed_at") else None,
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
    actor = auth.actor_id if auth.auth_source == "session" else ("platform_admin" if auth.is_admin else "tenant_staff")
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
                          reviewed_by, reviewed_at, review_notes, execution_status,
                          execution_result,
                          to_char(execution_attempted_at AT TIME ZONE 'UTC',
                                  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS execution_attempted_at,
                          to_char(executed_at AT TIME ZONE 'UTC',
                                  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS executed_at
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
    if payload.status == "pending_approval":
        await notify_governance_submitted(
            db,
            tenant_id=tenant["id"],
            entity_type=payload.entity_type,
            entity_id=payload.entity_id,
            request_id=request_id,
            requested_action=payload.requested_action,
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
                       r.review_notes, r.execution_status, r.execution_result,
                       to_char(r.execution_attempted_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS execution_attempted_at,
                       to_char(r.executed_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS executed_at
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
                       r.review_notes, r.execution_status, r.execution_result,
                       to_char(r.execution_attempted_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS execution_attempted_at,
                       to_char(r.executed_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS executed_at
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
                SELECT r.id, r.tenant_id, t.slug AS tenant_slug, r.entity_type,
                       r.entity_id, r.requested_action, r.payload, r.status, r.submitted_by,
                       to_char(r.submitted_at AT TIME ZONE 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
                       r.reviewed_by, r.reviewed_at, r.review_notes, r.execution_status,
                       r.execution_result, r.execution_attempted_at, r.executed_at
                FROM governance_requests r
                LEFT JOIN tenants t ON t.id = r.tenant_id
                WHERE r.id = :id
                FOR UPDATE OF r
                """
                ),
                {"id": parsed_id},
            )
        )
        .mappings()
        .first()
    )
    if not row or row["status"] != "pending_approval":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Request is not awaiting approval",
        )
    actor = auth.actor_id if auth.auth_source == "session" else ("platform_admin" if auth.is_admin else auth.role)
    if actor == str(row["submitted_by"] or ""):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Maker-Checker Segregation of Duties violation: reviewer must differ from submitter",
        )
    review_notes = payload.notes.strip()
    if payload.decision == "rejected":
        reviewed = (
            (
                await db.execute(
                    text(
                        """
                        UPDATE governance_requests
                        SET status = 'rejected', reviewed_by = :reviewed_by,
                            reviewed_at = :reviewed_at, review_notes = :review_notes
                        WHERE id = :id AND status = 'pending_approval'
                        RETURNING status, reviewed_by,
                                  to_char(reviewed_at AT TIME ZONE 'UTC',
                                          'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at
                        """
                    ),
                    {
                        "reviewed_by": actor,
                        "reviewed_at": now,
                        "review_notes": review_notes,
                        "id": parsed_id,
                    },
                )
            )
            .mappings()
            .one()
        )
        await write_governance_audit(
            db,
            tenant_id=row["tenant_id"],
            entity_type=str(row["entity_type"]),
            entity_id=row["entity_id"] or str(row["id"]),
            action="rejected",
            actor=actor,
            notes=review_notes,
            details={"request_id": str(row["id"]), "requested_action": row["requested_action"]},
        )
        await notify_governance_reviewed(
            db,
            tenant_id=row["tenant_id"],
            entity_type=str(row["entity_type"]),
            entity_id=row["entity_id"],
            request_id=row["id"],
            decision="rejected",
        )
        await db.commit()
        return _request_out({**row, **reviewed})

    try:
        async with db.begin_nested():
            execution_result = await execute_governance_payload(
                db,
                tenant_id=row["tenant_id"],
                tenant_slug=row["tenant_slug"],
                entity_type=str(row["entity_type"]),
                entity_id=row["entity_id"],
                requested_action=str(row["requested_action"]),
                payload=_json_value(row["payload"]),
                actor=actor,
            )
            reviewed = (
                (
                    await db.execute(
                        text(
                            """
                            UPDATE governance_requests
                            SET status = 'approved', reviewed_by = :reviewed_by,
                                reviewed_at = :reviewed_at, review_notes = :review_notes,
                                execution_status = 'succeeded',
                                execution_result = CAST(:execution_result AS JSON),
                                execution_attempted_at = :reviewed_at, executed_at = :reviewed_at
                            WHERE id = :id AND status = 'pending_approval'
                            RETURNING status, reviewed_by,
                                      to_char(reviewed_at AT TIME ZONE 'UTC',
                                              'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at,
                                      execution_status, execution_result,
                                      to_char(execution_attempted_at AT TIME ZONE 'UTC',
                                              'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                                          AS execution_attempted_at,
                                      to_char(executed_at AT TIME ZONE 'UTC',
                                              'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS executed_at
                            """
                        ),
                        {
                            "reviewed_by": actor,
                            "reviewed_at": now,
                            "review_notes": review_notes,
                            "execution_result": json.dumps(execution_result),
                            "id": parsed_id,
                        },
                    )
                )
                .mappings()
                .one()
            )
            await write_governance_audit(
                db,
                tenant_id=row["tenant_id"],
                entity_type=str(row["entity_type"]),
                entity_id=row["entity_id"] or str(row["id"]),
                action="approved",
                actor=actor,
                notes=review_notes,
                details={
                    "request_id": str(row["id"]),
                    "requested_action": row["requested_action"],
                    "execution_status": "succeeded",
                    "execution_result": execution_result,
                },
            )
            await notify_governance_reviewed(
                db,
                tenant_id=row["tenant_id"],
                entity_type=str(row["entity_type"]),
                entity_id=row["entity_id"],
                request_id=row["id"],
                decision="approved",
            )
    except HTTPException as exc:
        error_result: dict[str, object] = {
            "status": "failed",
            "message": str(exc.detail),
        }
        await _record_execution_failure(db, row, actor, review_notes, now, error_result)
        raise HTTPException(
            status_code=exc.status_code,
            detail={"execution_status": "failed", "error": exc.detail},
        ) from exc
    except SQLAlchemyError as exc:
        logger.exception("Governance payload execution failed for request %s", request_id)
        error_result = {
            "status": "failed",
            "message": "Database rejected the proposed change",
        }
        await _record_execution_failure(db, row, actor, review_notes, now, error_result)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"execution_status": "failed", "error": error_result["message"]},
        ) from exc
    await db.commit()
    return _request_out({**row, **reviewed, "execution_result": execution_result})


async def _record_execution_failure(
    db: AsyncSession,
    row: Mapping[str, object],
    actor: str,
    review_notes: str,
    attempted_at: datetime,
    result: dict[str, object],
) -> None:
    await db.execute(
        text(
            """
            UPDATE governance_requests
            SET execution_status = 'failed',
                execution_result = CAST(:result AS JSON),
                execution_attempted_at = :attempted_at
            WHERE id = :id AND status = 'pending_approval'
            """
        ),
        {"result": json.dumps(result), "attempted_at": attempted_at, "id": row["id"]},
    )
    await write_governance_audit(
        db,
        tenant_id=row["tenant_id"],
        entity_type=str(row["entity_type"]),
        entity_id=row["entity_id"] or str(row["id"]),
        action="execution_failed",
        actor=actor,
        notes=review_notes,
        details={
            "request_id": str(row["id"]),
            "requested_action": row["requested_action"],
            "execution_status": "failed",
            "execution_result": result,
        },
    )
    await db.commit()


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
