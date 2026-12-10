"""Initial SPMP platform control-plane schema.

Revision ID: 20261220_0001
Revises:
"""
from alembic import op
from app.db.migration_sql import execute_sql_script

revision = "20261220_0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute('CREATE EXTENSION IF NOT EXISTS "pg_trgm"')
    execute_sql_script("""
    CREATE TABLE stores (
      store_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug varchar(80) UNIQUE NOT NULL,
      display_name varchar(160) NOT NULL,
      provisioning_state varchar(24) NOT NULL DEFAULT 'PROVISIONING'
        CHECK (provisioning_state IN ('PROVISIONING','MIGRATING','READY','FAILED')),
      status varchar(24) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING','ACTIVE','READ_ONLY','SUSPENDED')),
      lock_reason text, db_name varchar(128) UNIQUE NOT NULL, db_host varchar(255) NOT NULL,
      db_port integer NOT NULL DEFAULT 5432, db_secret_ref varchar(255) NOT NULL,
      schema_version varchar(64) NOT NULL DEFAULT 'base', commission_bps integer NOT NULL DEFAULT 500
        CHECK (commission_bps BETWEEN 0 AND 10000), currency_code char(3) NOT NULL DEFAULT 'YER',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT chk_store_db_name_matches_slug CHECK (db_name = 'spmp_store_' || slug AND length(db_name)<=63)
    );
    CREATE TABLE platform_users (
      user_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), external_idp_sub varchar(255) UNIQUE,
      email varchar(255) UNIQUE NOT NULL, phone varchar(32), full_name varchar(160) NOT NULL,
      platform_role varchar(32) NOT NULL DEFAULT 'BUYER' CHECK (platform_role IN ('BUYER','PLATFORM_ADMIN','OPS_SUPPORT','FINANCE_ADMIN')),
      is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE store_memberships (
      membership_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES platform_users ON DELETE CASCADE,
      store_id uuid NOT NULL REFERENCES stores ON DELETE CASCADE, role_code varchar(32) NOT NULL
        CHECK(role_code IN ('STORE_OWNER','STORE_MANAGER','PROCUREMENT_OFFICER','DISPATCH_OPERATOR','ACCOUNTANT','BACKUP_ADMIN')),
      is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_id,store_id,role_code)
    );
    CREATE TABLE buyer_saved_vehicles (
      vehicle_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_user_id uuid NOT NULL REFERENCES platform_users ON DELETE CASCADE,
      label varchar(120), make varchar(80) NOT NULL, model varchar(80) NOT NULL, year integer NOT NULL,
      engine_spec varchar(120) NOT NULL DEFAULT '', chassis_code varchar(80) NOT NULL DEFAULT '', vin varchar(32),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE vehicle_vin_decodes (
      vin varchar(32) PRIMARY KEY, make varchar(80) NOT NULL, model varchar(80) NOT NULL, year integer NOT NULL,
      engine_spec varchar(120) NOT NULL DEFAULT '', chassis_code varchar(80) NOT NULL DEFAULT '',
      decoder_source varchar(64) NOT NULL, decoded_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE canonical_parts (
      part_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sku_canonical varchar(100) UNIQUE NOT NULL,
      sku_normalized varchar(100) NOT NULL, brand varchar(100) NOT NULL, category varchar(100) NOT NULL,
      title varchar(255) NOT NULL, specs_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(specs_json)='object'),
      schematic_key varchar(128), supersedes_part_id uuid REFERENCES canonical_parts(part_id), created_at timestamptz NOT NULL DEFAULT now(),
      CHECK(supersedes_part_id IS NULL OR supersedes_part_id <> part_id)
    );
    CREATE TABLE part_fitments (
      fitment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), part_id uuid NOT NULL REFERENCES canonical_parts ON DELETE CASCADE,
      make varchar(80) NOT NULL, model varchar(80) NOT NULL, year_from integer, year_to integer,
      engine_spec varchar(120) NOT NULL DEFAULT '', fitment_notes text, verified_oem boolean NOT NULL DEFAULT false,
      chassis_code varchar(80) NOT NULL DEFAULT '', qualifier_code varchar(40), CHECK(year_to IS NULL OR year_from IS NULL OR year_to >= year_from)
    );
    CREATE TABLE part_equivalents (
      equivalent_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_part_id uuid NOT NULL REFERENCES canonical_parts ON DELETE CASCADE,
      target_part_id uuid NOT NULL REFERENCES canonical_parts ON DELETE CASCADE,
      direction varchar(16) NOT NULL DEFAULT 'SYMMETRIC' CHECK(direction IN ('SYMMETRIC','DIRECTIONAL')),
      source_type varchar(32) NOT NULL DEFAULT 'CURATED', confidence numeric(5,4) NOT NULL DEFAULT 1 CHECK(confidence BETWEEN 0 AND 1),
      created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(source_part_id,target_part_id), CHECK(source_part_id <> target_part_id)
    );
    CREATE TABLE sku_aliases (
      alias_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sku_normalized varchar(100) NOT NULL, raw_sku varchar(100) NOT NULL,
      part_id uuid NOT NULL REFERENCES canonical_parts ON DELETE CASCADE,
      source_type varchar(32) NOT NULL CHECK(source_type IN ('OEM','AFTERMARKET','STORE_SKU','CURATED_OVERRIDE')),
      created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(sku_normalized,raw_sku,part_id)
    );
    CREATE TABLE marketplace_offer_index (
      offer_id uuid PRIMARY KEY, store_id uuid NOT NULL REFERENCES stores ON DELETE CASCADE, store_slug varchar(80) NOT NULL,
      store_name varchar(160) NOT NULL, store_status varchar(24) NOT NULL DEFAULT 'ACTIVE', is_listable boolean NOT NULL DEFAULT true,
      part_id uuid NOT NULL REFERENCES canonical_parts ON DELETE CASCADE, sku_canonical varchar(100) NOT NULL,
      sku_normalized varchar(100) NOT NULL, store_sku_normalized varchar(100), title varchar(255) NOT NULL,
      brand varchar(100) NOT NULL, category varchar(100) NOT NULL, condition_grade varchar(24) NOT NULL,
      unit_price numeric(14,2) NOT NULL CHECK(unit_price>=0), currency_code char(3) NOT NULL,
      available_qty integer NOT NULL DEFAULT 0 CHECK(available_qty>=0), source_updated_at timestamptz NOT NULL,
      projected_at timestamptz NOT NULL DEFAULT now(), UNIQUE(store_id,part_id,condition_grade)
    );
    CREATE INDEX idx_offer_index_trgm ON marketplace_offer_index USING gin ((title || ' ' || brand || ' ' || sku_canonical) gin_trgm_ops);
    CREATE INDEX idx_offer_index_sku_normalized ON marketplace_offer_index(sku_normalized);
    CREATE INDEX idx_sku_aliases_norm ON sku_aliases(sku_normalized);
    CREATE INDEX idx_fitments_lookup ON part_fitments(make,model,year_from,year_to);
    CREATE TABLE order_idempotency (
      idempotency_key varchar(128) PRIMARY KEY, buyer_user_id uuid REFERENCES platform_users ON DELETE SET NULL,
      request_hash char(64) NOT NULL, parent_order_id uuid, response_status integer NOT NULL,
      response_json jsonb NOT NULL CHECK(jsonb_typeof(response_json)='object'), created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE parent_orders (
      parent_order_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_reference varchar(32) UNIQUE NOT NULL,
      idempotency_key varchar(128) UNIQUE NOT NULL REFERENCES order_idempotency(idempotency_key),
      buyer_user_id uuid REFERENCES platform_users ON DELETE SET NULL, buyer_contact_json jsonb NOT NULL CHECK(jsonb_typeof(buyer_contact_json)='object'),
      currency_code char(3) NOT NULL DEFAULT 'YER', base_currency_code char(3) NOT NULL DEFAULT 'YER',
      fx_rate_to_base numeric(18,8) NOT NULL DEFAULT 1 CHECK(fx_rate_to_base>0), fx_rate_captured_at timestamptz NOT NULL DEFAULT now(),
      items_subtotal numeric(14,2) NOT NULL, delivery_total numeric(14,2) NOT NULL, commission_total numeric(14,2) NOT NULL,
      grand_total numeric(14,2) NOT NULL, base_grand_total numeric(14,2) NOT NULL,
      payment_status varchar(24) NOT NULL DEFAULT 'PENDING' CHECK(payment_status IN ('PENDING','AUTHORIZED','CAPTURED','PARTIALLY_REFUNDED','REFUNDED','FAILED')),
      composite_status varchar(32) NOT NULL DEFAULT 'PENDING_PAYMENT', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE order_idempotency ADD CONSTRAINT fk_order_idempotency_parent FOREIGN KEY(parent_order_id) REFERENCES parent_orders(parent_order_id) ON DELETE SET NULL;
    CREATE TABLE sub_order_routing_index (
      sub_order_id uuid PRIMARY KEY, parent_order_id uuid NOT NULL REFERENCES parent_orders ON DELETE CASCADE,
      order_reference varchar(32) NOT NULL, store_id uuid NOT NULL REFERENCES stores, sub_order_status varchar(32) NOT NULL DEFAULT 'AWAITING_STORE',
      tracking_code varchar(100), subtotal numeric(14,2) NOT NULL, delivery_fee numeric(14,2) NOT NULL, commission_amount numeric(14,2) NOT NULL,
      source_updated_at timestamptz NOT NULL DEFAULT now(), synced_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE rma_routing_index (
      rma_id uuid PRIMARY KEY, rma_reference varchar(32) UNIQUE NOT NULL, store_id uuid NOT NULL REFERENCES stores ON DELETE CASCADE,
      parent_order_id uuid NOT NULL REFERENCES parent_orders ON DELETE CASCADE, sub_order_id uuid NOT NULL,
      buyer_user_id uuid NOT NULL REFERENCES platform_users, status varchar(32) NOT NULL, disposition varchar(32) NOT NULL,
      refund_amount numeric(14,2) NOT NULL DEFAULT 0, currency_code char(3) NOT NULL, synced_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE order_fitment_acknowledgments (
      ack_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), parent_order_id uuid REFERENCES parent_orders ON DELETE SET NULL,
      sub_order_id uuid, sub_order_line_id uuid, part_id uuid NOT NULL, store_id uuid NOT NULL,
      classification varchar(24) NOT NULL CHECK(classification IN ('VERIFIED_FIT','CONDITIONAL_FIT','UNVERIFIED')),
      qualifier_code varchar(40), vehicle_snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(vehicle_snapshot_json)='object'),
      waiver_type varchar(24) NOT NULL DEFAULT 'BUYER_CONFIRMATION' CHECK(waiver_type IN ('BUYER_CONFIRMATION','B2B_QUICK_ORDER_WAIVER')),
      policy_version varchar(32) NOT NULL DEFAULT 'fitment-gate-v1', acknowledged_by_user_id uuid, acknowledged_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE order_outbox_events (
      event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_version integer NOT NULL DEFAULT 1,
      aggregate_type varchar(40) NOT NULL, aggregate_id uuid NOT NULL, target_store_id uuid REFERENCES stores,
      event_type varchar(64) NOT NULL, payload_schema varchar(80) NOT NULL DEFAULT 'spmp.platform.v1', payload_json jsonb NOT NULL,
      status varchar(24) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PUBLISHED','FAILED','DEAD_LETTER')),
      retry_count integer NOT NULL DEFAULT 0, last_error text, next_retry_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX idx_order_outbox_pending ON order_outbox_events(status,next_retry_at);
    CREATE TABLE rfq_requests (
      rfq_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_user_id uuid REFERENCES platform_users ON DELETE SET NULL,
      request_reference varchar(40) UNIQUE NOT NULL, request_json jsonb NOT NULL, status varchar(24) NOT NULL DEFAULT 'OPEN',
      expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE rfq_store_quotes (
      quote_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rfq_id uuid NOT NULL REFERENCES rfq_requests ON DELETE CASCADE,
      store_id uuid NOT NULL REFERENCES stores ON DELETE CASCADE, status varchar(24) NOT NULL DEFAULT 'PENDING', quote_json jsonb NOT NULL,
      expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(rfq_id,store_id)
    );
    CREATE TABLE rfq_quote_negotiations (
      negotiation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), quote_id uuid NOT NULL REFERENCES rfq_store_quotes ON DELETE CASCADE,
      actor_user_id uuid, actor_role varchar(24) NOT NULL, message text, amount numeric(14,2), currency_code char(3), created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE fx_rates (
      fx_rate_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), from_currency char(3) NOT NULL, to_currency char(3) NOT NULL,
      rate numeric(18,8) NOT NULL CHECK(rate>0), rate_source varchar(80) NOT NULL, effective_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), CHECK(from_currency<>to_currency)
    );
    CREATE TABLE admin_async_jobs (
      job_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_type varchar(40) NOT NULL,
      target_store_id uuid REFERENCES stores ON DELETE SET NULL, status varchar(24) NOT NULL DEFAULT 'QUEUED'
        CHECK(status IN ('QUEUED','RUNNING','SUCCEEDED','PARTIAL_FAILED','FAILED')),
      progress_pct integer NOT NULL DEFAULT 0 CHECK(progress_pct BETWEEN 0 AND 100), params_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      result_json jsonb NOT NULL DEFAULT '{}'::jsonb, error_message text, initiated_by uuid REFERENCES platform_users ON DELETE SET NULL,
      started_at timestamptz, finished_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE store_migration_runs (
      run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid REFERENCES admin_async_jobs ON DELETE SET NULL,
      store_id uuid NOT NULL REFERENCES stores ON DELETE CASCADE, target_version varchar(64) NOT NULL,
      migration_phase varchar(24) NOT NULL DEFAULT 'EXPAND' CHECK(migration_phase IN ('EXPAND','BACKFILL','CONTRACT')),
      status varchar(24) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','RUNNING','SUCCEEDED','FAILED','ROLLED_BACK')),
      error_message text, started_at timestamptz, finished_at timestamptz
    );
    CREATE TABLE store_restore_jobs (
      restore_job_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid NOT NULL REFERENCES stores ON DELETE CASCADE,
      status varchar(24) NOT NULL DEFAULT 'QUEUED', source_backup_id uuid, source_schema_version varchar(64),
      target_schema_version varchar(64), progress_pct integer NOT NULL DEFAULT 0, error_message text,
      started_at timestamptz, finished_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE restore_reconciliation_exceptions (
      exception_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restore_job_id uuid NOT NULL REFERENCES store_restore_jobs ON DELETE CASCADE,
      store_id uuid NOT NULL REFERENCES stores ON DELETE CASCADE, entity_type varchar(40) NOT NULL, entity_id varchar(120) NOT NULL,
      exception_code varchar(64) NOT NULL, details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      status varchar(24) NOT NULL DEFAULT 'OPEN', resolved_by uuid, resolved_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE reconciliation_reports (
      report_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid REFERENCES admin_async_jobs ON DELETE SET NULL,
      store_id uuid REFERENCES stores ON DELETE CASCADE, check_family varchar(40) NOT NULL,
      discrepancy_count integer NOT NULL DEFAULT 0, details_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      resolved boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE platform_audit_logs (
      audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_user_id uuid REFERENCES platform_users ON DELETE SET NULL,
      actor_role varchar(32), action_code varchar(80) NOT NULL, target_type varchar(40) NOT NULL, target_id varchar(80),
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
    );
    """)


def downgrade() -> None:
    execute_sql_script("""
    DROP TABLE IF EXISTS platform_audit_logs, reconciliation_reports, restore_reconciliation_exceptions,
      store_restore_jobs, store_migration_runs, admin_async_jobs, fx_rates, rfq_quote_negotiations,
      rfq_store_quotes, rfq_requests, order_outbox_events, order_fitment_acknowledgments,
      rma_routing_index, sub_order_routing_index, parent_orders, order_idempotency,
      marketplace_offer_index, sku_aliases, part_equivalents, part_fitments, canonical_parts,
      vehicle_vin_decodes, buyer_saved_vehicles, store_memberships, platform_users, stores CASCADE
    """)
