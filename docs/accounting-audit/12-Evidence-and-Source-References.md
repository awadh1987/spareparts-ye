# Enterprise Accounting & ERP Audit: Evidence & Source References (`spareparts-ye`)

Master cross-reference of exact files, line numbers, symbols, API routes, Alembic migrations, live PostgreSQL objects (`spareparts_ye`), operational logs, frontend components, production bundle artifacts, and test files verified during this strictly read-only audit.

---

## 1. Backend Application Files & Domain Modules (`app/`)

| File Path | Key Symbols & Line Citations | Verified Observations |
| :--- | :--- | :--- |
| [app/main.py](file:///var/www/spareparts-ye/app/main.py) | `worker_loop` (`L142`), `verify_api_token` (`L226-278`), `resolve_tenant_id`, router mounts (`L296-331`), `list_parts` (`L727-730`) | Static `.env` token auth (`X-API-Key`), isolated routers mounted ahead of legacy routers (`L296-300`), `available_qty = on_hand - reserved` omits `qty_staged`, `worker_loop` triggers `3D000` errors every 2s. |
| [app/accounting.py](file:///var/www/spareparts-ye/app/accounting.py) | `DEFAULT_ACCOUNTS` (`L16-27`), `seed_default_accounts` (`L29-56`), `check_accounting_period` (`L79-127`), `post_journal_entry` (`L163-325`), `post_payment_journal` (`L328-395`) | Flat 10-account COA (`1000..6000`), `Decimal` math, app-only period lock check, payment settlement trapped in `2100 Customer deposits`, zero FX/COGS/Sales/AP posting. |
| [app/inventory.py](file:///var/www/spareparts-ye/app/inventory.py) | Stock movement helpers (`L1-75`) | 3-bucket legacy model (`qty_on_hand`, `qty_reserved`, `qty_staged`); lacks damaged/quarantine bucket & GL costing integration. |
| [app/governance_execution.py](file:///var/www/spareparts-ye/app/governance_execution.py) | Stock & price execution (`L331` stock adjustments) | Mutates `warehouse_stock` without posting GL inventory variance entries. |
| [app/store_rbac.py](file:///var/www/spareparts-ye/app/store_rbac.py) | `ROLE_PERMISSIONS` (`L28-44`) | Store-isolated permission matrix; unused by legacy routers. |
| [app/trial_lifecycle.py](file:///var/www/spareparts-ye/app/trial_lifecycle.py) | Trial enforcement (`L1-175`) | References `tenants.subscription_status`/`trial_*` absent from `alembic/versions/0001..0011`. |
| [app/plans.py](file:///var/www/spareparts-ye/app/plans.py) | `PLAN_DEFINITIONS` (`L1-228`) | Starter/Pro/Enterprise SaaS plans; no FX or deferred SaaS revenue GL logic. |
| [app/db/router.py](file:///var/www/spareparts-ye/app/db/router.py) | `StoreConnectionRouter` (`L61,167-168`), `store_session` (`L208-222`) | 15s `statement_timeout`; catches all `SQLAlchemyError` -> `StoreUnavailableError` (`503`) tripping 30s store DoS on validation errors. |
| [app/db/migration_sql.py](file:///var/www/spareparts-ye/app/db/migration_sql.py) | `split_sql_script` (`L8-74`), backslash escape (`L48-49`), dollar tag (`L33`), comments (`L64-67`) | Violates PostgreSQL `standard_conforming_strings = on`; accepts `$1$` tags; skips nested `/* /* */ */`. |

---

## 2. Backend Routers & Isolated API Modules

### 2.1 Legacy Routers (`app/routers/*`)
- [accounting_and_rfq.py](file:///var/www/spareparts-ye/app/routers/accounting_and_rfq.py): `GET /accounting/journals` (`L570`, `LIMIT 100`), `POST /accounting/journals` (`L584`), `POST /journals/{id}/reverse` (`L663`), `GET /trial-balance` (`L725`), `_counterparty_statement` (`L802-848`).
- [inventory_payments.py](file:///var/www/spareparts-ye/app/routers/inventory_payments.py): Dispatch/stage (`L787-856`, `0` GL entries), `/payments/{id}/settle` & `/refund` (`2100` deposit posting only).
- [orders_and_threads.py](file:///var/www/spareparts-ye/app/routers/orders_and_threads.py): `POST /api/v1/orders` (`L367-370, 419-440` raw `unit_price` currency bug; `0` GL entries).
- [erp_and_marketplace.py](file:///var/www/spareparts-ye/app/routers/erp_and_marketplace.py): `POST /orders/{id}/fulfill` (`L726-876`, `0` GL entries), SaaS payments.
- [stock_and_fitment.py](file:///var/www/spareparts-ye/app/routers/stock_and_fitment.py): `POST /stock/adjust` (`L105`, `0` GL entries), `/stock/transfers`.
- [governance.py](file:///var/www/spareparts-ye/app/routers/governance.py): `/governance/requests`, `/review` (no `submitted_by <> reviewed_by` DB check).
- [portal_clients.py](file:///var/www/spareparts-ye/app/routers/portal_clients.py): `available_credit = credit_limit` (`L98`), portal client registration & sessions.
- [store_backups.py](file:///var/www/spareparts-ye/app/routers/store_backups.py): `/restore` (`L332` skips accounting/orders/payments/stock), `/reset` (`L345-401` deletes orders/payments/stock leaving orphaned GL).
- [identity_and_profiles.py](file:///var/www/spareparts-ye/app/routers/identity_and_profiles.py): `/auth/login` (`L441`), queries `platform_users` (`L248-252` columns absent in `alembic_platform`).
- [session_config_verify.py](file:///var/www/spareparts-ye/app/routers/session_config_verify.py): `GET /api/v1/public/verify/{code}` (`L261` float cast, `L295` false `"gl_posted": true`).
- [store_self_registration.py](file:///var/www/spareparts-ye/app/routers/store_self_registration.py): `POST /api/v1/public/stores/instant-provision` (`L153-159` inserts uncreated `spmp_store_<slug>` as `READY`).
- [saas_admin.py](file:///var/www/spareparts-ye/app/routers/saas_admin.py), [parts_and_media.py](file:///var/www/spareparts-ye/app/routers/parts_and_media.py).

### 2.2 Isolated Modules (`app/isolated/*`) & Ops Scripts (`scripts/*`)
- [app/isolated/catalog_orders.py](file:///var/www/spareparts-ye/app/isolated/catalog_orders.py): `create_split_order` (`L355 vs L425` routing `subtotal` omits `core_total`), `GET /orders` (`L516`) & `GET /orders/{ref}` (`L578`) await synchronous `platform_factory`.
- [app/isolated/store_workflows.py](file:///var/www/spareparts-ye/app/isolated/store_workflows.py): `rfq_requests` (`L48-63`), `accept_quote` (`L255-317` `grand_total = unit_price`, `fx_rate = "1"`), `resolve_rma` (`L454-560`, `L522` skips `RESTOCK_SELLABLE` ledger + no `RESOLVED` guard + `inventory:write`), `return_core_deposit` (`L782-795` debits `1 * amount`).
- [app/isolated/workers.py](file:///var/www/spareparts-ye/app/isolated/workers.py): `deliver_platform_outbox` (`L132-168` credits `core_amount * qty`), `forfeit_expired_cores` (`L434-439` debits `1 * core_amount`), `expire_rfqs` (`L470` `RETURNING id` vs `rfq_id`).
- [app/isolated/workspace_admin.py](file:///var/www/spareparts-ye/app/isolated/workspace_admin.py): `queue_restore` (`L203` queries `store_backups` on `spmp_platform`).
- [app/isolated/context.py](file:///var/www/spareparts-ye/app/isolated/context.py), [app/isolated/schemas.py](file:///var/www/spareparts-ye/app/isolated/schemas.py).
- [scripts/seed_demo.py](file:///var/www/spareparts-ye/scripts/seed_demo.py): Seeds `warehouse_stock` with `0` `stock_movements`, `0` COA/journals/periods, unreserved `submitted` orders.
- [scripts/run_store_migrations.py](file:///var/www/spareparts-ye/scripts/run_store_migrations.py): Rejects `READ_ONLY` (`L151`), `15s` statement timeout (`L181-185`), non-functional `--phase` (`L52,107,158`), masked `StoreUnavailableError` diagnostics.

---

## 3. Alembic Configurations, Migrations & Live PostgreSQL Evidence

| Tree / Environment | Files & Revisions | Live PostgreSQL Reality (Read-Only Query on `spareparts_ye` ONLY) |
| :--- | :--- | :--- |
| **Legacy `alembic/`** | [alembic.ini](file:///var/www/spareparts-ye/alembic.ini), [alembic/env.py](file:///var/www/spareparts-ye/alembic/env.py); `20261209_0001`..`20261222_0015` (notably `0006`, `0007`, `0008`, `0009`, `0010`, `0011`, `0012`, `0013`, `0014`, `0015`) | Live DB `spareparts_ye` is at `alembic_version = 20261222_0015` with 37 tables (25 legacy + 12+ out-of-band `alembic_platform` tables). Legacy active triggers: `trg_accounting_journal_entries_immutable`, `trg_accounting_journal_lines_immutable`, `trg_accounting_journal_entries_balanced`, `trg_accounting_journal_lines_balanced`, `trg_accounting_accounts_immutable_delete`. Replay fails at `20261211_0012:44` (`platform_users`). |
| **Platform `alembic_platform/`** | [alembic_platform.ini](file:///var/www/spareparts-ye/alembic_platform.ini), [alembic_platform/env.py](file:///var/www/spareparts-ye/alembic_platform/env.py); `20261220_0001_platform_core.py`, `20261220_0002_workflow_support.py` | **`spmp_platform` DB does not exist.** `SPMP_PLATFORM_DATABASE_URL` points to `spareparts_ye`, missing 11 platform tables (`fx_rates`, `order_idempotency`, `order_fitment_acknowledgments`, `part_core_policy`, `rma_routing_index`, `rfq_quote_negotiations`, `buyer_saved_vehicles`, `platform_audit_logs`, `store_migration_runs`, `store_restore_jobs`, `reconciliation_reports`). `stores` contains `jlalslyh561` (`db_name=spmp_store_jlalslyh561`, `READY`). |
| **Store `alembic_store/`** | [alembic_store.ini](file:///var/www/spareparts-ye/alembic_store.ini), [alembic_store/env.py](file:///var/www/spareparts-ye/alembic_store/env.py); `20261220_0001_store_core.py`, `20261220_0002_workflow_guards.py` | **`0` `spmp_store_*` DBs exist on PostgreSQL.** DDL defines `ledger_entries` (`0001:154-164`) without COA, journal headers, balance/immutability triggers, or `amount = debit + credit`; `trg_enforce_period_lock` (`0001:225-259`) trusts `period_code`/`current_date` and skips `stock_movements`/`rma_cases`/`core_deposit_records`. |
| **Runtime Logs** | `journalctl -u spareparts-ye.service -n 40 --no-pager` | Both uvicorn workers fail every 2s with `ProgrammingError` / `SQLSTATE 3D000` (`invalid_catalog_name`) on `spmp_store_jlalslyh561` and trip `StoreConnectionRouter` circuit breakers. |
| **Co-Hosted Safety** | `pg_database` filtered strictly to `spareparts%` / `spmp%` | Co-hosted apps (`eventledger`, `trading-ye`, `uas-qat`) untouched and unqueried. |

---

## 4. Frontend Sources & Production Bundle (`frontend/`)

- [frontend/package.json](file:///var/www/spareparts-ye/frontend/package.json): `react 19`, `vite`, `tsc`; zero test dependencies or scripts.
- [frontend/src/api/liveState.ts](file:///var/www/spareparts-ye/frontend/src/api/liveState.ts): `persistLiveAction` (`L31-50` `X-API-Key`, silent `return undefined`), `loadLiveState` (`L144-319`, `L251` `lines: []`, `L300-318` `mergeById` ghost retention & unpopulated collections).
- [frontend/src/context/SpmpContext.tsx](file:///var/www/spareparts-ye/frontend/src/context/SpmpContext.tsx): `6,532` lines (`spmp_prototype_state_v5`); local-only actions (`L2099-2228`, `2233-2627`, `2632-3293`, `4401`, `4904`, `5391-5612`); pre-approval `/stock/adjust` call (`L3305 vs 3319`); premature revenue (`L1921`); `70%`/`72%` COGS (`L1850`, `3076`, `3382`, `1496`); `unitFactor` COGS/deduction bug (`L5436-5487`); `computeClientStatement` (`L5274-5389`); multi-tenant `.spmpbak` export (`L5631`).
- [frontend/src/components/workspace/TreasuryAndStatementsView.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/TreasuryAndStatementsView.tsx): `1,449` lines; currency-blind `glTotalsByCode` (`L112-153`); unrounded sums (`L170,187-190`); `transferBetweenTreasury` negative balance gap (`L553-638`); `<pre>` CSV print (`L1423`); placebo Refresh (`L415-421`).
- [frontend/src/components/workspace/Coa6TreeView.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/Coa6TreeView.tsx) & [coa6Engine.ts](file:///var/www/spareparts-ye/frontend/src/utils/coa6Engine.ts): `createStoreCoa6Nodes` (`L18-160`), `computeCoa6Rollup` (`L162-300`, `L191-199` synthetic opening balances).
- [frontend/src/components/workspace/InboundProcurementView.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/InboundProcurementView.tsx): `openGrnModal` (`L125-131`) truncates to `po.lines[0]`; no AP partial payment (`L1200-1289`).
- [frontend/src/components/workspace/CustomersAndPortalDeskView.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/CustomersAndPortalDeskView.tsx), [WarehouseInventoryControlView.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/WarehouseInventoryControlView.tsx), [OutboundDispatchPodView.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/OutboundDispatchPodView.tsx), [RbacLockBadge.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/RbacLockBadge.tsx), [RbacAndBackupView.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/RbacAndBackupView.tsx).
- [frontend/src/shells/StoreWorkspaceShell.tsx](file:///var/www/spareparts-ye/frontend/src/shells/StoreWorkspaceShell.tsx) (`L728-750` 1-click preview bypass), [IsolatedStoreHubShell.tsx](file:///var/www/spareparts-ye/frontend/src/shells/IsolatedStoreHubShell.tsx) (`L680-713`), [StoreClientPortalShell.tsx](file:///var/www/spareparts-ye/frontend/src/shells/StoreClientPortalShell.tsx) (`L1616-1651, 3200-3220`), [PlatformAdminShell.tsx](file:///var/www/spareparts-ye/frontend/src/shells/PlatformAdminShell.tsx) (`L952-975, 2021`).
- [frontend/src/utils/formatters.ts](file:///var/www/spareparts-ye/frontend/src/utils/formatters.ts), [universalExport.ts](file:///var/www/spareparts-ye/frontend/src/utils/universalExport.ts), [localDbSyncEngine.ts](file:///var/www/spareparts-ye/frontend/src/utils/localDbSyncEngine.ts), [BrandedPrintModal.tsx](file:///var/www/spareparts-ye/frontend/src/components/BrandedPrintModal.tsx), [mockSpmpData.ts](file:///var/www/spareparts-ye/frontend/src/data/mockSpmpData.ts), [PreviewTopBar.tsx](file:///var/www/spareparts-ye/frontend/src/components/PreviewTopBar.tsx), compiled bundle `/var/www/spareparts-ye/frontend/dist/assets/index-CwOkmg0O.js`.

---

## 5. Test Suite Files (`tests/`) & Explicit `NOT VERIFIED` Registry

- **11 Inspected Test Files (`33` functions):** `tests/conftest.py`, `test_accounting_and_rfq.py`, `test_inventory_payments_rbac.py`, `test_governance_and_notifications.py`, `test_isolated_order_workflows.py`, `test_store_database_isolation.py`, `test_trial_and_auth.py`, `test_orders_threads_saas.py`, `test_erp_marketplace_extensions.py`, `test_stock_fitment_api.py`, `test_workers_outbox_dedup.py`, `test_plans_and_catalog.py`.
- **`NOT VERIFIED` Items (Zero Credit Awarded):**
  1. Runtime `pytest` pass/fail execution (skipped due to `conftest.py` live `spareparts_ye` mutation hazard).
  2. Live unredacted `.env` credentials/secrets and external third-party payment/notification provider integrations (Al-Kuraimi, Jawali, OneCash, Jeeb, SMTP/WhatsApp gateways).
  3. Live interactive browser session execution (prevented to keep `spareparts-ye` read-only).
  4. Co-hosted production systems (`eventledger`, `trading-ye`, `uas-qat`) and their databases/configs (strictly excluded per audit scope).
