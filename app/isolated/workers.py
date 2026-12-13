from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import text

from app.db.router import StoreUnavailableError

log = logging.getLogger(__name__)

_WARNED_UNPROVISIONED_STORES: set[UUID] = set()
_LOOPBACK_HOSTS = {"", "127.0.0.1", "localhost", "::1"}


async def is_isolated_topology_ready(platform_factory) -> bool:
    """Return True only if all isolated platform outbox/routing tables exist."""
    try:
        async with platform_factory() as platform:
            row = (
                await platform.execute(
                    text("""
                        SELECT
                            to_regclass('public.order_outbox_events') IS NOT NULL AS has_outbox,
                            to_regclass('public.store_event_dedup') IS NOT NULL AS has_dedup,
                            to_regclass('public.order_idempotency') IS NOT NULL AS has_idem,
                            to_regclass('public.fx_rates') IS NOT NULL AS has_fx,
                            to_regclass('public.admin_async_jobs') IS NOT NULL AS has_jobs,
                            EXISTS (
                                SELECT 1
                                FROM information_schema.columns
                                WHERE table_schema = 'public'
                                  AND table_name = 'rfq_requests'
                                  AND column_name = 'expires_at'
                            ) AS has_rfq_exp
                    """)
                )
            ).mappings().first()
            if not row:
                return False
            return bool(
                row["has_outbox"]
                and row["has_dedup"]
                and row["has_idem"]
                and row["has_fx"]
                and row["has_jobs"]
                and row["has_rfq_exp"]
            )
    except Exception:
        return False


async def _routable_ready_store_rows(
    platform, statuses: tuple[str, ...] = ("ACTIVE",)
) -> list[dict[str, object]]:
    rows = (
        (
            await platform.execute(
                text("""
                    SELECT s.store_id, s.slug, s.display_name, s.status, s.provisioning_state,
                           s.db_name, s.db_host,
                           EXISTS (SELECT 1 FROM pg_database d WHERE d.datname = s.db_name) AS local_db_exists
                    FROM stores s
                    WHERE s.provisioning_state = 'READY'
                      AND s.status = ANY(:statuses)
                """),
                {"statuses": list(statuses)},
            )
        )
        .mappings()
        .all()
    )
    ready: list[dict[str, object]] = []
    for row in rows:
        db_host = str(row.get("db_host") or "").strip().lower()
        if db_host in _LOOPBACK_HOSTS and not bool(row.get("local_db_exists")):
            sid = row["store_id"]
            if sid not in _WARNED_UNPROVISIONED_STORES:
                _WARNED_UNPROVISIONED_STORES.add(sid)
                log.warning(
                    "Skipping store %s (%s): isolated database %s is not provisioned on local PostgreSQL",
                    row["slug"],
                    sid,
                    row["db_name"],
                )
            continue
        ready.append(dict(row))
    return ready


async def consume_platform_events(platform_factory, store_router) -> int:
    processed = 0
    async with platform_factory() as platform:
        rows = (
            (
                await platform.execute(
                    text("""SELECT event_id,target_store_id,event_type,payload_json FROM order_outbox_events
            WHERE status='PENDING' AND target_store_id IS NOT NULL AND next_retry_at<=now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 50""")
                )
            )
            .mappings()
            .all()
        )
        for event in rows:
            try:
                store_id, payload = event["target_store_id"], event["payload_json"]
                delivery_status = "ACCEPTED"
                async with store_router.store_session(store_id) as (store, _):
                    seen = await store.scalar(
                        text("SELECT 1 FROM inbound_event_dedup WHERE event_id=:id"),
                        {"id": event["event_id"]},
                    )
                    if not seen and event["event_type"] == "SUB_ORDER_CREATED":
                        await store.execute(
                            text(
                                "INSERT INTO inbound_event_dedup(event_id,event_type) VALUES (:id,:type)"
                            ),
                            {"id": event["event_id"], "type": event["event_type"]},
                        )
                        await store.execute(
                            text("""INSERT INTO store_sub_orders(sub_order_id,parent_order_id,order_reference,buyer_user_id,currency_code,fx_rate_to_base,subtotal,period_code)
                            VALUES (:sid,:pid,:ref,:buyer,:currency,:fx,:subtotal,to_char(current_date,'YYYY-MM')) ON CONFLICT(sub_order_id) DO NOTHING"""),
                            {
                                "sid": payload["sub_order_id"],
                                "pid": payload["parent_order_id"],
                                "ref": payload["order_reference"],
                                "buyer": payload["buyer_user_id"],
                                "currency": payload["currency_code"],
                                "fx": payload["fx_rate_to_base"],
                                "subtotal": sum(
                                    (
                                        Decimal(x["unit_price"])
                                        + Decimal(str(x.get("core_deposit_amount", 0)))
                                    )
                                    * int(x["qty"])
                                    for x in payload["lines"]
                                ),
                            },
                        )
                        resolved_lines = []
                        for line in payload["lines"]:
                            inv = (
                                await store.execute(
                                    text(
                                        "SELECT store_part_id,stock_on_hand-stock_reserved AS available FROM store_inventory WHERE part_id=:part AND condition_grade=:grade FOR UPDATE"
                                    ),
                                    {
                                        "part": line["part_id"],
                                        "grade": line.get("condition_grade", "NEW_OEM"),
                                    },
                                )
                            ).first()
                            if not inv or inv[1] < int(line["qty"]):
                                delivery_status = "STORE_REJECTED"
                                break
                            resolved_lines.append((line, inv))
                        if delivery_status == "STORE_REJECTED":
                            await store.execute(
                                text(
                                    "UPDATE store_sub_orders SET status='STORE_REJECTED' WHERE sub_order_id=:id"
                                ),
                                {"id": payload["sub_order_id"]},
                            )
                        else:
                            for line, inv in resolved_lines:
                                await store.execute(
                                    text(
                                        "UPDATE store_inventory SET stock_reserved=stock_reserved+:qty WHERE store_part_id=:part"
                                    ),
                                    {"qty": line["qty"], "part": inv[0]},
                                )
                                await store.execute(
                                    text(
                                        "INSERT INTO store_outbox_events(aggregate_type,aggregate_id,event_type,payload_json) VALUES ('INVENTORY',:part,'INVENTORY_CHANGED',CAST(:body AS jsonb))"
                                    ),
                                    {
                                        "part": line["part_id"],
                                        "body": json.dumps(
                                            {
                                                "part_id": line["part_id"],
                                                "condition_grade": line.get(
                                                    "condition_grade", "NEW_OEM"
                                                ),
                                                "available_qty": max(
                                                    0, int(inv[1]) - int(line["qty"])
                                                ),
                                            }
                                        ),
                                    },
                                )
                                line_id = await store.scalar(
                                    text(
                                        "INSERT INTO sub_order_lines(sub_order_id,store_part_id,qty_ordered,unit_price,period_code) VALUES (:sid,:part,:qty,:price,to_char(current_date,'YYYY-MM')) ON CONFLICT(sub_order_id,store_part_id) DO UPDATE SET qty_ordered=EXCLUDED.qty_ordered RETURNING sub_order_line_id"
                                    ),
                                    {
                                        "sid": payload["sub_order_id"],
                                        "part": inv[0],
                                        "qty": line["qty"],
                                        "price": line["unit_price"],
                                    },
                                )
                                core_amount = Decimal(str(line.get("core_deposit_amount", 0)))
                                if core_amount > 0:
                                    fx = Decimal(str(payload["fx_rate_to_base"]))
                                    due_days = int(line.get("core_return_window_days") or 30)
                                    amount = (core_amount * int(line["qty"])).quantize(
                                        Decimal("0.01"), rounding=ROUND_HALF_UP
                                    )
                                    core_id = await store.scalar(
                                        text("""INSERT INTO core_deposit_records(sub_order_id,sub_order_line_id,buyer_user_id,store_part_id,qty_cores,core_deposit_amount,currency_code,base_currency_code,fx_rate_to_base,base_deposit_amount,return_due_at,period_code)
                                          VALUES (:sub,:line,:buyer,:part,:qty,:amount,:currency,'YER',:fx,round(CAST(:amount AS numeric)*CAST(:fx AS numeric),2),now()+(:days * interval '1 day'),to_char(current_date,'YYYY-MM')) ON CONFLICT(last_transition_idem_key) DO NOTHING RETURNING core_record_id"""),
                                        {
                                            "sub": payload["sub_order_id"],
                                            "line": line_id,
                                            "buyer": payload["buyer_user_id"],
                                            "part": inv[0],
                                            "qty": line["qty"],
                                            "amount": core_amount,
                                            "currency": payload["currency_code"],
                                            "fx": fx,
                                            "days": due_days,
                                        },
                                    )
                                    if core_id:
                                        for side, account in (
                                            ("DEBIT", "1000_CASH_RECEIVABLE"),
                                            ("CREDIT", "2110_CORE_DEPOSIT_LIABILITY"),
                                        ):
                                            await store.execute(
                                                text(
                                                    "INSERT INTO ledger_entries(entry_date,period_code,source_type,source_id,account_code,debit,credit,amount,currency_code,base_currency_code,fx_rate_to_base,base_amount,idempotency_key) VALUES (current_date,to_char(current_date,'YYYY-MM'),'CORE_DEPOSIT',:source,:account,:debit,:credit,:amount,:currency,'YER',:fx,round(CAST(:amount AS numeric)*CAST(:fx AS numeric),2),:idem)"
                                                ),
                                                {
                                                    "source": str(core_id),
                                                    "account": account,
                                                    "debit": amount if side == "DEBIT" else 0,
                                                    "credit": amount if side == "CREDIT" else 0,
                                                    "amount": amount,
                                                    "currency": payload["currency_code"],
                                                    "fx": fx,
                                                    "idem": f"core-sale:{core_id}:{side.lower()}",
                                                },
                                            )
                        if payload.get("rfq_id"):
                            await store.execute(
                                text(
                                    "UPDATE store_rfq_inbox SET status='ACCEPTED' WHERE rfq_id=:id"
                                ),
                                {"id": payload["rfq_id"]},
                            )
                    elif not seen and event["event_type"] in {"RFQ_CREATED", "RFQ_ACCEPTED"}:
                        await store.execute(
                            text(
                                "INSERT INTO inbound_event_dedup(event_id,event_type) VALUES (:id,:type)"
                            ),
                            {"id": event["event_id"], "type": event["event_type"]},
                        )
                        if event["event_type"] == "RFQ_CREATED":
                            await store.execute(
                                text(
                                    "INSERT INTO store_rfq_inbox(rfq_id,request_reference,request_json,expires_at) VALUES (:id,:ref,CAST(:body AS jsonb),:exp) ON CONFLICT(rfq_id) DO NOTHING"
                                ),
                                {
                                    "id": payload["rfq_id"],
                                    "ref": payload["reference"],
                                    "body": json.dumps(payload["request"]),
                                    "exp": datetime.fromisoformat(payload["expires_at"]),
                                },
                            )
                await platform.execute(
                    text(
                        "UPDATE order_outbox_events SET status='PUBLISHED',processed_at=now() WHERE event_id=:id"
                    ),
                    {"id": event["event_id"]},
                )
                await platform.execute(
                    text(
                        "UPDATE sub_order_routing_index SET sub_order_status=:status,synced_at=now(),updated_at=now() WHERE sub_order_id=:id AND sub_order_status='AWAITING_STORE'"
                    ),
                    {"status": delivery_status, "id": payload.get("sub_order_id")},
                )
                await platform.execute(
                    text(
                        "UPDATE parent_orders SET composite_status=:status,updated_at=now() WHERE parent_order_id=:id"
                    ),
                    {
                        "status": "STORE_REJECTED"
                        if delivery_status == "STORE_REJECTED"
                        else "PROCESSING",
                        "id": payload.get("parent_order_id"),
                    },
                )
                processed += 1
            except Exception as exc:
                detail = str(exc) if isinstance(exc, StoreUnavailableError) else type(exc).__name__
                log.warning("Isolated event delivery failed (%s)", detail)
                await platform.execute(
                    text(
                        "UPDATE order_outbox_events SET retry_count=retry_count+1,last_error=:e,next_retry_at=now()+LEAST(interval '1 hour',interval '5 seconds'*power(2,LEAST(retry_count,9))) WHERE event_id=:id"
                    ),
                    {"e": type(exc).__name__, "id": event["event_id"]},
                )
        await platform.commit()
    return processed


async def publish_store_events(platform_factory, store_router) -> int:
    processed = 0
    delivered: list[tuple[UUID, UUID]] = []
    async with platform_factory() as platform:
        await platform.execute(
            text(
                "UPDATE marketplace_offer_index SET is_listable=false,projected_at=now() WHERE store_id IN (SELECT store_id FROM stores WHERE status IN ('SUSPENDED','READ_ONLY') OR provisioning_state<>'READY')"
            )
        )
        store_rows = await _routable_ready_store_rows(
            platform, statuses=("ACTIVE", "READ_ONLY", "SUSPENDED")
        )
        for store_row in store_rows:
            store_id = store_row["store_id"]
            try:
                async with store_router.store_session(store_id) as (store, _):
                    events = (
                        (
                            await store.execute(
                                text(
                                    "SELECT event_id,event_type,payload_json FROM store_outbox_events WHERE status='PENDING' AND next_retry_at<=now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 50"
                                )
                            )
                        )
                        .mappings()
                        .all()
                    )
                    for event in events:
                        inserted = await platform.execute(
                            text(
                                "INSERT INTO store_event_dedup(event_id,store_id,event_type) VALUES (:id,:store,:type) ON CONFLICT DO NOTHING RETURNING event_id"
                            ),
                            {
                                "id": event["event_id"],
                                "store": store_id,
                                "type": event["event_type"],
                            },
                        )
                        if inserted.first():
                            payload = event["payload_json"]
                            if event["event_type"] in {"INVENTORY_CHANGED", "OFFER_CHANGED"}:
                                grade = payload.get("condition_grade")
                                inventory_query = "SELECT store_sku_normalized,store_sku,title_override,condition_grade,unit_price,currency_code FROM store_inventory WHERE part_id=:part"
                                inventory_params = {"part": payload.get("part_id")}
                                if grade:
                                    inventory_query += " AND condition_grade=:grade"
                                    inventory_params["grade"] = grade
                                inventory_query += " ORDER BY condition_grade LIMIT 1"
                                inv = (
                                    (await store.execute(text(inventory_query), inventory_params))
                                    .mappings()
                                    .first()
                                )
                                canonical = (
                                    (
                                        await platform.execute(
                                            text(
                                                "SELECT sku_canonical,sku_normalized,title,brand,category FROM canonical_parts WHERE part_id=:part"
                                            ),
                                            {"part": payload.get("part_id")},
                                        )
                                    )
                                    .mappings()
                                    .first()
                                )
                                if inv and canonical:
                                    offer_id = uuid5(
                                        NAMESPACE_URL,
                                        f"spmp-offer:{store_id}:{payload.get('part_id')}:{inv['condition_grade']}",
                                    )
                                    await platform.execute(
                                        text("""INSERT INTO marketplace_offer_index(offer_id,store_id,store_slug,store_name,store_status,is_listable,part_id,sku_canonical,sku_normalized,store_sku_normalized,title,brand,category,condition_grade,unit_price,currency_code,available_qty,source_updated_at,projected_at)
                                          VALUES (:offer,:store,:slug,:name,:store_status,:listable,:part,:sku,:sku_norm,:store_sku,:title,:brand,:category,:grade,:price,:currency,:qty,now(),now())
                                          ON CONFLICT(store_id,part_id,condition_grade) DO UPDATE SET store_status=EXCLUDED.store_status,is_listable=EXCLUDED.is_listable,store_sku_normalized=EXCLUDED.store_sku_normalized,title=EXCLUDED.title,unit_price=EXCLUDED.unit_price,currency_code=EXCLUDED.currency_code,available_qty=EXCLUDED.available_qty,source_updated_at=now(),projected_at=now()"""),
                                        {
                                            "offer": offer_id,
                                            "store": store_id,
                                            "slug": store_row["slug"],
                                            "name": store_row["display_name"],
                                            "store_status": store_row["status"],
                                            "listable": int(payload.get("available_qty", 0)) > 0
                                            and store_row["status"] == "ACTIVE"
                                            and store_row["provisioning_state"] == "READY",
                                            "part": payload.get("part_id"),
                                            "sku": canonical["sku_canonical"],
                                            "sku_norm": canonical["sku_normalized"],
                                            "store_sku": inv["store_sku_normalized"],
                                            "title": inv["title_override"] or canonical["title"],
                                            "brand": canonical["brand"],
                                            "category": canonical["category"],
                                            "grade": inv["condition_grade"],
                                            "price": inv["unit_price"],
                                            "currency": inv["currency_code"],
                                            "qty": payload.get("available_qty", 0),
                                        },
                                    )
                            if payload.get("sub_order_id"):
                                await platform.execute(
                                    text(
                                        "UPDATE sub_order_routing_index SET sub_order_status=:status,tracking_code=:tracking,source_updated_at=now(),synced_at=now() WHERE sub_order_id=:id"
                                    ),
                                    {
                                        "status": payload.get("status", "ACCEPTED"),
                                        "tracking": payload.get("tracking_code"),
                                        "id": payload["sub_order_id"],
                                    },
                                )
                                await platform.execute(
                                    text("""UPDATE parent_orders p SET composite_status=(
                                      SELECT CASE
                                        WHEN count(*) FILTER(WHERE s.sub_order_status='STORE_REJECTED')=count(*) THEN 'STORE_REJECTED'
                                        WHEN count(*) FILTER(WHERE s.sub_order_status IN ('STORE_REJECTED','CANCELLED','PARTIALLY_CANCELLED'))>0 THEN 'PARTIALLY_CANCELLED'
                                        WHEN count(*) FILTER(WHERE s.sub_order_status='DELIVERED')=count(*) THEN 'DELIVERED'
                                        WHEN count(*) FILTER(WHERE s.sub_order_status='DISPATCHED')=count(*) THEN 'DISPATCHED'
                                        ELSE 'PROCESSING' END
                                      FROM sub_order_routing_index s WHERE s.parent_order_id=p.parent_order_id),updated_at=now()
                                      WHERE p.parent_order_id=(SELECT parent_order_id FROM sub_order_routing_index WHERE sub_order_id=:id)"""),
                                    {"id": payload["sub_order_id"]},
                                )
                            if payload.get("rma_id"):
                                await platform.execute(
                                    text(
                                        "UPDATE rma_routing_index SET status=:status,disposition=:disposition,refund_amount=:refund,synced_at=now() WHERE rma_id=:id"
                                    ),
                                    {
                                        "status": payload.get("status", "UPDATED"),
                                        "disposition": payload.get("disposition", "PENDING"),
                                        "refund": Decimal(str(payload.get("refund_amount", 0))),
                                        "id": payload["rma_id"],
                                    },
                                )
                                await platform.execute(
                                    text(
                                        "UPDATE parent_orders SET payment_status=CASE WHEN :refund>0 AND :refund<grand_total THEN 'PARTIALLY_REFUNDED' WHEN :refund>=grand_total AND grand_total>0 THEN 'REFUNDED' ELSE payment_status END,updated_at=now() WHERE parent_order_id=(SELECT parent_order_id FROM rma_routing_index WHERE rma_id=:id)"
                                    ),
                                    {
                                        "refund": Decimal(str(payload.get("refund_amount", 0))),
                                        "id": payload["rma_id"],
                                    },
                                )
                        delivered.append((store_id, event["event_id"]))
                        processed += 1
            except Exception as exc:
                detail = str(exc) if isinstance(exc, StoreUnavailableError) else type(exc).__name__
                log.warning("Store outbox poll failed (%s)", detail)
        await platform.commit()
    # A replay after a crash is harmless because platform dedup committed first.
    for store_id, event_id in delivered:
        async with store_router.store_session(store_id) as (store, _):
            await store.execute(
                text(
                    "UPDATE store_outbox_events SET status='PUBLISHED',processed_at=now() WHERE event_id=:id"
                ),
                {"id": event_id},
            )
    return processed


async def expire_core_deposits(platform_factory, store_router) -> int:
    expired = 0
    async with platform_factory() as platform:
        store_ids = [
            row["store_id"] for row in await _routable_ready_store_rows(platform, statuses=("ACTIVE",))
        ]
        for store_id in store_ids:
            try:
                async with store_router.store_session(store_id) as (store, _):
                    rows = (
                        (
                            await store.execute(
                                text(
                                    "SELECT core_record_id,core_deposit_amount,COALESCE(qty_cores,1) AS qty_cores,currency_code,base_currency_code,fx_rate_to_base,base_deposit_amount FROM core_deposit_records WHERE core_status='AWAITING_CORE_RETURN' AND return_due_at<now() FOR UPDATE SKIP LOCKED LIMIT 50"
                                )
                            )
                        )
                        .mappings()
                        .all()
                    )
                    for row in rows:
                        await store.execute(
                            text(
                                "UPDATE core_deposit_records SET core_status='FORFEITED_EXPIRED',forfeited_at=now(),resolved_at=now(),updated_at=now() WHERE core_record_id=:id"
                            ),
                            {"id": row["core_record_id"]},
                        )
                        qty_cores = int(row["qty_cores"] or 1)
                        amount = (Decimal(str(row["core_deposit_amount"])) * qty_cores).quantize(
                            Decimal("0.01"), rounding=ROUND_HALF_UP
                        )
                        fx = Decimal(str(row["fx_rate_to_base"]))
                        base = (amount * fx).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                        for side, account in (
                            ("DEBIT", "2110_CORE_DEPOSIT_LIABILITY"),
                            ("CREDIT", "4090_FORFEITED_CORE_INCOME"),
                        ):
                            await store.execute(
                                text(
                                    "INSERT INTO ledger_entries(entry_date,period_code,source_type,source_id,account_code,debit,credit,amount,currency_code,base_currency_code,fx_rate_to_base,base_amount,idempotency_key) VALUES (current_date,to_char(current_date,'YYYY-MM'),'CORE_FORFEITURE',:source,:account,:debit,:credit,:amount,:currency,:base_currency,:fx,:base,:idem) ON CONFLICT(idempotency_key) DO NOTHING"
                                ),
                                {
                                    "source": str(row["core_record_id"]),
                                    "account": account,
                                    "debit": amount if side == "DEBIT" else 0,
                                    "credit": amount if side == "CREDIT" else 0,
                                    "amount": amount,
                                    "currency": row["currency_code"],
                                    "base_currency": row["base_currency_code"],
                                    "fx": fx,
                                    "base": base,
                                    "idem": f"core-expiry:{row['core_record_id']}:{side.lower()}",
                                },
                            )
                        expired += 1
            except Exception as exc:
                log.warning("Core expiry sweep failed (%s)", type(exc).__name__)
    return expired


async def expire_rfqs(platform_factory, store_router) -> int:
    async with platform_factory() as platform:
        rfq_cols = set(
            (
                await platform.execute(
                    text(
                        "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='rfq_requests'"
                    )
                )
            )
            .scalars()
            .all()
        )
        if "expires_at" not in rfq_cols:
            return 0
        pk_col = "rfq_id" if "rfq_id" in rfq_cols else "id"
        rows = (
            (
                await platform.execute(
                    text(
                        f"UPDATE rfq_requests SET status='EXPIRED' WHERE status='OPEN' AND expires_at<=now() RETURNING {pk_col}"
                    )
                )
            )
            .scalars()
            .all()
        )
        await platform.execute(
            text(
                "UPDATE rfq_store_quotes SET status='EXPIRED' WHERE status IN ('PENDING','QUOTED') AND expires_at<=now()"
            )
        )
        await platform.commit()
    if not rows:
        return 0
    async with platform_factory() as platform:
        store_ids = [
            row["store_id"] for row in await _routable_ready_store_rows(platform, statuses=("ACTIVE",))
        ]
    for store_id in store_ids:
        try:
            async with store_router.store_session(store_id) as (store, _):
                await store.execute(
                    text(
                        "UPDATE store_rfq_inbox SET status='EXPIRED' WHERE rfq_id=ANY(:ids) AND status='OPEN'"
                    ),
                    {"ids": rows},
                )
        except Exception as exc:
            log.warning("RFQ inbox expiry update failed (%s)", type(exc).__name__)
    return len(rows)


async def process_admin_jobs(platform_factory, store_router) -> int:
    """Claim durable admin work and execute supported migration batches safely."""
    async with platform_factory() as platform:
        async with platform.begin():
            job = (
                (
                    await platform.execute(
                        text(
                            "SELECT job_id,job_type,target_store_id,params_json FROM admin_async_jobs WHERE status='QUEUED' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1"
                        )
                    )
                )
                .mappings()
                .first()
            )
            if not job:
                return 0
            await platform.execute(
                text(
                    "UPDATE admin_async_jobs SET status='RUNNING',progress_pct=1,started_at=now() WHERE job_id=:id"
                ),
                {"id": job["job_id"]},
            )

    if job["job_type"] != "FLEET_MIGRATION":
        # Provisioning needs a separately configured database-creation principal;
        # restore needs a configured, verified backup executor. Fail visibly rather
        # than leaving an accepted job permanently queued or using a default DSN.
        reason = (
            "provisioning_executor_not_configured"
            if job["job_type"] == "STORE_PROVISION"
            else "restore_executor_not_configured"
            if job["job_type"] == "STORE_RESTORE"
            else "unsupported_job_type"
        )
        async with platform_factory() as db:
            await db.execute(
                text(
                    "UPDATE admin_async_jobs SET status='FAILED',error_message=:reason,progress_pct=0,finished_at=now() WHERE job_id=:id"
                ),
                {"reason": reason, "id": job["job_id"]},
            )
            await db.commit()
        return 1

    params = job["params_json"]
    ids = params.get("store_ids", [])
    phase = params.get("phase", "EXPAND")
    failures = 0
    for index, raw_store_id in enumerate(ids, 1):
        try:
            from pathlib import Path

            from alembic.config import Config

            from alembic import command

            async with store_router.store_session(UUID(raw_store_id)) as (session, store_status):
                if store_status != "ACTIVE":
                    raise RuntimeError("store_not_active")
                connection = await session.connection()

                def upgrade(sync_connection):
                    config = Config(str(Path(__file__).resolve().parents[2] / "alembic_store.ini"))
                    config.attributes["connection"] = sync_connection
                    command.upgrade(config, "head")

                await connection.run_sync(upgrade)
                revision = (
                    await session.execute(text("SELECT version_num FROM alembic_version"))
                ).scalar_one()
            async with platform_factory() as db:
                await db.execute(
                    text(
                        "UPDATE store_migration_runs SET status='SUCCEEDED',target_version=:version,finished_at=now() WHERE job_id=:job AND store_id=:store AND status='PENDING'"
                    ),
                    {"version": revision, "job": job["job_id"], "store": UUID(raw_store_id)},
                )
                await db.execute(
                    text(
                        "UPDATE stores SET schema_version=:version,updated_at=now() WHERE store_id=:store"
                    ),
                    {"version": revision, "store": UUID(raw_store_id)},
                )
                await db.execute(
                    text("UPDATE admin_async_jobs SET progress_pct=:pct WHERE job_id=:job"),
                    {"pct": int(index * 100 / max(1, len(ids))), "job": job["job_id"]},
                )
                await db.commit()
        except Exception as exc:
            failures += 1
            async with platform_factory() as db:
                await db.execute(
                    text(
                        "UPDATE store_migration_runs SET status='FAILED',error_message=:error,finished_at=now() WHERE job_id=:job AND store_id=:store AND status='PENDING'"
                    ),
                    {
                        "error": type(exc).__name__,
                        "job": job["job_id"],
                        "store": UUID(raw_store_id),
                    },
                )
                await db.commit()
    async with platform_factory() as db:
        await db.execute(
            text(
                "UPDATE admin_async_jobs SET status=:status,progress_pct=100,result_json=CAST(:result AS jsonb),finished_at=now() WHERE job_id=:id"
            ),
            {
                "status": "PARTIAL_FAILED" if failures else "SUCCEEDED",
                "result": json.dumps(
                    {"store_count": len(ids), "failed_count": failures, "phase": phase}
                ),
                "id": job["job_id"],
            },
        )
        await db.commit()
    return 1


async def worker_loop(platform_factory, store_router) -> None:
    if not await is_isolated_topology_ready(platform_factory):
        log.info("Isolated multi-DB schema is not provisioned; isolated worker loop entering standby.")
        return
    while True:
        try:
            await consume_platform_events(platform_factory, store_router)
            await publish_store_events(platform_factory, store_router)
            await expire_core_deposits(platform_factory, store_router)
            await expire_rfqs(platform_factory, store_router)
            await process_admin_jobs(platform_factory, store_router)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Isolated outbox worker iteration failed")
        await asyncio.sleep(2)
