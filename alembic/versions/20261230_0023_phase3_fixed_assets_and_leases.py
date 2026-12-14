"""Phase 3: IAS 16 fixed assets & depreciation runs, IFRS 16 leases & amortization schedules."""

from __future__ import annotations

from alembic import op

revision: str = "20261230_0023"
down_revision: str | None = "20261229_0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. Seed additive IAS 16 / IFRS 16 Level-6 COA-6 accounts across all existing tenants.
    op.execute(
        """
        DO $$
        DECLARE
            t_rec RECORD;
        BEGIN
            FOR t_rec IN SELECT id FROM tenants LOOP
                INSERT INTO accounting_accounts (
                    tenant_id, code, parent_code, level, name_en, name_ar, category,
                    normal_balance, account_nature, is_system, is_active, is_postable, is_control_account
                )
                VALUES
                    (t_rec.id, '120000', '100000', 2, 'Non-Current Assets', 'الأصول غير المتداولة والثابتة', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '121000', '120000', 3, 'Property, Plant & Equipment', 'الممتلكات والآلات والمعدات', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '121100', '121000', 4, 'Warehouse & Delivery Fixed Assets', 'أصول المستودعات ومركبات التوصيل', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '121110', '121100', 5, 'Operating Equipment & Vehicles', 'المعدات التشغيلية والمركبات', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '121113', '121110', 6, 'Right-of-Use (ROU) Leased Assets', 'أصول حق الاستخدام المؤجرة (IFRS 16)', 'asset', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '121114', '121110', 6, 'Accumulated Amortization — ROU Assets', 'مجمع إطفاء أصول حق الاستخدام (IFRS 16)', 'asset', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '220000', '200000', 2, 'Non-Current Liabilities', 'الالتزامات غير المتداولة وطويلة الأجل', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '221000', '220000', 3, 'Long-Term Borrowings & Facilities', 'القروض والتسهيلات طويلة الأجل', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '221100', '221000', 4, 'Term Loans & Equipment Financing', 'قروض الأجل وتمويل المعدات', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '221110', '221100', 5, 'Long-Term Bank Facilities', 'تسهيلات بنكية طويلة الأجل', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '221112', '221110', 6, 'IFRS 16 Lease Liabilities', 'التزامات عقود الإيجار التمويلية (IFRS 16)', 'liability', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '600000', NULL, 1, 'Operating Expenses', 'المصروفات التشغيلية', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '610000', '600000', 2, 'General & Operating Expenses', 'المصروفات التشغيلية والإدارية', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '611000', '610000', 3, 'Warehouse & Branch Operating Expenses', 'مصروفات المستودعات والفروع', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '611100', '611000', 4, 'Operations & Stock Variance', 'مصروفات التشغيل وفروقات الجرد', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '611110', '611100', 5, 'Branch Operating Expenses', 'مصروفات تشغيل الفروع', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '611116', '611110', 6, 'Depreciation Expense — PPE (IAS 16)', 'مصروف إهلاك الأصول الثابتة (IAS 16)', 'expense', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '611117', '611110', 6, 'ROU Lease Amortization Expense (IFRS 16)', 'مصروف إطفاء أصول حق الاستخدام (IFRS 16)', 'expense', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '611118', '611110', 6, 'Lease Interest Finance Expense (IFRS 16)', 'مصروف فوائد التزامات الإيجار (IFRS 16)', 'expense', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE)
                ON CONFLICT (tenant_id, code) DO NOTHING;
            END LOOP;
        END $$;
        """
    )

    # 2. IAS 16 Fixed Assets Register & Idempotent Monthly Depreciation Runs
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS fixed_assets (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            asset_code VARCHAR(32) NOT NULL,
            name_ar VARCHAR(160) NOT NULL,
            name_en VARCHAR(160) NOT NULL,
            asset_category VARCHAR(32) NOT NULL,
            acquisition_date DATE NOT NULL,
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            acquisition_cost NUMERIC(14, 2) NOT NULL,
            salvage_value NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            useful_life_months INTEGER NOT NULL,
            depreciation_method VARCHAR(24) NOT NULL DEFAULT 'STRAIGHT_LINE',
            accumulated_depreciation NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            net_book_value NUMERIC(14, 2) NOT NULL,
            asset_account_code VARCHAR(16) NOT NULL DEFAULT '121111',
            accum_depr_account_code VARCHAR(16) NOT NULL DEFAULT '121112',
            depr_expense_account_code VARCHAR(16) NOT NULL DEFAULT '611116',
            acquisition_journal_entry_id UUID NULL,
            cost_center_id UUID NULL,
            status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
            notes VARCHAR(500) NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_fixed_assets_tenant_id_id UNIQUE (tenant_id, id),
            CONSTRAINT uq_fixed_assets_tenant_code UNIQUE (tenant_id, asset_code),
            CONSTRAINT ck_fixed_assets_category CHECK (
                asset_category IN ('EQUIPMENT', 'VEHICLE', 'WAREHOUSE_FIXTURE', 'IT_HARDWARE', 'GENERATOR', 'OTHER')
            ),
            CONSTRAINT ck_fixed_assets_currency CHECK (currency_code IN ('YER', 'USD', 'SAR')),
            CONSTRAINT ck_fixed_assets_cost_pos CHECK (acquisition_cost > 0),
            CONSTRAINT ck_fixed_assets_salvage CHECK (salvage_value >= 0 AND salvage_value <= acquisition_cost),
            CONSTRAINT ck_fixed_assets_life CHECK (useful_life_months >= 1 AND useful_life_months <= 1200),
            CONSTRAINT ck_fixed_assets_method CHECK (depreciation_method IN ('STRAIGHT_LINE')),
            CONSTRAINT ck_fixed_assets_accum CHECK (
                accumulated_depreciation >= 0 AND accumulated_depreciation <= (acquisition_cost - salvage_value)
            ),
            CONSTRAINT ck_fixed_assets_nbv CHECK (
                net_book_value >= salvage_value AND net_book_value = (acquisition_cost - accumulated_depreciation)
            ),
            CONSTRAINT ck_fixed_assets_status CHECK (status IN ('ACTIVE', 'FULLY_DEPRECIATED', 'DISPOSED')),
            CONSTRAINT ck_fixed_assets_nonblank CHECK (btrim(asset_code) <> '' AND btrim(name_ar) <> '' AND btrim(name_en) <> ''),
            CONSTRAINT fk_fixed_assets_asset_acct
                FOREIGN KEY (tenant_id, asset_account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE ON DELETE RESTRICT,
            CONSTRAINT fk_fixed_assets_accum_acct
                FOREIGN KEY (tenant_id, accum_depr_account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE ON DELETE RESTRICT,
            CONSTRAINT fk_fixed_assets_exp_acct
                FOREIGN KEY (tenant_id, depr_expense_account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE ON DELETE RESTRICT,
            CONSTRAINT fk_fixed_assets_cost_center
                FOREIGN KEY (tenant_id, cost_center_id)
                REFERENCES cost_centers(tenant_id, id)
                ON DELETE RESTRICT,
            CONSTRAINT fk_fixed_assets_acq_journal
                FOREIGN KEY (tenant_id, acquisition_journal_entry_id)
                REFERENCES accounting_journal_entries(tenant_id, id)
                ON DELETE RESTRICT
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_fixed_assets_tenant_status
        ON fixed_assets (tenant_id, status, acquisition_date)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS fixed_asset_depreciation_runs (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            asset_id UUID NOT NULL,
            period_code VARCHAR(7) NOT NULL,
            posting_date DATE NOT NULL,
            depreciation_amount NUMERIC(14, 2) NOT NULL,
            accumulated_depreciation_after NUMERIC(14, 2) NOT NULL,
            net_book_value_after NUMERIC(14, 2) NOT NULL,
            journal_entry_id UUID NOT NULL,
            posted_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_fixed_asset_depr_runs_tenant_asset_period UNIQUE (tenant_id, asset_id, period_code),
            CONSTRAINT ck_fixed_asset_depr_runs_period CHECK (period_code ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
            CONSTRAINT ck_fixed_asset_depr_runs_amt_pos CHECK (depreciation_amount > 0),
            CONSTRAINT fk_fixed_asset_depr_runs_asset
                FOREIGN KEY (tenant_id, asset_id)
                REFERENCES fixed_assets(tenant_id, id)
                ON DELETE CASCADE,
            CONSTRAINT fk_fixed_asset_depr_runs_journal
                FOREIGN KEY (tenant_id, journal_entry_id)
                REFERENCES accounting_journal_entries(tenant_id, id)
                ON DELETE RESTRICT
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_fixed_asset_depr_runs_tenant_period
        ON fixed_asset_depreciation_runs (tenant_id, period_code)
        """
    )

    # 3. IFRS 16 Lease Contracts & Monthly Interest / Principal / ROU Amortization Schedules
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS lease_contracts (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            lease_code VARCHAR(32) NOT NULL,
            name_ar VARCHAR(160) NOT NULL,
            name_en VARCHAR(160) NOT NULL,
            lessor_name VARCHAR(160) NOT NULL,
            commencement_date DATE NOT NULL,
            term_months INTEGER NOT NULL,
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            monthly_payment NUMERIC(14, 2) NOT NULL,
            annual_discount_rate_pct NUMERIC(8, 4) NOT NULL,
            initial_direct_costs NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            initial_lease_liability NUMERIC(14, 2) NOT NULL,
            initial_rou_asset NUMERIC(14, 2) NOT NULL,
            remaining_lease_liability NUMERIC(14, 2) NOT NULL,
            rou_accumulated_amortization NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            rou_net_book_value NUMERIC(14, 2) NOT NULL,
            rou_asset_account_code VARCHAR(16) NOT NULL DEFAULT '121113',
            rou_accum_amort_account_code VARCHAR(16) NOT NULL DEFAULT '121114',
            lease_liability_account_code VARCHAR(16) NOT NULL DEFAULT '221112',
            interest_expense_account_code VARCHAR(16) NOT NULL DEFAULT '611118',
            amortization_expense_account_code VARCHAR(16) NOT NULL DEFAULT '611117',
            payment_account_code VARCHAR(16) NOT NULL DEFAULT '214111',
            recognition_journal_entry_id UUID NOT NULL,
            cost_center_id UUID NULL,
            status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
            notes VARCHAR(500) NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_lease_contracts_tenant_id_id UNIQUE (tenant_id, id),
            CONSTRAINT uq_lease_contracts_tenant_code UNIQUE (tenant_id, lease_code),
            CONSTRAINT ck_lease_contracts_term CHECK (term_months >= 1 AND term_months <= 600),
            CONSTRAINT ck_lease_contracts_currency CHECK (currency_code IN ('YER', 'USD', 'SAR')),
            CONSTRAINT ck_lease_contracts_pmt_pos CHECK (monthly_payment > 0),
            CONSTRAINT ck_lease_contracts_rate CHECK (annual_discount_rate_pct >= 0 AND annual_discount_rate_pct <= 100),
            CONSTRAINT ck_lease_contracts_idc CHECK (initial_direct_costs >= 0),
            CONSTRAINT ck_lease_contracts_init_liab CHECK (initial_lease_liability > 0),
            CONSTRAINT ck_lease_contracts_init_rou CHECK (initial_rou_asset > 0),
            CONSTRAINT ck_lease_contracts_rem_liab CHECK (remaining_lease_liability >= 0),
            CONSTRAINT ck_lease_contracts_rou_accum CHECK (rou_accumulated_amortization >= 0),
            CONSTRAINT ck_lease_contracts_rou_nbv CHECK (
                rou_net_book_value >= 0 AND rou_net_book_value = (initial_rou_asset - rou_accumulated_amortization)
            ),
            CONSTRAINT ck_lease_contracts_status CHECK (status IN ('ACTIVE', 'COMPLETED', 'TERMINATED')),
            CONSTRAINT ck_lease_contracts_nonblank CHECK (
                btrim(lease_code) <> '' AND btrim(name_ar) <> '' AND btrim(name_en) <> '' AND btrim(lessor_name) <> ''
            ),
            CONSTRAINT fk_lease_contracts_rou_acct
                FOREIGN KEY (tenant_id, rou_asset_account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE ON DELETE RESTRICT,
            CONSTRAINT fk_lease_contracts_rou_accum_acct
                FOREIGN KEY (tenant_id, rou_accum_amort_account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE ON DELETE RESTRICT,
            CONSTRAINT fk_lease_contracts_liab_acct
                FOREIGN KEY (tenant_id, lease_liability_account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE ON DELETE RESTRICT,
            CONSTRAINT fk_lease_contracts_int_acct
                FOREIGN KEY (tenant_id, interest_expense_account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE ON DELETE RESTRICT,
            CONSTRAINT fk_lease_contracts_amort_acct
                FOREIGN KEY (tenant_id, amortization_expense_account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE ON DELETE RESTRICT,
            CONSTRAINT fk_lease_contracts_pmt_acct
                FOREIGN KEY (tenant_id, payment_account_code)
                REFERENCES accounting_accounts(tenant_id, code)
                ON UPDATE CASCADE ON DELETE RESTRICT,
            CONSTRAINT fk_lease_contracts_cost_center
                FOREIGN KEY (tenant_id, cost_center_id)
                REFERENCES cost_centers(tenant_id, id)
                ON DELETE RESTRICT,
            CONSTRAINT fk_lease_contracts_recog_journal
                FOREIGN KEY (tenant_id, recognition_journal_entry_id)
                REFERENCES accounting_journal_entries(tenant_id, id)
                ON DELETE RESTRICT
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_lease_contracts_tenant_status
        ON lease_contracts (tenant_id, status, commencement_date)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS lease_schedule_lines (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            lease_id UUID NOT NULL,
            installment_no INTEGER NOT NULL,
            period_code VARCHAR(7) NOT NULL,
            due_date DATE NOT NULL,
            opening_liability NUMERIC(14, 2) NOT NULL,
            payment_amount NUMERIC(14, 2) NOT NULL,
            interest_amount NUMERIC(14, 2) NOT NULL,
            principal_amount NUMERIC(14, 2) NOT NULL,
            closing_liability NUMERIC(14, 2) NOT NULL,
            rou_amortization_amount NUMERIC(14, 2) NOT NULL,
            rou_nbv_after NUMERIC(14, 2) NOT NULL,
            status VARCHAR(16) NOT NULL DEFAULT 'SCHEDULED',
            journal_entry_id UUID NULL,
            posted_at TIMESTAMPTZ NULL,
            posted_by VARCHAR(120) NULL,
            CONSTRAINT uq_lease_schedule_tenant_lease_period UNIQUE (tenant_id, lease_id, period_code),
            CONSTRAINT uq_lease_schedule_tenant_lease_inst UNIQUE (tenant_id, lease_id, installment_no),
            CONSTRAINT ck_lease_schedule_inst_pos CHECK (installment_no >= 1),
            CONSTRAINT ck_lease_schedule_period CHECK (period_code ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
            CONSTRAINT ck_lease_schedule_int_nonneg CHECK (interest_amount >= 0),
            CONSTRAINT ck_lease_schedule_prin_nonneg CHECK (principal_amount >= 0),
            CONSTRAINT ck_lease_schedule_pmt_eq CHECK (payment_amount = (interest_amount + principal_amount)),
            CONSTRAINT ck_lease_schedule_close_eq CHECK (
                closing_liability >= 0 AND closing_liability = (opening_liability - principal_amount)
            ),
            CONSTRAINT ck_lease_schedule_rou_nonneg CHECK (rou_amortization_amount >= 0 AND rou_nbv_after >= 0),
            CONSTRAINT ck_lease_schedule_status CHECK (status IN ('SCHEDULED', 'POSTED')),
            CONSTRAINT fk_lease_schedule_lease
                FOREIGN KEY (tenant_id, lease_id)
                REFERENCES lease_contracts(tenant_id, id)
                ON DELETE CASCADE,
            CONSTRAINT fk_lease_schedule_journal
                FOREIGN KEY (tenant_id, journal_entry_id)
                REFERENCES accounting_journal_entries(tenant_id, id)
                ON DELETE RESTRICT
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_lease_schedule_lines_tenant_lease_period
        ON lease_schedule_lines (tenant_id, lease_id, period_code)
        """
    )

    # 4. Keep tenant teardown trigger aligned with Phase 3 RESTRICT foreign keys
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
            DELETE FROM lease_schedule_lines WHERE tenant_id = OLD.id;
            DELETE FROM lease_contracts WHERE tenant_id = OLD.id;
            DELETE FROM fixed_asset_depreciation_runs WHERE tenant_id = OLD.id;
            DELETE FROM fixed_assets WHERE tenant_id = OLD.id;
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
    op.execute("DROP INDEX IF EXISTS ix_lease_schedule_lines_tenant_lease_period")
    op.execute("DROP TABLE IF EXISTS lease_schedule_lines")
    op.execute("DROP INDEX IF EXISTS ix_lease_contracts_tenant_status")
    op.execute("DROP TABLE IF EXISTS lease_contracts")
    op.execute("DROP INDEX IF EXISTS ix_fixed_asset_depr_runs_tenant_period")
    op.execute("DROP TABLE IF EXISTS fixed_asset_depreciation_runs")
    op.execute("DROP INDEX IF EXISTS ix_fixed_assets_tenant_status")
    op.execute("DROP TABLE IF EXISTS fixed_assets")
