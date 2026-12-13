# Enterprise Accounting & ERP Audit: Testing Gaps & Verification Analysis (`spareparts-ye`)

**Audit Note on Test Execution:** `pytest` was **not executed** on the host because [tests/conftest.py:45-93](file:///var/www/spareparts-ye/tests/conftest.py#L45-L93) connects to `.env` `DATABASE_URL` (`spareparts_ye`) and mutates live tables unless overridden. All findings below are grounded in 100% direct static inspection of all `11` files (`33` test functions) under `tests/` plus `frontend/package.json` and `pyproject.toml`. Runtime test pass/fail results are strictly **`NOT VERIFIED`**.

---

## 1. Existing Automated Test Suite Inventory

### 1.1 Critical Live-DB & False-Confidence Test Hazards
1. **CRITICAL Live Database Mutation Hazard (`tests/conftest.py:45-93`):** Without explicit environment variable overrides (`SPARE_PARTS_TEST_DB`, etc.), `tests/conftest.py` binds to live PostgreSQL `spareparts_ye` configured in `.env` and inserts/modifies tenant, catalog, order, and payment rows.
2. **Test Explicitly Cementing a Financial Bug (`tests/test_isolated_order_workflows.py:345-366`):** `test_rma_restock_and_quarantine_outcomes` passes `disposition="RESTOCK_SELLABLE", refund_amount="25.00"` and explicitly asserts `assert rma_entries == []` (`L364`)! The test suite itself locks in the `RESTOCK_SELLABLE` skipped-refund accounting defect as "expected behavior."
3. **Broken Cumulative Trigger Test (`tests/test_store_database_isolation.py:254-269`):** `test_rma_cumulative_quantity_guard_rejects_excess_return` reuses `"RMA-1001"` on the second insert, triggering `UNIQUE(rma_reference)` instead of actually exercising the cumulative quantity DB trigger `trg_guard_cumulative_rma_qty()`.

### 1.2 Backend Test File Breakdown (`33` Functions Across `11` Files)

| Test File | Function Count | Scope Covered | Critical Limitations & Blind Spots |
| :--- | :---: | :--- | :--- |
| `tests/test_accounting_and_rfq.py` | `3` | Legacy manual journal balancing, period lock block, RFQ quote | No FX tests, no revenue/COGS auto-posting tests, no `_counterparty_statement` mathematical net-zero test, no `pg_trigger_depth() > 1` cascade test, no trial balance currency-mixing test. |
| `tests/test_inventory_payments_rbac.py` | `4` | Legacy 3-bucket stock, payment settlement to `2100`, static RBAC | Uses static `API_WRITE_TOKEN` only; misses `qty_staged` in `/parts`, misses `2100` clearing to `4000`, misses `payment_transactions` FK `SET NULL` conflict. |
| `tests/test_governance_and_notifications.py` | `3` | Maker-checker governance requests, notifications | Does not verify same-actor self-approval (`submitted_by == reviewed_by`), nor frontend pre-approval `stock/adjust` mutation. |
| `tests/test_isolated_order_workflows.py` | `5` | Isolated split order, quote accept, dispatch, RMA, core deposit | **Cements `RESTOCK_SELLABLE` skipped refund (`L364`)**; tests only `qty = 1` core deposit (missing `qty > 1` stranding bug); misses `accept_quote` `qty > 1` & `fx_rate="1"` bug; misses `await platform_factory` bug. |
| `tests/test_store_database_isolation.py` | `4` | Isolated DB routing, period lock, RMA cumulative trigger | `test_rma_cumulative_quantity_guard_rejects_excess_return` fails on duplicate `rma_reference` instead of trigger (`L254`); misses `period_code` spoofing & missing triggers on `stock_movements`/`core_deposit_records`; misses `ledger_entries` imbalance & editability. |
| `tests/test_trial_and_auth.py` | `3` | Trial lifecycle & auth token sanity | Uses mocked/static token assumptions; does not verify `liveState.ts` `X-API-Key` vs `platform_user_sessions` `401` disconnect. |
| `tests/test_orders_threads_saas.py` | `3` | Legacy order create/threads, SaaS payment review | Misses cross-currency raw price bug (`50,000 YER` sold as `50,000 USD` in `orders_and_threads.py:367`)! |
| `tests/test_erp_marketplace_extensions.py` | `3` | Fulfillment, marketplace catalog | Does not assert zero GL entries created on fulfillment (`erp_and_marketplace.py:726`). |
| `tests/test_stock_fitment_api.py` | `2` | Fitment lookup & stock adjustment | Does not assert inventory GL sync. |
| `tests/test_workers_outbox_dedup.py` | `2` | Outbox dedup basics | Runs against mocked/isolated setup; never catches live `3D000` worker storm or core forfeiture `qty > 1` bug. |
| `tests/test_plans_and_catalog.py` | `1` | Plan tier definitions | Minimal static check. |

### 1.3 Modules & Layers With `0%` Automated Test Coverage
- **Frontend (`0` tests):** `frontend/package.json` contains **zero** test frameworks (no Vitest, Jest, React Testing Library, Playwright, or Cypress) and **zero** test scripts (`dev`, `build`, `lint` only). Zero tests verify `coa6Engine.ts`, `TreasuryAndStatementsView.tsx`, `SpmpContext.tsx`, `liveState.ts`, `universalExport.ts`, or `localDbSyncEngine.ts`.
- **5 Untested Backend Routers:** [identity_and_profiles.py](file:///var/www/spareparts-ye/app/routers/identity_and_profiles.py), [portal_clients.py](file:///var/www/spareparts-ye/app/routers/portal_clients.py), [store_backups.py](file:///var/www/spareparts-ye/app/routers/store_backups.py), [store_self_registration.py](file:///var/www/spareparts-ye/app/routers/store_self_registration.py), and [session_config_verify.py](file:///var/www/spareparts-ye/app/routers/session_config_verify.py).
- **Untested Migration & Ops Scripts:** Fresh Alembic clean-DB replay (`alembic upgrade head` currently crashes at `0012`!), `scripts/run_store_migrations.py`, `scripts/seed_demo.py`, and `app/db/migration_sql.py` PostgreSQL `standard_conforming_strings` edge cases.

---

## 2. Testing Gap Matrix Across Required Financial Categories

| Test Category | Current Coverage | Missing Critical Scenarios | Priority |
| :--- | :---: | :--- | :---: |
| **Clean-DB Migration Replay & Schema Drift** | `MISSING` | Replaying `alembic`, `alembic_platform`, `alembic_store` from empty PostgreSQL DB; validating SQLAlchemy queries match live columns. | `CRITICAL` |
| **Double-Entry Balancing & Immutability** | `PARTIAL` *(Legacy only)* | `DELETE`/`UPDATE` cascade trigger loopholes; `spmp_store.ledger_entries` balance & immutability enforcement; `amount = debit + credit`. | `CRITICAL` |
| **Decimal Precision & Rounding** | `MINIMAL` | Fractional quantities (`1.333 × 3.575`), WAC `NUMERIC(18,6)` convergence, penny-rounding differences, zero JS `number` drift. | `HIGH` |
| **Multi-Currency & FX Revaluation (`IAS 21`)** | `MISSING` | Cross-currency checkout price conversion; dual-currency `base_debit`/`base_credit` sum equality; realized FX gain/loss on settlement; month-end monetary revaluation. | `CRITICAL` |
| **End-to-End ERP -> GL Integration** | `IMPLEMENTED BUT DEFECTIVE` | Order -> Invoice -> Dispatch -> COGS -> Return Credit Note -> Payment Allocation -> Advance Clearing; PO -> Multi-line GRN -> Landed Cost -> 3-Way Bill -> AP Settlement; `qty > 1` Core Deposit lifecycle. | `CRITICAL` |
| **Fiscal Period Lock & Year-End Close** | `PARTIAL` | Backdated `entry_date` vs open `period_code` spoofing; `stock_movements`/`rma_cases`/`core_deposit_records` under period lock; Year-End P&L close to Retained Earnings. | `CRITICAL` |
| **Concurrency, Locking & Idempotency** | `MINIMAL` | Concurrent `SELECT FOR UPDATE` stock deductions preventing negative stock; concurrent payment settlements / RMA resolutions (`RESTOCK_SELLABLE` double-call race); scoped buyer idempotency. | `CRITICAL` |
| **AuthZ, SoD & Multi-Tenant Isolation** | `MINIMAL` | Rejection of cross-tenant `X-Tenant-Slug` access under personal `Bearer` tokens; self-approval block (`submitted_by == reviewed_by`); RBAC permission enforcement (`resolve_rma` requires treasury permission); client UI E2E Playwright RBAC lock tests. | `CRITICAL` |
| **Financial Statements & Exports Verification** | `MISSING` | Backend BS (`A = L + E`), P&L, `IAS 7` Cash Flow tie-out; `_counterparty_statement` running balance non-zero test; CSV formula-injection neutralization; Excel numeric cell XML check; `/public/verify` true GL check. | `HIGH` |
| **Frontend Component & Sync E2E Tests** | `MISSING` | Browser E2E verifying login -> real API persistence (`!= 401`) -> reload -> journal `lines` preserved -> Trial Balance matches PostgreSQL! | `CRITICAL` |

---

## 3. Top 10 Mandatory High-Risk Financial Regression Tests to Build First

1. **`test_alembic_clean_replay_and_schema_parity`:** Spin up ephemeral blank PostgreSQL test DBs for unified/platform/store migrations and run `alembic upgrade head`, asserting exit 0 and table/column parity with all router SQL queries.
2. **`test_frontend_to_backend_journal_roundtrip`:** Authenticate via `/api/v1/auth/login`, post a manual journal / order lifecycle, reload `loadLiveState()`, assert `lines.length >= 2` and client Trial Balance equals PostgreSQL `/accounting/trial-balance`.
3. **`test_o2c_full_lifecycle_gl_and_subledger_reconciliation`:** Create B2B/Marketplace order (`USD` part paid in `YER`), deliver via POD with partial return + short-pick, and verify `SUM(AR Open Items) == GL 1100`, `SUM(Customer Advances) == GL 2100`, and `SUM(Inventory Qty * WAC) == GL 1200`.
4. **`test_p2p_multiline_grn_landed_cost_3way_match`:** Create a 3-line PO, receive partial GRN across lines 1–3 with freight/customs landed cost, enter Vendor Bill with price variance, post AP settlement with partial payment + WHT, and assert GRNI clears to `0.00` and WAC updates accurately.
5. **`test_core_deposit_qty_gt_1_partial_return_and_forfeiture`:** Dispatch `qty = 4` injectors (`\$50` core each = `\$200`), return `1` core (`-\$50` liability) and expire/forfeit `3` cores (`-\$150` liability -> `4090`), asserting `2110_CORE_DEPOSIT_LIABILITY == 0.00`.
6. **`test_rma_restock_sellable_refund_and_idempotency`:** Resolve RMA with `RESTOCK_SELLABLE` and `refund_amount = 25.00`; assert `4100_SALES_RETURNS`, `1000_CASH_PAYABLE`, and `1400_INVENTORY`/`5000_COGS` journals post, and assert second call returns `409 Conflict` without restocking again.
7. **`test_period_lock_entry_date_vs_spoofed_period_code`:** Attempt inserting `ledger_entries` with `entry_date` in closed `2026-01` and spoofed `period_code = '2026-12'`; assert DB trigger rejects with SQLSTATE exception **without tripping circuit breaker `503`**.
8. **`test_multi_currency_realized_and_unrealized_fx_revaluation`:** Post USD invoice at `535.00`, settle partially at `540.00`, run month-end revaluation at `545.00`, and assert exact realized & unrealized FX gain/loss journals balance in base currency (`YER`).
9. **`test_packaging_unit_factor_stock_and_cogs`:** Order `2` boxes (`pack_multiplier = 12`, WAC = `100 YER/pc`) -> verify `qty_on_hand` drops by `24` (`not 2`) and COGS posts `2,400 YER`.
10. **`test_backup_reset_and_cascade_gl_immutability`:** Attempt tenant/store reset or account delete when posted journals exist; assert DB rejects partial line deletion and never leaves unbalanced journals or orphaned `source_id`s.
