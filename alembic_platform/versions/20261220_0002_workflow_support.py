"""Add platform auth sessions, core policy and cross-database consumer dedup.

Revision ID: 20261220_0002
Revises: 20261220_0001
"""
from alembic import op

from app.db.migration_sql import execute_sql_script

revision = "20261220_0002"
down_revision = "20261220_0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    execute_sql_script("""
    CREATE TABLE platform_user_sessions (
      token_hash char(64) PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES platform_users(user_id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX idx_platform_sessions_user ON platform_user_sessions(user_id,expires_at);

    CREATE TABLE store_event_dedup (
      event_id uuid PRIMARY KEY,
      store_id uuid NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
      event_type varchar(64) NOT NULL,
      processed_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE part_core_policy (
      core_policy_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      part_id uuid NOT NULL REFERENCES canonical_parts(part_id) ON DELETE CASCADE,
      store_id uuid REFERENCES stores(store_id) ON DELETE CASCADE,
      core_deposit_amount numeric(14,2) NOT NULL CHECK(core_deposit_amount>=0),
      return_window_days integer NOT NULL CHECK(return_window_days>0),
      currency_code char(3) NOT NULL DEFAULT 'YER',
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(part_id,store_id)
    );
    CREATE INDEX idx_core_policy_part_active ON part_core_policy(part_id,is_active);

    ALTER TABLE parent_orders ADD COLUMN order_lines_json jsonb NOT NULL DEFAULT '[]'::jsonb
      CHECK(jsonb_typeof(order_lines_json)='array');
    ALTER TABLE parent_orders ADD COLUMN lookup_token_hash char(64);
    CREATE INDEX idx_parent_orders_lookup_hash ON parent_orders(lookup_token_hash) WHERE lookup_token_hash IS NOT NULL;
    """)


def downgrade() -> None:
    execute_sql_script("""
    DROP TABLE IF EXISTS part_core_policy, store_event_dedup, platform_user_sessions CASCADE;
    ALTER TABLE parent_orders DROP COLUMN IF EXISTS lookup_token_hash;
    ALTER TABLE parent_orders DROP COLUMN IF EXISTS order_lines_json;
    """)
