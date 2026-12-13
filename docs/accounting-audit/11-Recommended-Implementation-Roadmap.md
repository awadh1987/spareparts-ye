# Enterprise Accounting & ERP Audit: Phased Remediation & Implementation Roadmap (`spareparts-ye`)

This roadmap transforms `/var/www/spareparts-ye` from its current three-way split-brain prototype (`16.9%` functional score / `19.3%` combined) into a production-trustworthy, IFRS-compliant Spare-Parts ERP. **No live production mutations are authorized until approved by engineering leadership**, and co-hosted systems (`eventledger`, `trading-ye`, `uas-qat`) must remain strictly isolated throughout.

---

## Sequencing Architecture & Dependencies

```
Phase 0 (Days 1–7):   Containment, DB Architecture Decision & Security/Worker Stopgaps
   │
   ▼
Phase 1 (Weeks 2–4):  Unified Auth, Single Hierarchical COA & Double-Entry Posting Engine
   │
   ├──▶ Phase 2 (Weeks 5–8):  IAS 21 Multi-Currency FX, IAS 2 WAC/Landed Cost & O2C/P2P Subledgers
   │       │
   │       ▼
   └──▶ Phase 3 (Weeks 9–12): Treasury, Bank Recon, Tax (VAT/WHT) & Fiscal/Year-End Close
           │
           ▼
        Phase 4 (Weeks 13–16): Server Financial Statements, Aging, Drill-Down & Numeric Exports
           │
           ▼
        Phase 5 (Weeks 17–24): Fixed Assets, ECL, Cost Centers, Budgets, Consolidation & Full CI Gate
```

---

## Phase 0 (Days 1–7): Emergency Production Containment & Data-Corruption Stopgaps — `[COMPLETED & VERIFIED — 2026-12-13]`

**Objective:** Stop active log/worker storms, isolate tests from live data, remove instant UI auth bypasses, and prevent false verification or destructive GL orphaning.

| Workstream | Concrete Actions & Modified Files | Status | Verification Evidence |
| :--- | :--- | :---: | :--- |
| **P0.0 Pre-Phase-0 Backup** | Created custom-format `pg_dump -Fc spareparts_ye` -> `data/backups/spareparts_ye_pre_phase0_20261213_195451.dump` (`403K`, `chmod 600` inside `0700` dir owned by `spareparts:spareparts`). | `DONE` | Verified dump file exists & non-empty prior to edits/restart. |
| **P0.1 Isolate Test Harness** | Hardened [tests/conftest.py](file:///var/www/spareparts-ye/tests/conftest.py) with `assert_safe_test_database_url()` blocking `spareparts_ye`, `spmp_platform`, `eventledger*`, `trading_ye*`, `uas_qat*`, remote hosts, and non-`*_test` DSNs; isolated `SPMP_PLATFORM_DATABASE_URL`. | `DONE` | Negative guard test exited `4` (`UsageError`) refusing `spareparts_ye`; `test_conftest_database_guard_blocks_live_and_non_test_urls` passed. |
| **P0.2 Resolve Split-Brain DB, Stop `3D000` Storm & Fix `catalog_orders`** | Gated `worker_loop` & route-shadowing isolated routers behind dedicated-platform check + `is_isolated_topology_ready()` in [app/main.py](file:///var/www/spareparts-ye/app/main.py) & [app/isolated/workers.py](file:///var/www/spareparts-ye/app/isolated/workers.py) (with `pg_database` check in `_routable_ready_store_rows`); added canonical fallback to `workspace_context` in [app/isolated/workspace_admin.py](file:///var/www/spareparts-ye/app/isolated/workspace_admin.py); changed `instant-provision` to `'PROVISIONING'` in [store_self_registration.py:155](file:///var/www/spareparts-ye/app/routers/store_self_registration.py#L155); fixed `await platform_factory(request)` -> `factory` in [catalog_orders.py:516,578](file:///var/www/spareparts-ye/app/isolated/catalog_orders.py#L516-L578). | `DONE` | `spareparts-ye.service` active with `/healthz` `200 OK`; `journalctl` logs `"Canonical single-DB mode active (spareparts_ye); isolated outbox worker loop disabled."` with **0** `3D000` warnings; `test_isolated_worker_gates_cleanly_when_topology_unprovisioned` & `test_catalog_orders_list_does_not_await_sync_platform_factory` passed. |
| **P0.3 Disable UI Auth Bypasses, Demo Leakage & Enforce `RbacReadOnlyBanner`** | Folded `import.meta.env.VITE_ENABLE_DEMO_DATA === "true"` in [mockSpmpData.ts](file:///var/www/spareparts-ye/frontend/src/data/mockSpmpData.ts) so demo collections tree-shake out of `dist/`; gated `"7-Role Enterprise RBAC Preview"` ([StoreWorkspaceShell.tsx:728](file:///var/www/spareparts-ye/frontend/src/shells/StoreWorkspaceShell.tsx#L728)) & `loginWorkshopClientDemo` ([SpmpContext.tsx:5110](file:///var/www/spareparts-ye/frontend/src/context/SpmpContext.tsx#L5110), [IsolatedStoreHubShell.tsx:144](file:///var/www/spareparts-ye/frontend/src/shells/IsolatedStoreHubShell.tsx#L144), [StoreClientPortalShell.tsx:1615](file:///var/www/spareparts-ye/frontend/src/shells/StoreClientPortalShell.tsx#L1615)) behind `DEV && isDemoDataEnabled()`; implemented `WorkspaceLockContext` + DOM/form mutation locking in [RbacLockBadge.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/RbacLockBadge.tsx) & `guardStoreMutation` in `SpmpContext.tsx`. | `DONE` | `npx tsc --noEmit` & `vite build` passed (`1.44s`); `dist/assets/*.js` checks: `RBAC_PREVIEW_COUNT=0`, `DEMO_STORE_COUNT=0`. |
| **P0.4 Fix Circuit Breaker & Guard `/backups/reset`** | Added `is_domain_sql_rejection()` in [app/db/router.py](file:///var/www/spareparts-ye/app/db/router.py) & `DBAPIError` `409` handler in `app/main.py` so `IntegrityError`/constraint/`55000` lock rejections do not open the 30s `503` circuit breaker; blocked `POST /backups/reset` in [store_backups.py](file:///var/www/spareparts-ye/app/routers/store_backups.py) & `controlledResetStore` (`SpmpContext.tsx`) whenever posted GL entries exist or in production. | `DONE` | `test_circuit_breaker_ignores_integrity_and_period_lock_rejections` & `test_backups_reset_blocked_when_posted_gl_entries_exist` passed. |
| **P0.5 Fix `/public/verify` `gl_posted` & Pre-Approval Stock Bypass** | Replaced hardcoded status flag in [session_config_verify.py:257-297](file:///var/www/spareparts-ye/app/routers/session_config_verify.py#L257-L297) with PostgreSQL balanced unreversed journal query (`Decimal` string `amount`), and fixed [IsolatedStoreHubShell.tsx:181](file:///var/www/spareparts-ye/frontend/src/shells/IsolatedStoreHubShell.tsx#L181) / [qrVerify.tsx:80](file:///var/www/spareparts-ye/frontend/src/utils/qrVerify.tsx#L80). Moved `if (input.requireApproval)` above `/api/v1/stock/adjust` in [SpmpContext.tsx](file:///var/www/spareparts-ye/frontend/src/context/SpmpContext.tsx) (submitting to `/api/v1/governance/requests` and mutating `/stock/adjust` only on approval in `reviewGovernanceItem`). | `DONE` | `test_public_verify_gl_posted_reflects_real_balanced_unreversed_journal` passed (`False -> True -> False` after reversal). |

**Phase 0 Verification Gate Summary:**
- `.venv/bin/python -m compileall -q app tests`: `PASSED`.
- Isolated `pytest` against disposable `spareparts_ye_test` (dropped cleanly on exit):
  - `tests/test_phase0_containment.py` + `tests/test_store_connection_router.py`: **`11 passed`**.
  - Full `pytest` suite (`39` tests): **`34 passed, 4 skipped`** (isolated multi-DB cluster skipped), **`1 failed`** pre-existing stale Alembic revision assertion at [tests/test_spareparts_api.py:563](file:///var/www/spareparts-ye/tests/test_spareparts_api.py#L563) (`'20261222_0015' == '20261219_0010'`).
- `cd frontend && npx tsc --noEmit && npm run build`: `PASSED` (`RBAC_PREVIEW_COUNT=0`, `DEMO_STORE_COUNT=0`).
- `spareparts-ye.service`: `active`, `/healthz` `200 OK`, zero `3D000` logs; `eventledger`, `trading-ye`, `uas-qat` untouched.

---

## Phase 1 (Weeks 2–4): Unified Auth, Single Source-of-Truth COA & Double-Entry Posting Engine — `[COMPLETED & VERIFIED — 2026-12-13]`

**Objective:** Eliminate client-server disconnect, unify all 4 COAs into one DB-backed hierarchy, and guarantee strict DB-enforced double-entry immutability.

| Workstream | Concrete Actions & Modified Files | Status | Verification Evidence |
| :--- | :--- | :---: | :--- |
| **P1.0 Pre-Phase-1 Backup** | Created custom-format `pg_dump -Fc spareparts_ye` -> `data/backups/spareparts_ye_pre_phase1_20261213_201254.dump` (`403K`, `chmod 600` inside `0700` dir owned by `spareparts:spareparts`, `265` TOC entries verified via `pg_restore -l`). | `DONE` | Verified dump exists, readable (`265` TOC entries), non-empty prior to `20261223_0016` migration. |
| **P1.1 Unified Session Auth, Tenant Isolation & Clean Alembic Replay** | Upgraded `AuthVerifyOut`, `_authenticate_platform_session`, `_required_permissions_for_request`, `verify_api_token`, `require_staff_token`, and `require_admin_token` in [app/main.py](file:///var/www/spareparts-ye/app/main.py) to validate active `platform_user_sessions` `Bearer` tokens, enforce `store_memberships` cross-tenant `X-Tenant-Slug` `403` blocking, and enforce [app/store_rbac.py](file:///var/www/spareparts-ye/app/store_rbac.py) permissions (static `API_WRITE_TOKEN` disabled in production unless `SPMP_ALLOW_STATIC_STAFF_KEY=1`); updated [app/isolated/catalog_orders.py](file:///var/www/spareparts-ye/app/isolated/catalog_orders.py) & [app/routers/saas_admin.py](file:///var/www/spareparts-ye/app/routers/saas_admin.py). Updated [frontend/src/api/liveState.ts](file:///var/www/spareparts-ye/frontend/src/api/liveState.ts) (`LiveApiError`, `requestLiveJson`, `Authorization: Bearer <token>`, full journal `lines` hydration, `coa6Nodes` hydration, `spmp-api-error` propagation, removed stale `mergeById` ghost retention in production) & [frontend/src/context/SpmpContext.tsx](file:///var/www/spareparts-ye/frontend/src/context/SpmpContext.tsx). Repaired [alembic/versions/20261211_0012_username_and_password_reset.py](file:///var/www/spareparts-ye/alembic/versions/20261211_0012_username_and_password_reset.py) with idempotent bootstrap DDL and updated [tests/test_spareparts_api.py](file:///var/www/spareparts-ye/tests/test_spareparts_api.py) (`"20261223_0016"`). | `DONE` | `test_clean_alembic_replay_from_empty_database` (`0 -> 20261223_0016`) & `test_phase1_unified_session_auth_tenant_isolation_and_rbac` passed. |
| **P1.2 Single Unified `COA-6` Hierarchy & Sub-Ledger Provisioning** | Deployed [alembic/versions/20261223_0016_phase1_coa6_and_posting_engine.py](file:///var/www/spareparts-ye/alembic/versions/20261223_0016_phase1_coa6_and_posting_engine.py) & updated [app/accounting.py](file:///var/www/spareparts-ye/app/accounting.py) (`COA6_DEFAULT_ACCOUNTS` `55` accounts across `100000`–`699999`, live migration of tenant `jlalslyh561` to `64` accounts including `5` locked control accounts `112100`, `114100`, `211100`, `212000`, `213000`, plus `provision_subledger_account()` allocating `1121xxxx` / `2111xxxx` under `pg_advisory_xact_lock`). Wired [app/routers/portal_clients.py](file:///var/www/spareparts-ye/app/routers/portal_clients.py), [app/routers/accounting_and_rfq.py](file:///var/www/spareparts-ye/app/routers/accounting_and_rfq.py) (`/coa-tree`, `/subledgers/provision`), [coa6Engine.ts](file:///var/www/spareparts-ye/frontend/src/utils/coa6Engine.ts), [formatters.ts](file:///var/www/spareparts-ye/frontend/src/utils/formatters.ts), [mockSpmpData.ts](file:///var/www/spareparts-ye/frontend/src/data/mockSpmpData.ts), and [Coa6TreeView.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/Coa6TreeView.tsx). | `DONE` | Live `spareparts_ye` migrated to `20261223_0016 (head)` with `64` COA-6 accounts (`5` locked control, `20` postable) on `jlalslyh561`. |
| **P1.3 Centralized `PostingEngine`, DB Constraints/Triggers & Maker-Checker Manual Journal UI** | Implemented `PostingEngine` in [app/accounting.py](file:///var/www/spareparts-ye/app/accounting.py) (`NUMERIC(18,6)` / `NUMERIC(14,2)` `ROUND_HALF_UP`, `idempotency_key`, period-lock `409`, non-postable `422` & control-account manual posting `409` guards, Maker-Checker `submit_journal`, `approve_and_post_journal`, `reject_journal`, `reverse_journal`), `e.status = 'posted'` filtering & workflow endpoints (`submit`/`approve`/`reject`/`reverse`) in [app/routers/accounting_and_rfq.py](file:///var/www/spareparts-ye/app/routers/accounting_and_rfq.py). Hardened DB triggers & constraints in `20261223_0016`: `ON DELETE RESTRICT` on `fk_accounting_journal_lines_tenant_account`, `ck_accounting_journal_maker_checker` (`submitted_by <> approved_by`), partial unique index `uq_accounting_journal_source_active`, hardened `reject_accounting_account_delete()` / `reject_accounting_journal_mutation()` (removed `pg_trigger_depth() > 1` bypass), and `assert_balanced_journal_entry_trg` + `assert_balanced_journal_line_trg` (`AFTER INSERT OR UPDATE OR DELETE DEFERRABLE INITIALLY DEFERRED`). Built Manual Journal Entry Studio in [TreasuryAndStatementsView.tsx](file:///var/www/spareparts-ye/frontend/src/components/workspace/TreasuryAndStatementsView.tsx), [spmp.ts](file:///var/www/spareparts-ye/frontend/src/types/spmp.ts), and [SpmpContext.tsx](file:///var/www/spareparts-ye/frontend/src/context/SpmpContext.tsx). | `DONE` | `test_phase1_coa6_control_locks_subledger_provisioning_and_maker_checker` & [test_batch_b10.py](file:///var/www/spareparts-ye/tests/test_batch_b10.py) / [test_phase0_containment.py](file:///var/www/spareparts-ye/tests/test_phase0_containment.py) passed. |

**Phase 1 Verification Gate Summary:**
- `alembic current` on live `spareparts_ye`: **`20261223_0016 (head)`**; clean `0 -> 20261223_0016` Alembic replay passed on empty `spareparts_ye_clean_test`.
- `.venv/bin/python -m compileall -q app tests`: `PASSED`.
- Isolated `pytest` against disposable `spareparts_ye_test` (+ `spareparts_ye_clean_test`, dropped cleanly): **`38 passed, 4 skipped in 32.72s`** (exit `0`; `4` skipped are opt-in multi-DB `RUN_STORE_DB_TESTS` / `RUN_ISOLATED_ORDER_TESTS`, plus `0` failures).
- `cd frontend && npx tsc --noEmit && npm run build`: `PASSED` (`2263 modules transformed`, `dist/assets/index-CIucZUoO.js 1,633.44 kB`, built in `1.75s`).
- `spareparts-ye.service`: `active` (`ActiveEnterTimestamp=Sun 2026-12-13 21:08:07 UTC`), `GET /healthz` returned `{"status":"ok","service":"spareparts-ye"}` (`200 OK`), clean startup logs (`Canonical single-DB mode active (spareparts_ye); isolated outbox worker loop disabled.`); co-hosted `eventledger`, `trading-ye`, and `uas-qat` services & DBs verified untouched.

**Carried Forward to Phase 2+:**
- `IAS 21` FX engine (`fx_rates`, `base_currency`/`base_debit`/`base_credit`, realized/unrealized FX revaluation) and removal of `0.7`/`0.72` fabricated COGS fallbacks in favor of `IAS 2` perpetual WAC & landed cost (`Phase 2`).
- Server-side O2C/P2P subledgers (`vendors`, multi-line POs, GRN/GRNI `212000`/`212100`, 3-way match bills, credit limits, RMA `RESTOCK_SELLABLE`, packaging `unitFactor`, core-deposit clearing) & `localDbSyncEngine.ts` offline queue status refinement (`Phase 2+`).
- `alembic_store/*` isolated multi-DB worker topology remains disabled in canonical single-DB mode per Phase 0 containment.

---

## Phase 2 (Weeks 5–8): `IAS 21` FX Engine, `IAS 2` WAC & Landed Cost, and Core O2C/P2P Subledgers

**Objective:** Replace all frontend mock/local ERP accounting with accurate server-side Order-to-Cash, Procure-to-Pay, Costing, RMA, Core Deposit, and FX engines.

| Workstream | Concrete Actions |
| :--- | :--- |
| **P2.1 `IAS 21` Multi-Currency & FX Revaluation** | Provision `fx_rates` (`(from_currency, to_currency, effective_at DESC)` index + immutability). Add `base_currency`, `fx_rate`, `base_debit`, `base_credit` (`SUM(base_debit) = SUM(base_credit)`) to journal headers/lines. Fix `orders_and_threads.py:367` (convert `part.unit_price` from `part.currency` to order `currency` via `fx_rates`!) and `accept_quote` (`store_workflows.py:255,291` — multiply by `quantity_needed` and lookup `fx_rates`). Implement Realized FX Gain/Loss on AR/AP settlements and Month-End Unrealized FX Revaluation batch on open monetary balances. |
| **P2.2 `IAS 2` Perpetual WAC, Landed Cost & UOM Accuracy** | Add `unit_cost_avg NUMERIC(18,6)` + `total_cost_value NUMERIC(14,2)` to inventory/warehouse stock, and `unit_cost_snapshot` to order lines & stock movements. Remove all `0.7`/`0.72` fabricated COGS fallbacks. Implement Landed Cost allocation modal & API (capitalize freight, customs duties, clearance, insurance onto GRN inventory receipts proportionally by value/qty/weight). Fix packaging `unitFactor` reservation/deduction/COGS (`placeWorkshopPortalOrder` / dispatch), include `qty_staged` in backend `available_qty` (`app/main.py:727`), and subtract `damaged` in `computeAvailableBucket`. |
| **P2.3 Complete Server O2C, RMA & Core-Deposit Integration** | Build server-side Sales Invoices, Credit Notes, Customer Advance (`2100`) clearing to AR (`1100`)/Revenue (`4000`), invoice-level payment allocation, and real `available_credit = credit_limit - open_ar - pending_orders` enforcement (`portal_clients.py:98`). Move revenue recognition to dispatch/POD delivery (`IFRS 15.31`) with automatic Credit Notes on short-pick & POD `partial_return`. Fix `resolve_rma` (`store_workflows.py:522` — post `4100 Sales Returns` & `1000 Cash/AR` on `RESTOCK_SELLABLE` **plus** `DR Inventory / CR COGS`, require `treasury:post`, enforce `status != 'RESOLVED'` lock). Fix core deposit return/forfeiture (`store_workflows.py:789`, `workers.py:438`) to clear `qty_processed * unit_core_deposit` up to remaining balance. |
| **P2.4 Complete Server P2P (Vendors, Multi-Line POs, GRN, 3-Way Match Bills, AP)** | Build backend tables & APIs for `vendors`, multi-line `purchase_orders`, `goods_receipt_notes` (fixing `po.lines[0]` truncation in `InboundProcurementView`), `vendor_bills` with 3-way match (`PO ↔ GRN ↔ Supplier Invoice` + variance tolerance & duplicate invoice check), `212100 GRNI` clearing (`DR Inventory / CR GRNI` on GRN; `DR GRNI / CR AP` on Bill), and partial/scheduled AP settlements. Wire all `InboundProcurementView.tsx` & `CustomersAndPortalDeskView.tsx` flows to live endpoints. |

**Phase 2 Verification Gate:** Subledger reconciliation proof: `SUM(AR Open Invoices) == GL 112100`, `SUM(Customer Unapplied Advances) == GL 213100`, `SUM(AP Open Bills) == GL 211100`, `SUM(GRNI Unbilled) == GL 212100`, `SUM(Core Liability Open Units * deposit) == GL 214100`, and `SUM(Inventory OnHand * WAC) == GL 113100` in functional base currency.

---

## Phase 3 (Weeks 9–12): Treasury, Bank Recon, Tax Engine (VAT/WHT) & Fiscal/Year-End Close

| Workstream | Concrete Actions |
| :--- | :--- |
| **P3.1 Treasury, Wallets, PDCs & Bank Reconciliation** | Map each Yemeni wallet/bank (`111111` Cash, `111112` Kuraimi, `111113` Jawali, `111114` OneCash, `111115` Jeeb, `111116` Corporate Bank) directly to backend COA sub-accounts; persist `transferBetweenTreasury` with insufficient-balance prevention (`no negative cash`); wire `buyer_order` `reviewPaymentProof` to backend `/payments/{id}/settle`; add Cheque/PDC register, Petty Cash imprest, and Bank Statement CSV import & reconciliation matching. |
| **P3.2 Tax Engine (VAT & Withholding Tax)** | Add `tax_codes` (`VAT 5%`, `Zero-Rated`, `Exempt`, `WHT`), effective-dated rates, and tax breakdown columns on orders, order lines, POs, and vendor bills (`subtotal`, `tax_amount`, `total_amount`). Auto-post `Output VAT Payable` on sales, `Input VAT Recoverable` on AP bills, and `WHT Payable` on supplier settlements. |
| **P3.3 Fiscal Years, Period Locks, SoD & Year-End Close** | Add `fiscal_years` table + GiST `EXCLUDE` non-overlapping date constraints on `accounting_periods`. Attach strict DB period-lock triggers validating `entry_date` (never client-spoofable `period_code` or `current_date`!) across ALL financial & stock tables (`journals`, `orders`, `payments`, `grns`, `vendor_bills`, `stock_movements`, `rma_cases`, `core_deposits`). Add maker-checker `CHECK (reviewed_by <> submitted_by)` on approvals/reversals, month-end close checklist, and automated **Year-End P&L Close** to `Retained Earnings`. Enable live `RbacReadOnlyBanner` & `evaluateActionLock` in UI. |

**Phase 3 Verification Gate:** Attempting backdated entry or `stock_movements` insert into closed period raises `409 Conflict` via DB trigger (circuit breaker unaffected); VAT return ties to Output VAT − Input VAT GL accounts; Year-End Close zeroes `4xxx`–`5xxx` into `321100 Retained Earnings`.

---

## Phase 4 (Weeks 13–16): Server-Authoritative Statements, Aging, Drill-Down & True Exports

| Workstream | Concrete Actions |
| :--- | :--- |
| **P4.1 Backend Statutory Statements** | Build `Decimal` backend endpoints for: 6-column **Trial Balance** (Opening / Period Movement / Closing), **Account Ledger** (running balance), **Balance Sheet** (`IAS 1`), **Income Statement (P&L)**, **Cash Flow Statement** (`IAS 7` Indirect), **Changes in Equity**, and **AR / AP Aging** (`0–30`, `31–60`, `61–90`, `90+` days) — all translated into store functional currency (`base_debit`/`base_credit`) with comparative prior-period columns. Fix `_counterparty_statement` (`accounting_and_rfq.py:802-848`) to filter AR/AP control lines with running balances. |
| **P4.2 Interactive Drill-Down & True Exports** | Replace client `TreasuryAndStatementsView` math with backend report APIs; add click-through drill-down from any FS/TB/COA-6 line -> Account Ledger -> Source Document (Order/GRN/Bill/Payment/Journal). Fix `universalExport.ts` to export structured numeric rows (`<Data ss:Type="Number">`, true `.xlsx` via `exceljs`/server `openpyxl`), neutralize CSV formula injection (`=`, `+`, `-`, `@`), and generate server-side PDFs (`WeasyPrint`/ReportLab) rather than raw `<pre>` CSV `window.print()`. Remove fake GMV fallback (`PlatformAdminShell.tsx:974`) and bundled mock arrays (`mockSpmpData.ts`). |

---

## Phase 5 (Weeks 17–24): Enterprise Expansion (`IAS 16/19/36/37`, `IFRS 9/16`, Cost Centers, Budgets) & Full CI Suite

| Workstream | Concrete Actions |
| :--- | :--- |
| **P5.1 Fixed Assets (`IAS 16` / `IAS 36` / `IFRS 16`) & IFRS 9 ECL** | Build Fixed Asset Register, categories, AP capitalization, monthly Straight-Line/Declining depreciation run, disposal, impairment, lease schedules, and `IFRS 9` aging-based Bad Debt ECL allowance + write-off workflow. |
| **P5.2 Cost Centers, Budgets, Payroll (`IAS 19`) & Consolidation** | Add `cost_center_id` / `branch_id` dimensions on journal lines, annual/branch budget tables with PO encumbrance warnings, OPEX/Payroll accrual vouchers, and (if holding-company reporting applies) multi-entity Group COA + intercompany elimination module. |
| **P5.3 Comprehensive Financial CI Suite** | Add Vitest + Playwright frontend E2E tests covering real login, journal persistence, RBAC locks, and all 10 high-risk backend regression tests from [10-Accounting-Testing-Gaps.md](file:///var/www/spareparts-ye/docs/accounting-audit/10-Accounting-Testing-Gaps.md) into automated CI blocking merges. |
