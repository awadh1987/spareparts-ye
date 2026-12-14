"""Phase 3 Option B: IAS 16 fixed asset disposal & IFRS 16 lease remeasurement/termination."""

from __future__ import annotations

from alembic import op

revision: str = "20261231_0024"
down_revision: str | None = "20261230_0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. Seed COA-6 Gain/Loss on Asset Disposal & Lease Termination accounts across all existing tenants.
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
                    (t_rec.id, '400000', NULL, 1, 'Revenue', 'الإيرادات', 'revenue', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '420000', '400000', 2, 'Other Operating & FX Income', 'إيرادات تشغيلية وفروقات عملة', 'revenue', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '421000', '420000', 3, 'Core Forfeitures & Exchange Gains', 'إيرادات مصادرة Core وأرباح العملات', 'revenue', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '421100', '421000', 4, 'Other Operating Gains', 'أرباح تشغيلية أخرى', 'revenue', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '421110', '421100', 5, 'Core & FX Realization Accounts', 'حسابات مصادرة Core وفروقات الصرف', 'revenue', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '421115', '421110', 6, 'Gain on Asset Disposal & Lease Termination', 'أرباح استبعاد الأصول وإنهاء عقود الإيجار', 'revenue', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '600000', NULL, 1, 'Operating Expenses', 'المصروفات التشغيلية', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '610000', '600000', 2, 'General & Operating Expenses', 'المصروفات التشغيلية والإدارية', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '611000', '610000', 3, 'Warehouse & Branch Operating Expenses', 'مصروفات المستودعات والفروع', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '611100', '611000', 4, 'Operations & Stock Variance', 'مصروفات التشغيل وفروقات الجرد', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '611110', '611100', 5, 'Branch Operating Expenses', 'مصروفات تشغيل الفروع', 'expense', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '611119', '611110', 6, 'Loss on Asset Disposal & Lease Termination', 'خسائر استبعاد الأصول وإنهاء عقود الإيجار', 'expense', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE)
                ON CONFLICT (tenant_id, code) DO NOTHING;
            END LOOP;
        END $$;
        """
    )

    # 2. Backward-compatible disposal tracking columns on fixed_assets.
    op.execute(
        """
        ALTER TABLE fixed_assets
            ADD COLUMN IF NOT EXISTS disposed_at DATE NULL,
            ADD COLUMN IF NOT EXISTS disposal_period VARCHAR(7) NULL,
            ADD COLUMN IF NOT EXISTS disposal_proceeds NUMERIC(14, 2) NULL,
            ADD COLUMN IF NOT EXISTS disposal_gain_loss NUMERIC(14, 2) NULL,
            ADD COLUMN IF NOT EXISTS disposal_settlement_account_code VARCHAR(16) NULL,
            ADD COLUMN IF NOT EXISTS disposal_journal_entry_id UUID NULL,
            ADD COLUMN IF NOT EXISTS disposal_notes VARCHAR(500) NULL
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'ck_fixed_assets_disposal_period'
            ) THEN
                ALTER TABLE fixed_assets
                    ADD CONSTRAINT ck_fixed_assets_disposal_period
                    CHECK (disposal_period IS NULL OR disposal_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
            END IF;

            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'ck_fixed_assets_disposal_proceeds'
            ) THEN
                ALTER TABLE fixed_assets
                    ADD CONSTRAINT ck_fixed_assets_disposal_proceeds
                    CHECK (disposal_proceeds IS NULL OR disposal_proceeds >= 0);
            END IF;

            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'fk_fixed_assets_disposal_journal'
            ) THEN
                ALTER TABLE fixed_assets
                    ADD CONSTRAINT fk_fixed_assets_disposal_journal
                    FOREIGN KEY (tenant_id, disposal_journal_entry_id)
                    REFERENCES accounting_journal_entries(tenant_id, id)
                    ON DELETE RESTRICT;
            END IF;

            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'fk_fixed_assets_disposal_settle_acct'
            ) THEN
                ALTER TABLE fixed_assets
                    ADD CONSTRAINT fk_fixed_assets_disposal_settle_acct
                    FOREIGN KEY (tenant_id, disposal_settlement_account_code)
                    REFERENCES accounting_accounts(tenant_id, code)
                    ON UPDATE CASCADE ON DELETE RESTRICT;
            END IF;
        END $$;
        """
    )

    # 3. Backward-compatible remeasurement & termination columns + constraint updates on lease_contracts.
    op.execute(
        """
        ALTER TABLE lease_contracts
            ADD COLUMN IF NOT EXISTS remeasurement_count INTEGER NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS last_remeasured_at DATE NULL,
            ADD COLUMN IF NOT EXISTS last_remeasurement_journal_entry_id UUID NULL,
            ADD COLUMN IF NOT EXISTS terminated_at DATE NULL,
            ADD COLUMN IF NOT EXISTS termination_period VARCHAR(7) NULL,
            ADD COLUMN IF NOT EXISTS termination_penalty NUMERIC(14, 2) NULL,
            ADD COLUMN IF NOT EXISTS termination_gain_loss NUMERIC(14, 2) NULL,
            ADD COLUMN IF NOT EXISTS termination_journal_entry_id UUID NULL,
            ADD COLUMN IF NOT EXISTS termination_notes VARCHAR(500) NULL
        """
    )
    op.execute(
        "ALTER TABLE lease_contracts DROP CONSTRAINT IF EXISTS ck_lease_contracts_init_rou"
    )
    op.execute(
        """
        ALTER TABLE lease_contracts
            ADD CONSTRAINT ck_lease_contracts_init_rou CHECK (initial_rou_asset >= 0)
        """
    )
    op.execute(
        "ALTER TABLE lease_contracts DROP CONSTRAINT IF EXISTS ck_lease_contracts_rou_nbv"
    )
    op.execute(
        """
        ALTER TABLE lease_contracts
            ADD CONSTRAINT ck_lease_contracts_rou_nbv CHECK (
                rou_net_book_value >= 0
                AND (
                    status = 'TERMINATED'
                    OR rou_net_book_value = (initial_rou_asset - rou_accumulated_amortization)
                )
            )
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'ck_lease_contracts_term_period'
            ) THEN
                ALTER TABLE lease_contracts
                    ADD CONSTRAINT ck_lease_contracts_term_period
                    CHECK (termination_period IS NULL OR termination_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
            END IF;

            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'ck_lease_contracts_term_penalty'
            ) THEN
                ALTER TABLE lease_contracts
                    ADD CONSTRAINT ck_lease_contracts_term_penalty
                    CHECK (termination_penalty IS NULL OR termination_penalty >= 0);
            END IF;

            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'ck_lease_contracts_remeasure_cnt'
            ) THEN
                ALTER TABLE lease_contracts
                    ADD CONSTRAINT ck_lease_contracts_remeasure_cnt
                    CHECK (remeasurement_count >= 0);
            END IF;

            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'fk_lease_contracts_remeasure_journal'
            ) THEN
                ALTER TABLE lease_contracts
                    ADD CONSTRAINT fk_lease_contracts_remeasure_journal
                    FOREIGN KEY (tenant_id, last_remeasurement_journal_entry_id)
                    REFERENCES accounting_journal_entries(tenant_id, id)
                    ON DELETE RESTRICT;
            END IF;

            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'fk_lease_contracts_term_journal'
            ) THEN
                ALTER TABLE lease_contracts
                    ADD CONSTRAINT fk_lease_contracts_term_journal
                    FOREIGN KEY (tenant_id, termination_journal_entry_id)
                    REFERENCES accounting_journal_entries(tenant_id, id)
                    ON DELETE RESTRICT;
            END IF;
        END $$;
        """
    )

    # 4. Allow CANCELLED status on remaining lease_schedule_lines upon early termination.
    op.execute(
        "ALTER TABLE lease_schedule_lines DROP CONSTRAINT IF EXISTS ck_lease_schedule_status"
    )
    op.execute(
        """
        ALTER TABLE lease_schedule_lines
            ADD CONSTRAINT ck_lease_schedule_status CHECK (status IN ('SCHEDULED', 'POSTED', 'CANCELLED'))
        """
    )


def downgrade() -> None:
    op.execute(
        "ALTER TABLE lease_schedule_lines DROP CONSTRAINT IF EXISTS ck_lease_schedule_status"
    )
    op.execute(
        """
        ALTER TABLE lease_schedule_lines
            ADD CONSTRAINT ck_lease_schedule_status CHECK (status IN ('SCHEDULED', 'POSTED'))
        """
    )
    op.execute("ALTER TABLE lease_contracts DROP CONSTRAINT IF EXISTS fk_lease_contracts_term_journal")
    op.execute("ALTER TABLE lease_contracts DROP CONSTRAINT IF EXISTS fk_lease_contracts_remeasure_journal")
    op.execute("ALTER TABLE lease_contracts DROP CONSTRAINT IF EXISTS ck_lease_contracts_remeasure_cnt")
    op.execute("ALTER TABLE lease_contracts DROP CONSTRAINT IF EXISTS ck_lease_contracts_term_penalty")
    op.execute("ALTER TABLE lease_contracts DROP CONSTRAINT IF EXISTS ck_lease_contracts_term_period")
    op.execute("ALTER TABLE lease_contracts DROP CONSTRAINT IF EXISTS ck_lease_contracts_rou_nbv")
    op.execute(
        """
        ALTER TABLE lease_contracts
            ADD CONSTRAINT ck_lease_contracts_rou_nbv CHECK (
                rou_net_book_value >= 0 AND rou_net_book_value = (initial_rou_asset - rou_accumulated_amortization)
            )
        """
    )
    op.execute("ALTER TABLE lease_contracts DROP CONSTRAINT IF EXISTS ck_lease_contracts_init_rou")
    op.execute(
        """
        ALTER TABLE lease_contracts
            ADD CONSTRAINT ck_lease_contracts_init_rou CHECK (initial_rou_asset > 0)
        """
    )
    op.execute(
        """
        ALTER TABLE lease_contracts
            DROP COLUMN IF EXISTS termination_notes,
            DROP COLUMN IF EXISTS termination_journal_entry_id,
            DROP COLUMN IF EXISTS termination_gain_loss,
            DROP COLUMN IF EXISTS termination_penalty,
            DROP COLUMN IF EXISTS termination_period,
            DROP COLUMN IF EXISTS terminated_at,
            DROP COLUMN IF EXISTS last_remeasurement_journal_entry_id,
            DROP COLUMN IF EXISTS last_remeasured_at,
            DROP COLUMN IF EXISTS remeasurement_count
        """
    )
    op.execute("ALTER TABLE fixed_assets DROP CONSTRAINT IF EXISTS fk_fixed_assets_disposal_settle_acct")
    op.execute("ALTER TABLE fixed_assets DROP CONSTRAINT IF EXISTS fk_fixed_assets_disposal_journal")
    op.execute("ALTER TABLE fixed_assets DROP CONSTRAINT IF EXISTS ck_fixed_assets_disposal_proceeds")
    op.execute("ALTER TABLE fixed_assets DROP CONSTRAINT IF EXISTS ck_fixed_assets_disposal_period")
    op.execute(
        """
        ALTER TABLE fixed_assets
            DROP COLUMN IF EXISTS disposal_notes,
            DROP COLUMN IF EXISTS disposal_journal_entry_id,
            DROP COLUMN IF EXISTS disposal_settlement_account_code,
            DROP COLUMN IF EXISTS disposal_gain_loss,
            DROP COLUMN IF EXISTS disposal_proceeds,
            DROP COLUMN IF EXISTS disposal_period,
            DROP COLUMN IF EXISTS disposed_at
        """
    )
