from __future__ import annotations

import os
from collections.abc import AsyncIterator
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine


def _test_database_url(name: str) -> str:
    raw = os.environ.get(name, "").strip()
    if not raw:
        pytest.skip(f"{name} is unset; isolated SPMP test databases are not configured")
    url = make_url(raw)
    db_name = url.database or ""
    valid_prefix = "spmp_test_" if name.endswith("PLATFORM_URL") else "spmp_store_test_"
    if (
        url.drivername != "postgresql+asyncpg"
        or not db_name.startswith(valid_prefix)
        or url.host not in {"127.0.0.1", "localhost"}
        or url.port in {None, 5432}
    ):
        pytest.fail(
            f"{name} must use a loopback test server on a non-default port and DB prefix {valid_prefix}"
        )
    return raw


@pytest_asyncio.fixture
async def store_engines() -> AsyncIterator[tuple[AsyncEngine, AsyncEngine]]:
    url_a = _test_database_url("SPMP_ISOLATED_TEST_STORE_A_URL")
    url_b = _test_database_url("SPMP_ISOLATED_TEST_STORE_B_URL")
    if make_url(url_a).database == make_url(url_b).database:
        pytest.fail("Store A and Store B tests must use different dedicated test databases")
    engine_a = create_async_engine(url_a, pool_size=1, max_overflow=0)
    engine_b = create_async_engine(url_b, pool_size=1, max_overflow=0)
    try:
        yield engine_a, engine_b
    finally:
        await engine_a.dispose()
        await engine_b.dispose()


async def _install_test_store_row(connection: AsyncConnection, store_id) -> None:
    await connection.execute(
        text("INSERT INTO store_settings(store_id,display_name) VALUES (:id,'Isolation test')"),
        {"id": store_id},
    )


@pytest.mark.asyncio
async def test_store_a_mutation_is_not_visible_in_store_b(
    store_engines: tuple[AsyncEngine, AsyncEngine],
) -> None:
    engine_a, engine_b = store_engines
    sku = f"ISOTEST-{uuid4().hex}"
    async with engine_a.connect() as connection_a, engine_b.connect() as connection_b:
        tx = await connection_a.begin()
        try:
            await _install_test_store_row(connection_a, uuid4())
            await connection_a.execute(
                text("""
                  INSERT INTO store_inventory(store_sku,store_sku_normalized,part_id,condition_grade,unit_price)
                  VALUES (:sku,:sku,:part,'NEW_OEM',12.50)
                """),
                {"sku": sku, "part": uuid4()},
            )
            count = await connection_b.scalar(
                text("SELECT count(*) FROM store_inventory WHERE store_sku=:sku"), {"sku": sku}
            )
            assert count == 0
        finally:
            await tx.rollback()


@pytest.mark.asyncio
async def test_store_and_period_lock_triggers_reject_writes(
    store_engines: tuple[AsyncEngine, AsyncEngine],
) -> None:
    engine_a, _ = store_engines
    async with engine_a.connect() as connection:
        tx = await connection.begin()
        try:
            store_id = uuid4()
            await _install_test_store_row(connection, store_id)
            await connection.execute(
                text("UPDATE store_settings SET is_write_locked=true WHERE store_id=:id"),
                {"id": store_id},
            )
            nested = await connection.begin_nested()
            with pytest.raises(DBAPIError) as locked_error:
                await connection.execute(
                    text("""
                      INSERT INTO store_inventory(store_sku,store_sku_normalized,part_id,condition_grade,unit_price)
                      VALUES (:sku,:sku,:part,'NEW_OEM',1)
                    """),
                    {"sku": f"LOCK-{uuid4().hex}", "part": uuid4()},
                )
            await nested.rollback()
            assert "store writes are locked" in str(locked_error.value.orig)

            await connection.execute(
                text("UPDATE store_settings SET is_write_locked=false WHERE store_id=:id"),
                {"id": store_id},
            )
            period = await connection.scalar(text("SELECT to_char(current_date,'YYYY-MM')"))
            await connection.execute(
                text("INSERT INTO period_locks(period_code,is_closed) VALUES (:period,true)"),
                {"period": period},
            )
            nested = await connection.begin_nested()
            with pytest.raises(DBAPIError) as period_error:
                await connection.execute(
                    text("""
                      INSERT INTO store_inventory(store_sku,store_sku_normalized,part_id,condition_grade,unit_price)
                      VALUES (:sku,:sku,:part,'NEW_OEM',1)
                    """),
                    {"sku": f"PERIOD-{uuid4().hex}", "part": uuid4()},
                )
            await nested.rollback()
            assert "fiscal period" in str(period_error.value.orig)
        finally:
            await tx.rollback()


async def _expect_named_constraint(
    connection: AsyncConnection, statement: str, params: dict[str, object], constraint: str
) -> None:
    nested = await connection.begin_nested()
    with pytest.raises(DBAPIError) as error:
        await connection.execute(text(statement), params)
    await nested.rollback()
    assert constraint in str(error.value.orig)


async def _expect_unique_violation(
    connection: AsyncConnection, statement: str, params: dict[str, object]
) -> None:
    nested = await connection.begin_nested()
    with pytest.raises(DBAPIError) as error:
        await connection.execute(text(statement), params)
    await nested.rollback()
    assert "duplicate key" in str(error.value.orig).lower()


@pytest.mark.asyncio
async def test_procurement_dispatch_rma_core_and_ledger_constraints(
    store_engines: tuple[AsyncEngine, AsyncEngine],
) -> None:
    engine_a, _ = store_engines
    async with engine_a.connect() as connection:
        tx = await connection.begin()
        try:
            await _install_test_store_row(connection, uuid4())
            part = uuid4()
            inventory = await connection.scalar(
                text("""
                  INSERT INTO store_inventory(store_sku,store_sku_normalized,part_id,condition_grade,unit_price)
                  VALUES (:sku,:sku,:part,'NEW_OEM',10) RETURNING store_part_id
                """),
                {"sku": f"CONSTRAINT-{uuid4().hex}", "part": part},
            )
            po = await connection.scalar(
                text(
                    "INSERT INTO procurement_orders(po_number,supplier_name) VALUES (:n,'test') RETURNING po_id"
                ),
                {"n": f"PO-{uuid4().hex}"},
            )
            await _expect_named_constraint(
                connection,
                """
              INSERT INTO procurement_lines(po_id,store_part_id,ordered_qty,received_qty,rejected_qty,unit_cost)
              VALUES (:po,:part,2,2,1,1)
            """,
                {"po": po, "part": inventory},
                "procurement_lines_check",
            )
            await connection.execute(
                text("""
              INSERT INTO procurement_lines(po_id,store_part_id,ordered_qty,unit_cost)
              VALUES (:po,:part,2,1)
            """),
                {"po": po, "part": inventory},
            )
            await _expect_unique_violation(
                connection,
                """
              INSERT INTO procurement_lines(po_id,store_part_id,ordered_qty,unit_cost)
              VALUES (:po,:part,2,1)
            """,
                {"po": po, "part": inventory},
            )

            sub_order = await connection.scalar(
                text("""
              INSERT INTO store_sub_orders(parent_order_id,order_reference) VALUES (:id,:ref) RETURNING sub_order_id
            """),
                {"id": uuid4(), "ref": f"O-{uuid4().hex[:20]}"},
            )
            line = await connection.scalar(
                text("""
              INSERT INTO sub_order_lines(sub_order_id,store_part_id,qty_ordered,unit_price)
              VALUES (:order,:part,2,10) RETURNING sub_order_line_id
            """),
                {"order": sub_order, "part": inventory},
            )
            await _expect_named_constraint(
                connection,
                """
              INSERT INTO sub_order_lines(sub_order_id,store_part_id,qty_ordered,qty_cancelled,qty_dispatched,unit_price)
              VALUES (:order,:part,1,1,1,10)
            """,
                {"order": sub_order, "part": inventory},
                "sub_order_lines_check",
            )
            await connection.execute(
                text("UPDATE sub_order_lines SET qty_dispatched=1 WHERE sub_order_line_id=:line"),
                {"line": line},
            )
            await _expect_named_constraint(
                connection,
                """
              INSERT INTO rma_cases(rma_reference,sub_order_id,sub_order_line_id,qty_requested,qty_accepted,opened_by,idempotency_key)
              VALUES (:ref,:order,:line,1,2,:buyer,:idem)
            """,
                {
                    "ref": f"R-{uuid4().hex[:20]}",
                    "order": sub_order,
                    "line": line,
                    "buyer": uuid4(),
                    "idem": f"RMA-{uuid4().hex}",
                },
                "rma_cases_check",
            )
            rma_ref = f"R-{uuid4().hex[:20]}"
            await connection.execute(
                text("""
              INSERT INTO rma_cases(rma_reference,sub_order_id,sub_order_line_id,qty_requested,opened_by,idempotency_key)
              VALUES (:ref,:order,:line,1,:buyer,:idem)
            """),
                {
                    "ref": rma_ref,
                    "order": sub_order,
                    "line": line,
                    "buyer": uuid4(),
                    "idem": f"RMA-{uuid4().hex}",
                },
            )
            await connection.execute(
                text("UPDATE sub_order_lines SET qty_dispatched=2 WHERE sub_order_line_id=:line"),
                {"line": line},
            )
            await _expect_unique_violation(
                connection,
                """
              INSERT INTO rma_cases(rma_reference,sub_order_id,sub_order_line_id,qty_requested,opened_by,idempotency_key)
              VALUES (:ref,:order,:line,1,:buyer,:idem)
            """,
                {
                    "ref": rma_ref,
                    "order": sub_order,
                    "line": line,
                    "buyer": uuid4(),
                    "idem": f"RMA-{uuid4().hex}",
                },
            )
            core_key = f"CORE-{uuid4().hex}"
            core_params = {
                "order": sub_order,
                "line": line,
                "buyer": uuid4(),
                "part": inventory,
                "key": core_key,
            }
            core_insert = """
              INSERT INTO core_deposit_records(sub_order_id,sub_order_line_id,buyer_user_id,store_part_id,
                core_deposit_amount,fx_rate_to_base,base_deposit_amount,return_due_at,last_transition_idem_key)
              VALUES (:order,:line,:buyer,:part,10,1,10,now()+interval '10 days',:key)
            """
            await connection.execute(text(core_insert), core_params)
            await _expect_unique_violation(connection, core_insert, core_params)
            await _expect_named_constraint(
                connection,
                """
              INSERT INTO core_deposit_records(sub_order_id,sub_order_line_id,buyer_user_id,store_part_id,
                core_deposit_amount,fx_rate_to_base,base_deposit_amount,return_due_at)
              VALUES (:order,:line,:buyer,:part,10,1,9,now()+interval '10 days')
            """,
                {"order": sub_order, "line": line, "buyer": uuid4(), "part": inventory},
                "core_deposit_records_check",
            )
            await _expect_named_constraint(
                connection,
                """
              INSERT INTO ledger_entries(entry_date,source_type,source_id,account_code,debit,amount,base_amount,idempotency_key)
              VALUES (current_date,'TEST','1','1000',10,10,9,:key)
            """,
                {"key": f"LEDGER-{uuid4().hex}"},
                "chk_ledger_base_amount",
            )
            ledger_key = f"LEDGER-{uuid4().hex}"
            ledger_insert = """
              INSERT INTO ledger_entries(entry_date,source_type,source_id,account_code,debit,amount,base_amount,idempotency_key)
              VALUES (current_date,'TEST','2','1000',10,10,10,:key)
            """
            await connection.execute(text(ledger_insert), {"key": ledger_key})
            await _expect_unique_violation(connection, ledger_insert, {"key": ledger_key})
            await _expect_unique_violation(
                connection,
                """
              INSERT INTO store_inventory(store_sku,store_sku_normalized,part_id,condition_grade,unit_price)
              VALUES (:sku,:sku,:part,'NEW_OEM',10)
            """,
                {
                    "sku": (
                        await connection.scalar(
                            text("SELECT store_sku FROM store_inventory LIMIT 1")
                        )
                    ),
                    "part": uuid4(),
                },
            )
        finally:
            await tx.rollback()
