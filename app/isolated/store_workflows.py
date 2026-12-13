from __future__ import annotations

import json
import secrets
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from sqlalchemy import text

from app.isolated.context import (
    enforce_store_writable,
    platform_factory,
    require_platform_user,
    store_membership,
    store_router,
)
from app.isolated.schemas import (
    CounterOfferIn,
    InventoryImportPreviewIn,
    RfqCreateIn,
    RmaCreateIn,
    RmaResolveIn,
    StoreQuoteIn,
)

# ruff: noqa: B008

router = APIRouter(prefix="/api/v1", tags=["isolated-store-workflows"])


def _dump(v):
    return json.dumps(v, default=str, separators=(",", ":"))


@router.post("/rfqs", status_code=201)
async def create_rfq(
    payload: RfqCreateIn,
    request: Request,
    user_id: UUID = Depends(require_platform_user),
    factory=Depends(platform_factory),
):
    store_router(request)
    async with factory() as db:
        async with db.begin():
            count = await db.scalar(
                text(
                    "SELECT count(*) FROM rfq_requests WHERE buyer_user_id=:u AND status='OPEN' AND expires_at>now()"
                ),
                {"u": user_id},
            )
            if count >= 10:
                raise HTTPException(409, "At most 10 open RFQs are allowed")
            rfq_id = uuid4()
            reference = f"RFQ-{secrets.token_hex(5).upper()}"
            expires = await db.scalar(
                text("SELECT now() + (:hours * interval '1 hour')"),
                {"hours": payload.expires_in_hours},
            )
            await db.execute(
                text(
                    "INSERT INTO rfq_requests(rfq_id,buyer_user_id,request_reference,request_json,expires_at) VALUES (:id,:u,:ref,CAST(:body AS jsonb),:exp)"
                ),
                {
                    "id": rfq_id,
                    "u": user_id,
                    "ref": reference,
                    "body": _dump(payload.model_dump()),
                    "exp": expires,
                },
            )
            rows = (
                (
                    await db.execute(
                        text(
                            "SELECT store_id FROM stores WHERE status='ACTIVE' AND provisioning_state='READY'"
                        )
                    )
                )
                .scalars()
                .all()
            )
            for sid in rows:
                eid = uuid4()
                await db.execute(
                    text(
                        "INSERT INTO order_outbox_events(event_id,aggregate_type,aggregate_id,target_store_id,event_type,payload_schema,payload_json) VALUES (:e,'RFQ',:id,:store,'RFQ_CREATED','spmp.platform.v1',CAST(:body AS jsonb))"
                    ),
                    {
                        "e": eid,
                        "id": rfq_id,
                        "store": sid,
                        "body": _dump(
                            {
                                "event_id": str(eid),
                                "rfq_id": str(rfq_id),
                                "reference": reference,
                                "request": payload.model_dump(mode="json"),
                                "expires_at": str(expires),
                            }
                        ),
                    },
                )
    return {"rfqId": str(rfq_id), "reference": reference, "expiresAt": expires}


@router.get("/rfqs/{rfq_id}/quotes")
async def rfq_quotes(
    rfq_id: UUID, user_id: UUID = Depends(require_platform_user), factory=Depends(platform_factory)
):
    async with factory() as db:
        owner = await db.scalar(
            text("SELECT 1 FROM rfq_requests WHERE rfq_id=:id AND buyer_user_id=:u"),
            {"id": rfq_id, "u": user_id},
        )
        if not owner:
            raise HTTPException(404, "RFQ not found")
        rows = (
            (
                await db.execute(
                    text(
                        "SELECT quote_id,store_id,status,quote_json,expires_at,created_at FROM rfq_store_quotes WHERE rfq_id=:id ORDER BY created_at"
                    ),
                    {"id": rfq_id},
                )
            )
            .mappings()
            .all()
        )
    return [dict(r) for r in rows]


@router.post("/stores/{store_id}/rfqs/{rfq_id}/quotes", status_code=201)
async def submit_rfq_quote(
    store_id: UUID,
    rfq_id: UUID,
    payload: StoreQuoteIn,
    request: Request,
    membership=Depends(store_membership("procurement:write")),
    factory=Depends(platform_factory),
):
    await enforce_store_writable(
        store_router(request),
        store_id,
        actor_id=membership["user_id"],
        actor_role=membership["role_code"],
    )
    async with factory() as db:
        exists = await db.scalar(
            text(
                "SELECT 1 FROM rfq_requests WHERE rfq_id=:id AND status='OPEN' AND expires_at>now()"
            ),
            {"id": rfq_id},
        )
        if not exists:
            raise HTTPException(404, "Open RFQ not found")
        quote = uuid4()
        exp = await db.scalar(text("SELECT now()+interval '24 hours'"))
        await db.execute(
            text(
                "INSERT INTO rfq_store_quotes(quote_id,rfq_id,store_id,status,quote_json,expires_at) VALUES (:q,:r,:s,'QUOTED',CAST(:body AS jsonb),:exp) ON CONFLICT(rfq_id,store_id) DO UPDATE SET status='QUOTED',quote_json=EXCLUDED.quote_json,expires_at=EXCLUDED.expires_at RETURNING quote_id"
            ),
            {
                "q": quote,
                "r": rfq_id,
                "s": store_id,
                "body": _dump(payload.model_dump()),
                "exp": exp,
            },
        )
        await db.commit()
    return {"quoteId": str(quote), "expiresAt": exp}


@router.post("/rfqs/{rfq_id}/quotes/{quote_id}/counter-offers", status_code=201)
async def counter_offer(
    rfq_id: UUID,
    quote_id: UUID,
    payload: CounterOfferIn,
    user_id: UUID = Depends(require_platform_user),
    factory=Depends(platform_factory),
):
    async with factory() as db:
        quote = (
            await db.execute(
                text(
                    "SELECT q.quote_id FROM rfq_store_quotes q JOIN rfq_requests r USING(rfq_id) WHERE q.quote_id=:q AND q.rfq_id=:r AND r.buyer_user_id=:u AND q.status='QUOTED' AND q.expires_at>now()"
                ),
                {"q": quote_id, "r": rfq_id, "u": user_id},
            )
        ).first()
        if not quote:
            raise HTTPException(404, "Active quote not found")
        nid = uuid4()
        await db.execute(
            text(
                "INSERT INTO rfq_quote_negotiations(negotiation_id,quote_id,actor_user_id,actor_role,message,amount,currency_code) VALUES (:id,:q,:u,'BUYER',:msg,:amt,(SELECT quote_json->>'currency_code' FROM rfq_store_quotes WHERE quote_id=:q))"
            ),
            {
                "id": nid,
                "q": quote_id,
                "u": user_id,
                "msg": payload.message,
                "amt": payload.proposed_unit_price,
            },
        )
        await db.commit()
    return {"negotiationId": str(nid), "status": "COUNTER_OFFERED"}


@router.post("/rfqs/{rfq_id}/quotes/{quote_id}/accept", status_code=201)
async def accept_quote(
    rfq_id: UUID,
    quote_id: UUID,
    user_id: UUID = Depends(require_platform_user),
    factory=Depends(platform_factory),
):
    async with factory() as db:
        async with db.begin():
            row = (
                (
                    await db.execute(
                        text(
                            "SELECT r.buyer_user_id,r.request_reference,r.request_json,r.status,q.store_id,q.quote_json FROM rfq_requests r JOIN rfq_store_quotes q USING(rfq_id) WHERE r.rfq_id=:r AND q.quote_id=:q AND q.status='QUOTED' AND q.expires_at>now() FOR UPDATE OF r,q"
                        ),
                        {"r": rfq_id, "q": quote_id},
                    )
                )
                .mappings()
                .first()
            )
            if not row or row["buyer_user_id"] != user_id:
                raise HTTPException(404, "Quote not found")
            offered_part = row["quote_json"].get("offered_part_id")
            if not offered_part:
                raise HTTPException(
                    409, "Quote must identify the offered canonical part before acceptance"
                )
            parent = uuid4()
            sub = uuid4()
            ref = f"SO-{secrets.token_hex(5).upper()}"
            idem = f"rfq:{quote_id}"
            await db.execute(
                text(
                    "INSERT INTO order_idempotency(idempotency_key,buyer_user_id,request_hash,response_status,response_json) VALUES (:k,:u,:h,201,'{}') ON CONFLICT DO NOTHING"
                ),
                {
                    "k": idem,
                    "u": user_id,
                    "h": __import__("hashlib").sha256(idem.encode()).hexdigest(),
                },
            )
            qty_needed = max(1, int(row["request_json"].get("quantity_needed", 1) or 1))
            quote_unit = Decimal(str(row["quote_json"]["unit_price"]))
            grand_total = (quote_unit * qty_needed).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
            quote_curr = str(row["quote_json"].get("currency_code") or "YER").strip().upper()
            fx_rate = Decimal("1")
            fx_captured = datetime.now(UTC)
            if quote_curr != "YER":
                fx_row = (
                    await db.execute(
                        text(
                            "SELECT rate,effective_at FROM fx_rates WHERE from_currency=:c AND to_currency='YER' AND effective_at<=now() ORDER BY effective_at DESC LIMIT 1"
                        ),
                        {"c": quote_curr},
                    )
                ).first()
                if not fx_row:
                    raise HTTPException(409, "No current FX rate is available for quote currency")
                fx_rate, fx_captured = Decimal(str(fx_row[0])), fx_row[1]
            base_grand_total = (grand_total * fx_rate).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
            await db.execute(
                text(
                    "INSERT INTO parent_orders(parent_order_id,order_reference,idempotency_key,buyer_user_id,buyer_contact_json,currency_code,base_currency_code,fx_rate_to_base,fx_rate_captured_at,items_subtotal,delivery_total,commission_total,grand_total,base_grand_total,composite_status,order_lines_json) VALUES (:p,:ref,:k,:u,'{}',:curr,'YER',:fx,:cap,:amt,0,0,:amt,:bamt,'PENDING_STORE',CAST(:lines AS jsonb))"
                ),
                {
                    "p": parent,
                    "ref": ref,
                    "k": idem,
                    "u": user_id,
                    "curr": quote_curr,
                    "fx": fx_rate,
                    "cap": fx_captured,
                    "amt": grand_total,
                    "bamt": base_grand_total,
                    "lines": _dump([row["quote_json"]]),
                },
            )
            await db.execute(
                text("UPDATE rfq_requests SET status='ACCEPTED' WHERE rfq_id=:id"), {"id": rfq_id}
            )
            await db.execute(
                text(
                    "UPDATE rfq_store_quotes SET status=CASE WHEN quote_id=:q THEN 'ACCEPTED' ELSE 'DECLINED' END WHERE rfq_id=:id"
                ),
                {"q": quote_id, "id": rfq_id},
            )
            eid = uuid4()
            await db.execute(
                text(
                    "INSERT INTO sub_order_routing_index(sub_order_id,parent_order_id,order_reference,store_id,subtotal,delivery_fee,commission_amount) VALUES (:s,:p,:r,:store,:amt,0,0)"
                ),
                {
                    "s": sub,
                    "p": parent,
                    "r": ref,
                    "store": row["store_id"],
                    "amt": grand_total,
                },
            )
            quote_line = {
                "part_id": str(offered_part),
                "condition_grade": row["quote_json"]["condition_grade"],
                "qty": qty_needed,
                "unit_price": str(quote_unit),
                "currency": quote_curr,
            }
            await db.execute(
                text(
                    "INSERT INTO order_outbox_events(event_id,aggregate_type,aggregate_id,target_store_id,event_type,payload_json) VALUES (:e,'SUB_ORDER',:s,:store,'SUB_ORDER_CREATED',CAST(:body AS jsonb))"
                ),
                {
                    "e": eid,
                    "s": sub,
                    "store": row["store_id"],
                    "body": _dump(
                        {
                            "event_id": str(eid),
                            "parent_order_id": str(parent),
                            "sub_order_id": str(sub),
                            "order_reference": ref,
                            "buyer_user_id": str(user_id),
                            "currency_code": quote_curr,
                            "fx_rate_to_base": str(fx_rate),
                            "lines": [quote_line],
                            "rfq_id": str(rfq_id),
                        }
                    ),
                },
            )
    return {"orderReference": ref, "parentOrderId": str(parent), "status": "PENDING_STORE"}


@router.post("/sub-orders/{sub_order_id}/rmas", status_code=201)
async def create_rma(
    sub_order_id: UUID,
    payload: RmaCreateIn,
    request: Request,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=8),
    user_id: UUID = Depends(require_platform_user),
    factory=Depends(platform_factory),
):
    if payload.sub_order_id != sub_order_id:
        raise HTTPException(422, "Sub-order ID mismatch")
    async with factory() as db:
        route = (
            await db.execute(
                text(
                    "SELECT store_id,parent_order_id,order_reference FROM sub_order_routing_index WHERE sub_order_id=:id"
                ),
                {"id": sub_order_id},
            )
        ).first()
        if not route:
            raise HTTPException(404, "Sub-order not found")
        owns = await db.scalar(
            text("SELECT 1 FROM parent_orders WHERE parent_order_id=:p AND buyer_user_id=:u"),
            {"p": route[1], "u": user_id},
        )
        if not owns:
            raise HTTPException(404, "Sub-order not found")
        sid = route[0]
        await enforce_store_writable(
            store_router(request), sid, actor_id=user_id, actor_role="BUYER"
        )
        async with store_router(request).store_session(sid) as (store, _):
            line = (
                await store.execute(
                    text(
                        "SELECT l.qty_dispatched,l.unit_price,l.period_code,i.store_part_id,s.currency_code,s.fx_rate_to_base,s.fx_rate_captured_at,s.buyer_user_id FROM sub_order_lines l JOIN store_sub_orders s USING(sub_order_id) JOIN store_inventory i USING(store_part_id) WHERE l.sub_order_line_id=:line AND l.sub_order_id=:sub"
                    ),
                    {"line": payload.sub_order_line_id, "sub": sub_order_id},
                )
            ).first()
            if not line or line[7] != user_id:
                raise HTTPException(404, "Order line not found")
            proposed_rma = uuid4()
            rma_reference = f"RMA-{proposed_rma.hex[:10].upper()}"
            refund = (Decimal(str(line[1])) * payload.quantity).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
            saved_rma = await store.execute(
                text("""INSERT INTO rma_cases(rma_id,rma_reference,sub_order_id,sub_order_line_id,status,qty_requested,refund_amount,currency_code,period_code,opened_by,idempotency_key,reason_code,resolution_type,unit_price_snapshot,fx_rate_to_base,fx_rate_captured_at,base_refund_amount)
              VALUES (:id,:ref,:sub,:line,'REQUESTED',:qty,:refund,:currency,:period,:user,:idem,:reason,:resolution,:price,:fx,:captured,:base) ON CONFLICT(idempotency_key) DO UPDATE SET idempotency_key=EXCLUDED.idempotency_key RETURNING rma_id,rma_reference"""),
                {
                    "id": proposed_rma,
                    "ref": rma_reference,
                    "sub": sub_order_id,
                    "line": payload.sub_order_line_id,
                    "qty": payload.quantity,
                    "refund": refund,
                    "currency": line[4],
                    "period": line[2],
                    "user": user_id,
                    "idem": idempotency_key,
                    "reason": payload.reason_code,
                    "resolution": payload.resolution_type,
                    "price": line[1],
                    "fx": line[5],
                    "captured": line[6],
                    "base": (refund * Decimal(str(line[5]))).quantize(
                        Decimal(".01"), rounding=ROUND_HALF_UP
                    ),
                },
            )
            saved_row = saved_rma.first()
            rma, rma_reference = saved_row[0], saved_row[1]
            if rma == proposed_rma:
                await store.execute(
                    text(
                        "INSERT INTO store_outbox_events(aggregate_type,aggregate_id,event_type,payload_json) VALUES ('RMA',:id,'RMA_CREATED',CAST(:body AS jsonb))"
                    ),
                    {
                        "id": rma,
                        "body": _dump(
                            {
                                "rma_id": str(rma),
                                "sub_order_id": str(sub_order_id),
                                "status": "REQUESTED",
                                "refund_amount": str(refund),
                            }
                        ),
                    },
                )
        await db.execute(
            text(
                "INSERT INTO rma_routing_index(rma_id,rma_reference,store_id,parent_order_id,sub_order_id,buyer_user_id,status,disposition,refund_amount,currency_code) VALUES (:id,:ref,:store,:parent,:sub,:user,'REQUESTED','PENDING',:refund,:currency) ON CONFLICT(rma_id) DO NOTHING"
            ),
            {
                "id": rma,
                "ref": rma_reference,
                "store": sid,
                "parent": route[1],
                "sub": sub_order_id,
                "user": user_id,
                "refund": refund,
                "currency": line[4],
            },
        )
        await db.commit()
    return {"rmaId": str(rma), "status": "REQUESTED"}


@router.post("/stores/{store_id}/rmas/{rma_id}/resolve")
async def resolve_rma(
    store_id: UUID,
    rma_id: UUID,
    payload: RmaResolveIn,
    request: Request,
    membership=Depends(store_membership("inventory:write")),
    factory=Depends(platform_factory),
):
    await enforce_store_writable(
        store_router(request),
        store_id,
        check_period=True,
        actor_id=membership["user_id"],
        actor_role=membership["role_code"],
    )
    async with store_router(request).store_session(store_id) as (store, _):
        row = (
            (
                await store.execute(
                    text(
                        "SELECT r.*,l.store_part_id FROM rma_cases r JOIN sub_order_lines l USING(sub_order_line_id) WHERE r.rma_id=:id FOR UPDATE"
                    ),
                    {"id": rma_id},
                )
            )
            .mappings()
            .first()
        )
        if not row:
            raise HTTPException(404, "RMA not found")
        accepted = min(payload.quantity_accepted, row["qty_requested"])
        if payload.disposition == "RESTOCK_SELLABLE":
            inventory = await store.execute(
                text(
                    "UPDATE store_inventory SET stock_on_hand=stock_on_hand+:q WHERE store_part_id=:p RETURNING part_id,condition_grade,stock_on_hand-stock_reserved AS available_qty"
                ),
                {"q": accepted, "p": row["store_part_id"]},
            )
            inventory_row = inventory.first()
            await store.execute(
                text(
                    "INSERT INTO store_outbox_events(aggregate_type,aggregate_id,event_type,payload_json) VALUES ('INVENTORY',:part,'INVENTORY_CHANGED',CAST(:body AS jsonb))"
                ),
                {
                    "part": inventory_row[0],
                    "body": _dump(
                        {
                            "part_id": str(inventory_row[0]),
                            "condition_grade": inventory_row[1],
                            "available_qty": inventory_row[2],
                        }
                    ),
                },
            )
            movement = "RETURN_IN"
        else:
            await store.execute(
                text(
                    "INSERT INTO non_sellable_stock_items(rma_id,store_part_id,bucket_state,quantity,quarantine_bin,notes) VALUES (:r,:p,:bucket,:q,:bin,:notes)"
                ),
                {
                    "r": rma_id,
                    "p": row["store_part_id"],
                    "bucket": "AWAITING_SUPPLIER"
                    if payload.disposition == "SUPPLIER_WARRANTY"
                    else "DAMAGED_SCRAP",
                    "q": accepted,
                    "bin": payload.quarantine_bin,
                    "notes": payload.notes,
                },
            )
            movement = "WARRANTY_SCRAP"
        await store.execute(
            text(
                "INSERT INTO stock_movements(store_part_id,movement_type,quantity_delta,reference,actor_user_id,period_code) VALUES (:p,:type,:q,:ref,:actor,to_char(current_date,'YYYY-MM'))"
            ),
            {
                "p": row["store_part_id"],
                "type": movement,
                "q": accepted,
                "ref": str(rma_id),
                "actor": membership["user_id"],
            },
        )
        if payload.refund_amount > 0:
            base = (payload.refund_amount * Decimal(str(row["fx_rate_to_base"]))).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
            for side, account in (("DEBIT", "4100_SALES_RETURNS"), ("CREDIT", "1000_CASH_PAYABLE")):
                await store.execute(
                    text(
                        "INSERT INTO ledger_entries(entry_date,period_code,source_type,source_id,account_code,debit,credit,amount,currency_code,base_currency_code,fx_rate_to_base,base_amount,idempotency_key) VALUES (current_date,to_char(current_date,'YYYY-MM'),'RMA_REFUND',:source,:account,:debit,:credit,:amount,:currency,:base_currency,:fx,:base_amount,:idem) ON CONFLICT(idempotency_key) DO NOTHING"
                    ),
                    {
                        "source": str(rma_id),
                        "account": account,
                        "debit": payload.refund_amount if side == "DEBIT" else 0,
                        "credit": payload.refund_amount if side == "CREDIT" else 0,
                        "amount": payload.refund_amount,
                        "currency": row["currency_code"],
                        "base_currency": row["base_currency_code"],
                        "fx": row["fx_rate_to_base"],
                        "base_amount": base,
                        "idem": f"rma:{rma_id}:{side.lower()}",
                    },
                )
        await store.execute(
            text(
                "UPDATE rma_cases SET status='RESOLVED',disposition=:d,qty_accepted=:q,refund_amount=:refund,resolved_by=:user,resolution_notes=:notes,returned_at=now(),updated_at=now() WHERE rma_id=:id"
            ),
            {
                "d": payload.disposition,
                "q": accepted,
                "refund": payload.refund_amount,
                "user": membership["user_id"],
                "notes": payload.notes,
                "id": rma_id,
            },
        )
        await store.execute(
            text(
                "INSERT INTO store_outbox_events(aggregate_type,aggregate_id,event_type,payload_json) VALUES ('RMA',:id,'RMA_UPDATED',CAST(:body AS jsonb))"
            ),
            {
                "id": rma_id,
                "body": _dump(
                    {
                        "rma_id": str(rma_id),
                        "status": "RESOLVED",
                        "disposition": payload.disposition,
                        "refund_amount": str(payload.refund_amount),
                    }
                ),
            },
        )
    return {"rmaId": str(rma_id), "status": "RESOLVED", "disposition": payload.disposition}


@router.post("/stores/{store_id}/inventory-imports/preview", status_code=201)
async def inventory_import_preview(
    store_id: UUID,
    payload: InventoryImportPreviewIn,
    request: Request,
    membership=Depends(store_membership("inventory:write")),
):
    await enforce_store_writable(
        store_router(request),
        store_id,
        actor_id=membership["user_id"],
        actor_role=membership["role_code"],
    )
    async with store_router(request).store_session(store_id) as (store, _):
        job = uuid4()
        await store.execute(
            text(
                "INSERT INTO inventory_import_jobs(import_job_id,status,total_rows,created_by) VALUES (:id,'PREVIEWED',:n,:u)"
            ),
            {"id": job, "n": len(payload.rows), "u": membership["user_id"]},
        )
        from app.isolated.normalization import normalize_sku

        for i, row in enumerate(payload.rows, 1):
            sku = str(row.get("store_sku") or row.get("sku") or "").strip()
            normalized = normalize_sku(sku)
            err = (
                None
                if normalized and row.get("unit_price") is not None
                else "SKU and unit_price are required"
            )
            await store.execute(
                text(
                    "INSERT INTO inventory_import_rows(import_job_id,row_number,raw_json,normalized_sku,status,error_detail) VALUES (:job,:n,CAST(:raw AS jsonb),:sku,:status,:err)"
                ),
                {
                    "job": job,
                    "n": i,
                    "raw": _dump(row),
                    "sku": normalized,
                    "status": "READY" if not err else "ERROR",
                    "err": err,
                },
            )
    return {
        "importJobId": str(job),
        "totalRows": len(payload.rows),
        "errorRows": sum(
            1
            for r in payload.rows
            if not (r.get("store_sku") or r.get("sku")) or r.get("unit_price") is None
        ),
    }


@router.post("/stores/{store_id}/inventory-imports/{job_id}/commit")
async def inventory_import_commit(
    store_id: UUID,
    job_id: UUID,
    request: Request,
    membership=Depends(store_membership("inventory:write")),
):
    await enforce_store_writable(
        store_router(request),
        store_id,
        actor_id=membership["user_id"],
        actor_role=membership["role_code"],
    )
    async with store_router(request).store_session(store_id) as (store, _):
        job = (
            await store.execute(
                text("SELECT status FROM inventory_import_jobs WHERE import_job_id=:id FOR UPDATE"),
                {"id": job_id},
            )
        ).first()
        if not job or job[0] not in {"PREVIEWED", "QUEUED"}:
            raise HTTPException(409, "Import job is not ready to commit")
        rows = (
            (
                await store.execute(
                    text(
                        "SELECT row_number,raw_json,normalized_sku FROM inventory_import_rows WHERE import_job_id=:id AND status='READY' ORDER BY row_number"
                    ),
                    {"id": job_id},
                )
            )
            .mappings()
            .all()
        )
        imported_parts = []
        for row in rows:
            raw = row["raw_json"]
            sku = str(raw.get("store_sku") or raw.get("sku"))
            saved = await store.execute(
                text(
                    "INSERT INTO store_inventory(part_id,store_sku,store_sku_normalized,title_override,condition_grade,unit_price,currency_code,stock_on_hand) VALUES (:part,:sku,:norm,:title,:grade,:price,:currency,:qty) ON CONFLICT(store_sku) DO UPDATE SET unit_price=EXCLUDED.unit_price,stock_on_hand=EXCLUDED.stock_on_hand,updated_at=now() RETURNING part_id,stock_on_hand-stock_reserved AS available_qty,condition_grade"
                ),
                {
                    "part": raw.get("part_id") or str(uuid4()),
                    "sku": sku,
                    "norm": row["normalized_sku"],
                    "title": raw.get("title"),
                    "grade": raw.get("condition_grade", "NEW_OEM"),
                    "price": raw["unit_price"],
                    "currency": raw.get("currency_code", "YER"),
                    "qty": raw.get("stock_on_hand", 0),
                },
            )
            imported_parts.append(saved.first())
        await store.execute(
            text(
                "UPDATE inventory_import_jobs SET status='COMMITTED',processed_rows=:n,finished_at=now() WHERE import_job_id=:id"
            ),
            {"n": len(rows), "id": job_id},
        )
        for part in imported_parts:
            if part:
                await store.execute(
                    text(
                        "INSERT INTO store_outbox_events(aggregate_type,aggregate_id,event_type,payload_json) VALUES ('INVENTORY',:part,'INVENTORY_CHANGED',CAST(:body AS jsonb))"
                    ),
                    {
                        "part": part[0],
                        "body": _dump(
                            {
                                "import_job_id": str(job_id),
                                "part_id": str(part[0]),
                                "condition_grade": part[2],
                                "available_qty": part[1],
                            }
                        ),
                    },
                )
    return {"importJobId": str(job_id), "status": "COMMITTED", "processedRows": len(rows)}


@router.post("/stores/{store_id}/core-deposits/{core_record_id}/receive")
async def receive_core_return(
    store_id: UUID,
    core_record_id: UUID,
    request: Request,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=8),
    membership=Depends(store_membership("inventory:write")),
):
    await enforce_store_writable(
        store_router(request),
        store_id,
        check_period=True,
        actor_id=membership["user_id"],
        actor_role=membership["role_code"],
    )
    async with store_router(request).store_session(store_id) as (store, _):
        row = (
            await store.execute(
                text(
                    "SELECT core_status FROM core_deposit_records WHERE core_record_id=:id FOR UPDATE"
                ),
                {"id": core_record_id},
            )
        ).first()
        if not row:
            raise HTTPException(404, "Core deposit not found")
        if row[0] != "AWAITING_CORE_RETURN":
            raise HTTPException(409, "Core deposit has already transitioned")
        await store.execute(
            text(
                "UPDATE core_deposit_records SET core_status='RECEIVED_INSPECTING',received_at=now(),last_transition_idem_key=:key,updated_at=now() WHERE core_record_id=:id"
            ),
            {"id": core_record_id, "key": idempotency_key},
        )
    return {"coreRecordId": str(core_record_id), "status": "RECEIVED_INSPECTING"}


@router.post("/stores/{store_id}/core-deposits/{core_record_id}/credit")
async def credit_core_return(
    store_id: UUID,
    core_record_id: UUID,
    request: Request,
    disposition: str = "REBUILDABLE",
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=8),
    membership=Depends(store_membership("treasury:post")),
):
    if disposition not in {"REBUILDABLE", "NON_REBUILDABLE"}:
        raise HTTPException(422, "Invalid core disposition")
    await enforce_store_writable(
        store_router(request),
        store_id,
        check_period=True,
        actor_id=membership["user_id"],
        actor_role=membership["role_code"],
    )
    async with store_router(request).store_session(store_id) as (store, _):
        row = (
            await store.execute(
                text(
                    "SELECT core_status,core_deposit_amount,currency_code,base_currency_code,fx_rate_to_base,base_deposit_amount,COALESCE(qty_cores,1) FROM core_deposit_records WHERE core_record_id=:id FOR UPDATE"
                ),
                {"id": core_record_id},
            )
        ).first()
        if not row:
            raise HTTPException(404, "Core deposit not found")
        if row[0] != "RECEIVED_INSPECTING":
            raise HTTPException(409, "Core must be received before inspection")
        if disposition == "REBUILDABLE":
            state = "CREDITED_REFUNDED"
            account = "1000_CASH_PAYABLE"
            debit = "2110_CORE_DEPOSIT_LIABILITY"
            credit = account
        else:
            state = "REJECTED_NON_REBUILDABLE"
            debit = "2110_CORE_DEPOSIT_LIABILITY"
            credit = "4090_FORFEITED_CORE_INCOME"
        qty_cores = int(row[6] or 1)
        fx = Decimal(str(row[4]))
        amount = (Decimal(str(row[1])) * qty_cores).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        base = (amount * fx).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        await store.execute(
            text(
                "UPDATE core_deposit_records SET core_status=:state,inspected_at=now(),resolved_at=now(),credited_at=CASE WHEN :state='CREDITED_REFUNDED' THEN now() END,rejected_at=CASE WHEN :state='REJECTED_NON_REBUILDABLE' THEN now() END,last_transition_idem_key=:key,disposition_notes=:notes,updated_at=now() WHERE core_record_id=:id"
            ),
            {"state": state, "key": idempotency_key, "notes": disposition, "id": core_record_id},
        )
        for side, acct in (("DEBIT", debit), ("CREDIT", credit)):
            await store.execute(
                text(
                    "INSERT INTO ledger_entries(entry_date,period_code,source_type,source_id,account_code,debit,credit,amount,currency_code,base_currency_code,fx_rate_to_base,base_amount,idempotency_key) VALUES (current_date,to_char(current_date,'YYYY-MM'),'CORE_RETURN',:source,:account,:debit,:credit,:amount,:currency,:base_currency,:fx,:base,:idem) ON CONFLICT(idempotency_key) DO NOTHING"
                ),
                {
                    "source": str(core_record_id),
                    "account": acct,
                    "debit": amount if side == "DEBIT" else 0,
                    "credit": amount if side == "CREDIT" else 0,
                    "amount": amount,
                    "currency": row[2],
                    "base_currency": row[3],
                    "fx": fx,
                    "base": base,
                    "idem": f"core-return:{core_record_id}:{idempotency_key}:{side.lower()}",
                },
            )
    return {"coreRecordId": str(core_record_id), "status": state}
