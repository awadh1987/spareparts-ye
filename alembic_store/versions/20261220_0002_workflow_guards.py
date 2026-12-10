"""Add RMA cumulative-return guard and core lifecycle snapshots.

Revision ID: 20261220_0002
Revises: 20261220_0001
"""
from app.db.migration_sql import execute_sql_script

revision = "20261220_0002"
down_revision = "20261220_0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    execute_sql_script("""
    ALTER TABLE core_deposit_records ADD COLUMN received_at timestamptz;
    ALTER TABLE core_deposit_records ADD COLUMN inspected_at timestamptz;
    ALTER TABLE core_deposit_records ADD COLUMN credited_at timestamptz;
    ALTER TABLE core_deposit_records ADD COLUMN forfeited_at timestamptz;
    ALTER TABLE core_deposit_records ADD COLUMN rejected_at timestamptz;
    ALTER TABLE core_deposit_records ADD COLUMN resolved_at timestamptz;
    ALTER TABLE core_deposit_records ADD COLUMN period_code varchar(16);
    ALTER TABLE rma_cases ADD COLUMN returned_at timestamptz;
    ALTER TABLE rma_cases ADD COLUMN resolved_by uuid;
    ALTER TABLE rma_cases ADD COLUMN idempotency_key varchar(128);
    ALTER TABLE rma_cases ADD COLUMN reason_code varchar(32) NOT NULL DEFAULT 'DEFECTIVE_WARRANTY'
      CHECK(reason_code IN ('WRONG_FITMENT','DEFECTIVE_WARRANTY','DAMAGED_IN_TRANSIT','NO_LONGER_NEEDED'));
    ALTER TABLE rma_cases ADD COLUMN resolution_type varchar(24) NOT NULL DEFAULT 'REFUND'
      CHECK(resolution_type IN ('REFUND','REPLACEMENT','STORE_CREDIT'));
    ALTER TABLE rma_cases ADD COLUMN unit_price_snapshot numeric(14,2) NOT NULL DEFAULT 0 CHECK(unit_price_snapshot>=0);
    ALTER TABLE rma_cases ADD COLUMN base_currency_code char(3) NOT NULL DEFAULT 'YER';
    ALTER TABLE rma_cases ADD COLUMN fx_rate_to_base numeric(18,8) NOT NULL DEFAULT 1 CHECK(fx_rate_to_base>0);
    ALTER TABLE rma_cases ADD COLUMN fx_rate_captured_at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE rma_cases ADD COLUMN base_refund_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(base_refund_amount>=0);
    UPDATE rma_cases SET idempotency_key='legacy-' || rma_id::text WHERE idempotency_key IS NULL;
    ALTER TABLE rma_cases ALTER COLUMN idempotency_key SET NOT NULL;
    CREATE UNIQUE INDEX uq_rma_idempotency_key ON rma_cases(idempotency_key);
    ALTER TABLE store_sub_orders DROP CONSTRAINT store_sub_orders_status_check;
    ALTER TABLE store_sub_orders ADD CONSTRAINT ck_store_sub_order_status CHECK(status IN
      ('AWAITING_STORE','ACCEPTED','PICKING','STAGED','DISPATCHED','DELIVERED','CANCELLED','PARTIALLY_CANCELLED','STORE_REJECTED'));
    ALTER TABLE procurement_orders ADD COLUMN received_qty integer NOT NULL DEFAULT 0 CHECK(received_qty>=0);
    ALTER TABLE procurement_orders ADD COLUMN rejected_qty integer NOT NULL DEFAULT 0 CHECK(rejected_qty>=0);

    CREATE FUNCTION trg_guard_cumulative_rma_qty() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE v_dispatched integer; v_existing integer;
    BEGIN
      SELECT qty_dispatched INTO v_dispatched
        FROM sub_order_lines
       WHERE sub_order_line_id=NEW.sub_order_line_id
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'sub-order line not found' USING ERRCODE='23503';
      END IF;
      SELECT COALESCE(sum(qty_requested),0)::integer INTO v_existing
        FROM rma_cases
       WHERE sub_order_line_id=NEW.sub_order_line_id
         AND status <> 'REJECTED'
         AND (TG_OP='INSERT' OR rma_id <> NEW.rma_id);
      IF v_existing + NEW.qty_requested > v_dispatched THEN
        RAISE EXCEPTION 'cumulative RMA quantity exceeds dispatched quantity' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END; $$;
    CREATE TRIGGER trg_guard_cumulative_rma_qty
      BEFORE INSERT OR UPDATE OF sub_order_line_id,qty_requested,status ON rma_cases
      FOR EACH ROW EXECUTE FUNCTION trg_guard_cumulative_rma_qty();
    """)


def downgrade() -> None:
    execute_sql_script("""
    DROP TRIGGER IF EXISTS trg_guard_cumulative_rma_qty ON rma_cases;
    DROP FUNCTION IF EXISTS trg_guard_cumulative_rma_qty();
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS resolved_by;
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS returned_at;
    ALTER TABLE core_deposit_records DROP COLUMN IF EXISTS period_code;
    ALTER TABLE core_deposit_records DROP COLUMN IF EXISTS resolved_at;
    ALTER TABLE core_deposit_records DROP COLUMN IF EXISTS rejected_at;
    ALTER TABLE core_deposit_records DROP COLUMN IF EXISTS forfeited_at;
    ALTER TABLE core_deposit_records DROP COLUMN IF EXISTS credited_at;
    ALTER TABLE core_deposit_records DROP COLUMN IF EXISTS inspected_at;
    ALTER TABLE core_deposit_records DROP COLUMN IF EXISTS received_at;
    ALTER TABLE procurement_orders DROP COLUMN IF EXISTS rejected_qty;
    ALTER TABLE procurement_orders DROP COLUMN IF EXISTS received_qty;
    ALTER TABLE store_sub_orders DROP CONSTRAINT IF EXISTS ck_store_sub_order_status;
    ALTER TABLE store_sub_orders ADD CONSTRAINT store_sub_orders_status_check CHECK(status IN
      ('AWAITING_STORE','ACCEPTED','PICKING','STAGED','DISPATCHED','DELIVERED','CANCELLED','PARTIALLY_CANCELLED'));
    DROP INDEX IF EXISTS uq_rma_idempotency_key;
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS base_refund_amount;
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS fx_rate_captured_at;
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS fx_rate_to_base;
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS base_currency_code;
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS unit_price_snapshot;
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS resolution_type;
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS reason_code;
    ALTER TABLE rma_cases DROP COLUMN IF EXISTS idempotency_key;
    """)
