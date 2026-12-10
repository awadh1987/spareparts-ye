# Antigravity IDE Agent Execution Prompts for SPMP (`spareparts-ye-main/` — Hardened v6)

Place these files in the root of `spareparts-ye-main/`:
- `01_SPMP_ARCHITECTURE_AND_SCHEMA.md` (Hardened v2)
- `02_SPMP_UI_AND_SHELL_SPEC.md` (Hardened v2)
- `03_SPMP_ADVANCED_WORKFLOWS_AND_CODE.md` (Hardened v2)
- `04_SPMP_RMA_CURRENCY_AND_UI_FLOWS.md` (Hardened v2)
- `05_SPMP_V6_DIFFERENTIATORS.md` (Hardened v2)
- `06_ANTIGRAVITY_EXECUTION_PROMPTS.md` (Hardened v6)

---

## Prompt 1 — Audit Current `spareparts-ye-main/` Backend & Frontend (Run First)
```text
Read @01_SPMP_ARCHITECTURE_AND_SCHEMA.md, @02_SPMP_UI_AND_SHELL_SPEC.md, @03_SPMP_ADVANCED_WORKFLOWS_AND_CODE.md, @04_SPMP_RMA_CURRENCY_AND_UI_FLOWS.md, and @05_SPMP_V6_DIFFERENTIATORS.md.

Inspect the existing repository files in `spareparts-ye-main/`:
- Backend & Migrations: `pyproject.toml`, `alembic.ini`, `alembic/env.py`, `alembic/versions/20261209_0001..20261219_0010`, `app/main.py`, `app/accounting.py`, `app/governance_execution.py`, `app/routers/*`, `scripts/seed_demo.py`, and `tests/*`.
- Frontend & State: `frontend/package.json`, `frontend/tsconfig.json`, `frontend/src/api/liveState.ts`, `frontend/src/context/SpmpContext.tsx`, `frontend/src/data/mockSpmpData.ts`, `frontend/src/types/spmp.ts`, `frontend/src/components/*`, `frontend/src/components/workspace/*`, and `frontend/src/shells/*`.

Do NOT overwrite existing working code yet. Produce an audit report covering:
1. Existing routers and Alembic revisions (`20261209_0001..20261219_0010`) — auditing existing triggers/cascades, phased cutover plan (feature flags, dual-write/shadow-read, reconciliation, rollback criteria) to isolated `spmp_store_<slug>` DBs, and gaps across `order_idempotency`, bidirectional outbox/dedup, `period_locks`, `order_fitment_acknowledgments`, `store_b2b_accounts`/`store_price_tiers`, `core_deposit_records`, and `admin_async_jobs`.
2. How `frontend/src/api/liveState.ts`, `frontend/src/context/SpmpContext.tsx`, and `frontend/src/data/mockSpmpData.ts` connect shells and workspace views, how to split server-state vs. client-state (`clientStore.ts`), and how to exclude `mockSpmpData.ts` and `PreviewTopBar.tsx` from production builds.
3. Step-by-step migration plan for large files (`SpmpContext.tsx`, `StoreWorkspaceShell.tsx`, `TreasuryAndStatementsView.tsx`, `InboundProcurementView.tsx`, `OutboundDispatchPodView.tsx`, `PlatformAdminShell.tsx`).
```

---

## Prompt 2 — Hardened `StoreConnectionRouter`, Dual Alembic Trees, DB Lock Triggers & Isolation Tests
```text
Using @01_SPMP_ARCHITECTURE_AND_SCHEMA.md, @03_SPMP_ADVANCED_WORKFLOWS_AND_CODE.md, @04_SPMP_RMA_CURRENCY_AND_UI_FLOWS.md, and @05_SPMP_V6_DIFFERENTIATORS.md, build the database-per-store isolation foundation in `spareparts-ye-main/` while keeping existing Alembic revisions (`alembic/versions/`) and tests runnable:

1. Implement `app/db/router.py` (`StoreConnectionRouter`) with true `OrderedDict` LRU eviction, `asyncio.Lock`, `await engine.dispose()` on eviction/rotation/invalidation, `SecretResolver` + `URL.create`, per-store pool caps, statement timeouts, circuit-breaker cooldown (`StoreUnavailableError`), `invalidate(store_id)`, and `check_store_db(store_id)`.
2. Create separate platform (`alembic_platform/`) and store (`alembic_store/`) Alembic trees with `scripts/run_store_migrations.py` (`store_migration_runs` tracking `EXPAND` / `BACKFILL` / `CONTRACT` and updating `stores.schema_version`), including:
   - Platform: `stores`, `platform_users`, `store_memberships`, `buyer_saved_vehicles`, `vehicle_vin_decodes`, `canonical_parts`, `part_fitments`, `part_equivalents`, `sku_aliases`, `marketplace_offer_index`, `order_idempotency`, `parent_orders`, `sub_order_routing_index`, `rma_routing_index`, `order_fitment_acknowledgments`, `order_outbox_events`, `rfq_requests`, `rfq_store_quotes`, `rfq_quote_negotiations`, `fx_rates`, `admin_async_jobs`, `store_migration_runs`, `store_restore_jobs`, `restore_reconciliation_exceptions`, `reconciliation_reports`, and `platform_audit_logs`.
   - Store: `store_settings`, `period_locks`, `inbound_event_dedup`, `store_outbox_events`, `store_rfq_inbox`, `store_b2b_accounts`, `store_price_tiers`, `inventory_import_jobs`, `inventory_import_rows`, `store_inventory` (`UNIQUE (store_sku)`), `procurement_orders`, `procurement_lines`, `store_sub_orders`, `sub_order_lines`, `rma_cases`, `core_deposit_records`, `non_sellable_stock_items`, `rma_attachments`, `stock_movements`, `ledger_entries` (`chk_ledger_base_amount` + idempotency key), `store_backups`, `store_audit_logs`, plus `trg_enforce_store_write_lock` and `trg_enforce_period_lock`.
3. Add tests under `tests/` verifying Store A vs. Store B isolation, LRU eviction + disposal + circuit breaker, DB-level lock triggers, RMA/core constraints, and `CHECK` constraints.
```

---

## Prompt 3 — Bidirectional Outbox, Fitment Gate, B2B Quick-Order, Core Deposits, RMA, RBAC & Restore Jobs
```text
Implement and wire the backend workflows across `app/` and `app/routers/` in `spareparts-ye-main/` according to @01_SPMP_ARCHITECTURE_AND_SCHEMA.md, @02_SPMP_UI_AND_SHELL_SPEC.md, @03_SPMP_ADVANCED_WORKFLOWS_AND_CODE.md, @04_SPMP_RMA_CURRENCY_AND_UI_FLOWS.md, and @05_SPMP_V6_DIFFERENTIATORS.md:

1. **Fitment Classification, SKU Normalization & Idempotent Split Checkout**:
   - Implement `POST /api/v1/catalog/fitment/classify` (`VERIFIED_FIT`, `CONDITIONAL_FIT`, `UNVERIFIED`), persisted `order_fitment_acknowledgments`, Latin + Arabic SKU normalization (`sku_normalized`, `store_sku_normalized`, `sku_aliases`, exact -> supersession -> equivalents -> `pg_trgm` resolution), and `POST /api/v1/quick-order/preview`.
   - Implement `POST /api/v1/orders` (`Idempotency-Key`, `order_idempotency`, `ROUND_HALF_UP`, FX snapshots, store B2B tier/price check, `parent_orders` + `sub_order_routing_index` + `order_outbox_events`), `GET /api/v1/orders?buyer=me`, and `GET /api/v1/orders/{order_reference}`.
2. **Bidirectional Outbox Workers, RFQ, RMA & Core Deposits**:
   - Consume platform events via `inbound_event_dedup` and publish `store_outbox_events` to keep `marketplace_offer_index`, `sub_order_routing_index`, and `rma_routing_index` in sync.
   - Implement RFQ creation/quoting/negotiation/expiry/acceptance, RMA inspection (`RESTOCK_SELLABLE` -> `RETURN_IN` vs. `SCRAP_DAMAGED`/`SUPPLIER_WARRANTY` -> `non_sellable_stock_items` + `WARRANTY_SCRAP` + ledger reversal), and `core_deposit_records` (sale liability, credit/forfeiture ledger postings in open periods, and expiry sweep job).
3. **Workspace Context, RBAC Guard & Async Admin/Restore Jobs**:
   - Implement `GET /api/v1/stores/{store_id}/workspace/context`, server-side RBAC/lock enforcement (`store_audit_logs`, `403`/`409`), and `202 Accepted` async jobs for provisioning, fleet migrations, and `store_restore_jobs` + `GET /api/v1/admin/jobs/{job_id}` & `GET /api/v1/admin/audit-logs`.
```

---

## Prompt 4 — Frontend State Split, URL Routing, Bidi/Locale, Fitment Gate & Shell Polish (`frontend/src/`)
```text
Following @02_SPMP_UI_AND_SHELL_SPEC.md, @03_SPMP_ADVANCED_WORKFLOWS_AND_CODE.md, @04_SPMP_RMA_CURRENCY_AND_UI_FLOWS.md, and @05_SPMP_V6_DIFFERENTIATORS.md, update `frontend/src/`:

1. **State Split, Types & Prod Guards**: Align `frontend/src/types/spmp.ts` with OpenAPI; split `SpmpContext.tsx` into a server-state query cache + `frontend/src/state/clientStore.ts` (`localStorage`-versioned cart keyed by `${storeId}:${partId}:${conditionGrade}`, persisted checkout `Idempotency-Key`, URL-synced filters/routes); keep `SpmpContext.tsx` as a thin compatibility facade; exclude `mockSpmpData.ts` and `PreviewTopBar.tsx` from production builds.
2. **URL Routing, Guards & Bidi/Locale/FX Formatting**: URL-addressable shells/filters/orders with `/unauthorized` and `/forbidden` guards; `frontend/src/utils/formatters.ts` with `ar`/`en` RTL/LTR, numeral policy + `tabular-nums`, `<bdi dir="ltr">` wrapping for SKUs/part numbers/references/tracking codes/VINs, and explicit authoritative settlement vs. indicative display currency labels.
3. **Store Workspace & RBAC Lock Precedence**: `StoreWorkspaceShell.tsx` and `RbacLockBadge.tsx` using server-supplied `closedPeriodCodes` / `activePeriodCode`, `PERMISSION -> STORE_LOCKED -> FISCAL_PERIOD` lock order, `supportedCapabilities` tab gating, no `dbName` in store workspace header, `403`/`409` refresh of `/workspace/context`, and `offline_readonly` degraded mode.
4. **Storefront, Client Portal & Admin Shells**: Non-mirrored physical schematic callouts (`PartSchematicSvg.tsx`), per-line fitment gate + `order_fitment_acknowledgments` + `STORE_REJECTED`/`PARTIALLY_CANCELLED` banners in `CartDrawerAndOrderCheck.tsx`, saved vehicles + B2B `SKU, QTY` quick-order preview + RMA/core return tracking in `StoreClientPortalShell.tsx`, and async job/restore polling + `restore_reconciliation_exceptions` + `platform_audit_logs` viewers in `PlatformAdminShell.tsx`.
5. Run `pytest` and frontend typecheck/build (`npm run build` / `tsc --noEmit`) and report any remaining issues.
```
