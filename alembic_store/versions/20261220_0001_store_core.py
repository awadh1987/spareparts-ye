"""Initial isolated store database schema with write and fiscal-period guards.

Revision ID: 20261220_0001
Revises:
"""
from app.db.migration_sql import execute_sql_script

revision = "20261220_0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    execute_sql_script("""
    CREATE TABLE store_settings (
      store_id uuid PRIMARY KEY, display_name varchar(160) NOT NULL, base_currency_code char(3) NOT NULL DEFAULT 'YER',
      is_write_locked boolean NOT NULL DEFAULT false, lock_reason text, locked_at timestamptz, locked_by uuid,
      singleton_key boolean NOT NULL DEFAULT true UNIQUE CHECK(singleton_key),
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE period_locks (
      period_code varchar(16) PRIMARY KEY CHECK(period_code ~ '^[0-9]{4}-[0-9]{2}$'), is_closed boolean NOT NULL DEFAULT false,
      closed_at timestamptz, closed_by uuid, reopened_at timestamptz, reopened_by uuid, reopen_reason text
    );
    CREATE TABLE inbound_event_dedup (
      event_id uuid PRIMARY KEY, event_type varchar(64) NOT NULL, processed_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE store_outbox_events (
      event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_version integer NOT NULL DEFAULT 1,
      aggregate_type varchar(40) NOT NULL, aggregate_id uuid NOT NULL, event_type varchar(64) NOT NULL,
      payload_schema varchar(80) NOT NULL DEFAULT 'spmp.store.v1', payload_json jsonb NOT NULL,
      status varchar(24) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PUBLISHED','FAILED','DEAD_LETTER')),
      retry_count integer NOT NULL DEFAULT 0, last_error text, next_retry_at timestamptz NOT NULL DEFAULT now(),
      processed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX idx_store_outbox_pending ON store_outbox_events(status,next_retry_at);
    CREATE TABLE store_rfq_inbox (
      rfq_id uuid PRIMARY KEY, request_reference varchar(40) NOT NULL, request_json jsonb NOT NULL,
      status varchar(24) NOT NULL DEFAULT 'OPEN', expires_at timestamptz, received_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE store_b2b_accounts (
      b2b_account_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_user_id uuid NOT NULL UNIQUE,
      tier_code varchar(24) NOT NULL DEFAULT 'RETAIL' CHECK(tier_code IN ('RETAIL','WORKSHOP_B2B','FLEET_ACCOUNT')),
      credit_limit_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(credit_limit_amount>=0), currency_code char(3) NOT NULL DEFAULT 'YER',
      po_required boolean NOT NULL DEFAULT false, tax_exempt boolean NOT NULL DEFAULT false,
      status varchar(24) NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','SUSPENDED','PENDING_APPROVAL')),
      approved_by_user_id uuid, approved_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE inventory_import_jobs (
      import_job_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status varchar(24) NOT NULL DEFAULT 'QUEUED',
      source_name varchar(255), total_rows integer NOT NULL DEFAULT 0, processed_rows integer NOT NULL DEFAULT 0,
      error_rows integer NOT NULL DEFAULT 0, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
    );
    CREATE TABLE store_inventory (
      store_part_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), part_id uuid NOT NULL, store_sku varchar(100) UNIQUE NOT NULL,
      store_sku_normalized varchar(100) NOT NULL, title_override varchar(255), condition_grade varchar(24) NOT NULL
        CHECK(condition_grade IN ('NEW_OEM','AFTERMARKET','REFURBISHED','USED')),
      bin_location varchar(64), unit_price numeric(14,2) NOT NULL CHECK(unit_price>=0), unit_cost_avg numeric(14,2) NOT NULL DEFAULT 0 CHECK(unit_cost_avg>=0),
      currency_code char(3) NOT NULL DEFAULT 'YER', stock_on_hand integer NOT NULL DEFAULT 0 CHECK(stock_on_hand>=0),
      stock_reserved integer NOT NULL DEFAULT 0 CHECK(stock_reserved>=0), reorder_point integer NOT NULL DEFAULT 2 CHECK(reorder_point>=0),
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK(stock_reserved<=stock_on_hand), UNIQUE(part_id,condition_grade)
    );
    CREATE INDEX idx_store_inventory_sku_norm ON store_inventory(store_sku_normalized);
    CREATE TABLE store_price_tiers (
      price_tier_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_part_id uuid NOT NULL REFERENCES store_inventory ON DELETE CASCADE,
      tier_code varchar(24) NOT NULL CHECK(tier_code IN ('WORKSHOP_B2B','FLEET_ACCOUNT')), min_qty integer NOT NULL DEFAULT 1 CHECK(min_qty>0),
      tier_unit_price numeric(14,2) NOT NULL CHECK(tier_unit_price>=0), created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(store_part_id,tier_code,min_qty)
    );
    CREATE TABLE inventory_import_rows (
      import_row_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), import_job_id uuid NOT NULL REFERENCES inventory_import_jobs ON DELETE CASCADE,
      row_number integer NOT NULL CHECK(row_number>0), raw_json jsonb NOT NULL, normalized_sku varchar(100),
      status varchar(24) NOT NULL DEFAULT 'PENDING', error_detail text, store_part_id uuid REFERENCES store_inventory ON DELETE SET NULL,
      UNIQUE(import_job_id,row_number)
    );
    CREATE TABLE procurement_orders (
      po_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), po_number varchar(40) UNIQUE NOT NULL, supplier_name varchar(160) NOT NULL,
      status varchar(24) NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','APPROVED','PARTIALLY_RECEIVED','RECEIVED','CANCELLED')),
      currency_code char(3) NOT NULL DEFAULT 'YER', base_currency_code char(3) NOT NULL DEFAULT 'YER',
      fx_rate_to_base numeric(18,8) NOT NULL DEFAULT 1 CHECK(fx_rate_to_base>0), fx_rate_captured_at timestamptz NOT NULL DEFAULT now(),
      total_cost numeric(14,2) NOT NULL DEFAULT 0 CHECK(total_cost>=0), period_code varchar(16),
      ordered_at timestamptz NOT NULL DEFAULT now(), expected_at timestamptz, received_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE procurement_lines (
      procurement_line_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), po_id uuid NOT NULL REFERENCES procurement_orders ON DELETE RESTRICT,
      store_part_id uuid NOT NULL REFERENCES store_inventory ON DELETE RESTRICT, ordered_qty integer NOT NULL CHECK(ordered_qty>0),
      received_qty integer NOT NULL DEFAULT 0 CHECK(received_qty>=0), rejected_qty integer NOT NULL DEFAULT 0 CHECK(rejected_qty>=0),
      unit_cost numeric(14,2) NOT NULL CHECK(unit_cost>=0), period_code varchar(16),
      CHECK(received_qty+rejected_qty<=ordered_qty), UNIQUE(po_id,store_part_id)
    );
    CREATE TABLE store_sub_orders (
      sub_order_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), parent_order_id uuid NOT NULL, order_reference varchar(32) NOT NULL,
      buyer_user_id uuid, status varchar(32) NOT NULL DEFAULT 'AWAITING_STORE'
        CHECK(status IN ('AWAITING_STORE','ACCEPTED','PICKING','STAGED','DISPATCHED','DELIVERED','CANCELLED','PARTIALLY_CANCELLED')),
      currency_code char(3) NOT NULL DEFAULT 'YER', base_currency_code char(3) NOT NULL DEFAULT 'YER',
      fx_rate_to_base numeric(18,8) NOT NULL DEFAULT 1 CHECK(fx_rate_to_base>0), fx_rate_captured_at timestamptz NOT NULL DEFAULT now(),
      subtotal numeric(14,2) NOT NULL DEFAULT 0 CHECK(subtotal>=0), delivery_fee numeric(14,2) NOT NULL DEFAULT 0 CHECK(delivery_fee>=0),
      period_code varchar(16), tracking_code varchar(100), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE sub_order_lines (
      sub_order_line_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sub_order_id uuid NOT NULL REFERENCES store_sub_orders ON DELETE RESTRICT,
      store_part_id uuid NOT NULL REFERENCES store_inventory ON DELETE RESTRICT, qty_ordered integer NOT NULL CHECK(qty_ordered>0),
      qty_cancelled integer NOT NULL DEFAULT 0 CHECK(qty_cancelled>=0), qty_dispatched integer NOT NULL DEFAULT 0 CHECK(qty_dispatched>=0),
      unit_price numeric(14,2) NOT NULL CHECK(unit_price>=0), period_code varchar(16),
      CHECK(qty_cancelled+qty_dispatched<=qty_ordered), UNIQUE(sub_order_id,store_part_id)
    );
    CREATE TABLE rma_cases (
      rma_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rma_reference varchar(32) UNIQUE NOT NULL,
      sub_order_id uuid NOT NULL REFERENCES store_sub_orders ON DELETE RESTRICT,
      sub_order_line_id uuid NOT NULL REFERENCES sub_order_lines ON DELETE RESTRICT,
      status varchar(32) NOT NULL DEFAULT 'REQUESTED' CHECK(status IN ('REQUESTED','APPROVED','RECEIVED','INSPECTING','RESOLVED','REJECTED')),
      disposition varchar(32) NOT NULL DEFAULT 'PENDING' CHECK(disposition IN ('PENDING','RESTOCK_SELLABLE','SCRAP_DAMAGED','SUPPLIER_WARRANTY')),
      qty_requested integer NOT NULL CHECK(qty_requested>0), qty_accepted integer NOT NULL DEFAULT 0 CHECK(qty_accepted>=0),
      refund_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(refund_amount>=0), currency_code char(3) NOT NULL DEFAULT 'YER',
      period_code varchar(16), opened_by uuid NOT NULL, resolution_notes text, created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(), CHECK(qty_accepted<=qty_requested)
    );
    CREATE INDEX idx_rma_sub_order ON rma_cases(sub_order_id,status);
    CREATE TABLE core_deposit_records (
      core_record_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sub_order_id uuid NOT NULL REFERENCES store_sub_orders ON DELETE RESTRICT,
      sub_order_line_id uuid NOT NULL REFERENCES sub_order_lines ON DELETE RESTRICT, buyer_user_id uuid NOT NULL,
      store_part_id uuid NOT NULL REFERENCES store_inventory ON DELETE RESTRICT, qty_cores integer NOT NULL DEFAULT 1 CHECK(qty_cores>0),
      core_deposit_amount numeric(14,2) NOT NULL CHECK(core_deposit_amount>=0), currency_code char(3) NOT NULL DEFAULT 'YER',
      base_currency_code char(3) NOT NULL DEFAULT 'YER', fx_rate_to_base numeric(18,8) NOT NULL DEFAULT 1 CHECK(fx_rate_to_base>0),
      fx_rate_captured_at timestamptz NOT NULL DEFAULT now(), base_deposit_amount numeric(14,2) NOT NULL CHECK(base_deposit_amount>=0),
      return_due_at timestamptz NOT NULL, core_status varchar(32) NOT NULL DEFAULT 'AWAITING_CORE_RETURN'
        CHECK(core_status IN ('AWAITING_CORE_RETURN','RECEIVED_INSPECTING','CREDITED_REFUNDED','FORFEITED_EXPIRED','REJECTED_NON_REBUILDABLE')),
      last_transition_idem_key varchar(128) UNIQUE, disposition_notes text, rejection_reason text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK(base_deposit_amount=round(core_deposit_amount*fx_rate_to_base,2))
    );
    CREATE INDEX idx_core_records_status_due ON core_deposit_records(core_status,return_due_at);
    CREATE TABLE non_sellable_stock_items (
      item_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rma_id uuid REFERENCES rma_cases ON DELETE RESTRICT,
      store_part_id uuid NOT NULL REFERENCES store_inventory ON DELETE RESTRICT,
      bucket_state varchar(24) NOT NULL CHECK(bucket_state IN ('QUARANTINE_INSPECT','DAMAGED_SCRAP','AWAITING_SUPPLIER')),
      quantity integer NOT NULL CHECK(quantity>0), quarantine_bin varchar(64), supplier_claim_ref varchar(80),
      supplier_claim_status varchar(24) CHECK(supplier_claim_status IS NULL OR supplier_claim_status IN ('OPEN','CREDIT_ISSUED','REPLACEMENT_RECEIVED','DENIED')),
      notes text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE rma_attachments (
      attachment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rma_id uuid NOT NULL REFERENCES rma_cases ON DELETE CASCADE,
      storage_key varchar(512) NOT NULL, content_type varchar(80) NOT NULL, byte_size integer NOT NULL CHECK(byte_size>0),
      uploaded_by_user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE stock_movements (
      movement_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_part_id uuid NOT NULL REFERENCES store_inventory ON DELETE RESTRICT,
      movement_type varchar(32) NOT NULL, quantity_delta integer NOT NULL, reference varchar(120), actor_user_id uuid,
      period_code varchar(16), created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE ledger_entries (
      ledger_entry_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entry_date date NOT NULL DEFAULT current_date,
      period_code varchar(16), source_type varchar(40) NOT NULL, source_id varchar(120) NOT NULL,
      account_code varchar(32) NOT NULL, debit numeric(14,2) NOT NULL DEFAULT 0 CHECK(debit>=0),
      credit numeric(14,2) NOT NULL DEFAULT 0 CHECK(credit>=0), amount numeric(14,2) NOT NULL CHECK(amount>=0),
      currency_code char(3) NOT NULL DEFAULT 'YER', base_currency_code char(3) NOT NULL DEFAULT 'YER',
      fx_rate_to_base numeric(18,8) NOT NULL DEFAULT 1 CHECK(fx_rate_to_base>0), fx_rate_captured_at timestamptz NOT NULL DEFAULT now(),
      base_amount numeric(14,2) NOT NULL CHECK(base_amount>=0), idempotency_key varchar(128) NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(), CHECK((debit=0) <> (credit=0)),
      CONSTRAINT chk_ledger_base_amount CHECK(base_amount=round(amount*fx_rate_to_base,2))
    );
    CREATE TABLE store_backups (
      backup_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), storage_key varchar(512) NOT NULL,
      schema_version varchar(64) NOT NULL, checksum varchar(128) NOT NULL, status varchar(24) NOT NULL DEFAULT 'READY',
      created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE store_audit_logs (
      audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_user_id uuid, actor_role varchar(32),
      action_code varchar(80) NOT NULL, target_type varchar(40) NOT NULL, target_id varchar(120),
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE FUNCTION spmp_write_lock_key(p_store_id uuid) RETURNS bigint LANGUAGE sql IMMUTABLE AS
      $$ SELECT hashtextextended('spmp-write:' || p_store_id::text, 0) $$;
    CREATE FUNCTION spmp_period_lock_key(p_period_code text) RETURNS bigint LANGUAGE sql IMMUTABLE AS
      $$ SELECT hashtextextended('spmp-period:' || p_period_code, 0) $$;

    CREATE FUNCTION spmp_guard_store_settings_change() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(spmp_write_lock_key(OLD.store_id));
      RETURN NEW;
    END; $$;
    CREATE TRIGGER trg_store_settings_lock_serialization BEFORE UPDATE OF is_write_locked ON store_settings
      FOR EACH ROW EXECUTE FUNCTION spmp_guard_store_settings_change();

    CREATE FUNCTION spmp_guard_period_lock_change() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE v_period text; v_old_period text;
    BEGIN
      IF TG_OP='DELETE' THEN
        PERFORM pg_advisory_xact_lock(spmp_period_lock_key(OLD.period_code));
        RETURN OLD;
      END IF;
      v_period := NEW.period_code;
      IF TG_OP='UPDATE' THEN v_old_period := OLD.period_code; END IF;
      IF v_old_period IS NOT NULL AND v_old_period <> v_period THEN
        IF v_old_period < v_period THEN
          PERFORM pg_advisory_xact_lock(spmp_period_lock_key(v_old_period));
          PERFORM pg_advisory_xact_lock(spmp_period_lock_key(v_period));
        ELSE
          PERFORM pg_advisory_xact_lock(spmp_period_lock_key(v_period));
          PERFORM pg_advisory_xact_lock(spmp_period_lock_key(v_old_period));
        END IF;
      ELSE
        PERFORM pg_advisory_xact_lock(spmp_period_lock_key(v_period));
      END IF;
      RETURN NEW;
    END; $$;
    CREATE TRIGGER trg_period_lock_serialization BEFORE INSERT OR UPDATE OR DELETE ON period_locks
      FOR EACH ROW EXECUTE FUNCTION spmp_guard_period_lock_change();

    CREATE FUNCTION trg_enforce_store_write_lock() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE v_store_id uuid; v_locked boolean;
    BEGIN
      SELECT store_id INTO v_store_id FROM store_settings LIMIT 1;
      IF v_store_id IS NULL THEN RAISE EXCEPTION 'store_settings row is required' USING ERRCODE='55000'; END IF;
      PERFORM pg_advisory_xact_lock_shared(spmp_write_lock_key(v_store_id));
      SELECT is_write_locked INTO v_locked FROM store_settings WHERE store_id=v_store_id;
      IF v_locked THEN RAISE EXCEPTION 'store writes are locked' USING ERRCODE='55000'; END IF;
      IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
    END; $$;

    CREATE FUNCTION trg_enforce_period_lock() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE v_period text; v_old_period text; v_closed boolean; v_row jsonb; v_old_row jsonb; v_code text; v_codes text[];
    BEGIN
      IF TG_OP='DELETE' THEN v_row := to_jsonb(OLD); ELSE v_row := to_jsonb(NEW); END IF;
      v_period := NULLIF(v_row->>'period_code','');
      IF v_period IS NULL THEN
        v_period := to_char(COALESCE(NULLIF(v_row->>'entry_date','')::date,current_date),'YYYY-MM');
      END IF;
      v_codes := ARRAY[v_period];
      IF TG_OP='UPDATE' THEN
        v_old_row := to_jsonb(OLD);
        v_old_period := NULLIF(v_old_row->>'period_code','');
        IF v_old_period IS NULL THEN
          v_old_period := to_char(COALESCE(NULLIF(v_old_row->>'entry_date','')::date,current_date),'YYYY-MM');
        END IF;
        v_codes := ARRAY[v_period,v_old_period];
      END IF;
      FOR v_code IN SELECT DISTINCT value FROM unnest(v_codes) AS codes(value) ORDER BY value LOOP
        PERFORM pg_advisory_xact_lock_shared(spmp_period_lock_key(v_code));
      END LOOP;
      FOR v_code IN SELECT DISTINCT value FROM unnest(v_codes) AS codes(value) ORDER BY value LOOP
        SELECT is_closed INTO v_closed FROM period_locks WHERE period_code=v_code;
        IF COALESCE(v_closed,false) THEN
          RAISE EXCEPTION 'fiscal period % is closed', v_code USING ERRCODE='55000';
        END IF;
      END LOOP;
      IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
    END; $$;

    DO $$ DECLARE t text; BEGIN
      FOREACH t IN ARRAY ARRAY['store_inventory','procurement_orders','procurement_lines','store_sub_orders','sub_order_lines','ledger_entries'] LOOP
        EXECUTE format('CREATE TRIGGER trg_enforce_store_write_lock BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_enforce_store_write_lock()', t);
        EXECUTE format('CREATE TRIGGER trg_enforce_period_lock BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_enforce_period_lock()', t);
      END LOOP;
    END $$;
    """)


def downgrade() -> None:
    execute_sql_script("""
    DROP TABLE IF EXISTS store_audit_logs, store_backups, ledger_entries, stock_movements,
      rma_attachments, non_sellable_stock_items, core_deposit_records, rma_cases, sub_order_lines,
      store_sub_orders, procurement_lines, procurement_orders, inventory_import_rows, store_price_tiers,
      store_inventory, inventory_import_jobs, store_b2b_accounts, store_rfq_inbox, store_outbox_events,
      inbound_event_dedup, period_locks, store_settings CASCADE;
    DROP FUNCTION IF EXISTS trg_enforce_period_lock(), trg_enforce_store_write_lock(),
      spmp_guard_period_lock_change(), spmp_guard_store_settings_change(),
      spmp_period_lock_key(text), spmp_write_lock_key(uuid) CASCADE;
    """)
