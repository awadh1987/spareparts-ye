from __future__ import annotations

import json
import os
from types import SimpleNamespace
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.requests import Request

from app.db.router import StoreConnectionRouter
from app.isolated.catalog_orders import create_split_order
from app.isolated.normalization import normalize_sku
from app.isolated.schemas import CheckoutIn, RfqCreateIn, RmaCreateIn, RmaResolveIn, StoreQuoteIn
from app.isolated.store_workflows import (
    accept_quote,
    create_rfq,
    create_rma,
    resolve_rma,
    submit_rfq_quote,
)
from app.isolated.workers import consume_platform_events, publish_store_events


def _url(name: str, expected_db: str) -> str:
    raw = os.environ.get(name, "").strip()
    if not raw:
        pytest.skip(f"{name} is unset; isolated SPMP test databases are not configured")
    parsed = make_url(raw)
    if (
        parsed.drivername != "postgresql+asyncpg"
        or parsed.database != expected_db
        or parsed.host not in {"127.0.0.1", "localhost"}
        or parsed.port in {None, 5432}
    ):
        pytest.fail(f"{name} must point to {expected_db} on a non-default loopback port")
    return raw


@pytest_asyncio.fixture
async def isolated_environment():
    platform_url = _url("SPMP_ISOLATED_TEST_PLATFORM_URL", "spmp_platform")
    store_url = _url("SPMP_ISOLATED_TEST_STORE_B_URL", "spmp_store_test_b")
    secret_name = os.environ.get("SPMP_ISOLATED_TEST_SECRET_ENV", "SPMP_TEST_STORE_PASSWORD")
    password = os.environ.get(secret_name)
    if not password:
        pytest.fail("Store database test credential environment variable is unset")
    platform_engine = create_async_engine(platform_url, pool_size=3, max_overflow=0)
    store_engine = create_async_engine(store_url, pool_size=1, max_overflow=0)
    factory = async_sessionmaker(platform_engine, expire_on_commit=False)

    async def resolve(ref: str) -> str:
        if ref != f"env://{secret_name}":
            raise ValueError("unexpected test secret reference")
        return password

    parsed_store = make_url(store_url)
    store_id = uuid4()
    user_id = uuid4()
    part_id = uuid4()
    offer_id = uuid4()
    token = "temporary-platform-session-" + uuid4().hex
    async with platform_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO platform_users(user_id,email,full_name) VALUES (:id,:email,'Integration buyer')"
            ),
            {"id": user_id, "email": f"{user_id}@isolated.test"},
        )
        await conn.execute(
            text(
                "INSERT INTO platform_user_sessions(token_hash,user_id,expires_at) VALUES (:hash,:user,now()+interval '1 hour')"
            ),
            {"hash": __import__("hashlib").sha256(token.encode()).hexdigest(), "user": user_id},
        )
        await conn.execute(
            text(
                "INSERT INTO stores(store_id,slug,display_name,db_name,db_host,db_port,db_secret_ref,status,provisioning_state) VALUES (:id,'test_b','Test B','spmp_store_test_b',:host,:port,:secret,'ACTIVE','READY')"
            ),
            {
                "id": store_id,
                "host": parsed_store.host,
                "port": parsed_store.port,
                "secret": f"env://{secret_name}",
            },
        )
        await conn.execute(
            text(
                "INSERT INTO canonical_parts(part_id,sku_canonical,sku_normalized,brand,category,title) VALUES (:id,'AR-101','AR101','Test','Parts','Test alternator')"
            ),
            {"id": part_id},
        )
        await conn.execute(
            text(
                "INSERT INTO part_core_policy(part_id,store_id,core_deposit_amount,return_window_days,currency_code) VALUES (:part,:store,5,30,'YER')"
            ),
            {"part": part_id, "store": store_id},
        )
        await conn.execute(
            text(
                "INSERT INTO part_fitments(part_id,make,model,year_from,year_to,verified_oem) VALUES (:id,'Toyota','Yaris',2018,2020,true)"
            ),
            {"id": part_id},
        )
        await conn.execute(
            text(
                "INSERT INTO marketplace_offer_index(offer_id,store_id,store_slug,store_name,part_id,sku_canonical,sku_normalized,title,brand,category,condition_grade,unit_price,currency_code,available_qty,is_listable,source_updated_at) VALUES (:offer,:store,'test_b','Test B',:part,'AR-101','AR101','Test alternator','Test','Parts','NEW_OEM',25,'YER',5,true,now())"
            ),
            {"offer": offer_id, "store": store_id, "part": part_id},
        )
        await conn.execute(
            text(
                "INSERT INTO store_memberships(user_id,store_id,role_code) VALUES (:user,:store,'STORE_MANAGER')"
            ),
            {"user": user_id, "store": store_id},
        )
    async with store_engine.begin() as conn:
        await conn.execute(
            text("INSERT INTO store_settings(store_id,display_name) VALUES (:id,'Test B')"),
            {"id": store_id},
        )
        await conn.execute(
            text(
                "INSERT INTO store_inventory(part_id,store_sku,store_sku_normalized,condition_grade,unit_price,currency_code,stock_on_hand) VALUES (:part,'AR-101','AR101','NEW_OEM',25,'YER',5)"
            ),
            {"part": part_id},
        )
    router = StoreConnectionRouter(factory, resolve, db_user=parsed_store.username or "spmp_test")
    app = SimpleNamespace(
        state=SimpleNamespace(platform_session_factory=factory, store_connection_router=router)
    )

    def request(body: dict[str, object], idempotency: str) -> Request:
        headers = [
            (b"authorization", f"Bearer {token}".encode()),
            (b"idempotency-key", idempotency.encode()),
        ]
        sent = False

        async def receive():
            nonlocal sent
            if sent:
                return {"type": "http.disconnect"}
            sent = True
            return {"type": "http.request", "body": json.dumps(body).encode(), "more_body": False}

        return Request(
            {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": "POST",
                "scheme": "http",
                "path": "/api/v1/orders",
                "raw_path": b"/api/v1/orders",
                "query_string": b"",
                "headers": headers,
                "client": ("127.0.0.1", 12345),
                "server": ("test", 80),
                "app": app,
            },
            receive,
        )

    yield SimpleNamespace(
        platform_engine=platform_engine,
        store_engine=store_engine,
        factory=factory,
        router=router,
        store_id=store_id,
        user_id=user_id,
        part_id=part_id,
        offer_id=offer_id,
        token=token,
        app=app,
        make_request=request,
    )
    await router.close_all()
    await store_engine.dispose()
    await platform_engine.dispose()


def test_latin_and_arabic_sku_normalization() -> None:
    assert normalize_sku(" ab-١٢٣ ") == "AB123"
    assert normalize_sku("أ-بـج") == "ابج"


@pytest.mark.asyncio
async def test_idempotent_checkout_outbox_delivery_and_reverse_projection(
    isolated_environment,
) -> None:
    env = isolated_environment
    body = {
        "currency_code": "YER",
        "buyer_contact": {"name": "Buyer"},
        "price_confirmed": True,
        "lines": [
            {
                "offer_id": str(env.offer_id),
                "quantity": 1,
                "fitment_acknowledged": True,
                "make": "Toyota",
                "model": "Yaris",
                "year": 2019,
            }
        ],
    }
    response = await create_split_order(
        env.make_request(body, "checkout-test-key-0001"),
        CheckoutIn.model_validate(body),
        x_tenant_slug=None,
        legacy_db=None,
        factory=env.factory,
    )
    replay = await create_split_order(
        env.make_request(body, "checkout-test-key-0001"),
        CheckoutIn.model_validate(body),
        x_tenant_slug=None,
        legacy_db=None,
        factory=env.factory,
    )
    assert response["parentOrderId"] == replay["parentOrderId"]
    mismatch = dict(body)
    mismatch["buyer_contact"] = {"name": "Different"}
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as conflict:
        await create_split_order(
            env.make_request(mismatch, "checkout-test-key-0001"),
            CheckoutIn.model_validate(mismatch),
            x_tenant_slug=None,
            legacy_db=None,
            factory=env.factory,
        )
    assert conflict.value.status_code == 409

    await consume_platform_events(env.factory, env.router)
    async with env.store_engine.connect() as conn:
        assert (
            await conn.scalar(
                text("SELECT count(*) FROM store_sub_orders WHERE order_reference=:ref"),
                {"ref": response["orderReference"]},
            )
            == 1
        )
        await conn.execute(
            text(
                "INSERT INTO store_outbox_events(aggregate_type,aggregate_id,event_type,payload_json) VALUES ('INVENTORY',:part,'INVENTORY_CHANGED',CAST(:body AS jsonb))"
            ),
            {
                "part": env.part_id,
                "body": json.dumps({"part_id": str(env.part_id), "available_qty": 0}),
            },
        )
        await conn.commit()
    assert (await env.router._fetch_store_routing(env.store_id))["status"] == "ACTIVE"
    await publish_store_events(env.factory, env.router)
    async with env.platform_engine.connect() as conn:
        offer = (
            await conn.execute(
                text(
                    "SELECT available_qty,is_listable FROM marketplace_offer_index WHERE offer_id=:id"
                ),
                {"id": env.offer_id},
            )
        ).first()
        assert offer == (0, False)

    rfq = await create_rfq(
        RfqCreateIn(part_description="Alternator", quantity_needed=1),
        env.make_request({}, "rfq-request-key-001"),
        user_id=env.user_id,
        factory=env.factory,
    )
    await consume_platform_events(env.factory, env.router)
    from uuid import UUID

    rfq_id = UUID(rfq["rfqId"])
    quote = await submit_rfq_quote(
        env.store_id,
        rfq_id,
        StoreQuoteIn(offered_part_id=env.part_id, condition_grade="NEW_OEM", unit_price="24.00"),
        env.make_request({}, "rfq-quote-key-001"),
        membership={"user_id": env.user_id, "role_code": "STORE_MANAGER"},
        factory=env.factory,
    )
    accepted = await accept_quote(
        rfq_id, UUID(quote["quoteId"]), user_id=env.user_id, factory=env.factory
    )
    await consume_platform_events(env.factory, env.router)
    async with env.platform_engine.connect() as conn:
        sub_order = await conn.scalar(
            text("SELECT sub_order_id FROM sub_order_routing_index WHERE order_reference=:ref"),
            {"ref": accepted["orderReference"]},
        )
    async with env.store_engine.begin() as conn:
        await conn.execute(
            text("UPDATE store_sub_orders SET status='DISPATCHED' WHERE sub_order_id=:id"),
            {"id": sub_order},
        )
        await conn.execute(
            text(
                "UPDATE sub_order_lines SET qty_ordered=2,qty_dispatched=2 WHERE sub_order_id=:id"
            ),
            {"id": sub_order},
        )
        line_id = await conn.scalar(
            text("SELECT sub_order_line_id FROM sub_order_lines WHERE sub_order_id=:id"),
            {"id": sub_order},
        )
    rma = await create_rma(
        sub_order,
        RmaCreateIn(
            sub_order_id=sub_order,
            sub_order_line_id=line_id,
            quantity=1,
            reason_code="DEFECTIVE_WARRANTY",
        ),
        env.make_request({}, "rma-request-key-001"),
        idempotency_key="rma-request-key-001",
        user_id=env.user_id,
        factory=env.factory,
    )
    await resolve_rma(
        env.store_id,
        UUID(rma["rmaId"]),
        RmaResolveIn(disposition="RESTOCK_SELLABLE", quantity_accepted=1, refund_amount="24.00"),
        env.make_request({}, "rma-resolve-key-001"),
        membership={"user_id": env.user_id, "role_code": "STORE_MANAGER"},
    )
    scrap_rma = await create_rma(
        sub_order,
        RmaCreateIn(
            sub_order_id=sub_order,
            sub_order_line_id=line_id,
            quantity=1,
            reason_code="DAMAGED_IN_TRANSIT",
        ),
        env.make_request({}, "rma-scrap-key-001"),
        idempotency_key="rma-scrap-key-001",
        user_id=env.user_id,
        factory=env.factory,
    )
    await resolve_rma(
        env.store_id,
        UUID(scrap_rma["rmaId"]),
        RmaResolveIn(disposition="SCRAP_DAMAGED", quantity_accepted=1, refund_amount="24.00"),
        env.make_request({}, "rma-scrap-resolve-001"),
        membership={"user_id": env.user_id, "role_code": "STORE_MANAGER"},
    )
    await publish_store_events(env.factory, env.router)
    async with env.store_engine.connect() as conn:
        assert (
            await conn.scalar(
                text("SELECT status FROM store_rfq_inbox WHERE rfq_id=:id"), {"id": rfq_id}
            )
            == "ACCEPTED"
        )
        assert (
            await conn.scalar(
                text("SELECT count(*) FROM ledger_entries WHERE source_type='RMA_REFUND'")
            )
            == 2
        )
        assert (
            await conn.scalar(
                text("SELECT count(*) FROM ledger_entries WHERE source_type='CORE_DEPOSIT'")
            )
            == 2
        )
