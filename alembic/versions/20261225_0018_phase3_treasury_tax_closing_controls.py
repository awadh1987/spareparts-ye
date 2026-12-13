"""Phase 3: Treasury & Bank Reconciliation, Tax Engine (VAT/WHT), Fiscal Closing & Period-Lock Controls."""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision: str = "20261225_0018"
down_revision: str | None = "20261224_0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. Seed new Phase 3 COA-6 accounts across all existing tenants (topological order).
    # Note: 320000 -> 321000 -> 321100 (Retained Earnings target for Year-End P&L close),
    # 111112 Petty Cash, 111312 Cheques Under Collection, 214114 PDC Payable,
    # 115000..115112 Input VAT / WHT Receivable, 215000..215113 Output VAT / WHT Payable / VAT Clearing,
    # 421114 Bank Interest Income, 611115 Bank & Wallet Charges.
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
                    (t_rec.id, '111112', '111110', 6, 'Petty Cash Imprest Fund', 'صندوق العهدة النثرية', 'asset', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '111312', '111310', 6, 'Cheques Under Collection (PDC Receivable)', 'شيكات برسم التحصيل (مؤجلة واردة)', 'asset', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '115000', '110000', 3, 'Tax Assets & Recoverable VAT', 'الأصول الضريبية وضريبة المدخلات', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '115100', '115000', 4, 'VAT & Withholding Tax Receivables', 'ذمم ضريبة القيمة المضافة والاستقطاع', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '115110', '115100', 5, 'Recoverable Input Taxes', 'ضرائب المدخلات القابلة للاسترداد', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '115111', '115110', 6, 'Input VAT Recoverable', 'ضريبة القيمة المضافة للمدخلات (قابلة للخصم)', 'asset', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '115112', '115110', 6, 'Withholding Tax Receivable', 'ضريبة الاستقطاع المخصومة عند المنبع (عملاء)', 'asset', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '214114', '214110', 6, 'Post-Dated Cheques Payable (PDC Issued)', 'شيكات مؤجلة الدفع صادرة', 'liability', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '215000', '210000', 3, 'Tax Liabilities & Statutory Dues', 'الالتزامات الضريبية والزكوية المستحقة', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '215100', '215000', 4, 'VAT & Withholding Tax Payables', 'التزامات ضريبة القيمة المضافة والاستقطاع', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '215110', '215100', 5, 'Statutory Tax Payables', 'حسابات الضرائب المستحقة السداد', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '215111', '215110', 6, 'Output VAT Payable', 'ضريبة القيمة المضافة للمخرجات (مستحقة)', 'liability', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '215112', '215110', 6, 'Withholding Tax (WHT) Payable', 'ضريبة الاستقطاع من المنبع المستحقة (موردين)', 'liability', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '215113', '215110', 6, 'VAT Settlement & Return Clearing', 'حساب تسوية وإقرار ضريبة القيمة المضافة', 'liability', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '320000', '300000', 2, 'Retained Earnings & Statutory Reserves', 'الأرباح المبقاة والاحتياطيات النظامية', 'equity', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '321000', '320000', 3, 'Accumulated & Current Retained Earnings', 'الأرباح المبقاة المتراكمة والمرحلة', 'equity', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '321100', '321000', 4, 'Retained Earnings', 'الأرباح المبقاة', 'equity', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '421114', '421110', 6, 'Bank & Wallet Interest Income', 'إيرادات فوائد وعمولات بنكية مكتسبة', 'revenue', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '611115', '611110', 6, 'Bank, Wallet & Cheque Charges', 'عمولات ومصروفات بنكية ومحافظ إلكترونية', 'expense', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE)
                ON CONFLICT (tenant_id, code) DO NOTHING;
            END LOOP;
        END $$;
        """
    )

    # 2. P3.1 Treasury: Bank/Wallet Reconciliation, PDC/Cheque Register & Petty Cash Imprest
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS bank_reconciliation_sessions (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            account_id UUID NOT NULL,
            account_code VARCHAR(16) NOT NULL,
            statement_ref VARCHAR(80) NOT NULL,
            period_start DATE NOT NULL,
            period_end DATE NOT NULL,
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            closing_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            matched_count INTEGER NOT NULL DEFAULT 0 CHECK (matched_count >= 0),
            unmatched_count INTEGER NOT NULL DEFAULT 0 CHECK (unmatched_count >= 0),
            gl_book_balance_base NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            difference_base NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            status VARCHAR(24) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RECONCILED')),
            reconciled_by VARCHAR(120) NULL,
            reconciled_at TIMESTAMPTZ NULL,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_bank_recon_ref UNIQUE (tenant_id, account_code, statement_ref),
            CONSTRAINT ck_bank_recon_dates CHECK (period_end >= period_start),
            CONSTRAINT fk_bank_recon_tenant_account FOREIGN KEY (tenant_id, account_id)
                REFERENCES accounting_accounts(tenant_id, id) ON DELETE RESTRICT
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_bank_recon_tenant_account "
        "ON bank_reconciliation_sessions (tenant_id, account_code, period_end DESC)"
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS bank_statement_lines (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            session_id UUID NOT NULL REFERENCES bank_reconciliation_sessions(id) ON DELETE CASCADE,
            line_no INTEGER NOT NULL CHECK (line_no >= 1),
            txn_date DATE NOT NULL,
            external_ref VARCHAR(120) NULL,
            description TEXT NOT NULL DEFAULT '',
            amount NUMERIC(14, 2) NOT NULL CHECK (amount <> 0),
            match_status VARCHAR(24) NOT NULL DEFAULT 'UNMATCHED'
                CHECK (match_status IN ('UNMATCHED', 'MATCHED', 'ADJUSTMENT_POSTED')),
            matched_journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            matched_journal_line_id UUID NULL REFERENCES accounting_journal_lines(id) ON DELETE SET NULL,
            matched_by VARCHAR(120) NULL,
            matched_at TIMESTAMPTZ NULL,
            CONSTRAINT uq_bank_stmt_line_no UNIQUE (session_id, line_no)
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_bank_stmt_lines_session "
        "ON bank_statement_lines (tenant_id, session_id, match_status)"
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS treasury_cheques (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            cheque_number VARCHAR(64) NOT NULL,
            direction VARCHAR(16) NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND')),
            counterparty_type VARCHAR(16) NOT NULL CHECK (counterparty_type IN ('client', 'vendor')),
            counterparty_ref VARCHAR(120) NOT NULL,
            counterparty_account_code VARCHAR(16) NOT NULL,
            bank_account_code VARCHAR(16) NOT NULL DEFAULT '111215',
            drawer_bank_name VARCHAR(120) NOT NULL,
            issue_date DATE NOT NULL,
            maturity_date DATE NOT NULL CHECK (maturity_date >= issue_date),
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            base_currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
            base_amount NUMERIC(14, 2) NOT NULL CHECK (base_amount > 0),
            status VARCHAR(24) NOT NULL DEFAULT 'REGISTERED'
                CHECK (status IN ('REGISTERED', 'CLEARED', 'BOUNCED', 'CANCELLED')),
            order_id UUID NULL REFERENCES orders(id) ON DELETE SET NULL,
            vendor_bill_id UUID NULL REFERENCES vendor_bills(id) ON DELETE SET NULL,
            register_journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            clear_journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            bounce_journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            cleared_date DATE NULL,
            bounced_date DATE NULL,
            bounce_reason TEXT NULL,
            notes TEXT NULL,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_treasury_cheque_number UNIQUE (tenant_id, direction, drawer_bank_name, cheque_number)
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_treasury_cheques_status_maturity "
        "ON treasury_cheques (tenant_id, status, maturity_date)"
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS petty_cash_funds (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            fund_code VARCHAR(32) NOT NULL,
            name_en VARCHAR(120) NOT NULL,
            name_ar VARCHAR(120) NOT NULL,
            custodian_name VARCHAR(120) NOT NULL,
            account_code VARCHAR(16) NOT NULL DEFAULT '111112',
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            imprest_limit NUMERIC(14, 2) NOT NULL CHECK (imprest_limit > 0),
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_petty_cash_fund_code UNIQUE (tenant_id, fund_code)
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS petty_cash_vouchers (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            fund_id UUID NOT NULL REFERENCES petty_cash_funds(id) ON DELETE RESTRICT,
            voucher_number VARCHAR(40) NOT NULL,
            voucher_type VARCHAR(20) NOT NULL CHECK (voucher_type IN ('ESTABLISH', 'EXPENSE', 'REPLENISH')),
            voucher_date DATE NOT NULL,
            payee_or_source VARCHAR(160) NOT NULL,
            expense_account_code VARCHAR(16) NULL,
            funding_account_code VARCHAR(16) NULL,
            tax_code VARCHAR(32) NULL,
            subtotal_amount NUMERIC(14, 2) NOT NULL CHECK (subtotal_amount > 0),
            tax_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (tax_amount >= 0),
            total_amount NUMERIC(14, 2) NOT NULL CHECK (total_amount > 0),
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            base_total_amount NUMERIC(14, 2) NOT NULL CHECK (base_total_amount > 0),
            description VARCHAR(500) NOT NULL,
            journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE RESTRICT,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_petty_cash_voucher_number UNIQUE (tenant_id, voucher_number)
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_petty_cash_vouchers_fund_date "
        "ON petty_cash_vouchers (tenant_id, fund_id, voucher_date DESC)"
    )

    # 3. P3.2 Tax Engine (VAT & WHT): Codes, Effective-Dated Rates & Document/Line Breakdown Columns
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS tax_codes (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            code VARCHAR(32) NOT NULL,
            name_en VARCHAR(120) NOT NULL,
            name_ar VARCHAR(120) NOT NULL,
            tax_type VARCHAR(16) NOT NULL CHECK (tax_type IN ('VAT', 'WHT')),
            is_exempt BOOLEAN NOT NULL DEFAULT FALSE,
            is_zero_rated BOOLEAN NOT NULL DEFAULT FALSE,
            output_account_code VARCHAR(16) NOT NULL DEFAULT '215111',
            input_account_code VARCHAR(16) NOT NULL DEFAULT '115111',
            wht_payable_account_code VARCHAR(16) NOT NULL DEFAULT '215112',
            wht_receivable_account_code VARCHAR(16) NOT NULL DEFAULT '115112',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_tax_code UNIQUE (tenant_id, code)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS tax_code_rates (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            tax_code_id UUID NOT NULL REFERENCES tax_codes(id) ON DELETE CASCADE,
            rate_percent NUMERIC(8, 4) NOT NULL CHECK (rate_percent >= 0 AND rate_percent <= 100),
            effective_from DATE NOT NULL,
            effective_to DATE NULL CHECK (effective_to IS NULL OR effective_to >= effective_from),
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_tax_code_rate_start UNIQUE (tax_code_id, effective_from)
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_tax_code_rates_lookup "
        "ON tax_code_rates (tenant_id, tax_code_id, effective_from DESC)"
    )

    op.add_column("tenant_accounting_settings", sa.Column("default_sales_tax_code", sa.String(32), nullable=True))
    op.add_column("tenant_accounting_settings", sa.Column("default_purchase_tax_code", sa.String(32), nullable=True))

    op.add_column("portal_clients", sa.Column("tax_exempt", sa.Boolean(), nullable=False, server_default=sa.text("FALSE")))
    op.add_column("portal_clients", sa.Column("tax_exemption_reason", sa.String(240), nullable=True))
    op.add_column("portal_clients", sa.Column("tax_number", sa.String(64), nullable=True))

    op.add_column("spare_parts", sa.Column("tax_code", sa.String(32), nullable=True))
    op.add_column("spare_parts", sa.Column("tax_exempt", sa.Boolean(), nullable=False, server_default=sa.text("FALSE")))

    op.add_column("vendors", sa.Column("default_wht_code", sa.String(32), nullable=True))
    op.add_column("vendors", sa.Column("tax_exempt", sa.Boolean(), nullable=False, server_default=sa.text("FALSE")))

    op.add_column("orders", sa.Column("subtotal_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("orders", sa.Column("tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("orders", sa.Column("base_tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("orders", sa.Column("tax_code", sa.String(32), nullable=True))
    op.execute("UPDATE orders SET subtotal_amount = GREATEST(total_amount - COALESCE(core_deposit_total, 0.00), 0.00)")

    op.add_column("order_items", sa.Column("tax_code", sa.String(32), nullable=True))
    op.add_column("order_items", sa.Column("tax_rate_percent", sa.Numeric(8, 4), nullable=False, server_default=sa.text("0.0000")))
    op.add_column("order_items", sa.Column("tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))

    op.add_column("purchase_orders", sa.Column("subtotal_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("purchase_orders", sa.Column("tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("purchase_orders", sa.Column("base_tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("purchase_orders", sa.Column("tax_code", sa.String(32), nullable=True))
    op.execute("UPDATE purchase_orders SET subtotal_amount = total_amount")

    op.add_column("purchase_order_lines", sa.Column("tax_code", sa.String(32), nullable=True))
    op.add_column("purchase_order_lines", sa.Column("tax_rate_percent", sa.Numeric(8, 4), nullable=False, server_default=sa.text("0.0000")))
    op.add_column("purchase_order_lines", sa.Column("tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))

    op.add_column("vendor_bills", sa.Column("subtotal_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("vendor_bills", sa.Column("tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("vendor_bills", sa.Column("base_tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("vendor_bills", sa.Column("tax_code", sa.String(32), nullable=True))
    op.add_column("vendor_bills", sa.Column("wht_withheld_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.execute("UPDATE vendor_bills SET subtotal_amount = total_amount")

    op.add_column("vendor_bill_lines", sa.Column("tax_code", sa.String(32), nullable=True))
    op.add_column("vendor_bill_lines", sa.Column("tax_rate_percent", sa.Numeric(8, 4), nullable=False, server_default=sa.text("0.0000")))
    op.add_column("vendor_bill_lines", sa.Column("tax_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))

    op.add_column("vendor_payments", sa.Column("wht_code", sa.String(32), nullable=True))
    op.add_column("vendor_payments", sa.Column("wht_rate_percent", sa.Numeric(8, 4), nullable=False, server_default=sa.text("0.0000")))
    op.add_column("vendor_payments", sa.Column("wht_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("vendor_payments", sa.Column("base_wht_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.add_column("vendor_payments", sa.Column("net_cash_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")))
    op.execute("UPDATE vendor_payments SET net_cash_amount = amount")

    # 4. P3.3 Fiscal Years, Non-Overlapping Periods & Effective-Date Period Lock Triggers
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS fiscal_years (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            year_code VARCHAR(16) NOT NULL,
            name_en VARCHAR(120) NOT NULL,
            name_ar VARCHAR(120) NOT NULL,
            starts_on DATE NOT NULL,
            ends_on DATE NOT NULL CHECK (ends_on >= starts_on),
            status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
            retained_earnings_account_code VARCHAR(16) NOT NULL DEFAULT '321100',
            closing_journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            closed_by VARCHAR(120) NULL,
            closed_at TIMESTAMPTZ NULL,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_fiscal_year_code UNIQUE (tenant_id, year_code)
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_fiscal_years_tenant_dates "
        "ON fiscal_years (tenant_id, starts_on, ends_on)"
    )

    op.drop_constraint("ck_accounting_period_status", "accounting_periods", type_="check")
    op.create_check_constraint(
        "ck_accounting_period_status",
        "accounting_periods",
        "status IN ('open', 'locked', 'closed')",
    )
    op.add_column(
        "accounting_periods",
        sa.Column("fiscal_year_id", sa.UUID(), sa.ForeignKey("fiscal_years.id", ondelete="SET NULL"), nullable=True),
    )
    op.add_column("accounting_periods", sa.Column("period_code", sa.String(16), nullable=True))
    op.create_check_constraint(
        "ck_accounting_period_code_format",
        "accounting_periods",
        "period_code IS NULL OR period_code ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'",
    )
    op.add_column("accounting_periods", sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("accounting_periods", sa.Column("closed_by", sa.String(120), nullable=True))
    op.add_column("accounting_periods", sa.Column("reopened_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("accounting_periods", sa.Column("reopened_by", sa.String(120), nullable=True))
    op.add_column("accounting_periods", sa.Column("reopen_reason", sa.Text(), nullable=True))

    # Non-overlapping period & fiscal-year triggers (ERRCODE 23P01, zero superuser extension required)
    op.execute(
        """
        CREATE OR REPLACE FUNCTION reject_overlapping_accounting_periods()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            PERFORM pg_advisory_xact_lock(hashtextextended('ap_overlap:' || NEW.tenant_id::text, 0));
            IF EXISTS (
                SELECT 1
                FROM accounting_periods p
                WHERE p.tenant_id = NEW.tenant_id
                  AND p.id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
                  AND daterange(p.starts_on, p.ends_on, '[]') && daterange(NEW.starts_on, NEW.ends_on, '[]')
            ) THEN
                RAISE EXCEPTION 'Overlapping accounting period ranges are forbidden for the same tenant'
                    USING ERRCODE = '23P01';
            END IF;
            IF NEW.period_code IS NULL AND to_char(NEW.starts_on, 'YYYY-MM') = to_char(NEW.ends_on, 'YYYY-MM') THEN
                NEW.period_code := to_char(NEW.starts_on, 'YYYY-MM');
            END IF;
            RETURN NEW;
        END;
        $$
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_accounting_periods_no_overlap ON accounting_periods")
    op.execute(
        """
        CREATE TRIGGER trg_accounting_periods_no_overlap
        BEFORE INSERT OR UPDATE ON accounting_periods
        FOR EACH ROW
        EXECUTE FUNCTION reject_overlapping_accounting_periods()
        """
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION reject_overlapping_fiscal_years()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            PERFORM pg_advisory_xact_lock(hashtextextended('fy_overlap:' || NEW.tenant_id::text, 0));
            IF EXISTS (
                SELECT 1
                FROM fiscal_years fy
                WHERE fy.tenant_id = NEW.tenant_id
                  AND fy.id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
                  AND daterange(fy.starts_on, fy.ends_on, '[]') && daterange(NEW.starts_on, NEW.ends_on, '[]')
            ) THEN
                RAISE EXCEPTION 'Overlapping fiscal years are forbidden for the same tenant'
                    USING ERRCODE = '23P01';
            END IF;
            RETURN NEW;
        END;
        $$
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_fiscal_years_no_overlap ON fiscal_years")
    op.execute(
        """
        CREATE TRIGGER trg_fiscal_years_no_overlap
        BEFORE INSERT OR UPDATE ON fiscal_years
        FOR EACH ROW
        EXECUTE FUNCTION reject_overlapping_fiscal_years()
        """
    )

    # Journal period_code & effective date alignment
    op.add_column("accounting_journal_entries", sa.Column("period_code", sa.String(16), nullable=True))
    op.execute("UPDATE accounting_journal_entries SET period_code = to_char(entry_date, 'YYYY-MM') WHERE period_code IS NULL")
    op.create_check_constraint(
        "ck_accounting_journal_period_matches_date",
        "accounting_journal_entries",
        "period_code IS NULL OR period_code = to_char(entry_date, 'YYYY-MM')",
    )

    # Operational effective accounting/movement dates so DB triggers never trust wall-clock CURRENT_DATE on backdated mutations
    op.add_column("orders", sa.Column("accounting_date", sa.Date(), nullable=False, server_default=sa.text("CURRENT_DATE")))
    op.execute("UPDATE orders SET accounting_date = COALESCE((invoiced_at AT TIME ZONE 'UTC')::date, (created_at AT TIME ZONE 'UTC')::date)")

    op.add_column("payment_transactions", sa.Column("accounting_date", sa.Date(), nullable=False, server_default=sa.text("CURRENT_DATE")))
    op.execute("UPDATE payment_transactions SET accounting_date = COALESCE((settled_at AT TIME ZONE 'UTC')::date, (created_at AT TIME ZONE 'UTC')::date)")

    op.add_column("stock_movements", sa.Column("movement_date", sa.Date(), nullable=False, server_default=sa.text("CURRENT_DATE")))
    op.execute("UPDATE stock_movements SET movement_date = (created_at AT TIME ZONE 'UTC')::date")

    op.add_column("rma_cases", sa.Column("accounting_date", sa.Date(), nullable=False, server_default=sa.text("CURRENT_DATE")))
    op.execute("UPDATE rma_cases SET accounting_date = COALESCE((resolved_at AT TIME ZONE 'UTC')::date, (created_at AT TIME ZONE 'UTC')::date)")

    op.add_column("core_deposit_records", sa.Column("accounting_date", sa.Date(), nullable=False, server_default=sa.text("CURRENT_DATE")))
    op.execute("UPDATE core_deposit_records SET accounting_date = COALESCE((resolved_at AT TIME ZONE 'UTC')::date, (created_at AT TIME ZONE 'UTC')::date)")

    # Centralized DB period-lock helper checking global lock date, locked/closed periods, and closed fiscal years
    op.execute(
        """
        CREATE OR REPLACE FUNCTION assert_tenant_date_in_open_period(
            p_tenant_id uuid,
            p_effective_date date,
            p_table_name text
        )
        RETURNS void
        LANGUAGE plpgsql
        AS $$
        DECLARE
            v_lock_date date;
        BEGIN
            IF p_tenant_id IS NULL OR p_effective_date IS NULL THEN
                RETURN;
            END IF;
            IF COALESCE(current_setting('spmp.tenant_teardown', true), '') = p_tenant_id::text THEN
                RETURN;
            END IF;
            SELECT period_lock_date INTO v_lock_date
              FROM tenant_accounting_settings
             WHERE tenant_id = p_tenant_id;
            IF FOUND AND v_lock_date IS NOT NULL AND p_effective_date <= v_lock_date THEN
                RAISE EXCEPTION 'Period lock active through % blocks % mutation on %',
                    v_lock_date, p_table_name, p_effective_date
                    USING ERRCODE = '55000';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM accounting_periods ap
                WHERE ap.tenant_id = p_tenant_id
                  AND ap.starts_on <= p_effective_date
                  AND ap.ends_on >= p_effective_date
                  AND ap.status IN ('locked', 'closed')
            ) THEN
                RAISE EXCEPTION 'Accounting period is locked or closed for date % on %',
                    p_effective_date, p_table_name
                    USING ERRCODE = '55000';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM fiscal_years fy
                WHERE fy.tenant_id = p_tenant_id
                  AND fy.starts_on <= p_effective_date
                  AND fy.ends_on >= p_effective_date
                  AND fy.status = 'closed'
            ) THEN
                RAISE EXCEPTION 'Fiscal year is closed for date % on %',
                    p_effective_date, p_table_name
                    USING ERRCODE = '55000';
            END IF;
        END;
        $$
        """
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION trg_enforce_period_lock()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        DECLARE
            v_tid uuid;
            v_date date;
            v_old_date date;
        BEGIN
            IF TG_OP = 'DELETE' THEN
                v_tid := OLD.tenant_id;
            ELSE
                v_tid := NEW.tenant_id;
            END IF;

            IF v_tid IS NOT NULL AND COALESCE(current_setting('spmp.tenant_teardown', true), '') = v_tid::text THEN
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
            END IF;

            IF TG_TABLE_NAME = 'accounting_journal_entries' THEN
                IF TG_OP IN ('INSERT', 'UPDATE') THEN
                    IF NEW.period_code IS NOT NULL AND NEW.period_code <> to_char(NEW.entry_date, 'YYYY-MM') THEN
                        RAISE EXCEPTION 'period_code % does not match entry_date %', NEW.period_code, NEW.entry_date
                            USING ERRCODE = '55000';
                    END IF;
                    NEW.period_code := to_char(NEW.entry_date, 'YYYY-MM');
                    IF TG_OP = 'INSERT'
                       AND COALESCE(NEW.source_type, '') = 'year_end_close'
                       AND COALESCE(current_setting('spmp.year_end_close_fy', true), '') = COALESCE(NEW.source_id, '')
                    THEN
                        IF EXISTS (
                            SELECT 1 FROM fiscal_years fy
                            WHERE fy.tenant_id = NEW.tenant_id
                              AND fy.starts_on <= NEW.entry_date
                              AND fy.ends_on >= NEW.entry_date
                              AND fy.status = 'closed'
                        ) THEN
                            RAISE EXCEPTION 'Fiscal year is closed for date % on %',
                                NEW.entry_date, TG_TABLE_NAME
                                USING ERRCODE = '55000';
                        END IF;
                    ELSE
                        PERFORM assert_tenant_date_in_open_period(NEW.tenant_id, NEW.entry_date, TG_TABLE_NAME);
                    END IF;
                END IF;
                IF TG_OP IN ('UPDATE', 'DELETE') THEN
                    PERFORM assert_tenant_date_in_open_period(OLD.tenant_id, OLD.entry_date, TG_TABLE_NAME);
                END IF;
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'goods_receipt_notes' THEN
                v_date := CASE WHEN TG_OP = 'DELETE' THEN OLD.receipt_date ELSE NEW.receipt_date END;
                PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                IF TG_OP = 'UPDATE' AND OLD.receipt_date IS DISTINCT FROM NEW.receipt_date THEN
                    PERFORM assert_tenant_date_in_open_period(OLD.tenant_id, OLD.receipt_date, TG_TABLE_NAME);
                END IF;
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'vendor_bills' THEN
                IF TG_OP IN ('INSERT', 'DELETE') THEN
                    v_date := CASE WHEN TG_OP = 'DELETE' THEN OLD.bill_date ELSE NEW.bill_date END;
                    PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                ELSIF TG_OP = 'UPDATE' THEN
                    -- Allow settlement/credit tracking updates initiated by open-period payments/memos,
                    -- while locking bill header amounts/dates if bill_date sits in a closed period.
                    IF (
                        OLD.bill_date IS DISTINCT FROM NEW.bill_date
                        OR OLD.total_amount IS DISTINCT FROM NEW.total_amount
                        OR OLD.base_total_amount IS DISTINCT FROM NEW.base_total_amount
                        OR OLD.subtotal_amount IS DISTINCT FROM NEW.subtotal_amount
                        OR OLD.tax_amount IS DISTINCT FROM NEW.tax_amount
                        OR OLD.vendor_id IS DISTINCT FROM NEW.vendor_id
                    ) THEN
                        PERFORM assert_tenant_date_in_open_period(OLD.tenant_id, OLD.bill_date, TG_TABLE_NAME);
                        PERFORM assert_tenant_date_in_open_period(NEW.tenant_id, NEW.bill_date, TG_TABLE_NAME);
                    END IF;
                END IF;
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'vendor_memos' THEN
                v_date := CASE WHEN TG_OP = 'DELETE' THEN OLD.memo_date ELSE NEW.memo_date END;
                PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'vendor_payments' THEN
                v_date := CASE WHEN TG_OP = 'DELETE' THEN OLD.payment_date ELSE NEW.payment_date END;
                PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'stock_movements' THEN
                v_date := CASE WHEN TG_OP = 'DELETE' THEN OLD.movement_date ELSE NEW.movement_date END;
                PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                IF TG_OP = 'UPDATE' AND OLD.movement_date IS DISTINCT FROM NEW.movement_date THEN
                    PERFORM assert_tenant_date_in_open_period(OLD.tenant_id, OLD.movement_date, TG_TABLE_NAME);
                END IF;
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'orders' THEN
                IF TG_OP = 'INSERT' THEN
                    PERFORM assert_tenant_date_in_open_period(NEW.tenant_id, COALESCE((NEW.invoiced_at AT TIME ZONE 'UTC')::date, NEW.accounting_date), TG_TABLE_NAME);
                ELSIF TG_OP = 'DELETE' THEN
                    PERFORM assert_tenant_date_in_open_period(OLD.tenant_id, COALESCE((OLD.invoiced_at AT TIME ZONE 'UTC')::date, OLD.accounting_date), TG_TABLE_NAME);
                ELSE
                    IF OLD.invoiced_at IS NOT NULL AND (
                        OLD.total_amount IS DISTINCT FROM NEW.total_amount
                        OR OLD.subtotal_amount IS DISTINCT FROM NEW.subtotal_amount
                        OR OLD.tax_amount IS DISTINCT FROM NEW.tax_amount
                        OR OLD.currency IS DISTINCT FROM NEW.currency
                        OR OLD.status::text IS DISTINCT FROM NEW.status::text
                        OR OLD.invoiced_at IS DISTINCT FROM NEW.invoiced_at
                    ) THEN
                        PERFORM assert_tenant_date_in_open_period(OLD.tenant_id, (OLD.invoiced_at AT TIME ZONE 'UTC')::date, TG_TABLE_NAME);
                    END IF;
                    IF (
                        NEW.invoiced_at IS DISTINCT FROM OLD.invoiced_at
                        OR NEW.accounting_date IS DISTINCT FROM OLD.accounting_date
                        OR NEW.status::text IS DISTINCT FROM OLD.status::text
                        OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
                        OR NEW.subtotal_amount IS DISTINCT FROM OLD.subtotal_amount
                        OR NEW.tax_amount IS DISTINCT FROM OLD.tax_amount
                    ) THEN
                        PERFORM assert_tenant_date_in_open_period(NEW.tenant_id, COALESCE((NEW.invoiced_at AT TIME ZONE 'UTC')::date, NEW.accounting_date), TG_TABLE_NAME);
                    END IF;
                END IF;
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'payment_transactions' THEN
                v_date := CASE
                    WHEN TG_OP = 'DELETE' THEN COALESCE((OLD.settled_at AT TIME ZONE 'UTC')::date, OLD.accounting_date)
                    ELSE COALESCE((NEW.settled_at AT TIME ZONE 'UTC')::date, NEW.accounting_date)
                END;
                PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                IF TG_OP = 'UPDATE' AND OLD.settled_at IS NOT NULL THEN
                    v_old_date := (OLD.settled_at AT TIME ZONE 'UTC')::date;
                    PERFORM assert_tenant_date_in_open_period(OLD.tenant_id, v_old_date, TG_TABLE_NAME);
                END IF;
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'rma_cases' THEN
                v_date := CASE
                    WHEN TG_OP = 'DELETE' THEN COALESCE((OLD.resolved_at AT TIME ZONE 'UTC')::date, OLD.accounting_date)
                    ELSE COALESCE((NEW.resolved_at AT TIME ZONE 'UTC')::date, (NEW.inspected_at AT TIME ZONE 'UTC')::date, NEW.accounting_date)
                END;
                PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                IF TG_OP = 'UPDATE' AND OLD.resolved_at IS NOT NULL THEN
                    PERFORM assert_tenant_date_in_open_period(OLD.tenant_id, (OLD.resolved_at AT TIME ZONE 'UTC')::date, TG_TABLE_NAME);
                END IF;
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'core_deposit_records' THEN
                v_date := CASE
                    WHEN TG_OP = 'DELETE' THEN OLD.accounting_date
                    WHEN TG_OP = 'INSERT' THEN NEW.accounting_date
                    ELSE COALESCE((NEW.resolved_at AT TIME ZONE 'UTC')::date, (NEW.forfeited_at AT TIME ZONE 'UTC')::date, NEW.accounting_date)
                END;
                PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'treasury_cheques' THEN
                IF TG_OP IN ('INSERT', 'DELETE') THEN
                    v_date := CASE WHEN TG_OP = 'DELETE' THEN OLD.issue_date ELSE NEW.issue_date END;
                    PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                ELSE
                    v_date := CASE
                        WHEN NEW.status = 'CLEARED' THEN COALESCE(NEW.cleared_date, CURRENT_DATE)
                        WHEN NEW.status = 'BOUNCED' THEN COALESCE(NEW.bounced_date, CURRENT_DATE)
                        ELSE NEW.issue_date
                    END;
                    PERFORM assert_tenant_date_in_open_period(NEW.tenant_id, v_date, TG_TABLE_NAME);
                    IF OLD.amount IS DISTINCT FROM NEW.amount OR OLD.issue_date IS DISTINCT FROM NEW.issue_date THEN
                        PERFORM assert_tenant_date_in_open_period(OLD.tenant_id, OLD.issue_date, TG_TABLE_NAME);
                    END IF;
                END IF;
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

            ELSIF TG_TABLE_NAME = 'petty_cash_vouchers' THEN
                v_date := CASE WHEN TG_OP = 'DELETE' THEN OLD.voucher_date ELSE NEW.voucher_date END;
                PERFORM assert_tenant_date_in_open_period(v_tid, v_date, TG_TABLE_NAME);
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
            END IF;

            RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
        END;
        $$
        """
    )

    for tbl in (
        "accounting_journal_entries",
        "goods_receipt_notes",
        "vendor_bills",
        "vendor_memos",
        "vendor_payments",
        "stock_movements",
        "orders",
        "payment_transactions",
        "rma_cases",
        "core_deposit_records",
        "treasury_cheques",
        "petty_cash_vouchers",
    ):
        op.execute(f"DROP TRIGGER IF EXISTS trg_enforce_period_lock ON {tbl}")
        op.execute(
            f"""
            CREATE TRIGGER trg_enforce_period_lock
            BEFORE INSERT OR UPDATE OR DELETE ON {tbl}
            FOR EACH ROW
            EXECUTE FUNCTION trg_enforce_period_lock()
            """
        )

    # Governance Maker-Checker DB CHECK constraint + append-only audit log immutability
    op.create_check_constraint(
        "ck_governance_requests_maker_checker",
        "governance_requests",
        "reviewed_by IS NULL OR reviewed_by <> submitted_by",
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION reject_audit_log_mutation()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF OLD.tenant_id IS NOT NULL
               AND COALESCE(current_setting('spmp.tenant_teardown', true), '') = OLD.tenant_id::text THEN
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
            END IF;
            RAISE EXCEPTION 'Audit log table % is strictly append-only and immutable', TG_TABLE_NAME
                USING ERRCODE = '55000';
        END;
        $$
        """
    )
    for audit_tbl in ("governance_audit_log", "payment_events"):
        op.execute(f"DROP TRIGGER IF EXISTS trg_{audit_tbl}_immutable ON {audit_tbl}")
        op.execute(
            f"""
            CREATE TRIGGER trg_{audit_tbl}_immutable
            BEFORE UPDATE OR DELETE ON {audit_tbl}
            FOR EACH ROW
            EXECUTE FUNCTION reject_audit_log_mutation()
            """
        )

    # Extend purge_tenant_accounting_on_delete to clean Phase 3 tables safely on tenant teardown
    op.execute(
        """
        CREATE OR REPLACE FUNCTION purge_tenant_accounting_on_delete()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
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
        $$
        """
    )


def downgrade() -> None:
    for audit_tbl in ("governance_audit_log", "payment_events"):
        op.execute(f"DROP TRIGGER IF EXISTS trg_{audit_tbl}_immutable ON {audit_tbl}")
    op.execute("DROP FUNCTION IF EXISTS reject_audit_log_mutation()")
    op.drop_constraint("ck_governance_requests_maker_checker", "governance_requests", type_="check")

    for tbl in (
        "accounting_journal_entries",
        "goods_receipt_notes",
        "vendor_bills",
        "vendor_memos",
        "vendor_payments",
        "stock_movements",
        "orders",
        "payment_transactions",
        "rma_cases",
        "core_deposit_records",
        "treasury_cheques",
        "petty_cash_vouchers",
    ):
        op.execute(f"DROP TRIGGER IF EXISTS trg_enforce_period_lock ON {tbl}")
    op.execute("DROP FUNCTION IF EXISTS trg_enforce_period_lock()")
    op.execute("DROP FUNCTION IF EXISTS assert_tenant_date_in_open_period(uuid, date, text)")

    op.drop_column("core_deposit_records", "accounting_date")
    op.drop_column("rma_cases", "accounting_date")
    op.drop_column("stock_movements", "movement_date")
    op.drop_column("payment_transactions", "accounting_date")
    op.drop_column("orders", "accounting_date")

    op.drop_constraint("ck_accounting_journal_period_matches_date", "accounting_journal_entries", type_="check")
    op.drop_column("accounting_journal_entries", "period_code")

    op.execute("DROP TRIGGER IF EXISTS trg_fiscal_years_no_overlap ON fiscal_years")
    op.execute("DROP FUNCTION IF EXISTS reject_overlapping_fiscal_years()")
    op.execute("DROP TRIGGER IF EXISTS trg_accounting_periods_no_overlap ON accounting_periods")
    op.execute("DROP FUNCTION IF EXISTS reject_overlapping_accounting_periods()")

    op.drop_column("accounting_periods", "reopen_reason")
    op.drop_column("accounting_periods", "reopened_by")
    op.drop_column("accounting_periods", "reopened_at")
    op.drop_column("accounting_periods", "closed_by")
    op.drop_column("accounting_periods", "closed_at")
    op.drop_constraint("ck_accounting_period_code_format", "accounting_periods", type_="check")
    op.drop_column("accounting_periods", "period_code")
    op.drop_column("accounting_periods", "fiscal_year_id")
    op.drop_constraint("ck_accounting_period_status", "accounting_periods", type_="check")
    op.create_check_constraint(
        "ck_accounting_period_status",
        "accounting_periods",
        "status IN ('open', 'locked')",
    )

    op.execute("DROP TABLE IF EXISTS fiscal_years")

    op.drop_column("vendor_payments", "net_cash_amount")
    op.drop_column("vendor_payments", "base_wht_amount")
    op.drop_column("vendor_payments", "wht_amount")
    op.drop_column("vendor_payments", "wht_rate_percent")
    op.drop_column("vendor_payments", "wht_code")

    op.drop_column("vendor_bill_lines", "tax_amount")
    op.drop_column("vendor_bill_lines", "tax_rate_percent")
    op.drop_column("vendor_bill_lines", "tax_code")

    op.drop_column("vendor_bills", "wht_withheld_amount")
    op.drop_column("vendor_bills", "tax_code")
    op.drop_column("vendor_bills", "base_tax_amount")
    op.drop_column("vendor_bills", "tax_amount")
    op.drop_column("vendor_bills", "subtotal_amount")

    op.drop_column("purchase_order_lines", "tax_amount")
    op.drop_column("purchase_order_lines", "tax_rate_percent")
    op.drop_column("purchase_order_lines", "tax_code")

    op.drop_column("purchase_orders", "tax_code")
    op.drop_column("purchase_orders", "base_tax_amount")
    op.drop_column("purchase_orders", "tax_amount")
    op.drop_column("purchase_orders", "subtotal_amount")

    op.drop_column("order_items", "tax_amount")
    op.drop_column("order_items", "tax_rate_percent")
    op.drop_column("order_items", "tax_code")

    op.drop_column("orders", "tax_code")
    op.drop_column("orders", "base_tax_amount")
    op.drop_column("orders", "tax_amount")
    op.drop_column("orders", "subtotal_amount")

    op.drop_column("vendors", "tax_exempt")
    op.drop_column("vendors", "default_wht_code")
    op.drop_column("spare_parts", "tax_exempt")
    op.drop_column("spare_parts", "tax_code")
    op.drop_column("portal_clients", "tax_number")
    op.drop_column("portal_clients", "tax_exemption_reason")
    op.drop_column("portal_clients", "tax_exempt")
    op.drop_column("tenant_accounting_settings", "default_purchase_tax_code")
    op.drop_column("tenant_accounting_settings", "default_sales_tax_code")

    op.execute("DROP TABLE IF EXISTS tax_code_rates")
    op.execute("DROP TABLE IF EXISTS tax_codes")
    op.execute("DROP TABLE IF EXISTS petty_cash_vouchers")
    op.execute("DROP TABLE IF EXISTS petty_cash_funds")
    op.execute("DROP TABLE IF EXISTS treasury_cheques")
    op.execute("DROP TABLE IF EXISTS bank_statement_lines")
    op.execute("DROP TABLE IF EXISTS bank_reconciliation_sessions")
