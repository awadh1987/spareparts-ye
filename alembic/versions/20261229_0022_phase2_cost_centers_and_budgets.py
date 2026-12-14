"""Phase 2: cost centers, departmental/branch budgets, and journal line cost center tracking."""

from __future__ import annotations

from alembic import op

revision: str = "20261229_0022"
down_revision: str | None = "20261228_0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS cost_centers (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            code VARCHAR(32) NOT NULL,
            name_ar VARCHAR(160) NOT NULL,
            name_en VARCHAR(160) NOT NULL,
            center_type VARCHAR(24) NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_cost_centers_tenant_id_id UNIQUE (tenant_id, id),
            CONSTRAINT uq_cost_centers_tenant_code UNIQUE (tenant_id, code),
            CONSTRAINT ck_cost_centers_type CHECK (center_type IN ('BRANCH', 'DEPARTMENT', 'WORKSHOP', 'WAREHOUSE')),
            CONSTRAINT ck_cost_centers_nonblank CHECK (btrim(code) <> '' AND btrim(name_ar) <> '' AND btrim(name_en) <> '')
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_cost_centers_tenant_active
        ON cost_centers (tenant_id, is_active, center_type)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS budget_lines (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            cost_center_id UUID NOT NULL,
            account_code VARCHAR(16) NOT NULL,
            period_code VARCHAR(7) NOT NULL,
            budget_amount NUMERIC(14, 2) NOT NULL,
            currency_code VARCHAR(8) NOT NULL,
            notes VARCHAR(500) NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT fk_budget_lines_tenant_cost_center
                FOREIGN KEY (tenant_id, cost_center_id)
                REFERENCES cost_centers(tenant_id, id)
                ON DELETE CASCADE,
            CONSTRAINT fk_budget_lines_tenant_account
                FOREIGN KEY (tenant_id, account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE
                ON DELETE RESTRICT,
            CONSTRAINT uq_budget_lines_tenant_cc_acct_period
                UNIQUE (tenant_id, cost_center_id, account_code, period_code),
            CONSTRAINT ck_budget_lines_period_ym
                CHECK (period_code ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
            CONSTRAINT ck_budget_lines_amount_nonneg
                CHECK (budget_amount >= 0),
            CONSTRAINT ck_budget_lines_currency
                CHECK (currency_code IN ('YER', 'USD', 'SAR'))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_budget_lines_tenant_period
        ON budget_lines (tenant_id, period_code, cost_center_id)
        """
    )

    op.execute(
        "ALTER TABLE accounting_journal_lines ADD COLUMN IF NOT EXISTS cost_center_id UUID NULL"
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'fk_accounting_journal_lines_tenant_cost_center'
            ) THEN
                ALTER TABLE accounting_journal_lines
                ADD CONSTRAINT fk_accounting_journal_lines_tenant_cost_center
                FOREIGN KEY (tenant_id, cost_center_id)
                REFERENCES cost_centers(tenant_id, id)
                ON DELETE RESTRICT;
            END IF;
        END $$;
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_accounting_journal_lines_tenant_cost_center
        ON accounting_journal_lines (tenant_id, cost_center_id, account_id)
        WHERE cost_center_id IS NOT NULL
        """
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.purge_tenant_accounting_on_delete()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $function$
        DECLARE
            lvl smallint;
        BEGIN
            PERFORM set_config('spmp.tenant_teardown', OLD.id::text, true);
            DELETE FROM bank_statement_lines WHERE tenant_id = OLD.id;
            DELETE FROM bank_reconciliation_sessions WHERE tenant_id = OLD.id;
            DELETE FROM treasury_cheques WHERE tenant_id = OLD.id;
            DELETE FROM petty_cash_vouchers WHERE tenant_id = OLD.id;
            DELETE FROM petty_cash_funds WHERE tenant_id = OLD.id;
            DELETE FROM tax_code_rates WHERE tenant_id = OLD.id;
            DELETE FROM tax_codes WHERE tenant_id = OLD.id;
            DELETE FROM fx_revaluation_runs WHERE tenant_id = OLD.id;
            DELETE FROM fx_rates WHERE tenant_id = OLD.id;
            DELETE FROM non_sellable_stock_items WHERE tenant_id = OLD.id;
            DELETE FROM rma_cases WHERE tenant_id = OLD.id;
            DELETE FROM core_deposit_records WHERE tenant_id = OLD.id;
            DELETE FROM vendor_payments WHERE tenant_id = OLD.id;
            DELETE FROM vendor_memos WHERE tenant_id = OLD.id;
            DELETE FROM vendor_bill_lines WHERE tenant_id = OLD.id;
            DELETE FROM vendor_bills WHERE tenant_id = OLD.id;
            DELETE FROM grn_landed_costs WHERE tenant_id = OLD.id;
            DELETE FROM goods_receipt_lines WHERE tenant_id = OLD.id;
            DELETE FROM goods_receipt_notes WHERE tenant_id = OLD.id;
            DELETE FROM purchase_order_lines WHERE tenant_id = OLD.id;
            DELETE FROM purchase_orders WHERE tenant_id = OLD.id;
            DELETE FROM vendors WHERE tenant_id = OLD.id;
            DELETE FROM fiscal_years WHERE tenant_id = OLD.id;
            DELETE FROM accounting_periods WHERE tenant_id = OLD.id;
            DELETE FROM governance_audit_log WHERE tenant_id = OLD.id;
            DELETE FROM payment_events WHERE tenant_id = OLD.id;
            DELETE FROM accounting_journal_lines WHERE tenant_id = OLD.id;
            DELETE FROM budget_lines WHERE tenant_id = OLD.id;
            DELETE FROM cost_centers WHERE tenant_id = OLD.id;
            DELETE FROM accounting_journal_entries
             WHERE tenant_id = OLD.id AND reverses_entry_id IS NOT NULL;
            DELETE FROM accounting_journal_entries WHERE tenant_id = OLD.id;
            FOR lvl IN REVERSE 6..1 LOOP
                DELETE FROM accounting_accounts WHERE tenant_id = OLD.id AND level = lvl;
            END LOOP;
            RETURN OLD;
        END;
        $function$
        """
    )


def downgrade() -> None:
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.purge_tenant_accounting_on_delete()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $function$
        DECLARE
            lvl smallint;
        BEGIN
            PERFORM set_config('spmp.tenant_teardown', OLD.id::text, true);
            DELETE FROM bank_statement_lines WHERE tenant_id = OLD.id;
            DELETE FROM bank_reconciliation_sessions WHERE tenant_id = OLD.id;
            DELETE FROM treasury_cheques WHERE tenant_id = OLD.id;
            DELETE FROM petty_cash_vouchers WHERE tenant_id = OLD.id;
            DELETE FROM petty_cash_funds WHERE tenant_id = OLD.id;
            DELETE FROM tax_code_rates WHERE tenant_id = OLD.id;
            DELETE FROM tax_codes WHERE tenant_id = OLD.id;
            DELETE FROM fx_revaluation_runs WHERE tenant_id = OLD.id;
            DELETE FROM fx_rates WHERE tenant_id = OLD.id;
            DELETE FROM non_sellable_stock_items WHERE tenant_id = OLD.id;
            DELETE FROM rma_cases WHERE tenant_id = OLD.id;
            DELETE FROM core_deposit_records WHERE tenant_id = OLD.id;
            DELETE FROM vendor_payments WHERE tenant_id = OLD.id;
            DELETE FROM vendor_memos WHERE tenant_id = OLD.id;
            DELETE FROM vendor_bill_lines WHERE tenant_id = OLD.id;
            DELETE FROM vendor_bills WHERE tenant_id = OLD.id;
            DELETE FROM grn_landed_costs WHERE tenant_id = OLD.id;
            DELETE FROM goods_receipt_lines WHERE tenant_id = OLD.id;
            DELETE FROM goods_receipt_notes WHERE tenant_id = OLD.id;
            DELETE FROM purchase_order_lines WHERE tenant_id = OLD.id;
            DELETE FROM purchase_orders WHERE tenant_id = OLD.id;
            DELETE FROM vendors WHERE tenant_id = OLD.id;
            DELETE FROM fiscal_years WHERE tenant_id = OLD.id;
            DELETE FROM accounting_periods WHERE tenant_id = OLD.id;
            DELETE FROM governance_audit_log WHERE tenant_id = OLD.id;
            DELETE FROM payment_events WHERE tenant_id = OLD.id;
            DELETE FROM accounting_journal_lines WHERE tenant_id = OLD.id;
            DELETE FROM accounting_journal_entries
             WHERE tenant_id = OLD.id AND reverses_entry_id IS NOT NULL;
            DELETE FROM accounting_journal_entries WHERE tenant_id = OLD.id;
            FOR lvl IN REVERSE 6..1 LOOP
                DELETE FROM accounting_accounts WHERE tenant_id = OLD.id AND level = lvl;
            END LOOP;
            RETURN OLD;
        END;
        $function$
        """
    )
    op.execute("DROP INDEX IF EXISTS ix_accounting_journal_lines_tenant_cost_center")
    op.execute(
        "ALTER TABLE accounting_journal_lines DROP CONSTRAINT IF EXISTS fk_accounting_journal_lines_tenant_cost_center"
    )
    op.execute("ALTER TABLE accounting_journal_lines DROP COLUMN IF EXISTS cost_center_id")
    op.execute("DROP INDEX IF EXISTS ix_budget_lines_tenant_period")
    op.execute("DROP TABLE IF EXISTS budget_lines")
    op.execute("DROP INDEX IF EXISTS ix_cost_centers_tenant_active")
    op.execute("DROP TABLE IF EXISTS cost_centers")
