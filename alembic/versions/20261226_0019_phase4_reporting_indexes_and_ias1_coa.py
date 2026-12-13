"""Phase 4: IAS 1 Non-Current / Drawings COA-6 accounts and high-speed reporting & drill-down indexes."""

from __future__ import annotations

from alembic import op

revision: str = "20261226_0019"
down_revision: str | None = "20261225_0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. Seed additive IAS 1 Non-Current Assets (12xxxx), Non-Current Liabilities (22xxxx),
    # and Owner Drawings (311112) in strict topological level order across all existing tenants.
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
                    (t_rec.id, '121111', '121110', 6, 'Equipment, Vehicles & Warehouse Fixtures', 'معدات ومركبات وتجهيزات المستودعات', 'asset', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '121112', '121110', 6, 'Accumulated Depreciation — PPE', 'مجمع إهلاك الممتلكات والمعدات', 'asset', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '122000', '120000', 3, 'Long-Term Deposits & Intangibles', 'ودائع وضمانات طويلة الأجل', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '122100', '122000', 4, 'Long-Term Security & Lease Deposits', 'تأمينات الإيجار والضمانات طويلة الأجل', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '122110', '122100', 5, 'Facility Security Deposits', 'ودائع تأمين المنشآت', 'asset', 'debit', 'DEBIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '122111', '122110', 6, 'Long-Term Security Deposits', 'ودائع وضمانات طويلة الأجل', 'asset', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '220000', '200000', 2, 'Non-Current Liabilities', 'الالتزامات غير المتداولة وطويلة الأجل', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '221000', '220000', 3, 'Long-Term Borrowings & Facilities', 'القروض والتسهيلات طويلة الأجل', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '221100', '221000', 4, 'Term Loans & Equipment Financing', 'قروض الأجل وتمويل المعدات', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '221110', '221100', 5, 'Long-Term Bank Facilities', 'تسهيلات بنكية طويلة الأجل', 'liability', 'credit', 'CREDIT', TRUE, TRUE, FALSE, FALSE),
                    (t_rec.id, '221111', '221110', 6, 'Long-Term Bank & Equipment Loans', 'قروض بنكية وتمويل معدات طويل الأجل', 'liability', 'credit', 'CREDIT', TRUE, TRUE, TRUE, FALSE),
                    (t_rec.id, '311112', '311110', 6, 'Owner Drawings & Distributions', 'مسحوبات وتوزيعات المالك', 'equity', 'debit', 'DEBIT', TRUE, TRUE, TRUE, FALSE)
                ON CONFLICT (tenant_id, code) DO NOTHING;
            END LOOP;
        END $$;
        """
    )

    # 2. Covering reporting & drill-down indexes
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_accounting_journal_entries_tenant_status_date "
        "ON accounting_journal_entries (tenant_id, status, entry_date, id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_accounting_journal_lines_tenant_account_entry "
        "ON accounting_journal_lines (tenant_id, account_id, journal_entry_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_accounting_journal_entries_tenant_source "
        "ON accounting_journal_entries (tenant_id, source_type, source_id)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_accounting_journal_entries_tenant_source")
    op.execute("DROP INDEX IF EXISTS ix_accounting_journal_lines_tenant_account_entry")
    op.execute("DROP INDEX IF EXISTS ix_accounting_journal_entries_tenant_status_date")
