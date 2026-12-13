from __future__ import annotations

import uuid
from datetime import date

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.main import SessionLocal, app
from tests.conftest import TEST_ADMIN_TOKEN, TEST_STAFF_TOKEN


async def _create_tenant(client: AsyncClient, slug: str) -> None:
    response = await client.post(
        "/api/v1/tenants",
        headers={"X-API-Key": TEST_ADMIN_TOKEN},
        json={"slug": slug, "name": f"B10 {slug}", "plan_tier": "enterprise"},
    )
    assert response.status_code == 201, response.text


async def _remove_tenant(slug: str) -> None:
    async with SessionLocal() as db:
        await db.execute(
            text("DELETE FROM saas_payments WHERE tenant_slug = :slug"), {"slug": slug}
        )
        await db.execute(text("DELETE FROM tenants WHERE slug = :slug"), {"slug": slug})
        await db.commit()


@pytest.mark.asyncio
async def test_batch_b10_accounting_posts_locks_reversals_and_payment_hooks() -> None:
    slug = f"b10-ledger-{uuid.uuid4().hex[:8]}"
    headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
        ) as client:
            await _create_tenant(client, slug)
            assert (
                await client.get("/api/v1/accounting/accounts", headers={"X-Tenant-Slug": slug})
            ).status_code == 401

            accounts_response = await client.get("/api/v1/accounting/accounts", headers=headers)
            assert accounts_response.status_code == 200, accounts_response.text
            accounts = {row["code"]: row["id"] for row in accounts_response.json()}
            assert {"111111", "411111", "212000"} <= accounts.keys()

            unbalanced = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": date.today().isoformat(),
                    "description": "Unbalanced test",
                    "lines": [
                        {"account_id": accounts["111111"], "debit": "12.00", "credit": "0"},
                        {"account_id": accounts["411111"], "debit": "0", "credit": "11.00"},
                    ],
                },
            )
            assert unbalanced.status_code == 422

            idempotency_key = f"b10-manual-{uuid.uuid4().hex}"
            client_ref = f"B10-CLIENT-{uuid.uuid4().hex[:8]}"
            posted = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": date.today().isoformat(),
                    "currency": "USD",
                    "description": "Opening test posting",
                    "idempotency_key": idempotency_key,
                    "counterparty_type": "client",
                    "counterparty_ref": client_ref,
                    "lines": [
                        {"account_id": accounts["111111"], "debit": "125.25", "credit": "0"},
                        {"account_id": accounts["411111"], "debit": "0", "credit": "125.25"},
                    ],
                },
            )
            assert posted.status_code == 201, posted.text
            original = posted.json()
            assert original["debit_total"] == original["credit_total"] == "125.25"
            assert original["currency"] == "USD"
            statement = await client.get(
                f"/api/v1/accounting/clients/{client_ref}/statement", headers=headers
            )
            assert statement.status_code == 200
            assert any(row["entry_id"] == original["id"] for row in statement.json()["entries"])
            vendor_statement = await client.get(
                f"/api/v1/accounting/vendors/{client_ref}/statement", headers=headers
            )
            assert vendor_statement.status_code == 200
            assert vendor_statement.json()["entries"] == []
            duplicate = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": date.today().isoformat(),
                    "currency": "USD",
                    "description": "Repeated posting",
                    "idempotency_key": idempotency_key,
                    "lines": [
                        {"account_id": accounts["111111"], "debit": "1.00", "credit": "0"},
                        {"account_id": accounts["411111"], "debit": "0", "credit": "1.00"},
                    ],
                },
            )
            assert duplicate.status_code == 409
            async with SessionLocal() as db:
                with pytest.raises(DBAPIError):
                    await db.execute(
                        text(
                            "UPDATE accounting_journal_entries SET description = 'mutated' "
                            "WHERE id = :entry_id"
                        ),
                        {"entry_id": original["id"]},
                    )
            async with SessionLocal() as db:
                tenant_id = await db.scalar(
                    text("SELECT id FROM tenants WHERE slug = :slug"), {"slug": slug}
                )
                bad_entry_id = uuid.uuid4()
                await db.execute(
                    text(
                        """
                        INSERT INTO accounting_journal_entries
                            (id, tenant_id, entry_number, entry_date, currency, description, posted_by)
                        VALUES (:id, :tenant_id, :number, :entry_date, 'YER', 'Direct unbalanced test', 'test')
                        """
                    ),
                    {
                        "id": bad_entry_id,
                        "tenant_id": tenant_id,
                        "number": f"JE-DB-{uuid.uuid4().hex[:8]}",
                        "entry_date": date.today(),
                    },
                )
                await db.execute(
                    text(
                        """
                        INSERT INTO accounting_journal_lines
                            (tenant_id, journal_entry_id, account_id, debit, credit)
                        VALUES
                            (:tenant_id, :entry_id, :debit_account, 5, 0),
                            (:tenant_id, :entry_id, :credit_account, 0, 4)
                        """
                    ),
                    {
                        "tenant_id": tenant_id,
                        "entry_id": bad_entry_id,
                        "debit_account": accounts["111111"],
                        "credit_account": accounts["411111"],
                    },
                )
                with pytest.raises(DBAPIError):
                    await db.commit()

            locked = await client.put(
                "/api/v1/accounting/settings",
                headers=headers,
                json={"period_lock_date": date.today().isoformat()},
            )
            assert locked.status_code == 200, locked.text
            rejected_locked_date = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": date.today().isoformat(),
                    "description": "Must be blocked by lock",
                    "lines": [
                        {"account_id": accounts["111111"], "debit": "1.00", "credit": "0"},
                        {"account_id": accounts["411111"], "debit": "0", "credit": "1.00"},
                    ],
                },
            )
            assert rejected_locked_date.status_code == 409
            await client.put(
                "/api/v1/accounting/settings",
                headers=headers,
                json={"period_lock_date": None},
            )
            period = await client.post(
                "/api/v1/accounting/periods",
                headers=headers,
                json={
                    "starts_on": date.today().isoformat(),
                    "ends_on": date.today().isoformat(),
                },
            )
            assert period.status_code == 201, period.text
            locked_period = await client.patch(
                f"/api/v1/accounting/periods/{period.json()['id']}",
                headers=headers,
                json={"status": "locked"},
            )
            assert locked_period.status_code == 200
            period_post = await client.post(
                "/api/v1/accounting/journals",
                headers=headers,
                json={
                    "entry_date": date.today().isoformat(),
                    "description": "Locked period test",
                    "lines": [
                        {"account_id": accounts["111111"], "debit": "1.00", "credit": "0"},
                        {"account_id": accounts["411111"], "debit": "0", "credit": "1.00"},
                    ],
                },
            )
            assert period_post.status_code == 409
            await client.patch(
                f"/api/v1/accounting/periods/{period.json()['id']}",
                headers=headers,
                json={"status": "open"},
            )

            reversed_entry = await client.post(
                f"/api/v1/accounting/journals/{original['id']}/reverse",
                headers=headers,
                json={"entry_date": date.today().isoformat()},
            )
            assert reversed_entry.status_code == 201, reversed_entry.text
            assert reversed_entry.json()["reverses_entry_id"] == original["id"]
            reverse_again = await client.post(
                f"/api/v1/accounting/journals/{original['id']}/reverse",
                headers=headers,
                json={"entry_date": date.today().isoformat()},
            )
            assert reverse_again.status_code == 409

            payment = await client.post(
                "/api/v1/payments",
                headers=headers,
                json={
                    "invoice_ref": f"INV-{uuid.uuid4().hex[:8]}",
                    "amount": "20.00",
                    "currency": "YER",
                    "payment_method": "kuraimi",
                    "transaction_ref": f"b10-pay-{uuid.uuid4().hex[:12]}",
                },
            )
            assert payment.status_code == 201, payment.text
            settled = await client.post(
                f"/api/v1/payments/{payment.json()['id']}/settle",
                headers=headers,
                json={"notes": "B10 settlement"},
            )
            assert settled.status_code == 200, settled.text

            refunded = await client.post(
                f"/api/v1/payments/{payment.json()['id']}/refund",
                headers=headers,
                json={
                    "amount": "5.00",
                    "transaction_ref": f"b10-refund-{uuid.uuid4().hex[:10]}",
                    "notes": "B10 refund",
                },
            )
            assert refunded.status_code == 201, refunded.text

            entries = await client.get("/api/v1/accounting/journals", headers=headers)
            assert entries.status_code == 200, entries.text
            sources = {entry["source_type"] for entry in entries.json()}
            assert {"reversal", "payment_settlement", "payment_refund"} <= sources
            trial_balance = await client.get("/api/v1/accounting/trial-balance", headers=headers)
            assert trial_balance.status_code == 200, trial_balance.text
            assert (
                trial_balance.json()["totals_by_currency"]["YER"]["debit"]
                == trial_balance.json()["totals_by_currency"]["YER"]["credit"]
            )
    finally:
        await _remove_tenant(slug)


@pytest.mark.asyncio
async def test_batch_b10_rfq_tenant_access_and_normalized_part_references() -> None:
    slug = f"b10-rfq-{uuid.uuid4().hex[:8]}"
    other_slug = f"b10-other-{uuid.uuid4().hex[:8]}"
    headers = {"X-Tenant-Slug": slug, "X-API-Key": TEST_STAFF_TOKEN}
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="https://spareparts-ye.online"
        ) as client:
            await _create_tenant(client, slug)
            await _create_tenant(client, other_slug)
            other_headers = {"X-Tenant-Slug": other_slug, "X-API-Key": TEST_STAFF_TOKEN}
            own_accounts = await client.get("/api/v1/accounting/accounts", headers=headers)
            other_accounts = await client.get("/api/v1/accounting/accounts", headers=other_headers)
            assert own_accounts.status_code == other_accounts.status_code == 200
            own_ids = {row["id"] for row in own_accounts.json()}
            other_by_code = {row["code"]: row["id"] for row in other_accounts.json()}
            assert own_ids.isdisjoint(set(other_by_code.values()))
            foreign_account_post = await client.post(
                "/api/v1/accounting/journals",
                headers=other_headers,
                json={
                    "entry_date": date.today().isoformat(),
                    "description": "Cross-tenant account attempt",
                    "lines": [
                        {
                            "account_id": own_accounts.json()[0]["id"],
                            "debit": "1.00",
                            "credit": "0",
                        },
                        {"account_id": other_by_code["411111"], "debit": "0", "credit": "1.00"},
                    ],
                },
            )
            assert foreign_account_post.status_code == 422

            submitted = await client.post(
                f"/api/v1/public/tenants/{slug}/rfq",
                json={
                    "part_name": "Alternator belt",
                    "requested_qty": "2",
                    "requested_sku": "ALT-23.45",
                    "requested_oem": "OEM 88-11",
                    "notes": "Diesel generator",
                },
            )
            assert submitted.status_code == 201, submitted.text
            rfq = submitted.json()
            public_headers = {"X-RFQ-Access-Token": rfq["access_token"]}
            wrong_tenant = await client.get(
                f"/api/v1/public/tenants/{other_slug}/rfq/{rfq['id']}",
                headers=public_headers,
            )
            assert wrong_tenant.status_code == 404
            invalid_token = await client.get(
                f"/api/v1/public/tenants/{slug}/rfq/{rfq['id']}",
                headers={"X-RFQ-Access-Token": "invalid"},
            )
            assert invalid_token.status_code == 404

            staff_rfqs = await client.get("/api/v1/rfqs", headers=headers)
            assert staff_rfqs.status_code == 200, staff_rfqs.text
            assert any(row["id"] == rfq["id"] for row in staff_rfqs.json())
            isolated_rfqs = await client.get("/api/v1/rfqs", headers=other_headers)
            assert isolated_rfqs.status_code == 200
            assert all(row["id"] != rfq["id"] for row in isolated_rfqs.json())
            quoted = await client.patch(
                f"/api/v1/rfqs/{rfq['id']}",
                headers=headers,
                json={
                    "status": "quoted",
                    "quote_amount": "50.00",
                    "quote_currency": "YER",
                    "quote_notes": "Available in 3 days",
                },
            )
            assert quoted.status_code == 200, quoted.text
            public_status = await client.get(
                f"/api/v1/public/tenants/{slug}/rfq/{rfq['id']}",
                headers=public_headers,
            )
            assert public_status.status_code == 200
            assert public_status.json()["quote_amount"] == "50.00"
            rejected_rfq = await client.post(
                f"/api/v1/public/tenants/{slug}/rfq",
                json={"part_name": "Hydraulic hose"},
            )
            assert rejected_rfq.status_code == 201
            missing_rejection_note = await client.patch(
                f"/api/v1/rfqs/{rejected_rfq.json()['id']}",
                headers=headers,
                json={"status": "rejected"},
            )
            assert missing_rejection_note.status_code == 422
            rejected = await client.patch(
                f"/api/v1/rfqs/{rejected_rfq.json()['id']}",
                headers=headers,
                json={"status": "rejected", "quote_notes": "No compatible part available"},
            )
            assert rejected.status_code == 200, rejected.text

            part = await client.post(
                "/api/v1/parts",
                headers=headers,
                json={
                    "sku": "ALT-23.45",
                    "oem_part_number": "OEM 88-11",
                    "name": "B10 alternator belt",
                    "unit_price": "10.00",
                    "is_published": True,
                },
            )
            assert part.status_code == 201, part.text
            part_id = part.json()["id"]
            cross_ref = await client.post(
                f"/api/v1/parts/{part_id}/cross-references",
                headers=headers,
                json={"reference_number": "CROSS-77.02"},
            )
            assert cross_ref.status_code == 201, cross_ref.text
            normalized = await client.get(
                "/api/v1/parts",
                headers={"X-Tenant-Slug": slug},
                params={"q": "ALT2345"},
            )
            assert normalized.status_code == 200, normalized.text
            assert any(row["id"] == part_id for row in normalized.json())
            fitment = await client.get(
                "/api/v1/fitment/search",
                headers={"X-Tenant-Slug": slug},
                params={"ref": "CROSS7702"},
            )
            assert fitment.status_code == 200, fitment.text
            assert any(row["part_id"] == part_id for row in fitment.json())

            ledger_export = await client.get(
                "/api/v1/documents/ledger-audit?format=csv",
                headers=headers,
            )
            assert ledger_export.status_code == 200, ledger_export.text
            assert "record_type,entry_date" in ledger_export.text
            assert (
                await client.get("/api/v1/documents/ledger-audit", headers={"X-Tenant-Slug": slug})
            ).status_code == 401
    finally:
        await _remove_tenant(slug)
        await _remove_tenant(other_slug)
