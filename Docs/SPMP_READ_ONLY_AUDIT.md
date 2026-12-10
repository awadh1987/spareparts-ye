# SPMP live workspace read-only audit

**Scope:** requested SPMP specs (`01`–`05`) and the current `sparepart-ye` checkout identified as `qat-trading-ye`. This report is based on repository source only. No database or service was contacted, no tests were run, and no application code was changed. The only workspace addition is this report.

## Executive finding

The live repository is a working single-database, tenant-keyed FastAPI application with a substantial React prototype surface. The five specs describe a materially different hybrid architecture: a platform control-plane database plus one PostgreSQL database per store. The existing migration chain does not create that architecture, and current handlers consistently address one configured database and scope rows with `tenant_id`. Treat the specs as a target design, not as a description of deployed schema or behavior.

The highest-risk cutover blockers are: checkout is tenant-local and has no `Idempotency-Key` contract or platform parent-order/outbox transaction; no bidirectional outbox/inbox or event dedup tables exist in these migrations; fiscal-period enforcement is an application pre-check in the legacy accounting model; and the frontend silently merges API data with mock/LocalStorage state while treating failed writes as non-fatal. Isolated databases should be introduced alongside the existing database and migrated store by store, behind server-side routing flags, with a durable reconciliation and rollback path.

## 1. Backend, migrations, triggers/cascades, and cutover

### Current repository shape

- `alembic/env.py` loads `settings.database_url` from `app.main`, runs one Alembic environment against one connection, and sets `target_metadata = None`. `alembic.ini` also has a local `spareparts_ye` URL fallback. There is no migration target selection or per-store migration runner here.
- `app/main.py` builds one async engine and session factory from `DATABASE_URL`/`settings.database_url`. It mounts routers for parts/media, orders/threads, stock/fitment, ERP/marketplace, SaaS admin, governance, notifications, inventory/payments, and accounting/RFQ.
- Relevant existing route groups include `/orders` and order threads/status in `orders_and_threads.py`; stock and fitment CRUD/search in `stock_and_fitment.py`; `/accounting/*` and RFQs in `accounting_and_rfq.py`; inventory/payments and stock staging/dispatch in `inventory_payments.py`; tenant/admin, governance, and notification routes in their similarly named modules. No platform catalog search / fitment-classify, multi-store checkout, quick-order preview, RMA, core return, or async-job route is present in the inspected route declarations.
- `seed_demo.py` seeds the current tenant schema and is not an isolated-store provisioning or migration mechanism. Existing tests are repository/API tests for the present schema. This audit did not execute them.

### Alembic chain and data-deletion behavior

The revisions are linear: `20261209_0001` → `20261209_0002` → `20261215_0003` → `20261216_0004` → `20261217_0005` → `20261218_0006` → `20261219_0007` → `20261219_0008` → `20261219_0009` → `20261219_0010`.

| Revision | Existing change and relevant effect |
|---|---|
| `20261209_0001` | Creates tenants, warehouses, spare parts, fitments/cross refs, warehouse stock, orders/items, and threads. Tenant deletion cascades to its warehouses, parts, stock, orders, and threads; warehouse/part deletes cascade to stock; part deletes cascade fitment/cross-reference rows. Order deletion cascades items and thread messages; part deletion is restricted while order items reference it. |
| `20261209_0002` | Adds branding, SaaS payment changes, order customer/reservation columns, and `stock_movements`. Tenant/warehouse/part relationships cascade for movements; movement `order_id` is `SET NULL`. |
| `20261215_0003` | Adds portal/governance-related structures; tenant-owned rows use cascade, while nullable actor references use `SET NULL`. |
| `20261216_0004` | Extends governance execution request columns. |
| `20261217_0005` | Adds notifications; tenant reference is `SET NULL` to retain notifications if the tenant is removed. |
| `20261218_0006` | Adds inventory/payment structures, with tenant and part ownership cascades, order/payment references set null where appropriate, and payment proof children cascading from payments. |
| `20261219_0007` | Adds accounting settings/periods/accounts/journals/lines and RFQs. Tenant-owned accounting rows cascade. Journal account reference initially restricts deletion; journal lines cascade from journal entries. Posted journal entry/line UPDATE/DELETE triggers reject mutations, and deferred constraint triggers require at least two lines with equal positive debit and credit totals. Account deletion trigger rejects direct deletion if lines exist. |
| `20261219_0008` | Replaces the balance trigger function to select the proper journal ID depending on whether the trigger fired for an entry or a line. Downgrade intentionally leaves the corrected function. |
| `20261219_0009` | Changes composite journal-line→account FK to `ON DELETE CASCADE`, while retaining a trigger against direct deletion of referenced accounts. Trigger permits deeper cascade deletes (`pg_trigger_depth() > 1`), making tenant-root deletion able to remove accounting history through tenant/account cascades. This is tenant cleanup behavior, not a period/write-lock trigger. |
| `20261219_0010` | Adds RFQ quote currency and “quoted requires amount and currency” checks. |

Across the chain, the only application-level database trigger families found are accounting journal immutability, deferred balance enforcement, and accounting account deletion protection. There are **no** triggers enforcing store write locks or fiscal-period locks on stock/procurement/order/ledger writes. `accounting_periods` plus `tenant_accounting_settings.period_lock_date` are the present legacy mechanism; `check_accounting_period()` checks them before journal posting in Python. That check does not provide the proposed database-level serialization against an in-flight lock/commit race. Also note: the accounting schema here is `accounting_journal_entries`/`accounting_journal_lines`, not the target spec’s `ledger_entries` model.

### Requested target-schema gap matrix

| Target object/invariant | Present evidence | Gap and migration implication |
|---|---|---|
| `order_idempotency` | None in revision files or order handler. `POST /api/v1/orders` creates a random order number/access token and inserts order/items before commit (`orders_and_threads.py`, around 341–530). | Add a platform-scoped unique idempotency key and canonical request hash. Persist response/status atomically with the parent order and platform outbox; same key/same hash must replay, same key/different hash must conflict. Never rely on client-only duplicate suppression. |
| Bidirectional outbox/dedup | No `order_outbox_events`, `store_outbox_events`, `inbound_event_dedup`, or platform inbox/outbox implementation found. Existing notifications are not a transactional cross-database event channel. | Create platform→store order outbox and store inbound dedup; create store→platform outbox and platform inbox/dedup. Define event schema/version, aggregate sequence/order, retry/backoff, dead-letter, replay, and consumer idempotency before enabling cross-DB writes. |
| `period_locks` | Current `accounting_periods` is date-range based and `tenant_accounting_settings` has a single cutoff. App check only. | Introduce store DB `period_locks` as an explicit additive representation; backfill current locked periods/cutoff and detect overlaps/conflicts. Add DB guards to every in-scope operational and financial table, with a consistent period derivation and lock-row concurrency strategy. Do not equate an application 409 with DB-enforced safety. |
| `order_fitment_acknowledgments` | Existing part fitments/search are read/CRUD style. Fitments do not encode target VIN/chassis/classification/qualifier/verified OEM semantics; no persisted per-line acknowledgment endpoint/table exists. | Expand canonical fitment model and persist buyer acknowledgment/waiver snapshots at order commit; gate conditional/unverified lines server-side. The current “fitment search” is not equivalent to checkout classification. |
| `store_b2b_accounts` / `store_price_tiers` | No target table or B2B quick-order endpoints found. Current `spare_parts.unit_price` and tenant defaults are the pricing surface. | Add store-scoped B2B eligibility and tier pricing; preview and checkout must re-read target store price/stock in the transaction and require confirmation on changes. Marketplace index price must remain advisory. |
| `core_deposit_records` | No core deposit policy, record, status, expiry worker, or four-posting flow found. Existing accounting journal idempotency is per-entry helper behavior, not a core lifecycle. | Add platform policy plus store snapshot records, idempotent transition identity, return-window sweep via durable job, quarantine/RMA linkage, and balanced journal mappings before exposing UI. |
| `admin_async_jobs` | No durable async admin jobs table/worker API found. Governance execution stores governance requests and performs approved execution, but does not implement resumable provisioning/restore/reconcile jobs. | Add job state/progress/error/result, lease/retry semantics and audit lineage. Provision, migrate, restore, reconcile, and reproject actions must be observable and restart-safe. |

**Other architecture gaps:** no platform `stores` registry with DB routing/secret reference, no `StoreConnectionRouter`, bounded store-engine pool, circuit breaker, `marketplace_offer_index`, `sub_order_routing_index`, parent multi-store order, store database settings/write lock, or store DB schema-version inventory is found in this repo. `X-Tenant-Slug` and row-level `tenant_id` scope are the current tenancy model, not database-per-store isolation.

### Safe phased cutover proposal for `qat-trading-ye`

This is a plan, not an instruction to execute against the live environment. Keep the existing shared tenant DB authoritative until a phase’s exit checks pass. Use per-store feature flags stored in control-plane config, with a global kill switch; do not make a client-controlled flag the authority.

1. **Inventory and baseline.** Snapshot current DB/schema/revision status and counts by tenant, inventory totals, order totals/statuses, journal trial balances, RFQs, and current API error/latency rates. Record all `tenant_id` FK/cascade relationships and define source→target mapping, ownership, retention, and deletion policy. Rehearse restore on a disposable clone. No schema or service changes in this audit.
2. **Control-plane and routing in shadow mode.** Add a platform registry and secrets references plus a server-side connection router, bounded per-store engine pools/timeouts and audit events. Resolve each pilot tenant to the old DB, while shadow routing/read comparison uses the isolated DB if provisioned. Do not return the isolated result to users yet. Instrument mismatch counts and pool/circuit status.
3. **Expand store schema.** Create store DBs with versioned store migration lineage and constraints; use additive, resumable migrations. Because current Alembic assumes one URL and existing tenant schema, implement an explicit multi-target runner and separate platform/store revision scopes. Do not blindly replay tenant-scoped legacy revisions into each empty DB. Seed `store_settings`, fiscal locks, event dedup/outbox, and all required target tables before traffic.
4. **Backfill and reconcile.** Copy one pilot tenant at a time in stable key order, preserving IDs where safe and mapping legacy IDs explicitly. Backfill reference/currency/fitment/ledger details only with deterministic rules; quarantine ambiguous or invalid rows. Compare counts, hashes, stock totals, order/line totals, statuses, FK orphans, journal trial balance, and sample reads. Require a zero/approved discrepancy report and an operator sign-off for each store.
5. **Shadow-read.** Keep old reads user-visible. Read both stores for a defined pilot cohort and compare normalized API projections. Set budgets for count/value/missing-row mismatches and maximum lag; shadow reads must not mutate either DB. Fix mapping and query differences before advancing.
6. **Dual-write with transactional outboxes.** For writes, designate one authoritative write DB (initially old DB) and emit changes through a transactional outbox; a consumer applies idempotently to the other side. Do not implement independent API dual writes without an outbox because partial commit would split state. Compare event sequence/checkpoints and reconcile on a schedule. For new cross-store checkout, first persist parent order + idempotency + platform outbox atomically, then fan out to target store DBs via deduped consumers with explicit partial-failure state.
7. **Read cutover by store.** Flip server-side `store_db_reads` per pilot store after a stable shadow window and reconciliation. Retain `old_read_fallback` only for safe read failures and expose fallback metrics; do not silently serve stale financial or stock data as current. Keep marketplace projection lag visible and gate checkout on authoritative store validation.
8. **Write cutover by store.** Pause writes briefly for the pilot, drain/record outbox watermarks, run final reconciliation, enable target writes, and route all writes to the store DB. Keep rollback synchronization flowing through an outbox or a controlled reverse-sync procedure. Never turn on two independent writable authorities.
9. **Fleet expansion and contract.** Expand by small tenant cohorts, monitor lag/error/lock/invariant dashboards, then retire legacy write paths only after retention and rollback windows expire. Decommissioning is a separately approved data lifecycle operation; do not infer deletion from migration completion.

**Rollback criteria:** automatically stop rollout and route back only if data-safe reverse sync is current. Trigger rollback/pause on any unexplained stock or money mismatch; unbalanced trial balance; event dedup loss or outbox lag beyond the agreed SLO; duplicate checkout or idempotency-hash conflict anomaly; cross-tenant/store data exposure; write-lock/period-guard bypass; sustained 5xx/latency above the agreed baseline; or failed restore/reconcile. If reverse sync is not verified, freeze writes for the affected store and repair/reconcile forward rather than accepting split-brain. Thresholds should be agreed from baseline data before pilot, not invented during rollout.

## 2. Frontend data/state wiring and production exclusion

### Current flow

`App.tsx` wraps the shell router in `SpmpProvider`; the router always renders `PreviewTopBar`, then chooses landing, marketplace/storefront, client portal, store workspace, or admin shell based on `activeShell`. Each shell/view calls `useSpmp()` and receives the same broad context value.

`SpmpContext.tsx` initializes one large `SpmpSeedState` from `localStorage` or `createInitialSpmpState()` in `mockSpmpData.ts`. It separately keeps language/theme preferences in LocalStorage, route/shell/store selection and auth lock state in React state/session storage, cart/toasts in React state, and a large set of operations that mutate the whole state. On mount, `loadLiveState(state)` makes API calls once, then replaces state with a mixture of API results and seed fallbacks. The code comment explicitly says later user edits remain optimistic local UI state. A separate effect serializes the whole state back into LocalStorage.

`liveState.ts` is not a narrow API client: it owns `fetch`/token/header handling, API-to-UI record mapping and aggregation, loops through all stores, and imports `mockSpmpData.ts` to use seed types/data. It loads public or authenticated tenants and plans, then per store requests parts/warehouses and (when a session token exists) inventory, movements, orders/details/threads, RFQs, journals, payments, audit and notifications. Missing/error responses become `undefined`; the caller falls back to seed values when the mapped collection is empty. `persistLiveAction()` similarly catches network errors and non-2xx as `undefined`, so callers can optimistically mutate context without surfacing failed persistence. This makes mock state a transitive production dependency and can make production views present local data as if it were current server data.

The workspace shells and views are consumers rather than data boundaries: `StoreWorkspaceShell` and its procurement, dispatch/POD, and treasury views draw from broad `state` and call context actions. `PlatformAdminShell` does the same for stores/plans/payments/audit. This broad coupling means extraction should preserve context API temporarily, then narrow it after behavior and ownership are explicit.

### Recommended state split (`clientStore.ts`)

- **Server state:** stores/tenant context, catalog, stock, orders and order lines, purchase orders/GRNs/vendors if persisted, dispatch trips/POD, journals/period status, payment proofs, RFQs, governance/audit, notifications, permissions/locks, and job status. Keep in a query/cache layer (or a small typed repository/cache if adding a dependency is out of scope), keyed by tenant/store and query parameters, with loading/error/updated-at metadata, cancellation, invalidation/refetch and mutation results. API errors must remain errors; do not substitute demo records. Treat server 403/409 as authoritative and refresh context/locks.
- **Client-only state in `clientStore.ts`:** locale/theme/high contrast, route and current shell/tab, selected store, cart draft, open drawers/modals, search/filter/sort/table selection, unsent form drafts, toast queue. Cart can persist as a client draft but checkout re-prices and validates server-side. Keep credentials in the existing session mechanism or an auth module, not server-data cache or local persisted state.
- **Mutations:** move HTTP calls into typed API modules; return typed success/error and expose optimistic updates with rollback. Use a generated/stable idempotency key for checkout and retry with that same key. On successful writes invalidate/refetch affected collections. Use domain services per area rather than a single context with every operation.
- **Context bridge:** initially retain `SpmpContext` as a facade over `serverState` and `clientStore`, allowing views to migrate incrementally without a wholesale rewrite. Do not serialize server records to LocalStorage after the facade is introduced.

### Excluding mocks and preview UI from production

There is no current production exclusion. `mockSpmpData.ts` is statically imported by both `SpmpContext.tsx` and `liveState.ts`; `App.tsx` statically imports and always renders `PreviewTopBar.tsx`. Package scripts only define `vite build` and `tsc --noEmit`; `tsconfig.json` includes all `src/**/*.ts(x)`, so TypeScript checking includes both files.

Recommended approach:

1. Split demo bootstrap into a demo-only entry/provider and production bootstrap that requires API-backed state; move seed types/interfaces into a neutral module so production API code does not import the mock module.
2. Select entry at build time (`src/main.tsx` production entry and a separate demo entry, or a compile-time `import.meta.env` branch that Vite can statically eliminate). Do not rely on runtime hiding/CSS: that still ships mock code and preview controls.
3. Gate preview component import/render behind the demo entry or a Vite compile-time define. Ensure production entry has no import edge to `PreviewTopBar` or `mockSpmpData`; confirm with bundle/module inspection when implementation is authorized.
4. Keep TypeScript checks useful: either exclude demo files from a production `tsconfig` and typecheck them with a separate demo config, or keep one full typecheck while bundle exclusion is enforced by entry graph. TypeScript `exclude` alone does not remove JavaScript from Vite bundles.
5. Remove fallback-to-seed behavior from production loaders. In demo builds, use explicit demo API/state and visible demo mode; in production, report empty/loading/error distinctly.

## 3. Large-file migration plan

Use small extractions with behavior held constant. Each step should leave the old component/context as a façade until the new module is consumed. Keep edits in separate reviewable changes and preserve public props, action names, visual output, and authorization checks during the first pass.

### A. `SpmpContext.tsx` (3,204 lines)

1. Create neutral domain types/selectors module(s); remove dependency on `mockSpmpData` from API modules. Move pure calculations/formatters only when they have no React or persistence behavior.
2. Extract route parsing/navigation and shell/store selection to `clientStore`/`useClientStore`; separately extract preference persistence (locale/theme/contrast).
3. Extract LocalStorage mock hydration/persistence into an explicit `demoStore`. Make production initialization asynchronous with loading/error and no seed fallback.
4. Extract API transport and DTO mappers from `liveState.ts`; define endpoints by domain. Preserve existing context fields through a façade.
5. Group mutations by domain: catalog/stock, orders/threads, procurement/GRN, dispatch/POD, treasury/payments, governance/admin. Each mutation should own response handling, idempotency where needed, optimistic rollback and invalidation.
6. Split derived selectors from state mutation (`useWorkspaceSelectors`, `useTreasurySelectors`, etc.), then split context into server and client contexts to avoid broad rerenders.
7. Migrate one consumer at a time, remove obsolete facade fields only after all imports are gone. Delete demo persistence from production path last, once production bootstrap has no mock edge.

### B. `StoreWorkspaceShell.tsx` (2,682 lines)

1. Keep this as route/layout owner: navigation, selected workspace section, sidebar, header, lock/banner, and section rendering only.
2. Move each section’s substantial markup and modal/form behavior into focused feature components (catalog, orders/RFQs, warehouse, procurement, dispatch, treasury, governance/settings). Procurement, dispatch, treasury components already exist; do not duplicate them—identify remaining inline code and wire boundaries consistently.
3. Move shared dialogs and printable invoice/POD documents into dedicated components with explicit props/callbacks.
4. Replace direct broad context reads with feature hooks/selectors and route actions through domain mutations. Preserve RBAC and lock checks at both render and server mutation boundary.
5. Keep shell-local navigation state local; move durable user preferences (collapsed nav) to clientStore only if UX requires persistence.
6. Remove now-unused imports/types and narrow the shell props/hooks after each extraction.

### C. `TreasuryAndStatementsView.tsx` (1,384 lines)

1. Separate data selectors/calculations for trial balance, income statement, balance sheet and partner statements from presentation; label which values currently derive from mocked state.
2. Split the view by subtab: statements/reports, settlements/payment-proof review, journals/transfers. Keep existing component as tab container.
3. Extract CSV preview/export and print report into document utilities/components; use server-backed accounting/statement endpoints instead of computing authoritative balances from client state.
4. Move transfer and proof-review operations to typed treasury mutations; show pending/success/error and refresh state on 403/409.
5. Preserve account/period authorization and explicit closed-period feedback. Add currency/FX snapshot display as server-provided data before enabling multi-currency workflows.

### D. `InboundProcurementView.tsx` (1,265 lines)

1. Keep tab/navigation and store-scoped data selectors in a compact container.
2. Split vendors, PO list/create/approval, GRN receipt/QC, and vendor bill settlement into feature components and forms.
3. Put PO lifecycle, stock receipt and payable posting in domain API mutations; GRN receipt must not be a local-only stock adjustment. Add server conflict handling and idempotent receipt keys.
4. Extract vendor/PO/GRN/bill types and selectors into a procurement module; preserve current role checks while moving write authority server-side.
5. Add per-line currency/cost and period-lock state from server; disable only with authoritative context and refresh following 403/409.

### E. `OutboundDispatchPodView.tsx` (1,038 lines)

1. Retain tab/container and selectors for confirmed, staged and in-trip orders.
2. Split pick/pack/short-pick, bulk-unit split, trip creation, driver/route details, POD confirmation/returns into separate components.
3. Move each transition to a server mutation that validates available/reserved quantities and current order state transactionally; use idempotency for retryable stage/dispatch/POD events.
4. Extract POD/dispatch document rendering and printer behavior. Keep immutable event history server-side rather than relying on local state.
5. Add explicit partial failure and stale-state UI; refresh order/stock on conflict and verify response before showing completion.

### F. `PlatformAdminShell.tsx` (1,044 lines)

1. Retain shell header, navigation and active-section routing only.
2. Split platform overview, store registry/provisioning, plan/quota management, payment approvals, audit, and async jobs into feature pages.
3. Replace current store CRUD/status local updates with platform registry/job APIs. Provisioning/fleet migration/restore/reproject should submit durable `admin_async_jobs`, poll/subscribe to progress, and link audit/reconciliation results.
4. Separate platform identity/permissions from store workspace role state. Do not expose connection secrets in UI; show schema version and sync/health state.
5. Move payment approval and plan mutation into typed admin mutations with audit/revalidation. Keep preview/demo controls out of the production admin entry.

## Source pointers

- Architecture target and invariants: `01_SPMP_ARCHITECTURE_AND_SCHEMA.md` (platform/store split, outbox, idempotency, locks, router, restore, FX).
- Shell/UI target and production hygiene: `02_SPMP_UI_AND_SHELL_SPEC.md` and `04_SPMP_RMA_CURRENCY_AND_UI_FLOWS.md`.
- Workflow/schema additions: `03_SPMP_ADVANCED_WORKFLOWS_AND_CODE.md` (locks, jobs, provisioning, restore/reconciliation, RMA) and `05_SPMP_V6_DIFFERENTIATORS.md` (fitment acknowledgments, SKU normalization, B2B and core deposits).
- Current DB wiring: `alembic/env.py`, `alembic.ini`, `app/main.py`.
- Current order flow: `app/routers/orders_and_threads.py`; period checks and posting helper: `app/accounting.py`, `app/routers/accounting_and_rfq.py`; governance workflow: `app/governance_execution.py`.
- Frontend wiring: `frontend/src/App.tsx`, `frontend/src/context/SpmpContext.tsx`, `frontend/src/api/liveState.ts`, `frontend/src/data/mockSpmpData.ts`, `frontend/src/shells/*`, and `frontend/src/components/workspace/*`.

### Additional target-spec gaps worth carrying into design review

- **Connection routing and recovery (Doc 03):** The repository has no `app/db/router.py`-style `StoreConnectionRouter`, per-store bounded LRU engine map, secret-ref resolver, per-store health/circuit state, or store DB migration registry. The existing app engine is a single shared pool. The restore sequencing in the specs (read-only + write lock, drain/quarantine outbox, restore/version check, routing and trial-balance reconciliation, reproject, then unlock) therefore needs new job and routing code rather than adaptation of an existing restore flow.
- **RFQ/counter-offer and imports (Doc 03):** Existing RFQ endpoints are tenant-scoped (`/public/tenants/{tenant_slug}/rfq`, `/rfqs`, and `/rfqs/{rfq_id}`) in `accounting_and_rfq.py`. They are not platform-parent RFQ records with offer fanout, store inbox projections, counter-offer history, quote-to-sub-order conversion, or cross-DB outbox delivery. Existing part cross references and fitment CRUD/search are not the spec’s symmetric/directional `part_equivalents` graph or staged, job-tracked CSV import with collision report.
- **RMA and quarantine (Doc 04):** No RMA case/line/attachment, non-sellable-stock, RMA routing index, cumulative returned-quantity guard, RMA endpoints, or stock/ledger disposition transaction was found in the migrations or router declarations. The current immutable journal model can support reversal entries conceptually, but it does not implement original-order FX lock, atomic disposition, or store→platform status propagation.
- **Currency (Docs 01/04):** Current order and part records carry a currency code and numeric amounts. That is not the target’s captured FX rate/time, immutable base-currency amount, cross-store settlement policy, indicative conversion fields, per-line and per-total half-up reconciliation, or original-rate refund behavior. Do not derive historical base values later from a mutable exchange rate.
- **UI/RBAC guardrails (Docs 02/04):** Current shells use one client-side active role and broad context; `RbacLockBadge` is present, but `/workspace/context` authoritative permissions/write-lock/closed-period response and refresh-on-403/409 are not evidenced. The store header and admin schema/sync status target should be checked when splitting shell data; current tenant records do not supply a database-per-store schema version/sync status. RTL root direction is switched in the provider, but the specified per-code bidi isolation and explicit offer currency formatting are not demonstrated by the state mapper, which converts API values to broad UI records.

### Tests and migration operation notes

The existing tests (`test_spareparts_api.py`, `test_batch_b6.py`–`b10.py`, and branding/governance tests) target the current FastAPI tenant schema and its order, inventory, payment, governance, accounting, and RFQ behavior. Searching those tests for the requested target object names found no coverage for the new idempotency/outbox/period-lock/acknowledgment/B2B/core/job contracts. A future implementation needs dedicated tests for event replay/dedup, same-key hash mismatch, transaction rollback, concurrent period close vs. writes, store pool eviction/failure recovery, cross-DB partial failures, FX/refund snapshots, per-store migration progress, restore reconciliation, and dual-write rollback. No tests were run for this read-only audit.

Current migration-side cascades are tenant cleanup mechanics and should not be confused with ordinary lifecycle behavior. In particular, tenant-root cascade can erase accounting history via the 0009 account/line cascade path despite direct referenced-account deletion being blocked; the production retention/deletion policy needs an explicit decision before moving those records into isolated stores.

## Prompt 2 — Step 0 live-host discovery (read-only)

**Discovery date:** 2026-12-10 UTC. No secret values were read. No live database, service, worker, nginx configuration, other application, or existing `alembic/versions/` or test file was changed during discovery.

- **SPMP runtime:** `spareparts-ye.service` is active. Its `ExecStart` uses `/var/www/spareparts-ye/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8010 --workers 2`, with working directory `/var/www/spareparts-ye` and OS user/group `spareparts`. nginx is active and the `spareparts-ye.conf` vhost proxies to the backend. No unit/config was changed.
- **Other host workloads:** nginx and PostgreSQL 16 are active. Process/unit inspection found unrelated EventLedger Celery workers and separate Trading YE and UAS QAT services; `/var/www/trading-ye`, `/var/www/uas-qat`, `/var/www/certbot`, `/var/www/html`, and `/var/www/.venvs` exist. These environments were left untouched. `supervisorctl` is unavailable/no status was returned.
- **Toolchains:** repo `.venv` and `frontend/node_modules` exist. The resolved Python runtime is 3.12.3, Node is 22.23.5, npm is 10.9.9. `uv`, Poetry, and Bun were not found on the inspected command path. The systemd unit confirms the repo virtualenv executable path; no active service uses this workspace’s new code yet.
- **Environment-file handling:** repo `.env` exists (mode `0640`, owner `spareparts:spareparts`); only its file metadata/path were inspected. There is no `SPMP_*DATABASE*`, `POSTGRES*`, `PYTHON*`, or `VIRTUAL_ENV` variable in the inspection shell. The service unit indicates the repo as working directory; no secret values were emitted.
- **PostgreSQL:** local PostgreSQL 16.16 accepts socket connections. Peer auth rejects OS user `root`; read-only catalog inspection through the PostgreSQL OS account found `spareparts_ye` plus multiple unrelated application databases, including `eventledger_prod`, `trading_ye_prod`, and `uas_qat_prod`. The `spareparts` DB role can log in but cannot create databases; `postgres` is the cluster superuser. The checked databases contain `plpgsql`, but neither `uuid-ossp` nor `pg_trgm` was installed in any checked database. No DDL was run.
- **Safe-test blocker:** no SPMP isolated test database URL is configured. Existing `tests/conftest.py` imports `app.main`, whose default/application `DATABASE_URL` can target `spareparts_ye`; the existing tests may write to that DB if run with the live environment. Therefore the existing suite must not be run on this host. New integration tests should require explicit `SPMP_ISOLATED_TEST_STORE_A_URL` and `SPMP_ISOLATED_TEST_STORE_B_URL`, reject DB names outside `spmp_test_*`, use separate databases, and rollback their test transactions. To execute those tests, prepare two disposable, migrated PostgreSQL databases on an isolated test cluster (or a separately approved isolated namespace) and provide those URLs. The platform migration additionally requires `pg_trgm` installation rights on the target platform DB; arrange extension installation/privilege before applying that migration.

### Prompt 2 implementation and isolated validation

- Added `app/db/router.py` with an `OrderedDict` LRU, access promotion, async engine disposal for LRU eviction/TTL/secret rotation/invalidation, async injected secret resolution, `URL.create`, 2+3 pool limits, connection/statement timeouts, per-store cooldown breaker, READY/status checks, and health probe. Store DB names are revalidated against `spmp_store_<slug>` at routing time.
- Added `alembic_platform/` and `alembic_store/` with independent version tables, environments and revision templates. The legacy `alembic/versions/` files are unchanged. Direct online migration commands require explicit opt-in environment flags and correctly named target databases. The runner requires `--execute`, uses `SPMP_PLATFORM_DATABASE_URL` only for `spmp_platform`, bounds targets to `spmp_store_<slug>`, writes migration run state, and updates `stores.schema_version` only after a successful store upgrade.
- The platform migration uses PostgreSQL’s built-in `gen_random_uuid()` and creates `pg_trgm` for the offer index. The extension query found `pg_trgm` 1.6 available on this PostgreSQL installation but not installed in the existing databases; no extension was installed in any existing database. `uuid-ossp` was not listed as available and is not required by these migrations.
- Store DB trigger guards serialize writes against lock changes using transaction-scoped advisory locks. The store write trigger protects inventory, procurement, sub-order and ledger tables; the period trigger checks both old and new period codes on updates, including deletes against the original period. Period setting changes take the matching exclusive advisory lock.
- Added new router unit tests and opt-in database integration tests. Integration tests require loopback, non-default-port test URLs and `spmp_store_test_*` names, then roll back test mutations. Existing tests and existing migration files remain unchanged.
- Validation used a newly initialized temporary PostgreSQL 16 cluster entirely under `/tmp`. It applied the platform tree and two store trees, ran the new unit/integration tests (**8 passed**), and exercised the runner against a synthetic store registry row (**SUCCEEDED**, schema version `20261220_0001`). The temporary PostgreSQL server and databases were stopped and removed. Static compilation and Ruff checks passed. No live database or running service was used for writes.

**Current scope boundary:** the runner records EXPAND/BACKFILL/CONTRACT phase values, while this first isolated schema revision is an EXPAND migration. No cross-database tenant data backfill or destructive CONTRACT operation is implemented yet; those need explicit store-by-store mapping and reconciliation logic before those phases should be selected operationally. The router is a new injectable service and is not wired into the existing tenant-scoped endpoints because no platform database is configured for the current app runtime.
