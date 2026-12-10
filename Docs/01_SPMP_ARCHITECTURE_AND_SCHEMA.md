# SPMP Architecture, Isolated Store DB Schema, Alembic & API Blueprint (Hardened v2)

## 1. System Architecture & DB-per-Store Isolation Model
SPMP uses a **hybrid control-plane + database-per-tenant** architecture:
- **Platform Control Plane (`spmp_platform`)**: Manages global user identities (authenticated via external IdP or platform auth), store tenant registry, isolated DB connection routing metadata, canonical spare parts & vehicle/equipment fitment matrices, an event-driven search read-model (`marketplace_offer_index`), parent orders + idempotency store, bidirectional outbox/inbox event channels, and async admin job/audit records.
- **Isolated Store Databases (`spmp_store_<slug>`)**: Each approved store gets its own dedicated PostgreSQL database (`db_name = 'spmp_store_' || slug`) holding store-owned inventory, bin locations, inbound procurement, outbound sub-orders & dispatch POD, double-entry treasury ledger + `period_locks`, store audit logs, store backup metadata, `inbound_event_dedup`, and `store_outbox_events`.

### Isolation, Concurrency & Consistency Invariants (P0 / P1 Enforced)
1. **DB-Level Write-Lock & Fiscal Period-Lock Enforcement (No TOCTOU)**:
   - Application pre-checks are supplemented by PostgreSQL `BEFORE INSERT OR UPDATE OR DELETE` trigger guards on store operational tables (`store_inventory`, `procurement_orders`, `procurement_lines`, `store_sub_orders`, `sub_order_lines`, `ledger_entries`) verifying `store_settings.is_write_locked = FALSE` and checking `period_locks` (`is_closed = FALSE`) so concurrent transactions cannot commit after a lock is acquired.
2. **Bidirectional At-Least-Once Event Delivery + Deduplication**:
   - **Platform -> Store**: `spmp_platform.order_outbox_events` -> Store consumer deduplicates via `inbound_event_dedup(event_id PK)`.
   - **Store -> Platform**: `spmp_store_<slug>.store_outbox_events` -> Platform consumer updates `marketplace_offer_index` (including `source_updated_at`, `projected_at`, and `is_listable` removal when a store is suspended/read-only or stock reaches 0) and `sub_order_routing_index` (status, tracking code, and composite parent rollup).
3. **End-to-End Checkout Idempotency**:
   - `POST /api/v1/orders` persists `Idempotency-Key` + `request_hash` + `response_json` in `spmp_platform.order_idempotency` inside the same transaction as `parent_orders` and `order_outbox_events`.
4. **Safe Restore & Quiesce Ordering**:
   - Restoring a Store DB runs as an async job: (a) set `stores.status = 'READ_ONLY'` and `store_settings.is_write_locked = TRUE`, (b) pause/drain the store outbox publisher and quarantine in-flight events, (c) restore snapshot and verify `schema_version`, (d) run reconciliation comparing `sub_order_routing_index` vs. restored `store_sub_orders` and ledger trial balance, and (e) rebuild `marketplace_offer_index` before re-enabling writes.
5. **Router Resilience & Pool Isolation**:
   - `StoreConnectionRouter` enforces bounded LRU engine pooling (`max_pools`), per-store pool caps (`pool_size=5, max_overflow=5`), strict connect/statement timeouts, circuit-breaker backoff for unreachable store DBs, and dynamic secret resolution via `db_secret_ref`.
6. **Money & FX Rounding Policy**:
   - Monetary columns use `NUMERIC(14, 2)` with `ROUND_HALF_UP` per-line and per-total; `base_amount` is verified against `ROUND(amount * fx_rate_to_base, 2)` and audited by nightly reconciliation jobs.

---

## 2. Platform Database Schema (`spmp_platform`)

```sql
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

CREATE TABLE stores (
    store_id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    slug                VARCHAR(80) UNIQUE NOT NULL,
    display_name        VARCHAR(160) NOT NULL,
    provisioning_state  VARCHAR(24) NOT NULL DEFAULT 'PROVISIONING'
                        CHECK (provisioning_state IN ('PROVISIONING', 'MIGRATING', 'READY', 'FAILED')),
    status              VARCHAR(24) NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING', 'ACTIVE', 'READ_ONLY', 'SUSPENDED')),
    lock_reason         TEXT,
    db_name             VARCHAR(128) UNIQUE NOT NULL,
    db_host             VARCHAR(255) NOT NULL,
    db_port             INTEGER NOT NULL DEFAULT 5432,
    db_secret_ref       VARCHAR(255) NOT NULL,
    schema_version      VARCHAR(64) NOT NULL DEFAULT 'base',
    commission_bps      INTEGER NOT NULL DEFAULT 500 CHECK (commission_bps >= 0 AND commission_bps <= 10000),
    currency_code       CHAR(3) NOT NULL DEFAULT 'YER',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_store_db_name_matches_slug CHECK (db_name = 'spmp_store_' || slug)
);

CREATE TABLE platform_users (
    user_id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    external_idp_sub    VARCHAR(255) UNIQUE,
    email               VARCHAR(255) UNIQUE NOT NULL,
    phone               VARCHAR(32),
    full_name           VARCHAR(160) NOT NULL,
    platform_role       VARCHAR(32) NOT NULL DEFAULT 'BUYER'
                        CHECK (platform_role IN ('BUYER', 'PLATFORM_ADMIN', 'OPS_SUPPORT', 'FINANCE_ADMIN')),
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE store_memberships (
    membership_id       UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL REFERENCES platform_users(user_id) ON DELETE CASCADE,
    store_id            UUID NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
    role_code           VARCHAR(32) NOT NULL
                        CHECK (role_code IN ('STORE_OWNER', 'STORE_MANAGER', 'PROCUREMENT_OFFICER', 'DISPATCH_OPERATOR', 'ACCOUNTANT', 'BACKUP_ADMIN')),
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, store_id, role_code)
);

CREATE TABLE canonical_parts (
    part_id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    sku_canonical       VARCHAR(100) UNIQUE NOT NULL,
    sku_normalized      VARCHAR(100) NOT NULL,
    brand               VARCHAR(100) NOT NULL,
    category            VARCHAR(100) NOT NULL,
    title               VARCHAR(255) NOT NULL,
    specs_json          JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(specs_json) = 'object'),
    schematic_key       VARCHAR(128),
    supersedes_part_id  UUID REFERENCES canonical_parts(part_id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_no_self_supersession CHECK (supersedes_part_id IS NULL OR supersedes_part_id <> part_id)
);

CREATE TABLE part_fitments (
    fitment_id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    part_id             UUID NOT NULL REFERENCES canonical_parts(part_id) ON DELETE CASCADE,
    make                VARCHAR(80) NOT NULL,
    model               VARCHAR(80) NOT NULL,
    year_from           INTEGER,
    year_to             INTEGER,
    engine_spec         VARCHAR(120) NOT NULL DEFAULT '',
    fitment_notes       TEXT,
    verified_oem        BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (part_id, make, model, year_from, year_to, engine_spec)
);

-- Event-driven read model projected from each Store DB's store_outbox_events
CREATE TABLE marketplace_offer_index (
    offer_id            UUID PRIMARY KEY, -- supplied by Store DB store_part_id
    store_id            UUID NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
    store_slug          VARCHAR(80) NOT NULL,
    store_name          VARCHAR(160) NOT NULL,
    store_status        VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
    is_listable         BOOLEAN NOT NULL DEFAULT TRUE,
    part_id             UUID NOT NULL REFERENCES canonical_parts(part_id) ON DELETE CASCADE,
    sku_canonical       VARCHAR(100) NOT NULL,
    sku_normalized      VARCHAR(100) NOT NULL,
    title               VARCHAR(255) NOT NULL,
    brand               VARCHAR(100) NOT NULL,
    category            VARCHAR(100) NOT NULL,
    condition_grade     VARCHAR(24) NOT NULL,
    unit_price          NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
    currency_code       CHAR(3) NOT NULL,
    available_qty       INTEGER NOT NULL DEFAULT 0 CHECK (available_qty >= 0),
    source_updated_at   TIMESTAMPTZ NOT NULL,
    projected_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, part_id, condition_grade)
);

CREATE TABLE order_idempotency (
    idempotency_key     VARCHAR(128) PRIMARY KEY,
    buyer_user_id       UUID REFERENCES platform_users(user_id),
    request_hash        CHAR(64) NOT NULL,
    parent_order_id     UUID,
    response_status     INTEGER NOT NULL,
    response_json       JSONB NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE parent_orders (
    parent_order_id     UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    order_reference     VARCHAR(32) UNIQUE NOT NULL,
    idempotency_key     VARCHAR(128) UNIQUE NOT NULL REFERENCES order_idempotency(idempotency_key),
    buyer_user_id       UUID REFERENCES platform_users(user_id),
    buyer_contact_json  JSONB NOT NULL CHECK (jsonb_typeof(buyer_contact_json) = 'object'),
    currency_code       CHAR(3) NOT NULL DEFAULT 'YER',
    base_currency_code  CHAR(3) NOT NULL DEFAULT 'YER',
    fx_rate_to_base     NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000,
    fx_rate_captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    items_subtotal      NUMERIC(14, 2) NOT NULL,
    delivery_total      NUMERIC(14, 2) NOT NULL,
    commission_total    NUMERIC(14, 2) NOT NULL,
    grand_total         NUMERIC(14, 2) NOT NULL,
    base_grand_total    NUMERIC(14, 2) NOT NULL,
    payment_status      VARCHAR(24) NOT NULL DEFAULT 'PENDING'
                        CHECK (payment_status IN ('PENDING', 'AUTHORIZED', 'CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'FAILED')),
    composite_status    VARCHAR(32) NOT NULL DEFAULT 'PENDING_PAYMENT'
                        CHECK (composite_status IN ('PENDING_PAYMENT', 'PROCESSING', 'PARTIALLY_DISPATCHED', 'COMPLETED', 'PARTIALLY_CANCELLED', 'CANCELLED')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sub_order_routing_index (
    sub_order_id        UUID PRIMARY KEY,
    parent_order_id     UUID NOT NULL REFERENCES parent_orders(parent_order_id) ON DELETE CASCADE,
    order_reference     VARCHAR(32) NOT NULL,
    store_id            UUID NOT NULL REFERENCES stores(store_id),
    sub_order_status    VARCHAR(32) NOT NULL DEFAULT 'AWAITING_STORE',
    tracking_code       VARCHAR(100),
    subtotal            NUMERIC(14, 2) NOT NULL,
    delivery_fee        NUMERIC(14, 2) NOT NULL,
    commission_amount   NUMERIC(14, 2) NOT NULL,
    source_updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    synced_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Platform -> Store Outbox (plan monthly partitioning in production)
CREATE TABLE order_outbox_events (
    event_id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    event_version       INTEGER NOT NULL DEFAULT 1,
    aggregate_type      VARCHAR(40) NOT NULL,
    aggregate_id        UUID NOT NULL,
    target_store_id     UUID REFERENCES stores(store_id),
    event_type          VARCHAR(64) NOT NULL,
    payload_schema      VARCHAR(80) NOT NULL DEFAULT 'spmp.platform.v1',
    payload_json        JSONB NOT NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING', 'PUBLISHED', 'FAILED', 'DEAD_LETTER')),
    retry_count         INTEGER NOT NULL DEFAULT 0,
    last_error          TEXT,
    next_retry_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Async Provisioning, Fleet Migrations, Reconciliation & Platform Audit Tables (P1)
CREATE TABLE admin_async_jobs (
    job_id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    job_type            VARCHAR(40) NOT NULL
                        CHECK (job_type IN ('PROVISION_STORE', 'FLEET_MIGRATION', 'RESTORE_STORE', 'RECONCILE_STORE', 'REPROJECT_OFFERS')),
    target_store_id     UUID REFERENCES stores(store_id),
    status              VARCHAR(24) NOT NULL DEFAULT 'QUEUED'
                        CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'PARTIAL_FAILED', 'FAILED')),
    progress_pct        INTEGER NOT NULL DEFAULT 0 CHECK (progress_pct >= 0 AND progress_pct <= 100),
    params_json         JSONB NOT NULL DEFAULT '{}'::jsonb,
    result_json         JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message       TEXT,
    initiated_by        UUID REFERENCES platform_users(user_id),
    started_at          TIMESTAMPTZ,
    finished_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE store_migration_runs (
    run_id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    job_id              UUID REFERENCES admin_async_jobs(job_id) ON DELETE SET NULL,
    store_id            UUID NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
    target_version      VARCHAR(64) NOT NULL,
    migration_phase     VARCHAR(24) NOT NULL DEFAULT 'EXPAND' CHECK (migration_phase IN ('EXPAND', 'BACKFILL', 'CONTRACT')),
    status              VARCHAR(24) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'ROLLED_BACK')),
    error_message       TEXT,
    started_at          TIMESTAMPTZ,
    finished_at         TIMESTAMPTZ
);

CREATE TABLE reconciliation_reports (
    report_id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    job_id              UUID REFERENCES admin_async_jobs(job_id) ON DELETE SET NULL,
    store_id            UUID REFERENCES stores(store_id) ON DELETE CASCADE,
    check_family        VARCHAR(40) NOT NULL
                        CHECK (check_family IN ('ORDER_TOTALS', 'ROUTING_STATUS', 'TRIAL_BALANCE', 'OFFER_INDEX_LAG', 'POST_RESTORE')),
    discrepancy_count   INTEGER NOT NULL DEFAULT 0,
    details_json        JSONB NOT NULL DEFAULT '[]'::jsonb,
    resolved            BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE platform_audit_logs (
    audit_id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    actor_user_id       UUID REFERENCES platform_users(user_id),
    actor_role          VARCHAR(32),
    action_code         VARCHAR(80) NOT NULL,
    target_type         VARCHAR(40) NOT NULL,
    target_id           VARCHAR(80),
    metadata_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_memberships_store_active ON store_memberships (store_id, is_active);
CREATE INDEX idx_canonical_supersedes ON canonical_parts (supersedes_part_id) WHERE supersedes_part_id IS NOT NULL;
CREATE INDEX idx_canonical_sku_norm ON canonical_parts (sku_normalized);
CREATE INDEX idx_fitments_lookup ON part_fitments (make, model, year_from, year_to);
CREATE INDEX idx_offer_index_part ON marketplace_offer_index (part_id, is_listable, available_qty);
CREATE INDEX idx_offer_index_browse ON marketplace_offer_index (category, is_listable, available_qty);
CREATE INDEX idx_offer_index_store ON marketplace_offer_index (store_id, is_listable);
CREATE INDEX idx_offer_index_trgm ON marketplace_offer_index USING GIN ((title || ' ' || brand || ' ' || sku_canonical) gin_trgm_ops);
CREATE INDEX idx_parent_orders_buyer ON parent_orders (buyer_user_id, created_at DESC);
CREATE INDEX idx_routing_parent ON sub_order_routing_index (parent_order_id);
CREATE INDEX idx_routing_store ON sub_order_routing_index (store_id, sub_order_status);
CREATE INDEX idx_outbox_pending ON order_outbox_events (status, next_retry_at);
CREATE INDEX idx_outbox_aggregate ON order_outbox_events (aggregate_id, created_at DESC);
CREATE INDEX idx_admin_jobs_status ON admin_async_jobs (status, created_at DESC);
CREATE INDEX idx_platform_audit_created ON platform_audit_logs (created_at DESC);
```

---

## 3. Isolated Store Database Schema (`spmp_store_<slug>`)

```sql
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE store_settings (
    store_id            UUID PRIMARY KEY,
    display_name        VARCHAR(160) NOT NULL,
    base_currency_code  CHAR(3) NOT NULL DEFAULT 'YER',
    is_write_locked     BOOLEAN NOT NULL DEFAULT FALSE,
    lock_reason         TEXT,
    locked_at           TIMESTAMPTZ,
    locked_by           UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Explicit multi-period lock table replacing single locked_period_code string (P1)
CREATE TABLE period_locks (
    period_code         VARCHAR(16) PRIMARY KEY CHECK (period_code ~ '^[0-9]{4}-[0-9]{2}$'),
    is_closed           BOOLEAN NOT NULL DEFAULT FALSE,
    closed_at           TIMESTAMPTZ,
    closed_by           UUID,
    reopened_at         TIMESTAMPTZ,
    reopened_by         UUID,
    reopen_reason       TEXT
);

-- Consumer deduplication for Platform -> Store events (P0)
CREATE TABLE inbound_event_dedup (
    event_id            UUID PRIMARY KEY,
    event_type          VARCHAR(64) NOT NULL,
    processed_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Store -> Platform Outbox for offer index & sub-order status/tracking sync (P0)
CREATE TABLE store_outbox_events (
    event_id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    event_version       INTEGER NOT NULL DEFAULT 1,
    aggregate_type      VARCHAR(40) NOT NULL,
    aggregate_id        UUID NOT NULL,
    event_type          VARCHAR(64) NOT NULL,
    payload_schema      VARCHAR(80) NOT NULL DEFAULT 'spmp.store.v1',
    payload_json        JSONB NOT NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING', 'PUBLISHED', 'FAILED', 'DEAD_LETTER')),
    retry_count         INTEGER NOT NULL DEFAULT 0,
    last_error          TEXT,
    next_retry_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE store_inventory (
    store_part_id       UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    part_id             UUID NOT NULL,
    store_sku           VARCHAR(100) UNIQUE NOT NULL,
    title_override      VARCHAR(255),
    condition_grade     VARCHAR(24) NOT NULL
                        CHECK (condition_grade IN ('NEW_OEM', 'AFTERMARKET', 'REFURBISHED', 'USED')),
    bin_location        VARCHAR(64),
    unit_price          NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
    unit_cost_avg       NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (unit_cost_avg >= 0),
    currency_code       CHAR(3) NOT NULL DEFAULT 'YER',
    stock_on_hand       INTEGER NOT NULL DEFAULT 0 CHECK (stock_on_hand >= 0),
    stock_reserved      INTEGER NOT NULL DEFAULT 0 CHECK (stock_reserved >= 0),
    reorder_point       INTEGER NOT NULL DEFAULT 2 CHECK (reorder_point >= 0),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_reserved_le_on_hand CHECK (stock_reserved <= stock_on_hand),
    UNIQUE (part_id, condition_grade)
);

CREATE TABLE procurement_orders (
    po_id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    po_number           VARCHAR(40) UNIQUE NOT NULL,
    supplier_name       VARCHAR(160) NOT NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
                        CHECK (status IN ('DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED')),
    total_cost          NUMERIC(14, 2) NOT NULL DEFAULT 0,
    currency_code       CHAR(3) NOT NULL DEFAULT 'YER',
    created_by_user_id  UUID NOT NULL,
    approved_by_user_id UUID,
    expected_at         TIMESTAMPTZ,
    received_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE procurement_lines (
    po_line_id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    po_id               UUID NOT NULL REFERENCES procurement_orders(po_id) ON DELETE CASCADE,
    store_part_id       UUID NOT NULL REFERENCES store_inventory(store_part_id) ON DELETE RESTRICT,
    qty_ordered         INTEGER NOT NULL CHECK (qty_ordered > 0),
    qty_received        INTEGER NOT NULL DEFAULT 0 CHECK (qty_received >= 0 AND qty_received <= qty_ordered),
    unit_cost           NUMERIC(14, 2) NOT NULL CHECK (unit_cost >= 0),
    last_received_at    TIMESTAMPTZ
);

CREATE TABLE store_sub_orders (
    sub_order_id        UUID PRIMARY KEY,
    parent_order_id     UUID NOT NULL, -- cross-DB logical reference to spmp_platform.parent_orders
    order_reference     VARCHAR(32) NOT NULL,
    buyer_summary_json  JSONB NOT NULL,
    sub_order_status    VARCHAR(32) NOT NULL DEFAULT 'AWAITING_STORE'
                        CHECK (sub_order_status IN (
                            'AWAITING_STORE', 'STORE_REJECTED', 'PACKING_READY',
                            'IN_DISPATCH', 'DELIVERED', 'RETURNED_DISPUTED',
                            'CANCELLED_REFUNDED', 'SETTLED'
                        )),
    currency_code       CHAR(3) NOT NULL DEFAULT 'YER',
    base_currency_code  CHAR(3) NOT NULL DEFAULT 'YER',
    fx_rate_to_base     NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000,
    fx_rate_captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    subtotal            NUMERIC(14, 2) NOT NULL,
    delivery_fee        NUMERIC(14, 2) NOT NULL DEFAULT 0,
    commission_amount   NUMERIC(14, 2) NOT NULL DEFAULT 0,
    net_payout_amount   NUMERIC(14, 2) NOT NULL DEFAULT 0,
    carrier_name        VARCHAR(100),
    tracking_code       VARCHAR(100),
    dispatched_at       TIMESTAMPTZ,
    delivered_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_sub_order_net_payout CHECK (net_payout_amount = subtotal + delivery_fee - commission_amount)
);

CREATE TABLE sub_order_lines (
    sub_order_line_id   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    sub_order_id        UUID NOT NULL REFERENCES store_sub_orders(sub_order_id) ON DELETE CASCADE,
    store_part_id       UUID NOT NULL REFERENCES store_inventory(store_part_id) ON DELETE RESTRICT,
    part_id             UUID NOT NULL,
    sku_snapshot        VARCHAR(100) NOT NULL,
    qty_ordered         INTEGER NOT NULL CHECK (qty_ordered > 0),
    qty_reserved        INTEGER NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0 AND qty_reserved <= qty_ordered),
    qty_dispatched      INTEGER NOT NULL DEFAULT 0 CHECK (qty_dispatched >= 0),
    qty_cancelled       INTEGER NOT NULL DEFAULT 0 CHECK (qty_cancelled >= 0),
    unit_price          NUMERIC(14, 2) NOT NULL,
    CONSTRAINT chk_line_dispatched_cancelled_le_ordered CHECK (qty_dispatched + qty_cancelled <= qty_ordered)
);

-- Plan monthly partitioning on stock_movements, ledger_entries, store_audit_logs
CREATE TABLE stock_movements (
    movement_id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    store_part_id       UUID NOT NULL REFERENCES store_inventory(store_part_id) ON DELETE RESTRICT,
    movement_type       VARCHAR(32) NOT NULL
                        CHECK (movement_type IN ('PROCUREMENT_IN', 'ORDER_RESERVE', 'ORDER_RELEASE', 'DISPATCH_OUT', 'RETURN_IN', 'WARRANTY_SCRAP', 'MANUAL_ADJUST')),
    qty_on_hand_delta   INTEGER NOT NULL,
    qty_reserved_delta  INTEGER NOT NULL,
    reference_type      VARCHAR(32) NOT NULL,
    reference_id        UUID NOT NULL,
    movement_reason     TEXT,
    actor_user_id       UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE ledger_entries (
    entry_id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    idempotency_key     VARCHAR(128),
    period_code         VARCHAR(16) NOT NULL CHECK (period_code ~ '^[0-9]{4}-[0-9]{2}$'),
    account_code        VARCHAR(40) NOT NULL,
    direction           VARCHAR(6) NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
    amount              NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
    currency_code       CHAR(3) NOT NULL DEFAULT 'YER',
    base_currency_code  CHAR(3) NOT NULL DEFAULT 'YER',
    fx_rate_to_base     NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000,
    fx_rate_captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    base_amount         NUMERIC(14, 2) NOT NULL,
    reference_type      VARCHAR(32) NOT NULL,
    reference_id        UUID NOT NULL,
    posted_by_user_id   UUID,
    memo                TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_ledger_base_amount CHECK (base_amount = ROUND(amount * fx_rate_to_base, 2)),
    UNIQUE (idempotency_key, account_code, direction)
);

CREATE TABLE store_backups (
    backup_id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    backup_type         VARCHAR(24) NOT NULL CHECK (backup_type IN ('SNAPSHOT', 'EXPORT_JSON', 'PRE_MIGRATION')),
    status              VARCHAR(24) NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
    artifact_uri        TEXT,
    checksum_sha256     CHAR(64),
    size_bytes          BIGINT,
    error_message       TEXT,
    initiated_by        UUID,
    completed_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE store_audit_logs (
    audit_id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    actor_user_id       UUID,
    actor_role          VARCHAR(32),
    action_code         VARCHAR(80) NOT NULL,
    resource_type       VARCHAR(40) NOT NULL,
    resource_id         VARCHAR(80),
    allowed             BOOLEAN NOT NULL,
    denial_reason       VARCHAR(120),
    metadata_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- DB-Level Lock Guards (P0): prevents TOCTOU writes when store is locked or accounting period is closed
CREATE OR REPLACE FUNCTION trg_enforce_store_write_lock() RETURNS TRIGGER AS $$
DECLARE
    v_locked BOOLEAN;
    v_reason TEXT;
BEGIN
    SELECT is_write_locked, lock_reason INTO v_locked, v_reason FROM store_settings LIMIT 1;
    IF COALESCE(v_locked, FALSE) THEN
        RAISE EXCEPTION 'STORE_WRITE_LOCKED: %', COALESCE(v_reason, 'Store database is in read-only mode')
            USING ERRCODE = '55000';
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_enforce_period_lock() RETURNS TRIGGER AS $$
DECLARE
    v_period VARCHAR(16);
    v_closed BOOLEAN;
BEGIN
    v_period := COALESCE(NEW.period_code, OLD.period_code);
    SELECT is_closed INTO v_closed FROM period_locks WHERE period_code = v_period;
    IF COALESCE(v_closed, FALSE) THEN
        RAISE EXCEPTION 'FISCAL_PERIOD_CLOSED: Accounting period % is closed', v_period
            USING ERRCODE = '55000';
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER enforce_write_lock_inventory BEFORE INSERT OR UPDATE OR DELETE ON store_inventory FOR EACH STATEMENT EXECUTE FUNCTION trg_enforce_store_write_lock();
CREATE TRIGGER enforce_write_lock_procurement BEFORE INSERT OR UPDATE OR DELETE ON procurement_orders FOR EACH STATEMENT EXECUTE FUNCTION trg_enforce_store_write_lock();
CREATE TRIGGER enforce_write_lock_sub_orders BEFORE INSERT OR UPDATE OR DELETE ON store_sub_orders FOR EACH STATEMENT EXECUTE FUNCTION trg_enforce_store_write_lock();
CREATE TRIGGER enforce_write_lock_ledger BEFORE INSERT OR UPDATE OR DELETE ON ledger_entries FOR EACH STATEMENT EXECUTE FUNCTION trg_enforce_store_write_lock();
CREATE TRIGGER enforce_period_lock_ledger BEFORE INSERT OR UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION trg_enforce_period_lock();

CREATE INDEX idx_store_outbox_pending ON store_outbox_events (status, next_retry_at);
CREATE INDEX idx_inv_reorder_alert ON store_inventory ((stock_on_hand - stock_reserved), reorder_point);
CREATE INDEX idx_sub_orders_status ON store_sub_orders (sub_order_status, created_at DESC);
CREATE INDEX idx_movements_part_created ON stock_movements (store_part_id, created_at DESC);
CREATE INDEX idx_movements_ref ON stock_movements (reference_type, reference_id);
CREATE INDEX idx_ledger_period_acct ON ledger_entries (period_code, account_code);
CREATE INDEX idx_audit_actor ON store_audit_logs (actor_user_id, created_at DESC);
CREATE INDEX idx_audit_action ON store_audit_logs (action_code, created_at DESC);
CREATE INDEX idx_audit_created ON store_audit_logs (created_at DESC);
```

---

## 4. REST API Contract Summary (Including Async Jobs & Ops Endpoints)
- **Catalog, Fitment & Ops**:
  - `GET /api/v1/catalog/search` (queries `marketplace_offer_index` where `is_listable = TRUE` and `store_status = 'ACTIVE'`)
  - `GET /api/v1/parts/{part_id}/schematic`
  - `GET /api/v1/admin/offer-index/health` & `POST /api/v1/admin/stores/{store_id}/reproject-offers` (staleness monitor & forced re-projection)
- **Split Checkout & Tracking**:
  - `POST /api/v1/orders` (requires `Idempotency-Key` persisted in `order_idempotency`)
  - `GET /api/v1/orders/{order_reference}` (returns parent composite status + per-store sub-order routing states)
- **Store Workspace (Isolated Store DB + DB/App Locks)**:
  - `GET /api/v1/stores/{store_id}/workspace/context`
  - `POST /api/v1/stores/{store_id}/procurement/orders` & `POST .../receive`
  - `POST /api/v1/stores/{store_id}/sub-orders/{sub_order_id}/dispatch` & `POST .../cancel` (with partial refund & ledger reversal linkage)
  - `GET /api/v1/stores/{store_id}/treasury/statements`, `POST .../entries`, & `POST .../periods/{period_code}/close`
  - `GET /api/v1/stores/{store_id}/rbac-backups` & `POST .../backups`
- **Platform Admin & Async Fleet Jobs**:
  - `POST /api/v1/admin/stores` -> returns `202 Accepted` + `job_id`
  - `POST /api/v1/admin/migrations/store-fleet` -> returns `202 Accepted` + `job_id` (batched expand/backfill/contract rollout)
  - `POST /api/v1/admin/stores/{store_id}/restore` -> returns `202 Accepted` + `job_id` (quiesces store + pauses outbox publisher + restores + reconciles)
  - `GET /api/v1/admin/jobs/{job_id}` (polls status, progress %, per-store migration runs, and reconciliation report)
