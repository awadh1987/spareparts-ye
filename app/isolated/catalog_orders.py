from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from sqlalchemy import text

from app.isolated.context import platform_factory, require_platform_user, store_router
from app.isolated.normalization import normalize_sku, resolve_canonical_parts
from app.isolated.schemas import CheckoutIn, FitmentClassifyIn, QuickOrderPreviewIn, VehicleIn
from app.main import get_db, verify_api_token
from app.routers.orders_and_threads import (
    CreateOrderIn,
)
from app.routers.orders_and_threads import (
    create_order as legacy_create_order,
)
from app.routers.orders_and_threads import (
    get_order_detail as legacy_get_order_detail,
)
from app.routers.orders_and_threads import (
    list_orders as legacy_list_orders,
)

# ruff: noqa: B008

router = APIRouter(prefix="/api/v1", tags=["isolated-marketplace"])
_lookup_hits: dict[str, list[float]] = {}


def _json(value: object) -> str:
    return json.dumps(value, separators=(",", ":"), default=str)


async def _classify(db, part_id: UUID, vehicle: dict[str, object]) -> tuple[str, str | None]:
    rows = (
        (
            await db.execute(
                text("""SELECT make,model,year_from,year_to,engine_spec,chassis_code,qualifier_code,verified_oem
        FROM part_fitments WHERE part_id=:part"""),
                {"part": part_id},
            )
        )
        .mappings()
        .all()
    )
    if not rows:
        return "UNVERIFIED", None
    make, model = (
        str(vehicle.get("make") or "").casefold(),
        str(vehicle.get("model") or "").casefold(),
    )
    year = vehicle.get("year")
    engine, chassis = (
        str(vehicle.get("engine_spec") or "").casefold(),
        str(vehicle.get("chassis_code") or "").casefold(),
    )
    candidates = [
        r
        for r in rows
        if r["make"].casefold() == make
        and r["model"].casefold() == model
        and (
            year is None
            or (r["year_from"] is None or year >= r["year_from"])
            and (r["year_to"] is None or year <= r["year_to"])
        )
    ]
    for row in candidates:
        engine_match = not row["engine_spec"] or str(row["engine_spec"]).casefold() == engine
        chassis_match = not row["chassis_code"] or str(row["chassis_code"]).casefold() == chassis
        if engine_match and chassis_match:
            return (
                "VERIFIED_FIT" if row["verified_oem"] else "CONDITIONAL_FIT",
                row["qualifier_code"],
            )
    return (
        ("CONDITIONAL_FIT", candidates[0]["qualifier_code"]) if candidates else ("UNVERIFIED", None)
    )


@router.post("/catalog/fitment/classify")
async def classify_fitment(
    payload: FitmentClassifyIn,
    user_id: UUID = Depends(require_platform_user),
    factory=Depends(platform_factory),
):
    async with factory() as db:
        classification, qualifier = await _classify(
            db, payload.part_id, payload.model_dump(exclude={"part_id", "condition_grade"})
        )
    return {
        "classification": classification,
        "qualifierCode": qualifier,
        "requiresAcknowledgment": classification != "VERIFIED_FIT",
    }


@router.post("/quick-order/preview")
async def quick_order_preview(
    payload: QuickOrderPreviewIn,
    request: Request,
    user_id: UUID = Depends(require_platform_user),
    factory=Depends(platform_factory),
):
    router_db = store_router(request)
    preview = []
    async with factory() as db:
        for line in payload.lines:
            parts, resolution = await resolve_canonical_parts(db, line.sku)
            if not parts:
                preview.append({"sku": line.sku, "resolution": resolution, "offers": []})
                continue
            part_ids = [r["part_id"] for r in parts]
            offers = (
                (
                    await db.execute(
                        text("""SELECT offer_id,store_id,store_slug,store_name,part_id,condition_grade,unit_price,currency_code,available_qty,is_listable,store_sku_normalized
                FROM marketplace_offer_index WHERE part_id=ANY(:parts) AND is_listable ORDER BY unit_price"""),
                        {"parts": part_ids},
                    )
                )
                .mappings()
                .all()
            )
            offer_list = []
            for offer in offers:
                if line.store_ids and offer["store_id"] not in line.store_ids:
                    continue
                if offer["available_qty"] < line.quantity:
                    continue
                async with router_db.store_session(offer["store_id"]) as (sdb, store_status):
                    acct = (
                        await sdb.execute(
                            text(
                                "SELECT tier_code,status FROM store_b2b_accounts WHERE buyer_user_id=:u"
                            ),
                            {"u": user_id},
                        )
                    ).first()
                    tier = acct[0] if acct and acct[1] == "ACTIVE" else "RETAIL"
                    price = (
                        await sdb.scalar(
                            text("""SELECT tier_unit_price FROM store_price_tiers t JOIN store_inventory i USING(store_part_id)
                        WHERE i.part_id=:part AND t.tier_code=:tier AND t.min_qty<=:qty ORDER BY t.min_qty DESC LIMIT 1"""),
                            {"part": offer["part_id"], "tier": tier, "qty": line.quantity},
                        )
                        if tier != "RETAIL"
                        else None
                    )
                vehicle = line.model_dump(
                    include={"make", "model", "year", "engine_spec", "chassis_code", "vin"}
                )
                classification, qualifier = await _classify(db, offer["part_id"], vehicle)
                core = (
                    await db.execute(
                        text(
                            "SELECT core_deposit_amount,currency_code FROM part_core_policy WHERE part_id=:part AND is_active AND (store_id=:store OR store_id IS NULL) ORDER BY store_id NULLS LAST LIMIT 1"
                        ),
                        {"part": offer["part_id"], "store": offer["store_id"]},
                    )
                ).first()
                offer_list.append(
                    {
                        "offerId": offer["offer_id"],
                        "storeId": offer["store_id"],
                        "store": offer["store_name"],
                        "condition": offer["condition_grade"],
                        "unitPrice": str(price if price is not None else offer["unit_price"]),
                        "currency": offer["currency_code"],
                        "coreDepositPerUnit": str(core[0]) if core else "0.00",
                        "coreDepositCurrency": core[1].strip()
                        if core
                        else offer["currency_code"].strip(),
                        "availableQty": offer["available_qty"],
                        "priceTier": tier,
                        "fitment": classification,
                        "qualifierCode": qualifier,
                        "blocked": classification == "UNVERIFIED"
                        and not (line.b2b_waiver and tier in {"WORKSHOP_B2B", "FLEET_ACCOUNT"}),
                    }
                )
            preview.append(
                {
                    "sku": line.sku,
                    "normalizedSku": normalize_sku(line.sku),
                    "resolution": resolution,
                    "offers": offer_list,
                }
            )
    return {"lines": preview, "dryRun": True}


@router.post("/orders", status_code=status.HTTP_201_CREATED)
async def create_split_order(
    request: Request,
    payload: CheckoutIn | CreateOrderIn,
    x_tenant_slug: str | None = Header(default=None, alias="X-Tenant-Slug"),
    legacy_db=Depends(get_db),
    factory=Depends(platform_factory),
):
    if x_tenant_slug:
        await verify_api_token(
            request.headers.get("X-API-Key"),
            request.headers.get("X-Admin-Key"),
            request.headers.get("X-Admin-Token"),
            request.headers.get("Authorization"),
            request=request,
        )
        legacy_payload = (
            payload
            if isinstance(payload, CreateOrderIn)
            else CreateOrderIn.model_validate(payload.model_dump())
        )
        return await legacy_create_order(legacy_payload, x_tenant_slug, legacy_db)
    if not isinstance(payload, CheckoutIn):
        raise HTTPException(422, "Invalid split checkout payload")
    key = request.headers.get("Idempotency-Key")
    if not key or len(key) < 8 or len(key) > 128:
        raise HTTPException(400, "Idempotency-Key header is required")
    idempotency_key = key
    user_id = await require_platform_user(
        request, request.headers.get("Authorization"), platform_factory(request)
    )
    store_db = store_router(request)
    normalized = json.loads(payload.model_dump_json())
    request_hash = hashlib.sha256(_json(normalized).encode()).hexdigest()
    async with factory() as db:
        async with db.begin():
            await db.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:k,0))"), {"k": idempotency_key}
            )
            prior = (
                await db.execute(
                    text(
                        "SELECT request_hash,response_status,response_json FROM order_idempotency WHERE idempotency_key=:k"
                    ),
                    {"k": idempotency_key},
                )
            ).first()
            if prior:
                if prior[0] != request_hash:
                    raise HTTPException(
                        409, "Idempotency-Key was already used with a different request"
                    )
                return prior[2]
            offers = (
                (
                    await db.execute(
                        text("""SELECT offer_id,store_id,part_id,condition_grade,unit_price,currency_code,available_qty,store_slug
                FROM marketplace_offer_index WHERE offer_id=ANY(:ids) AND is_listable"""),
                        {"ids": [x.offer_id for x in payload.lines]},
                    )
                )
                .mappings()
                .all()
            )
            offer_by_id = {r["offer_id"]: r for r in offers}
            if len(offer_by_id) != len(payload.lines):
                raise HTTPException(409, "One or more offers are no longer available")
            groups: dict[UUID, list[dict[str, object]]] = {}
            subtotal = Decimal("0.00")
            lines_json = []
            for line in payload.lines:
                offer = offer_by_id[line.offer_id]
                if offer["currency_code"].strip() != payload.currency_code:
                    raise HTTPException(
                        409,
                        "Split checkout requires a single offer currency matching the checkout currency",
                    )
                async with store_db.store_session(offer["store_id"]) as (store, store_status):
                    inv = (
                        await store.execute(
                            text(
                                "SELECT store_part_id,unit_price,currency_code,stock_on_hand-stock_reserved FROM store_inventory WHERE part_id=:part AND condition_grade=:grade"
                            ),
                            {"part": offer["part_id"], "grade": offer["condition_grade"]},
                        )
                    ).first()
                    if store_status != "ACTIVE" or not inv or inv[3] < line.quantity:
                        raise HTTPException(
                            409, "Offer stock or store status changed; refresh the quote"
                        )
                    account = (
                        await store.execute(
                            text(
                                "SELECT tier_code,status FROM store_b2b_accounts WHERE buyer_user_id=:u"
                            ),
                            {"u": user_id},
                        )
                    ).first()
                    tier = account[0] if account and account[1] == "ACTIVE" else "RETAIL"
                    tier_price = (
                        await store.scalar(
                            text(
                                "SELECT tier_unit_price FROM store_price_tiers WHERE store_part_id=:part AND tier_code=:tier AND min_qty<=:qty ORDER BY min_qty DESC LIMIT 1"
                            ),
                            {"part": inv[0], "tier": tier, "qty": line.quantity},
                        )
                        if tier != "RETAIL"
                        else None
                    )
                    current_price = Decimal(str(tier_price if tier_price is not None else inv[1]))
                listed_price = Decimal(str(offer["unit_price"]))
                if current_price != listed_price and not payload.price_confirmed:
                    raise HTTPException(
                        409,
                        {
                            "code": "price_changed",
                            "offerId": str(line.offer_id),
                            "currentUnitPrice": str(current_price),
                        },
                    )
                price = current_price.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                classification, qualifier = await _classify(
                    db,
                    offer["part_id"],
                    line.model_dump(
                        include={"make", "model", "year", "engine_spec", "chassis_code", "vin"}
                    ),
                )
                if classification != "VERIFIED_FIT" and not (
                    line.fitment_acknowledged
                    or (classification == "UNVERIFIED" and line.b2b_waiver)
                ):
                    raise HTTPException(
                        409, {"code": "fitment_waiver_required", "offerId": str(line.offer_id)}
                    )
                core = (
                    await db.execute(
                        text(
                            "SELECT core_deposit_amount,return_window_days,currency_code FROM part_core_policy WHERE part_id=:part AND is_active AND (store_id=:store OR store_id IS NULL) ORDER BY store_id NULLS LAST LIMIT 1"
                        ),
                        {"part": offer["part_id"], "store": offer["store_id"]},
                    )
                ).first()
                if core and core[2].strip() != payload.currency_code:
                    raise HTTPException(
                        409,
                        {"code": "core_deposit_currency_mismatch", "offerId": str(line.offer_id)},
                    )
                amount = (price * line.quantity).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                core_total = (
                    (Decimal(str(core[0])) * line.quantity).quantize(
                        Decimal("0.01"), rounding=ROUND_HALF_UP
                    )
                    if core
                    else Decimal("0.00")
                )
                subtotal += amount + core_total
                record = {
                    "offer_id": str(line.offer_id),
                    "part_id": str(offer["part_id"]),
                    "qty": line.quantity,
                    "unit_price": str(price),
                    "currency": offer["currency_code"],
                    "condition_grade": offer["condition_grade"],
                    "fitment": classification,
                    "qualifier": qualifier,
                    "waiver_type": "B2B_QUICK_ORDER_WAIVER"
                    if line.b2b_waiver
                    else "BUYER_CONFIRMATION",
                    "core_deposit_amount": str(core[0]) if core else "0.00",
                    "core_total": str(core_total),
                    "core_return_window_days": core[1] if core else None,
                    "vehicle": line.model_dump(
                        include={"make", "model", "year", "engine_spec", "chassis_code", "vin"}
                    ),
                }
                groups.setdefault(offer["store_id"], []).append(record)
                lines_json.append(record)
            currency = payload.currency_code
            rate = Decimal("1")
            captured = datetime.now(UTC)
            if currency != "YER":
                fx = (
                    await db.execute(
                        text(
                            "SELECT rate,effective_at FROM fx_rates WHERE from_currency=:c AND to_currency='YER' AND effective_at<=now() ORDER BY effective_at DESC LIMIT 1"
                        ),
                        {"c": currency},
                    )
                ).first()
                if not fx:
                    raise HTTPException(409, "No current FX rate is available")
                rate, captured = Decimal(str(fx[0])), fx[1]
            base_total = (subtotal * rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            order_id, reference, lookup_token = (
                uuid4(),
                f"SP{secrets.token_hex(6).upper()}",
                secrets.token_urlsafe(32),
            )
            await db.execute(
                text(
                    "INSERT INTO order_idempotency(idempotency_key,buyer_user_id,request_hash,response_status,response_json) VALUES (:k,:u,:h,201,'{}')"
                ),
                {"k": idempotency_key, "u": user_id, "h": request_hash},
            )
            await db.execute(
                text("""INSERT INTO parent_orders(parent_order_id,order_reference,idempotency_key,buyer_user_id,buyer_contact_json,currency_code,base_currency_code,fx_rate_to_base,fx_rate_captured_at,items_subtotal,delivery_total,commission_total,grand_total,base_grand_total,composite_status,order_lines_json,lookup_token_hash)
                VALUES (:id,:ref,:k,:u,CAST(:contact AS jsonb),:currency,'YER',:rate,:captured,:subtotal,0,0,:total,:base,'PENDING_STORE',CAST(:lines AS jsonb),:lookup_hash)"""),
                {
                    "id": order_id,
                    "ref": reference,
                    "k": idempotency_key,
                    "u": user_id,
                    "contact": _json(payload.buyer_contact),
                    "currency": currency,
                    "rate": rate,
                    "captured": captured,
                    "subtotal": subtotal,
                    "total": subtotal,
                    "base": base_total,
                    "lines": _json(lines_json),
                    "lookup_hash": hashlib.sha256(lookup_token.encode()).hexdigest(),
                },
            )
            for store_id, lines in groups.items():
                sub_id = uuid4()
                amount = sum(
                    (
                        Decimal(x["unit_price"]) * int(x["qty"]) + Decimal(str(x.get("core_total", "0")))
                        for x in lines
                    ),
                    Decimal("0"),
                )
                await db.execute(
                    text(
                        "INSERT INTO sub_order_routing_index(sub_order_id,parent_order_id,order_reference,store_id,subtotal,delivery_fee,commission_amount) VALUES (:s,:p,:r,:store,:amount,0,0)"
                    ),
                    {
                        "s": sub_id,
                        "p": order_id,
                        "r": reference,
                        "store": store_id,
                        "amount": amount,
                    },
                )
                eid = uuid4()
                await db.execute(
                    text(
                        "INSERT INTO order_outbox_events(event_id,aggregate_type,aggregate_id,target_store_id,event_type,payload_json) VALUES (:e,'SUB_ORDER',:s,:store,'SUB_ORDER_CREATED',CAST(:payload AS jsonb))"
                    ),
                    {
                        "e": eid,
                        "s": sub_id,
                        "store": store_id,
                        "payload": _json(
                            {
                                "event_id": str(eid),
                                "parent_order_id": str(order_id),
                                "sub_order_id": str(sub_id),
                                "order_reference": reference,
                                "buyer_user_id": str(user_id),
                                "currency_code": currency,
                                "fx_rate_to_base": str(rate),
                                "lines": lines,
                            }
                        ),
                    },
                )
                for item in lines:
                    await db.execute(
                        text(
                            "INSERT INTO order_fitment_acknowledgments(parent_order_id,sub_order_id,part_id,store_id,classification,qualifier_code,vehicle_snapshot_json,waiver_type,acknowledged_by_user_id) VALUES (:parent,:sub,:part,:store,:classification,:qualifier,CAST(:vehicle AS jsonb),:waiver,:buyer)"
                        ),
                        {
                            "parent": order_id,
                            "sub": sub_id,
                            "part": item["part_id"],
                            "store": store_id,
                            "classification": item["fitment"],
                            "qualifier": item["qualifier"],
                            "vehicle": _json(item["vehicle"]),
                            "waiver": item["waiver_type"],
                            "buyer": user_id,
                        },
                    )
            response = {
                "orderReference": reference,
                "parentOrderId": str(order_id),
                "status": "PENDING_STORE",
                "total": str(subtotal),
                "currency": currency,
                "lookupToken": lookup_token,
                "stores": len(groups),
            }
            await db.execute(
                text(
                    "UPDATE order_idempotency SET parent_order_id=:id,response_json=CAST(:response AS jsonb) WHERE idempotency_key=:k"
                ),
                {"id": order_id, "response": _json(response), "k": idempotency_key},
            )
            return response


@router.get("/orders")
async def list_buyer_orders(
    request: Request,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    x_tenant_slug: str | None = Header(default=None, alias="X-Tenant-Slug"),
    legacy_db=Depends(get_db),
    factory=Depends(platform_factory),
):
    if x_tenant_slug:
        await verify_api_token(
            request.headers.get("X-API-Key"),
            request.headers.get("X-Admin-Key"),
            request.headers.get("X-Admin-Token"),
            request.headers.get("Authorization"),
            request=request,
        )
        return await legacy_list_orders(x_tenant_slug, legacy_db, limit=min(page_size, 200))
    user_id = await require_platform_user(
        request, request.headers.get("Authorization"), factory
    )
    async with factory() as db:
        rows = (
            (
                await db.execute(
                    text(
                        "SELECT order_reference,composite_status,payment_status,grand_total,currency_code,created_at FROM parent_orders WHERE buyer_user_id=:u ORDER BY created_at DESC LIMIT :n OFFSET :off"
                    ),
                    {"u": user_id, "n": page_size, "off": (page - 1) * page_size},
                )
            )
            .mappings()
            .all()
        )
    return {"items": [dict(r) for r in rows], "page": page, "pageSize": page_size}


@router.get("/orders/{order_reference}")
async def get_buyer_order(
    order_reference: str,
    request: Request,
    lookup_token: str | None = None,
    x_tenant_slug: str | None = Header(default=None, alias="X-Tenant-Slug"),
    legacy_db=Depends(get_db),
    factory=Depends(platform_factory),
):
    if x_tenant_slug:
        await verify_api_token(
            request.headers.get("X-API-Key"),
            request.headers.get("X-Admin-Key"),
            request.headers.get("X-Admin-Token"),
            request.headers.get("Authorization"),
            request=request,
        )
        return await legacy_get_order_detail(order_reference, x_tenant_slug, legacy_db)
    # Token lookup is throttled per client; authenticated owner checks are added through the normal bearer dependency below.
    now = __import__("time").monotonic()
    key = request.client.host if request.client else "unknown"
    hits = [t for t in _lookup_hits.get(key, []) if now - t < 60]
    if len(hits) >= 30:
        raise HTTPException(429, "Order lookup rate limit exceeded")
    hits.append(now)
    _lookup_hits[key] = hits
    async with factory() as db:
        row = (
            (
                await db.execute(
                    text(
                        "SELECT order_reference,buyer_user_id,composite_status,payment_status,currency_code,grand_total,order_lines_json,lookup_token_hash FROM parent_orders WHERE order_reference=:r"
                    ),
                    {"r": order_reference},
                )
            )
            .mappings()
            .first()
        )
    if not row:
        raise HTTPException(404, "Order not found")
    is_owner = False
    auth = request.headers.get("Authorization", "")
    if auth.lower().startswith("bearer "):
        try:
            uid = await require_platform_user(request, auth, factory)
            is_owner = uid == row["buyer_user_id"]
        except HTTPException:
            pass
    if lookup_token:
        is_owner = hmac.compare_digest(
            row["lookup_token_hash"] or "", hashlib.sha256(lookup_token.encode()).hexdigest()
        )
    if not is_owner:
        raise HTTPException(401, "Owner session or valid lookup token required")
    return {k: v for k, v in row.items() if k not in {"buyer_user_id", "lookup_token_hash"}}


@router.get("/me/vehicles")
async def list_vehicles(
    user_id: UUID = Depends(require_platform_user), factory=Depends(platform_factory)
):
    async with factory() as db:
        rows = (
            (
                await db.execute(
                    text(
                        "SELECT vehicle_id,label,make,model,year,engine_spec,chassis_code,vin,created_at FROM buyer_saved_vehicles WHERE buyer_user_id=:u ORDER BY created_at DESC"
                    ),
                    {"u": user_id},
                )
            )
            .mappings()
            .all()
        )
    return [dict(r) for r in rows]


@router.post("/me/vehicles", status_code=201)
async def save_vehicle(
    payload: VehicleIn,
    user_id: UUID = Depends(require_platform_user),
    factory=Depends(platform_factory),
):
    async with factory() as db:
        row = (
            await db.execute(
                text(
                    """INSERT INTO buyer_saved_vehicles(buyer_user_id,label,make,model,year,engine_spec,chassis_code,vin) VALUES (:u,:label,:make,:model,:year,:engine,:chassis,:vin) RETURNING vehicle_id"""
                ),
                {
                    "u": user_id,
                    "label": payload.label,
                    "make": payload.make,
                    "model": payload.model,
                    "year": payload.year,
                    "engine": payload.engine_spec,
                    "chassis": payload.chassis_code,
                    "vin": payload.vin,
                },
            )
        ).first()
        await db.commit()
    return {"vehicleId": row[0]}


@router.delete("/me/vehicles/{vehicle_id}", status_code=204)
async def delete_vehicle(
    vehicle_id: UUID,
    user_id: UUID = Depends(require_platform_user),
    factory=Depends(platform_factory),
):
    async with factory() as db:
        result = await db.execute(
            text("DELETE FROM buyer_saved_vehicles WHERE vehicle_id=:id AND buyer_user_id=:u"),
            {"id": vehicle_id, "u": user_id},
        )
        await db.commit()
        if not result.rowcount:
            raise HTTPException(404, "Vehicle not found")
