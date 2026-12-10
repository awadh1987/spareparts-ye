# SPMP Frontend UI, State Flow & Shell Architecture Specification (Hardened v2)

## 1. Repository Alignment (`spareparts-ye-main/frontend/src/`)
- **Shells (`frontend/src/shells/`)**:
  - `LandingShell.tsx`
  - `MarketplaceAndStorefrontShell.tsx`
  - `StoreClientPortalShell.tsx`
  - `StoreWorkspaceShell.tsx`
  - `PlatformAdminShell.tsx`
- **Core & Guard Components (`frontend/src/components/`)**:
  - `CartDrawerAndOrderCheck.tsx`
  - `PartSchematicSvg.tsx`
  - `PreviewTopBar.tsx` (strictly guarded behind `import.meta.env.DEV || import.meta.env.VITE_ENABLE_PREVIEW_BAR === 'true'`; stripped from production bundles)
- **Workspace Views (`frontend/src/components/workspace/`)**:
  - `InboundProcurementView.tsx`
  - `OutboundDispatchPodView.tsx`
  - `TreasuryAndStatementsView.tsx`
  - `RbacAndBackupView.tsx`
  - `RbacLockBadge.tsx`
- **State, API & Types**:
  - Server State Query Cache (`frontend/src/api/queries.ts` / TanStack Query or SWR) + `frontend/src/api/liveState.ts`
  - Client State Store (`frontend/src/state/clientStore.ts` — URL-synced shell/route state, `localStorage`-versioned cart keyed by `storeId:partId:conditionGrade`, and active checkout `idempotencyKey`)
  - `frontend/src/context/SpmpContext.tsx` (thin composition facade preserving existing consumer hooks while delegating to server-state cache + client store)
  - `frontend/src/data/mockSpmpData.ts` (excluded from production builds via Vite conditional import/tree-shaking)
  - `frontend/src/types/spmp.ts` (generated from FastAPI OpenAPI schema)
  - `frontend/src/utils/formatters.ts` (bidi-safe `<span dir="ltr">` SKU/reference formatting, `ar`/`en` locale, `tabular-nums`, and explicit per-offer `currency_code`)

---

## 2. Backend Contract Additions Required by Frontend (Doc 01 <-> Doc 02 Alignment)

To eliminate any mismatch between UI affordances and `01_SPMP_ARCHITECTURE_AND_SCHEMA.md`:

### A. Buyer Saved Garage Vehicles (`spmp_platform.buyer_saved_vehicles`)
```sql
CREATE TABLE buyer_saved_vehicles (
    vehicle_id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL REFERENCES platform_users(user_id) ON DELETE CASCADE,
    nickname            VARCHAR(80),
    make                VARCHAR(80) NOT NULL,
    model               VARCHAR(80) NOT NULL,
    year                INTEGER NOT NULL,
    engine_spec         VARCHAR(120) NOT NULL DEFAULT '',
    vin_or_chassis      VARCHAR(64),
    is_default          BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_buyer_vehicles_user ON buyer_saved_vehicles (user_id, is_default DESC, updated_at DESC);
```
- **Endpoints**: `GET /api/v1/me/vehicles`, `POST /api/v1/me/vehicles`, `DELETE /api/v1/me/vehicles/{vehicle_id}`.

### B. Buyer Order History & Secure Order Lookup
- `GET /api/v1/orders?buyer=me&cursor=<cursor>&limit=25` — Authenticated paginated history across `parent_orders` + `sub_order_routing_index` for `StoreClientPortalShell.tsx`.
- `GET /api/v1/orders/{order_reference}` — Requires either (1) authenticated `buyer_user_id` matching `parent_orders.buyer_user_id` or (2) a signed, expiring `lookup_token` (HMAC/JWT with rate limiting and non-sequential random `order_reference` codes).

### C. Authoritative Store Workspace Context (`GET /api/v1/stores/{store_id}/workspace/context`)
```json
{
  "storeId": "uuid",
  "storeSlug": "al-sanaa-auto",
  "storeName": "Al-Sanaa Auto Parts",
  "baseCurrencyCode": "YER",
  "schemaVersion": "0004_rma_and_core",
  "supportedCapabilities": ["procurement", "dispatch", "treasury", "rbac_backups", "rfq_inbox", "rma_inspection", "csv_import"],
  "permissions": ["catalog:read", "catalog:write", "procurement:read", "procurement:receive"],
  "isWriteLocked": false,
  "lockReason": null,
  "activePeriodCode": "2026-12",
  "closedPeriodCodes": ["2026-10", "2026-11"],
  "syncState": {
    "transport": "polling",
    "status": "synced",
    "outboxPendingCount": 0,
    "lastSyncedAt": "2026-12-10T15:20:00Z"
  }
}
```
- **Security & Capability Rules**:
  - `dbName` is **omitted** from `StoreWorkspaceContext` (surfaced only in `PlatformAdminShell.tsx`).
  - `supportedCapabilities` gates workspace tabs/actions during rolling fleet migrations so stores on an older `schemaVersion` never render buttons for unmigrated tables.
  - `closedPeriodCodes` and `activePeriodCode` are **server-supplied**—never client-invented.

---

## 3. URL Routing, Auth Guards & State Architecture (P1)

- **URL-Addressable Routes & Deep Links**:
  - `/` -> `LandingShell` (`?make=&model=&year=&q=`)
  - `/marketplace` -> `MarketplaceAndStorefrontShell` (`?make=&model=&year=&engine=&q=&condition=&exactFit=1&partId=`)
  - `/portal` -> `StoreClientPortalShell` (`/portal/vehicles`, `/portal/orders`, `/portal/rmas`, `/portal/quick-order`)
  - `/stores/:storeSlug/workspace/:tab` -> `StoreWorkspaceShell` (`procurement` | `dispatch` | `treasury` | `rbac-backups` | `rfq-inbox` | `rma`)
  - `/admin/:section` -> `PlatformAdminShell` (`fleet` | `jobs` | `reconciliation` | `audit`)
  - `/unauthorized` & `/forbidden` -> Explicit auth/role error surfaces when a caller lacks `platform_role` or `store_memberships`.
- **State Split (`SpmpContext` Refactor)**:
  - **Server State (Query Cache)**: Catalog offers, schematics, order history, workspace context, procurement/dispatch/treasury lists, and admin jobs—with automatic invalidation after mutations or `403`/`409` lock conflicts.
  - **Client State (`clientStore.ts`)**: `activeShell`/route sync, `displayCurrency`, `locale` (`ar` | `en`), `cartByStore` (persisted in `localStorage` with `cartSchemaVersion: 2`, keyed by `${storeId}:${partId}:${conditionGrade}`), and `activeCheckoutIdempotencyKey` (generated once per checkout attempt and reused across network retries until settled).

---

## 4. Shell-by-Shell Layout, Currency & State Flows (Hardened v2)

### A. `LandingShell.tsx`
- **Role-Gated Entry Cards**: Bootstrap user identity (`platform_role` + `store_memberships`) first; buyers only see Marketplace & Client Portal cards, store members see their assigned Store Workspace link(s), and `PLATFORM_ADMIN` sees Platform Admin.
- **Fitment & Part Search**: Separates structured vehicle fitment (`make`, `model`, `year`) from normalized SKU/part-number lookup (`GET /api/v1/catalog/search`), pushing URL query params on submit so refresh and browser Back/Forward preserve state. Handles loading, no-match, and "fits with notes" states cleanly.

### B. `MarketplaceAndStorefrontShell.tsx` + `PartSchematicSvg.tsx` + `CartDrawerAndOrderCheck.tsx`
- **Stale Read-Model & Partial Rejection UX**:
  - Displays `source_updated_at` / indicative stock disclaimer on offers from `marketplace_offer_index`.
  - If checkout or store reservation returns `STORE_REJECTED` or `PARTIALLY_CANCELLED`, `CartDrawerAndOrderCheck.tsx` and the order tracking screen display a clear banner (*"Store X could not fulfill item Y — refunded Z"*) alongside unaffected sub-orders.
- **Explicit Multi-Currency & FX Rules**:
  - Every offer and sub-order displays its authoritative settlement `currency_code` (e.g., `YER`, `SAR`, `USD`).
  - When a cart spans stores with different currencies—or the buyer selects a display currency—checkout displays the exact `fx_rate_to_base`, rate source timestamp, and per-sub-order settlement currency so there is zero ambiguity between indicative display totals and settled charges.
- **Accessible & Bidi-Safe Schematic (`PartSchematicSvg.tsx`)**:
  - Callout pins are keyboard-focusable (`tabIndex={0}`, `role="button"`, `aria-label`) with visible focus rings, support multiple callouts per part or multiple condition offers per callout, fall back gracefully when `schematic_key` is null, and avoid mirroring technical diagrams in RTL mode.
- **Pre-Checkout Fitment Gate & Idempotent Retry (`CartDrawerAndOrderCheck.tsx`)**:
  - Focus-trapped slide-over drawer; enforces `VERIFIED_FIT` vs. `CONDITIONAL_FIT` / `UNVERIFIED` confirmation before checkout; persists one `Idempotency-Key` per checkout attempt across retries.

### C. `StoreClientPortalShell.tsx`
- **Saved Garage & Order/RMA History**: Backed by `GET /api/v1/me/vehicles` and `GET /api/v1/orders?buyer=me` (cursor-paginated), with 1-click URL-synced fitment application and RMA initiation on delivered sub-orders.
- **B2B Quick-Order (`SKU, QTY`)**: Reuses the two-step dry-run resolution preview (flagging unknown SKUs, insufficient stock, and condition/store splits) before adding items to `cartByStore`.

### D. `StoreWorkspaceShell.tsx` + Workspace Views + `RbacLockBadge.tsx`
- **Authoritative Lock Precedence (`PERMISSION` -> `STORE_LOCKED` -> `FISCAL_PERIOD`)**:
  - Evaluates `PERMISSION` first so unauthorized users do not learn sensitive store lock reasons, followed by `STORE_LOCKED` (`context.isWriteLocked`), then `FISCAL_PERIOD` (`context.closedPeriodCodes.includes(targetPeriodCode)`).
  - Server `403`/`409` responses remain authoritative: on conflict, the UI displays the server error banner and refetches `GET /api/v1/stores/{store_id}/workspace/context`.
- **Sync & Offline Degradation**:
  - `liveState.ts` uses structured polling with backoff (or SSE when enabled) tied to outbox sync timestamps; if offline, the workspace enters **read-only degraded mode** (`offline_readonly`) rather than pretending to queue unverified offline writes.
- **Operator Ergonomics**: Responsive tablet/desktop layouts for warehouse dispatch and receiving, debounced search, cursor pagination on ledger/audit tables, and capability-gated module tabs.

### E. `PlatformAdminShell.tsx`
- **Async Job-Driven Fleet Console**:
  - Store provisioning, batched Alembic fleet rollouts (`EXPAND` / `BACKFILL` / `CONTRACT`), offer re-projection, and point-in-time DB restores dispatch `202 Accepted` jobs (`POST /api/v1/admin/...`) and poll `GET /api/v1/admin/jobs/{job_id}` with per-store status, progress bars, rollback triggers, and `reconciliation_reports` drift tables.
  - Includes a paginated `platform_audit_logs` viewer restricted to `PLATFORM_ADMIN` / `OPS_SUPPORT`.
