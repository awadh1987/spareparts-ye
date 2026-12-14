from __future__ import annotations

import json
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import text

from app.db.router import StoreUnavailableError
from app.isolated.context import (
    platform_factory,
    require_platform_admin,
    store_membership,
    store_router,
    write_platform_audit,
)
from app.isolated.schemas import FleetMigrationIn, ProvisionStoreIn, RestoreStoreIn

# ruff: noqa: B008

router = APIRouter(prefix="/api/v1", tags=["isolated-workspace-admin"])


@router.get("/stores/{store_id}/workspace/context")
async def workspace_context(
    store_id: str,
    request: Request,
    membership=Depends(store_membership(allow_slug=True)),
    factory=Depends(platform_factory),
):
    resolved_store_id: UUID = membership["store_id"]
    async with factory() as db:
        row = (
            (
                await db.execute(
                    text(
                        "SELECT slug,status,lock_reason,provisioning_state,schema_version,currency_code,display_name FROM stores WHERE store_id=:id"
                    ),
                    {"id": resolved_store_id},
                )
            )
            .mappings()
            .first()
        )
        if not row:
            tenant_fallback = (
                (
                    await db.execute(
                        text(
                            "SELECT slug, name AS display_name, default_currency AS currency_code, is_active FROM tenants WHERE id = :id LIMIT 1"
                        ),
                        {"id": resolved_store_id},
                    )
                )
                .mappings()
                .first()
            )
            if tenant_fallback:
                row = {
                    "slug": tenant_fallback["slug"],
                    "status": "ACTIVE" if tenant_fallback["is_active"] else "SUSPENDED",
                    "lock_reason": None,
                    "provisioning_state": "SHARED",
                    "schema_version": "shared",
                    "currency_code": tenant_fallback["currency_code"] or "YER",
                    "display_name": tenant_fallback["display_name"],
                }
    if not row:
        raise HTTPException(404, "Store not found")
    try:
        async with store_router(request).store_session(resolved_store_id) as (store, _):
            settings = (
                await store.execute(
                    text("SELECT is_write_locked, lock_reason FROM store_settings LIMIT 1")
                )
            ).first()
            period = await store.scalar(text("SELECT to_char(current_date,'YYYY-MM')"))
            closed = (
                (
                    await store.execute(
                        text(
                            "SELECT period_code FROM period_locks WHERE is_closed ORDER BY period_code"
                        )
                    )
                )
                .scalars()
                .all()
            )
            sync = (
                await store.execute(
                    text(
                        "SELECT count(*) FILTER(WHERE status='PENDING'),max(created_at) FROM store_outbox_events"
                    )
                )
            ).first()
        is_locked = bool(settings[0]) or row["status"] != "ACTIVE"
        lock_reason = (settings[1] if settings else None) or row["lock_reason"]
        pending_count = int(sync[0] or 0)
        last_synced_at = sync[1].isoformat() if sync[1] else None
    except (StoreUnavailableError, ValueError):
        async with factory() as db:
            tenant_row = (
                (
                    await db.execute(
                        text(
                            "SELECT is_active, subscription_status FROM tenants WHERE id = :id OR slug = :slug LIMIT 1"
                        ),
                        {"id": resolved_store_id, "slug": row["slug"]},
                    )
                )
                .mappings()
                .first()
            )
            period = await db.scalar(text("SELECT to_char(current_date,'YYYY-MM')"))
            closed_rows = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT DISTINCT to_char(gs::date, 'YYYY-MM') AS ym
                            FROM accounting_periods p,
                                 generate_series(date_trunc('month', p.starts_on), date_trunc('month', p.ends_on), interval '1 month') gs
                            WHERE p.tenant_id = :id AND p.status IN ('locked', 'closed')
                            UNION
                            SELECT DISTINCT to_char(gs::date, 'YYYY-MM') AS ym
                            FROM fiscal_years fy,
                                 generate_series(date_trunc('month', fy.starts_on), date_trunc('month', fy.ends_on), interval '1 month') gs
                            WHERE fy.tenant_id = :id AND fy.status = 'closed'
                            ORDER BY 1
                            """
                        ),
                        {"id": resolved_store_id},
                    )
                )
                .scalars()
                .all()
            )
        closed = list(closed_rows)
        tenant_inactive = bool(tenant_row and not tenant_row["is_active"])
        is_locked = tenant_inactive or row["status"] != "ACTIVE"
        lock_reason = row["lock_reason"] or ("Store tenant is inactive" if tenant_inactive else None)
        pending_count = 0
        last_synced_at = None
    return {
        "storeId": str(resolved_store_id),
        "storeSlug": row["slug"],
        "storeName": row["display_name"],
        "baseCurrencyCode": row["currency_code"],
        "schemaVersion": row["schema_version"],
        "supportedCapabilities": [
            "procurement",
            "dispatch",
            "treasury",
            "rbac_backups",
            "rfq_inbox",
            "rma_inspection",
            "csv_import",
        ],
        "permissions": membership["permissions"],
        "isWriteLocked": is_locked,
        "lockReason": lock_reason,
        "activePeriodCode": period,
        "closedPeriodCodes": closed,
        "syncState": {
            "transport": "polling",
            "status": "locked" if is_locked else ("syncing" if pending_count > 0 else "synced"),
            "outboxPendingCount": pending_count,
            "lastSyncedAt": last_synced_at,
        },
    }


async def _queue_job(db, job_type, params, actor, store_id=None):
    job = uuid4()
    await db.execute(
        text(
            "INSERT INTO admin_async_jobs(job_id,job_type,target_store_id,status,params_json,initiated_by) VALUES (:id,:type,:store,'QUEUED',CAST(:params AS jsonb),:actor)"
        ),
        {
            "id": job,
            "type": job_type,
            "store": store_id,
            "params": json.dumps(params, default=str),
            "actor": actor,
        },
    )
    return job


@router.post("/admin/stores/provision", status_code=status.HTTP_202_ACCEPTED)
async def provision_store(
    payload: ProvisionStoreIn,
    user_id: UUID = Depends(require_platform_admin),
    factory=Depends(platform_factory),
):
    async with factory() as db:
        exists = await db.scalar(
            text("SELECT 1 FROM stores WHERE slug=:slug"), {"slug": payload.slug}
        )
        if exists:
            raise HTTPException(409, "Store slug already exists")
        store_id = uuid4()
        dbname = f"spmp_store_{payload.slug}"
        await db.execute(
            text(
                "INSERT INTO stores(store_id,slug,display_name,db_name,db_host,db_port,db_secret_ref,currency_code,status,provisioning_state) VALUES (:id,:slug,:name,:dbname,:host,:port,:secret,:currency,'PENDING','PROVISIONING')"
            ),
            {
                "id": store_id,
                "slug": payload.slug,
                "name": payload.display_name,
                "dbname": dbname,
                "host": payload.db_host,
                "port": payload.db_port,
                "secret": payload.db_secret_ref,
                "currency": payload.currency_code,
            },
        )
        await db.execute(
            text(
                "INSERT INTO store_memberships(user_id,store_id,role_code) VALUES (:user,:store,'STORE_OWNER')"
            ),
            {"user": payload.owner_user_id, "store": store_id},
        )
        job = await _queue_job(db, "STORE_PROVISION", payload.model_dump(), user_id, store_id)
        await write_platform_audit(
            db,
            actor_id=user_id,
            actor_role="PLATFORM_ADMIN",
            action="STORE_PROVISION_QUEUED",
            target_type="store",
            target_id=str(store_id),
            metadata={"job_id": str(job)},
        )
        await db.commit()
    return {"jobId": str(job), "storeId": str(store_id), "status": "QUEUED"}


@router.post("/admin/fleet-migrations", status_code=status.HTTP_202_ACCEPTED)
async def queue_fleet_migration(
    payload: FleetMigrationIn,
    user_id: UUID = Depends(require_platform_admin),
    factory=Depends(platform_factory),
):
    async with factory() as db:
        job = await _queue_job(db, "FLEET_MIGRATION", payload.model_dump(), user_id)
        for sid in payload.store_ids:
            await db.execute(
                text(
                    "INSERT INTO store_migration_runs(job_id,store_id,target_version,migration_phase,status) VALUES (:job,:store,'20261220_0002',:phase,'PENDING')"
                ),
                {"job": job, "store": sid, "phase": payload.phase},
            )
        await write_platform_audit(
            db,
            actor_id=user_id,
            actor_role="PLATFORM_ADMIN",
            action="FLEET_MIGRATION_QUEUED",
            target_type="job",
            target_id=str(job),
            metadata={"store_count": len(payload.store_ids), "phase": payload.phase},
        )
        await db.commit()
    return {"jobId": str(job), "status": "QUEUED", "storeCount": len(payload.store_ids)}


@router.post("/admin/stores/{store_id}/restore", status_code=status.HTTP_202_ACCEPTED)
async def queue_restore(
    store_id: UUID,
    payload: RestoreStoreIn,
    user_id: UUID = Depends(require_platform_admin),
    factory=Depends(platform_factory),
):
    async with factory() as db:
        backup = (
            await db.execute(
                text("SELECT schema_version,status FROM store_backups WHERE backup_id=:id"),
                {"id": payload.backup_id},
            )
        ).first()
        if not backup or backup[1] != "READY":
            raise HTTPException(404, "Ready backup not found")
        job = await _queue_job(
            db, "STORE_RESTORE", {"backup_id": str(payload.backup_id)}, user_id, store_id
        )
        await db.execute(
            text(
                "INSERT INTO store_restore_jobs(restore_job_id,store_id,source_backup_id,source_schema_version,target_schema_version,status) VALUES (:id,:store,:backup,:source,'20261220_0002','QUEUED')"
            ),
            {"id": job, "store": store_id, "backup": payload.backup_id, "source": backup[0]},
        )
        await write_platform_audit(
            db,
            actor_id=user_id,
            actor_role="PLATFORM_ADMIN",
            action="STORE_RESTORE_QUEUED",
            target_type="store",
            target_id=str(store_id),
            metadata={"job_id": str(job)},
        )
        await db.commit()
    return {"jobId": str(job), "status": "QUEUED"}


@router.get("/admin/jobs/{job_id}")
async def read_admin_job(
    job_id: UUID, user_id: UUID = Depends(require_platform_admin), factory=Depends(platform_factory)
):
    async with factory() as db:
        row = (
            (
                await db.execute(
                    text(
                        "SELECT job_id,job_type,target_store_id,status,progress_pct,params_json,result_json,error_message,created_at,started_at,finished_at FROM admin_async_jobs WHERE job_id=:id"
                    ),
                    {"id": job_id},
                )
            )
            .mappings()
            .first()
        )
    if not row:
        raise HTTPException(404, "Job not found")
    return dict(row)


@router.get("/admin/audit-logs")
async def list_platform_audit_logs(
    limit: int = 100,
    user_id: UUID = Depends(require_platform_admin),
    factory=Depends(platform_factory),
):
    async with factory() as db:
        rows = (
            (
                await db.execute(
                    text(
                        "SELECT audit_id,actor_user_id,actor_role,action_code,target_type,target_id,metadata_json,created_at FROM platform_audit_logs ORDER BY created_at DESC LIMIT :n"
                    ),
                    {"n": max(1, min(limit, 500))},
                )
            )
            .mappings()
            .all()
        )
    return [dict(row) for row in rows]
