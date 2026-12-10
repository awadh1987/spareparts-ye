# SPMP Returns/Warranty (RMA), Multi-Currency Snapshots & Shell Ergonomics Specification (Hardened v2)

This specification hardens **Doc 04** for `spareparts-ye-main/` and closes every P0, P1, and P2 gap identified in the Doc 04 review:
1. **Phased Shared-DB -> Isolated-DB Cutover Strategy & Trigger/Transport Rules**
2. **Hardened RMA, Quarantine Stock, Warranty/Supplier Claims & Platform Refund Sync**
3. **Complete Multi-Currency & FX Snapshot Schema + Settlement/Indicative Policy**
4. **Hardened UI & Workspace Ergonomics (No `dbName` in Store Header, Server-Authoritative Locks, Bidi/Locale & Prod Guards)**

---

## 1. Phased Shared-DB -> Isolated-DB Cutover Strategy (`spareparts-ye-main/`)

Transitioning `spareparts-ye-main/` from existing shared-DB Alembic revisions (`20261209_0001`..`20261219_0010`) and `mockSpmpData.ts` to **isolated `spmp_store_<slug>` databases** requires an explicit cutover discipline:

### Cutover Stages & Rollback Criteria
1. **Separate Alembic Revision Graphs**: Maintain independent `alembic_platform` and `alembic_store` migration heads with `store_migration_runs` tracking per-store revision state (never relying on `stores.schema_version` alone).
2. **Existing Trigger Audit**: Audit existing triggers/cascades (such as accounting balance triggers and tenant cascades from `20261219_0008`..`20261219_0009`) before enabling isolated store DBs: rewrite store-scoped triggers without cross-tenant assumptions, drop obsolete shared-DB tenant cascades inside isolated store DBs, and retain `trg_enforce_store_write_lock` + `trg_enforce_period_lock`.
3. **Per-Store Feature Flag & Dual-Write / Shadow-Read**: Enable isolated-DB routing per store via feature flag (`isolated_db_enabled`), dual-write or backfill historical store records with a reconciliation check comparing counts/balances/sub-orders, and run contract tests against real per-store routes (not `mockSpmpData.ts`).
4. **Rollback Criteria**: If error rate, outbox lag, or reconciliation discrepancies exceed threshold during cutover, flip the store flag back to `READ_ONLY` / legacy route, pause outbox delivery for that `store_id`, and investigate via `store_migration_runs` and `reconciliation_reports`.
5. **Real-Time / Sync Transport (`liveState.ts`)**: Define explicit transport (`polling` with configurable interval + jittered backoff, or `sse`), cursor/outbox watermark (`outboxPendingCount`, `lastSyncedAt`), and reconnect behavior; when offline, enter `offline_readonly` rather than pretending to queue unverified offline writes.

---

## 2. Hardened RMA, Non-Sellable Quarantine, Warranty Claims & Platform Sync

### A. Store DB Schema (`spmp_store_<slug>`)
```sql
CREATE TABLE rma_cases (
    rma_id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    rma_reference           VARCHAR(32) UNIQUE NOT NULL, -- opaque non-sequential code (e.g., RMA-<random>)
    idempotency_key         VARCHAR(128) UNIQUE NOT NULL,
    buyer_user_id           UUID NOT NULL, -- snapshot from store_sub_orders for ownership enforcement
    sub_order_id            UUID NOT NULL REFERENCES store_sub_orders(sub_order_id) ON DELETE RESTRICT,
    sub_order_line_id       UUID NOT NULL REFERENCES sub_order_lines(sub_order_line_id) ON DELETE RESTRICT,
    store_part_id           UUID NOT NULL REFERENCES store_inventory(store_part_id) ON DELETE RESTRICT,
    reason_code             VARCHAR(32) NOT NULL
                            CHECK (reason_code IN ('WRONG_FITMENT', 'DEFECTIVE_WARRANTY', 'DAMAGED_IN_TRANSIT', 'NO_LONGER_NEEDED')),
    disposition             VARCHAR(32) NOT NULL DEFAULT 'PENDING_INSPECTION'
                            CHECK (disposition IN ('PENDING_INSPECTION', 'RESTOCK_SELLABLE', 'SCRAP_DAMAGED', 'SUPPLIER_WARRANTY')),
    resolution_type         VARCHAR(24) NOT NULL DEFAULT 'REFUND'
                            CHECK (resolution_type IN ('REFUND', 'REPLACEMENT', 'STORE_CREDIT')),
    qty_requested           INTEGER NOT NULL CHECK (qty_requested > 0),
    qty_accepted            INTEGER NOT NULL DEFAULT 0 CHECK (qty_accepted >= 0 AND qty_accepted <= qty_requested),
    unit_price_snapshot     NUMERIC(14, 2) NOT NULL CHECK (unit_price_snapshot >= 0),
    refund_amount           NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
    currency_code           CHAR(3) NOT NULL DEFAULT 'YER',
    base_currency_code      CHAR(3) NOT NULL DEFAULT 'YER',
    fx_rate_to_base         NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000,
    fx_rate_captured_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    base_refund_amount      NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (base_refund_amount >= 0),
    return_carrier_name     VARCHAR(100),
    return_tracking_code    VARCHAR(100),
    status                  VARCHAR(32) NOT NULL DEFAULT 'REQUESTED'
                            CHECK (status IN ('REQUESTED', 'RECEIVED_FOR_INSPECTION', 'APPROVED_REFUNDED', 'REJECTED')),
    rejection_reason        TEXT,
    inspection_notes        TEXT,
    inspected_by_user_id    UUID,
    received_at             TIMESTAMPTZ,
    inspected_at            TIMESTAMPTZ,
    approved_at             TIMESTAMPTZ,
    refunded_at             TIMESTAMPTZ,
    rejected_at             TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_rma_refund_cap CHECK (refund_amount <= ROUND(qty_accepted * unit_price_snapshot, 2)),
    CONSTRAINT chk_rma_base_refund_math CHECK (base_refund_amount = ROUND(refund_amount * fx_rate_to_base, 2)),
    CONSTRAINT chk_rma_disposition_status CHECK (
        (status <> 'APPROVED_REFUNDED' OR (qty_accepted > 0 AND disposition <> 'PENDING_INSPECTION'))
        AND (status <> 'REJECTED' OR qty_accepted = 0)
    )
);

-- Non-sellable physical stock tracking (quarantine / damaged / awaiting supplier warranty)
CREATE TABLE non_sellable_stock_items (
    quarantine_id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    rma_id                  UUID REFERENCES rma_cases(rma_id) ON DELETE SET NULL,
    store_part_id           UUID NOT NULL REFERENCES store_inventory(store_part_id) ON DELETE RESTRICT,
    bucket_state            VARCHAR(24) NOT NULL
                            CHECK (bucket_state IN ('QUARANTINE_INSPECT', 'DAMAGED_SCRAP', 'AWAITING_SUPPLIER')),
    quantity                INTEGER NOT NULL CHECK (quantity > 0),
    quarantine_bin          VARCHAR(64),
    supplier_claim_ref      VARCHAR(80),
    supplier_claim_status   VARCHAR(24)
                            CHECK (supplier_claim_status IS NULL OR supplier_claim_status IN ('OPEN', 'CREDIT_ISSUED', 'REPLACEMENT_RECEIVED', 'DENIED')),
    notes                   TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE rma_attachments (
    attachment_id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    rma_id                  UUID NOT NULL REFERENCES rma_cases(rma_id) ON DELETE CASCADE,
    storage_key             VARCHAR(512) NOT NULL,
    content_type            VARCHAR(80) NOT NULL,
    byte_size               INTEGER NOT NULL CHECK (byte_size > 0),
    uploaded_by_user_id     UUID NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_rma_sub_order ON rma_cases (sub_order_id, status);
CREATE INDEX idx_rma_line_lookup ON rma_cases (sub_order_line_id);
CREATE INDEX idx_non_sellable_part_bucket ON non_sellable_stock_items (store_part_id, bucket_state);
```

### B. Platform DB RMA Routing Index (`spmp_platform.rma_routing_index`)
```sql
CREATE TABLE rma_routing_index (
    rma_id                  UUID PRIMARY KEY,
    rma_reference           VARCHAR(32) UNIQUE NOT NULL,
    store_id                UUID NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
    parent_order_id         UUID NOT NULL REFERENCES parent_orders(parent_order_id) ON DELETE CASCADE,
    sub_order_id            UUID NOT NULL,
    buyer_user_id           UUID NOT NULL REFERENCES platform_users(user_id),
    status                  VARCHAR(32) NOT NULL,
    disposition             VARCHAR(32) NOT NULL,
    refund_amount           NUMERIC(14, 2) NOT NULL DEFAULT 0,
    currency_code           CHAR(3) NOT NULL,
    synced_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_rma_routing_buyer ON rma_routing_index (buyer_user_id, synced_at DESC);
CREATE INDEX idx_rma_routing_parent ON rma_routing_index (parent_order_id);
```

### C. RMA Integrity, Disposition Mapping, RBAC & Endpoints
- **Cumulative Return Guard**: Enforce in service/trigger that cumulative `qty_requested` across `rma_cases` for a `sub_order_line_id` does not exceed `qty_dispatched - already_returned_qty`.
- **Ownership & RBAC**: Buyer must own the `parent_order` (`buyer_user_id`) to open an RMA; store inspection/approval requires `dispatch:override` (and `treasury:post` when approving a refund in an open period).
- **Atomic Disposition Mapping (Single Store Transaction)**:
  - `RESTOCK_SELLABLE`: increments `store_inventory.stock_on_hand += qty_accepted`, logs `stock_movements` (`RETURN_IN`), posts ledger reversal in an open period (failing/rejecting if target period is closed), and emits `OFFER_UPSERTED` + `RMA_UPDATED` to `store_outbox_events`.
  - `SCRAP_DAMAGED` / `SUPPLIER_WARRANTY`: keeps `store_inventory.stock_on_hand` untouched, inserts into `non_sellable_stock_items` (`DAMAGED_SCRAP` or `AWAITING_SUPPLIER`), logs `WARRANTY_SCRAP` in `stock_movements`, posts ledger reversal/claim entries, and emits `RMA_UPDATED` to `store_outbox_events` so the platform updates `parent_orders.payment_status` (`PARTIALLY_REFUNDED` / `REFUNDED`), `composite_status`, and `rma_routing_index`.
- **Endpoints**:
  - `POST /api/v1/orders/{order_reference}/sub-orders/{sub_order_id}/rmas` (`Idempotency-Key` required)
  - `GET /api/v1/rmas?buyer=me` (buyer multi-store RMA list)
  - `GET /api/v1/stores/{store_id}/rmas` & `POST /api/v1/stores/{store_id}/rmas/{rma_id}/resolve`

---

## 3. Multi-Currency & FX Snapshot Policy

### A. Platform FX Rates & User Preferences (`spmp_platform`)
```sql
CREATE TABLE fx_rates (
    fx_rate_id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    from_currency       CHAR(3) NOT NULL,
    to_currency         CHAR(3) NOT NULL,
    rate                NUMERIC(18, 8) NOT NULL CHECK (rate > 0),
    rate_source         VARCHAR(80) NOT NULL,
    effective_at        TIMESTAMPTZ NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (from_currency <> to_currency)
);

-- Extend platform_users with preferred display locale & currency
-- ALTER TABLE platform_users ADD COLUMN preferred_locale VARCHAR(8) NOT NULL DEFAULT 'ar';
-- ALTER TABLE platform_users ADD COLUMN preferred_display_currency CHAR(3) NOT NULL DEFAULT 'YER';
```

### B. Authoritative Currency & FX Rules Across All Tables
1. **Columns Present Across Order/Quote/Procurement/RMA/Ledger Tables**: Every financial record (`parent_orders`, `store_sub_orders`, `procurement_orders`, `rfq_store_quotes`, `rma_cases`, `ledger_entries`) and `store_settings` carries `currency_code`, `base_currency_code`, `fx_rate_to_base`, `fx_rate_captured_at`, and `base_amount` / `base_grand_total` / `base_refund_amount`.
2. **Parent Multi-Store Currency Policy**: `parent_orders.currency_code` defaults to the buyer's checkout/settlement currency (or platform base currency when items span multiple store currencies), capturing each `fx_rate_to_base` at **checkout authorization** with `ROUND_HALF_UP` per-line and per-total (`<= 0.01` rounding tolerance verified by nightly reconciliation).
3. **Refund FX Policy**: Refunds and RMA reversals lock the **original order's `fx_rate_to_base`** so accounting reversals match the original settlement economics cleanly; any FX variance is reconciled explicitly rather than mutating historical rows.
4. **Immutable Historical Base Currency**: Changing a store's `base_currency_code` only applies to **new** transactions/periods from `updated_at` forward; historical `ledger_entries` retain their captured `base_currency_code`, `fx_rate_to_base`, and `base_amount`.
5. **Indicative vs. Settlement UI**: `GET /api/v1/catalog/search` and checkout return authoritative settlement amounts alongside optional indicative display conversions (`indicative_amount`, `indicative_currency`, `fx_rate_captured_at`, `is_indicative: true`).

---

## 4. UI & Workspace Ergonomics Guardrails

- **No `dbName` in Store Workspace Header**: `StoreWorkspaceShell.tsx` displays `storeName`, `baseCurrencyCode`, `schemaVersion` (ops/admin view), and `syncState`—never `dbName` (which belongs only in `PlatformAdminShell.tsx`).
- **Server-Authoritative Lock Evaluation**: `evaluateActionLock` checks `PERMISSION -> STORE_LOCKED -> FISCAL_PERIOD` using `context.permissions`, `context.isWriteLocked`, and `context.closedPeriodCodes` from `/workspace/context`, and refreshes `/workspace/context` on any server `403`/`409`.
- **Production Hygiene & Bidi Formatting**: `mockSpmpData.ts` and `PreviewTopBar.tsx` are excluded from production builds; `formatters.ts` wraps SKUs, order references, and tracking codes in `<span dir="ltr">` with `tabular-nums` and explicit per-offer `currency_code`.
