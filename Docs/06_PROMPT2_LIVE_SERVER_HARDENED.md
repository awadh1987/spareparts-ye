# Prompt 2 (Live-Server Hardened) — Isolated Store DB Router, Dual Alembic Trees, DB Lock Triggers & Isolation Tests

Use this prompt in **Antigravity IDE** on `spareparts-ye` (`qat-trading-ye`). It requires the agent to **inspect the live server environment first** (services, systemd/supervisor/nginx units, PostgreSQL databases/roles/extensions, Python/Node environments, `.env`/secret locations, and other `/var/www/*` or host services) and **leave all existing live databases, running services, other environments, and existing Alembic revisions (`alembic/versions/`) untouched** while building isolated routing, migrations, and tests safely.

```text
Read @01_SPMP_ARCHITECTURE_AND_SCHEMA.md, @02_SPMP_UI_AND_SHELL_SPEC.md, @03_SPMP_ADVANCED_WORKFLOWS_AND_CODE.md, @04_SPMP_RMA_CURRENCY_AND_UI_FLOWS.md, and @05_SPMP_V6_DIFFERENTIATORS.md.

Step 0 — Live Server & Environment Discovery (READ-ONLY FIRST; DO NOT MUTATE LIVE STATE):
Before creating or running anything on `qat-trading-ye` (`/var/www/spareparts-ye`):
1. Inspect active runtime environments and services on the host (read-only): active Python virtualenv/poetry/uv/bun/node paths, systemd/supervisor/process list, reverse proxy/web configs, other directories/apps outside `/var/www/spareparts-ye`, and PostgreSQL instance/databases/roles/installed extensions (`uuid-ossp`, `pg_trgm`, etc.).
2. Leave all existing live databases, live tables/rows, running background workers/services, other server environments/directories, and existing `alembic/versions/` (`20261209_0001..20261219_0010`) + existing tests completely intact. Do NOT run migrations or DDL against live production databases or alter live service flags/units during this step.
3. Report what was discovered in the live environment (and any missing Postgres extensions or test DB configuration needed to run isolation tests safely in a dedicated test database/namespace).

Step 1 — Implement Hardened `StoreConnectionRouter` (`app/db/router.py`):
Implement `app/db/router.py` (`StoreConnectionRouter`) matching `@03_SPMP_ADVANCED_WORKFLOWS_AND_CODE.md`:
- True `OrderedDict` LRU eviction (`move_to_end` on access) protected by `asyncio.Lock` and explicit `await engine.dispose()` on eviction, TTL expiry, credential rotation, or `invalidate(store_id)`.
- Async `SecretResolver` + `sqlalchemy.engine.URL.create` (never interpolating secret refs into loggable DSN strings).
- Conservative per-store pool caps (`pool_size=2, max_overflow=3`), statement/command timeouts, circuit-breaker cooldown (`StoreUnavailableError`), and `check_store_db(store_id)`.

Step 2 — Separate Platform & Store Alembic Trees + Batched Migration Runner:
Create separate platform (`alembic_platform/`) and store (`alembic_store/`) Alembic environments alongside existing `alembic/` (keeping `alembic/versions/` intact), plus `scripts/run_store_migrations.py` recording `store_migration_runs` (`EXPAND` / `BACKFILL` / `CONTRACT`) and updating `stores.schema_version`:
- Platform schema: `stores` (`db_name = 'spmp_store_' || slug`, `provisioning_state`), `platform_users`, `store_memberships`, `buyer_saved_vehicles`, `vehicle_vin_decodes`, `canonical_parts`, `part_fitments`, `part_equivalents`, `sku_aliases`, `marketplace_offer_index` (with `pg_trgm` index, `source_updated_at`, `projected_at`, `is_listable`), `order_idempotency`, `parent_orders`, `sub_order_routing_index`, `rma_routing_index`, `order_fitment_acknowledgments`, `order_outbox_events`, `rfq_requests`, `rfq_store_quotes`, `rfq_quote_negotiations`, `fx_rates`, `admin_async_jobs`, `store_migration_runs`, `store_restore_jobs`, `restore_reconciliation_exceptions`, `reconciliation_reports`, and `platform_audit_logs`.
- Store schema: `store_settings`, `period_locks`, `inbound_event_dedup`, `store_outbox_events`, `store_rfq_inbox`, `store_b2b_accounts`, `store_price_tiers`, `inventory_import_jobs`, `inventory_import_rows`, `store_inventory` (`UNIQUE (store_sku)`), `procurement_orders`, `procurement_lines`, `store_sub_orders`, `sub_order_lines`, `rma_cases`, `core_deposit_records`, `non_sellable_stock_items`, `rma_attachments`, `stock_movements`, `ledger_entries` (`chk_ledger_base_amount` + idempotency key), `store_backups`, `store_audit_logs`, plus PostgreSQL `trg_enforce_store_write_lock` and `trg_enforce_period_lock` triggers.

Step 3 — Isolation, Lock Trigger & Constraint Tests (Isolated Test DB Only):
Add unit/integration tests under `tests/` targeting a dedicated test/ephemeral database (never touching live production databases) verifying:
- Store A vs. Store B isolation across queries and mutations.
- True LRU eviction, `engine.dispose()`, and circuit-breaker behavior.
- DB-level trigger rejection when `store_settings.is_write_locked = TRUE` or `period_locks.is_closed = TRUE`.
- `CHECK` and `UNIQUE` constraints on procurement receipt, dispatch/cancellation, RMA/core records, and ledger base-amount math.
```
