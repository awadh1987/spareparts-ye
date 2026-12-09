"""tenant accounting ledger, period controls, and RFQ intake

Revision ID: 20261219_0007
Revises: 20261218_0006
Create Date: 2026-12-19 00:00:00
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "20261219_0007"
down_revision: str | None = "20261218_0006"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.create_table(
        "tenant_accounting_settings",
        sa.Column(
            "tenant_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("tenants.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("period_lock_date", sa.Date(), nullable=True),
        sa.Column("updated_by", sa.String(120), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )

    op.create_table(
        "accounting_periods",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            primary_key=True,
        ),
        sa.Column(
            "tenant_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("tenants.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("starts_on", sa.Date(), nullable=False),
        sa.Column("ends_on", sa.Date(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="open"),
        sa.Column("locked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("locked_by", sa.String(120), nullable=True),
        sa.CheckConstraint("ends_on >= starts_on", name="ck_accounting_period_dates"),
        sa.CheckConstraint("status IN ('open', 'locked')", name="ck_accounting_period_status"),
        sa.UniqueConstraint("tenant_id", "starts_on", "ends_on", name="uq_accounting_period_range"),
    )
    op.create_index(
        "ix_accounting_periods_tenant_dates",
        "accounting_periods",
        ["tenant_id", "starts_on", "ends_on"],
    )

    op.create_table(
        "accounting_accounts",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            primary_key=True,
        ),
        sa.Column(
            "tenant_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("tenants.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("code", sa.String(24), nullable=False),
        sa.Column("name_en", sa.String(120), nullable=False),
        sa.Column("name_ar", sa.String(120), nullable=False),
        sa.Column("category", sa.String(16), nullable=False),
        sa.Column("normal_balance", sa.String(8), nullable=False),
        sa.Column("is_system", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "category IN ('asset', 'liability', 'equity', 'revenue', 'cogs', 'expense')",
            name="ck_accounting_accounts_category",
        ),
        sa.CheckConstraint(
            "normal_balance IN ('debit', 'credit')", name="ck_accounting_accounts_normal_balance"
        ),
        sa.UniqueConstraint("tenant_id", "code", name="uq_accounting_accounts_tenant_code"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_accounting_accounts_tenant_id"),
    )
    op.create_index(
        "ix_accounting_accounts_tenant_category", "accounting_accounts", ["tenant_id", "category"]
    )

    op.create_table(
        "accounting_journal_entries",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            primary_key=True,
        ),
        sa.Column(
            "tenant_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("tenants.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("entry_number", sa.String(40), nullable=False),
        sa.Column("entry_date", sa.Date(), nullable=False),
        sa.Column("currency", sa.String(8), nullable=False, server_default="YER"),
        sa.Column("description", sa.String(300), nullable=False),
        sa.Column("source_type", sa.String(64), nullable=True),
        sa.Column("source_id", sa.String(120), nullable=True),
        sa.Column("counterparty_type", sa.String(16), nullable=True),
        sa.Column("counterparty_ref", sa.String(120), nullable=True),
        sa.Column("idempotency_key", sa.String(120), nullable=True),
        sa.Column("reverses_entry_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="posted"),
        sa.Column("posted_by", sa.String(120), nullable=False),
        sa.Column(
            "posted_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint("status = 'posted'", name="ck_accounting_journal_status"),
        sa.CheckConstraint(
            "currency IN ('YER', 'USD', 'SAR')", name="ck_accounting_journal_currency"
        ),
        sa.CheckConstraint(
            "counterparty_type IS NULL OR counterparty_type IN ('client', 'vendor')",
            name="ck_accounting_counterparty_type",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "reverses_entry_id"],
            ["accounting_journal_entries.tenant_id", "accounting_journal_entries.id"],
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("tenant_id", "id", name="uq_accounting_journal_tenant_id"),
        sa.UniqueConstraint("tenant_id", "entry_number", name="uq_accounting_journal_entry_number"),
        sa.UniqueConstraint(
            "tenant_id", "source_type", "source_id", name="uq_accounting_journal_source"
        ),
        sa.UniqueConstraint(
            "tenant_id", "idempotency_key", name="uq_accounting_journal_idempotency"
        ),
        sa.UniqueConstraint(
            "tenant_id", "reverses_entry_id", name="uq_accounting_journal_reversal"
        ),
    )
    op.create_index(
        "ix_accounting_journal_tenant_date",
        "accounting_journal_entries",
        ["tenant_id", "entry_date", "posted_at"],
    )
    op.create_index(
        "ix_accounting_journal_counterparty",
        "accounting_journal_entries",
        ["tenant_id", "counterparty_type", "counterparty_ref", "entry_date"],
    )

    op.create_table(
        "accounting_journal_lines",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            primary_key=True,
        ),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("journal_entry_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("account_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("description", sa.String(240), nullable=True),
        sa.Column("debit", sa.Numeric(14, 2), nullable=False, server_default="0.00"),
        sa.Column("credit", sa.Numeric(14, 2), nullable=False, server_default="0.00"),
        sa.CheckConstraint(
            "(debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)",
            name="ck_accounting_journal_line_one_side",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "journal_entry_id"],
            ["accounting_journal_entries.tenant_id", "accounting_journal_entries.id"],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "account_id"],
            ["accounting_accounts.tenant_id", "accounting_accounts.id"],
            ondelete="CASCADE",
        ),
    )
    op.create_index(
        "ix_accounting_journal_lines_entry",
        "accounting_journal_lines",
        ["tenant_id", "journal_entry_id"],
    )
    op.create_index(
        "ix_accounting_journal_lines_account",
        "accounting_journal_lines",
        ["tenant_id", "account_id"],
    )
    op.execute(
        """
        CREATE FUNCTION reject_accounting_journal_mutation()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
                RETURN OLD;
            END IF;
            RAISE EXCEPTION 'Posted journal records are immutable; post a reversal instead';
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_accounting_journal_entries_immutable
        BEFORE UPDATE OR DELETE ON accounting_journal_entries
        FOR EACH ROW EXECUTE FUNCTION reject_accounting_journal_mutation()
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_accounting_journal_lines_immutable
        BEFORE UPDATE OR DELETE ON accounting_journal_lines
        FOR EACH ROW EXECUTE FUNCTION reject_accounting_journal_mutation()
        """
    )
    op.execute(
        """
        CREATE FUNCTION assert_balanced_accounting_journal()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        DECLARE
            journal_id uuid;
            journal_tenant_id uuid;
            line_count integer;
            debit_total numeric(18, 2);
            credit_total numeric(18, 2);
        BEGIN
            journal_tenant_id := NEW.tenant_id;
            IF TG_TABLE_NAME = 'accounting_journal_entries' THEN
                journal_id := NEW.id;
            ELSE
                journal_id := NEW.journal_entry_id;
            END IF;
            SELECT COUNT(*), COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0)
              INTO line_count, debit_total, credit_total
              FROM accounting_journal_lines
             WHERE tenant_id = journal_tenant_id AND journal_entry_id = journal_id;
            IF line_count < 2 OR debit_total <= 0 OR debit_total <> credit_total THEN
                RAISE EXCEPTION 'Journal entry must contain balanced debit and credit lines';
            END IF;
            RETURN NULL;
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE FUNCTION reject_accounting_account_delete()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF pg_trigger_depth() <= 1 AND EXISTS (
                SELECT 1 FROM accounting_journal_lines
                WHERE tenant_id = OLD.tenant_id AND account_id = OLD.id
            ) THEN
                RAISE EXCEPTION 'Accounts referenced by posted journal entries cannot be deleted';
            END IF;
            RETURN OLD;
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_accounting_accounts_immutable_delete
        BEFORE DELETE ON accounting_accounts
        FOR EACH ROW EXECUTE FUNCTION reject_accounting_account_delete()
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_accounting_journal_entries_balanced
        AFTER INSERT ON accounting_journal_entries
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION assert_balanced_accounting_journal()
        """
    )
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_accounting_journal_lines_balanced
        AFTER INSERT ON accounting_journal_lines
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION assert_balanced_accounting_journal()
        """
    )

    op.create_unique_constraint("uq_orders_tenant_id", "orders", ["tenant_id", "id"])
    op.create_table(
        "rfq_requests",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            primary_key=True,
        ),
        sa.Column(
            "tenant_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("tenants.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("request_number", sa.String(40), nullable=False),
        sa.Column("access_token_hash", sa.String(64), nullable=False),
        sa.Column("customer_name", sa.String(160), nullable=True),
        sa.Column("customer_phone", sa.String(64), nullable=True),
        sa.Column("part_name", sa.String(220), nullable=False),
        sa.Column("requested_qty", sa.Numeric(12, 3), nullable=False, server_default="1.000"),
        sa.Column("requested_sku", sa.String(64), nullable=True),
        sa.Column("requested_oem", sa.String(96), nullable=True),
        sa.Column("interchange_number", sa.String(96), nullable=True),
        sa.Column("vin", sa.String(64), nullable=True),
        sa.Column("generator_kva", sa.Numeric(10, 2), nullable=True),
        sa.Column("vertical", sa.String(64), nullable=True),
        sa.Column("condition_grade", sa.String(24), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="submitted"),
        sa.Column("quote_amount", sa.Numeric(14, 2), nullable=True),
        sa.Column("quote_currency", sa.String(8), nullable=True),
        sa.Column("quote_notes", sa.Text(), nullable=True),
        sa.Column("linked_order_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("reviewed_by", sa.String(120), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "status IN ('submitted', 'quoted', 'rejected', 'converted', 'closed')",
            name="ck_rfq_status",
        ),
        sa.CheckConstraint(
            "generator_kva IS NULL OR generator_kva > 0", name="ck_rfq_generator_kva_positive"
        ),
        sa.CheckConstraint("requested_qty > 0", name="ck_rfq_requested_qty_positive"),
        sa.CheckConstraint(
            "quote_amount IS NULL OR quote_amount >= 0", name="ck_rfq_quote_nonnegative"
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "linked_order_id"],
            ["orders.tenant_id", "orders.id"],
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("tenant_id", "id", name="uq_rfq_tenant_id"),
        sa.UniqueConstraint("tenant_id", "request_number", name="uq_rfq_request_number"),
    )
    op.create_index(
        "ix_rfq_tenant_status_created", "rfq_requests", ["tenant_id", "status", "created_at"]
    )


def downgrade() -> None:
    op.drop_index("ix_rfq_tenant_status_created", table_name="rfq_requests")
    op.drop_table("rfq_requests")
    op.drop_constraint("uq_orders_tenant_id", "orders", type_="unique")
    op.execute("DROP TRIGGER trg_accounting_journal_lines_immutable ON accounting_journal_lines")
    op.execute(
        "DROP TRIGGER trg_accounting_journal_entries_immutable ON accounting_journal_entries"
    )
    op.execute("DROP FUNCTION reject_accounting_journal_mutation()")
    op.execute("DROP TRIGGER trg_accounting_accounts_immutable_delete ON accounting_accounts")
    op.execute("DROP FUNCTION reject_accounting_account_delete()")
    op.execute("DROP TRIGGER trg_accounting_journal_lines_balanced ON accounting_journal_lines")
    op.execute("DROP TRIGGER trg_accounting_journal_entries_balanced ON accounting_journal_entries")
    op.execute("DROP FUNCTION assert_balanced_accounting_journal()")
    op.drop_index("ix_accounting_journal_lines_account", table_name="accounting_journal_lines")
    op.drop_index("ix_accounting_journal_lines_entry", table_name="accounting_journal_lines")
    op.drop_table("accounting_journal_lines")
    op.drop_index("ix_accounting_journal_counterparty", table_name="accounting_journal_entries")
    op.drop_index("ix_accounting_journal_tenant_date", table_name="accounting_journal_entries")
    op.drop_table("accounting_journal_entries")
    op.drop_index("ix_accounting_accounts_tenant_category", table_name="accounting_accounts")
    op.drop_table("accounting_accounts")
    op.drop_index("ix_accounting_periods_tenant_dates", table_name="accounting_periods")
    op.drop_table("accounting_periods")
    op.drop_table("tenant_accounting_settings")
