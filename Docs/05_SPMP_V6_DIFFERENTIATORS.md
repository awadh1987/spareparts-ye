# SPMP v6 Differentiators: Fitment Gate, SKU Normalization, B2B Quick-Order, Core Deposits & RTL/Bilingual UX (Hardened v2)

This specification hardens **Doc 05** for `spareparts-ye-main/` and closes the P0, P1, and P2 gaps identified in the Doc 05 review:
1. **Server-Authoritative Fitment Gate, VIN/Chassis Qualifiers & Persisted Buyer Acknowledgments**
2. **Stored/Indexed SKU & Arabic/Latin Normalization, Alias Curation & RTL/Bidi Isolation**
3. **B2B Workshop/Fleet Accounts, Store Tier Pricing, Checkout Re-Pricing Rules & Quick-Order Preview**
4. **Core Deposits & Core-Return Window (Policy Source, Quantity Model, Four Ledger Postings, Expiry Job & RMA/Quarantine Alignment)**

---

## 1. Pre-Checkout Fitment Gate, VIN/Chassis & Persisted Acknowledgments

### A. Server-Side Classification & Persisted Audit Trail (`spmp_platform`)
- **Endpoint**: `POST /api/v1/catalog/fitment/classify` (and/or fitment status returned on search/offer items) evaluates `(part_id, condition_grade)` against vehicle qualifiers (`make`, `model`, `year`, `engine_spec`, `chassis_code`, `vin`) using documented rules:
  - `VERIFIED_FIT`: Exact match on `make`, `model`, `year` (within `year_from..year_to`), `engine_spec` / `chassis_code`, and `verified_oem = TRUE` with no conditional fitment notes.
  - `CONDITIONAL_FIT`: Matches make/model/year range, but relies on structured qualifier notes (e.g., `LHD_ONLY`, `RHD_ONLY`, `MANUAL_TRANSMISSION`, `CHASSIS_RANGE_CHECK`) or matches via `part_equivalents` / `supersedes_part_id`.
  - `UNVERIFIED`: No vehicle context supplied, B2B quick-order without vehicle fitment, or no matching fitment row in `part_fitments`.
- **Per-Line Multi-Store Checkout**: In `CartDrawerAndOrderCheck.tsx`, fitment gate checks are evaluated **per sub-order line** across stores. Lines with `CONDITIONAL_FIT` or `UNVERIFIED` require explicit buyer confirmation (`order_fitment_acknowledgments`)—or a persisted workshop quick-order waiver for B2B SKU/QTY lines—without blocking verified lines from other stores.

```sql
CREATE TABLE vehicle_vin_decodes (
    vin                 VARCHAR(32) PRIMARY KEY,
    make                VARCHAR(80) NOT NULL,
    model               VARCHAR(80) NOT NULL,
    year                INTEGER NOT NULL,
    engine_spec         VARCHAR(120) NOT NULL DEFAULT '',
    chassis_code        VARCHAR(80) NOT NULL DEFAULT '',
    decoder_source      VARCHAR(64) NOT NULL,
    decoded_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Extend buyer_saved_vehicles (from Doc 02) with chassis_code
-- ALTER TABLE buyer_saved_vehicles ADD COLUMN chassis_code VARCHAR(80) NOT NULL DEFAULT '';
-- ALTER TABLE part_fitments ADD COLUMN chassis_code VARCHAR(80) NOT NULL DEFAULT '';
-- ALTER TABLE part_fitments ADD COLUMN qualifier_code VARCHAR(40);

CREATE TABLE order_fitment_acknowledgments (
    ack_id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    parent_order_id             UUID REFERENCES parent_orders(parent_order_id) ON DELETE SET NULL,
    sub_order_id                UUID,
    sub_order_line_id           UUID,
    part_id                     UUID NOT NULL,
    store_id                    UUID NOT NULL,
    classification              VARCHAR(24) NOT NULL
                                CHECK (classification IN ('VERIFIED_FIT', 'CONDITIONAL_FIT', 'UNVERIFIED')),
    qualifier_code              VARCHAR(40),
    vehicle_snapshot_json       JSONB NOT NULL CHECK (jsonb_typeof(vehicle_snapshot_json) = 'object'),
    waiver_type                 VARCHAR(24) NOT NULL DEFAULT 'BUYER_CONFIRMATION'
                                CHECK (waiver_type IN ('BUYER_CONFIRMATION', 'B2B_QUICK_ORDER_WAIVER')),
    policy_version              VARCHAR(32) NOT NULL DEFAULT 'fitment-gate-v1',
    acknowledged_by_user_id     UUID,
    acknowledged_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_fitment_ack_parent_order ON order_fitment_acknowledgments (parent_order_id);
```

---

## 2. Stored/Indexed SKU & Arabic/Latin Normalization + RTL/Bidi Isolation

### A. Persisted Normalization & Collision/Alias Curation (`spmp_platform`)
- Never run `REGEXP_REPLACE` inside unindexed `WHERE` predicates.
- Normalize both Latin (`A-Z0-9`) and Arabic script (strip tatweel/diacritics, normalize `أإآا -> ا`, `ة -> ه`, `ى -> ي`, map Arabic-Indic digits `٠-٩` -> `0-9`, uppercase ASCII) in a deterministic helper function and store normalized keys on `canonical_parts.sku_normalized`, `store_inventory.store_sku_normalized`, and `marketplace_offer_index` (`sku_normalized`, `store_sku_normalized`), indexed with `btree` and `pg_trgm` GIN.
- **Resolution Order**: (1) exact normalized SKU match -> (2) `supersedes_part_id` chain -> (3) `part_equivalents` -> (4) `pg_trgm` fuzzy/typo fallback.
- **Collision & Alias Table (`sku_aliases`)**: Tracks raw SKU variants and curated mappings so distinct part numbers that happen to share a normalized token are surfaced in a collision report rather than silently merged.

```sql
CREATE TABLE sku_aliases (
    alias_id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    sku_normalized      VARCHAR(100) NOT NULL,
    raw_sku             VARCHAR(100) NOT NULL,
    part_id             UUID NOT NULL REFERENCES canonical_parts(part_id) ON DELETE CASCADE,
    source_type         VARCHAR(32) NOT NULL CHECK (source_type IN ('OEM', 'AFTERMARKET', 'STORE_SKU', 'CURATED_OVERRIDE')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (sku_normalized, raw_sku, part_id)
);

CREATE INDEX idx_sku_aliases_norm ON sku_aliases (sku_normalized);
```

### B. Arabic (RTL) & English (LTR) + Bidi Isolation Rules
- **Bidi Isolation**: Wrap every part number, SKU, `order_reference`, `rma_reference`, tracking code, and VIN in `<bdi dir="ltr">` (or `<span dir="ltr">`) so LTR codes never visually reorder inside RTL Arabic sentences.
- **Locale & Numerals**: Define explicit string resources (`en` / `ar` with Arabic plural forms), standardize numeral display per locale policy in `frontend/src/utils/formatters.ts` (`tabular-nums`), isolate mixed-direction user text per node, and **do not mirror physical assembly diagrams** in `PartSchematicSvg.tsx` when switching to RTL.

---

## 3. B2B Workshop/Fleet Accounts, Store Tier Pricing & Quick-Order Preview

### A. Store B2B Accounts & Price Tiers
- **Store-Scoped B2B Relationships (`spmp_store_<slug>`)**: A buyer may hold a commercial tier (`RETAIL`, `WORKSHOP_B2B`, `FLEET_ACCOUNT`) per store (`store_b2b_accounts`), with optional `store_price_tiers` (`store_part_id`, `tier_code`, `min_qty`, `tier_unit_price`).
- **Pricing Authority & Checkout Validation**: `marketplace_offer_index` displays standard/indicative pricing; checkout and quick-order preview validate exact tier eligibility and current price/stock against the target store DB (`store_b2b_accounts` + `store_price_tiers`), displaying a clear *"Price updated at checkout"* confirmation if a price changed before submission.

```sql
-- In spmp_store_<slug>:
CREATE TABLE store_b2b_accounts (
    b2b_account_id      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    buyer_user_id       UUID NOT NULL,
    tier_code           VARCHAR(24) NOT NULL DEFAULT 'RETAIL'
                        CHECK (tier_code IN ('RETAIL', 'WORKSHOP_B2B', 'FLEET_ACCOUNT')),
    credit_limit_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (credit_limit_amount >= 0),
    currency_code       CHAR(3) NOT NULL DEFAULT 'YER',
    po_required         BOOLEAN NOT NULL DEFAULT FALSE,
    tax_exempt          BOOLEAN NOT NULL DEFAULT FALSE,
    status              VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'PENDING_APPROVAL')),
    approved_by_user_id UUID,
    approved_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (buyer_user_id)
);

CREATE TABLE store_price_tiers (
    price_tier_id       UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    store_part_id       UUID NOT NULL REFERENCES store_inventory(store_part_id) ON DELETE CASCADE,
    tier_code           VARCHAR(24) NOT NULL CHECK (tier_code IN ('WORKSHOP_B2B', 'FLEET_ACCOUNT')),
    min_qty             INTEGER NOT NULL DEFAULT 1 CHECK (min_qty > 0),
    tier_unit_price     NUMERIC(14, 2) NOT NULL CHECK (tier_unit_price >= 0),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_part_id, tier_code, min_qty)
);
```

### B. B2B Quick-Order (`SKU, QTY`) Preview Pipeline
- Reuses a two-step dry-run preview endpoint (`POST /api/v1/quick-order/preview`) returning per-line status (`RESOLVED`, `UNKNOWN_SKU`, `INSUFFICIENT_STOCK`, `MULTI_STORE_SPLIT`), tier price applied, and `UNVERIFIED` fitment waiver requirement before adding lines to `cartByStore`.

---

## 4. Core Deposits & Core-Return Window (Policy, Quantity, Four Ledger Postings & Expiry)

### A. Policy Source & Store DB Table (`spmp_store_<slug>`)
- **Policy Source**: `part_core_policy` (on `spmp_platform`, with optional store override) defines `core_deposit_amount`, `return_window_days`, and `currency_code`; values are snapshotted onto `core_deposit_records` at order creation along with `buyer_user_id`, `qty_cores`, and FX snapshot columns (`base_currency_code`, `fx_rate_to_base`, `fx_rate_captured_at`, `base_deposit_amount`).
- **RMA & Quarantine Alignment**: Core returns flow through the same inspection/quarantine/outbox discipline as RMAs (`non_sellable_stock_items` for physical core tracking + `store_outbox_events` for `core_routing_index` and `parent_orders` rollup), using idempotent transition keys (`idempotency_key`) to prevent double-credit or double-forfeiture.

```sql
CREATE TABLE core_deposit_records (
    core_record_id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    sub_order_id            UUID NOT NULL REFERENCES store_sub_orders(sub_order_id) ON DELETE RESTRICT,
    sub_order_line_id       UUID NOT NULL REFERENCES sub_order_lines(sub_order_line_id) ON DELETE RESTRICT,
    buyer_user_id           UUID NOT NULL,
    store_part_id           UUID NOT NULL REFERENCES store_inventory(store_part_id) ON DELETE RESTRICT,
    qty_cores               INTEGER NOT NULL DEFAULT 1 CHECK (qty_cores > 0),
    core_deposit_amount     NUMERIC(14, 2) NOT NULL CHECK (core_deposit_amount >= 0),
    currency_code           CHAR(3) NOT NULL DEFAULT 'YER',
    base_currency_code      CHAR(3) NOT NULL DEFAULT 'YER',
    fx_rate_to_base         NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000,
    fx_rate_captured_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    base_deposit_amount     NUMERIC(14, 2) NOT NULL CHECK (base_deposit_amount >= 0),
    return_due_at           TIMESTAMPTZ NOT NULL,
    core_status             VARCHAR(32) NOT NULL DEFAULT 'AWAITING_CORE_RETURN'
                            CHECK (core_status IN (
                                'AWAITING_CORE_RETURN',
                                'RECEIVED_INSPECTING',
                                'CREDITED_REFUNDED',
                                'FORFEITED_EXPIRED',
                                'REJECTED_NON_REBUILDABLE'
                            )),
    last_transition_idem_key VARCHAR(128) UNIQUE,
    disposition_notes       TEXT,
    rejection_reason        TEXT,
    received_at             TIMESTAMPTZ,
    inspected_at            TIMESTAMPTZ,
    credited_at             TIMESTAMPTZ,
    forfeited_at            TIMESTAMPTZ,
    rejected_at             TIMESTAMPTZ,
    resolved_at             TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_core_base_math CHECK (base_deposit_amount = ROUND(core_deposit_amount * fx_rate_to_base, 2))
);

CREATE INDEX idx_core_records_status_due ON core_deposit_records (core_status, return_due_at);
CREATE INDEX idx_core_records_sub_order ON core_deposit_records (sub_order_id);
CREATE INDEX idx_core_records_sub_order_line ON core_deposit_records (sub_order_line_id);
```

### B. Four Accounting Postings for Core Deposits (`ledger_entries` in Open Period)
1. **At Sale / Fulfillment**: `DEBIT 1010_CASH_OR_AR` / `CREDIT 2110_CORE_DEPOSIT_LIABILITY` (core deposit is a liability, never revenue).
2. **Core Received for Inspection**: Physical unit placed into `non_sellable_stock_items` (`bucket_state = 'QUARANTINE_INSPECT'`).
3. **Rebuildable Core Credited (`CREDITED_REFUNDED`)**: `DEBIT 2110_CORE_DEPOSIT_LIABILITY` / `CREDIT 1010_CASH_OR_CREDIT` (using original `fx_rate_to_base` / `base_deposit_amount` snapshot) and record core stock disposition (`RESTOCK_SELLABLE` / `SUPPLIER_WARRANTY`).
4. **Expired / Non-Rebuildable Forfeiture (`FORFEITED_EXPIRED` or `REJECTED_NON_REBUILDABLE` when forfeited)**: `DEBIT 2110_CORE_DEPOSIT_LIABILITY` / `CREDIT 4090_FORFEITED_CORE_INCOME` in an open accounting period via an idempotent expiry sweep job (`admin_async_jobs`).
