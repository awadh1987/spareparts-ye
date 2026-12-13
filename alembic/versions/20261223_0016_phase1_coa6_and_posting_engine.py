"""Phase 1: unified COA-6 hierarchy, control-account locks, Maker-Checker SoD, and hardened DB triggers

Revision ID: 20261223_0016
Revises: 20261222_0015
Create Date: 2026-12-13 20:15:00
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "20261223_0016"
down_revision: str | None = "20261222_0015"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


LEGACY_TO_COA6_UPDATES: tuple[tuple[str, str, str, str, int, str, bool, bool], ...] = (
    # legacy, coa6, name_en, name_ar, level, parent_code, is_postable, is_control_account
    ("1000", "111111", "Cash on hand (Main Vault)", "الصندوق النقدي الرئيسي", 6, "111110", True, False),
    ("1010", "111311", "Payment clearing account", "حسابات التحصيل والمقاصة", 6, "111310", True, False),
    ("1100", "112100", "Accounts receivable control", "حساب مراقبة ذمم العملاء", 4, "112000", True, True),
    ("1200", "114100", "Merchandise inventory control", "حساب مراقبة المخزون السلعي", 4, "114000", True, True),
    ("2000", "211100", "Accounts payable control", "حساب مراقبة ذمم الموردين", 4, "211000", True, True),
    ("2100", "212000", "Customer deposits & advances control", "حساب مراقبة دفعات العملاء المقدمة", 3, "210000", True, True),
    ("3000", "311111", "Owner capital & opening equity", "رأس المال والأرصدة الافتتاحية", 6, "311110", True, False),
    ("4000", "411111", "Spare parts sales revenue", "إيرادات مبيعات قطع الغيار", 6, "411110", True, False),
    ("5000", "511111", "Cost of goods sold", "تكلفة البضاعة المباعة", 6, "511110", True, False),
    ("6000", "611111", "Operating & stock variance expenses", "المصروفات التشغيلية وتسويات المخزون", 6, "611110", True, False),
)


# Topological order (Level 1 -> Level 6) so parent_code always exists before child insert.
COA6_CANONICAL_SEEDS: tuple[tuple[str, str | None, int, str, str, str, str, bool, bool, str | None], ...] = (
    # code, parent_code, level, name_en, name_ar, category, normal_balance, is_postable, is_control_account, legacy_code
    ("100000", None, 1, "Assets", "الأصول", "asset", "debit", False, False, None),
    ("200000", None, 1, "Liabilities", "الالتزامات والخصوم", "liability", "credit", False, False, None),
    ("300000", None, 1, "Owner Equity", "حقوق الملكية", "equity", "credit", False, False, None),
    ("400000", None, 1, "Revenue", "الإيرادات", "revenue", "credit", False, False, None),
    ("500000", None, 1, "Cost of Goods Sold", "تكلفة البضاعة المباعة", "cogs", "debit", False, False, None),
    ("600000", None, 1, "Operating Expenses", "المصروفات التشغيلية", "expense", "debit", False, False, None),
    ("110000", "100000", 2, "Current Assets", "الأصول المتداولة", "asset", "debit", False, False, None),
    ("210000", "200000", 2, "Current Liabilities", "الالتزامات المتداولة", "liability", "credit", False, False, None),
    ("310000", "300000", 2, "Capital & Retained Earnings", "رأس المال والأرباح المبقاة", "equity", "credit", False, False, None),
    ("410000", "400000", 2, "Operating Sales Revenue", "إيرادات النشاط التجاري", "revenue", "credit", False, False, None),
    ("510000", "500000", 2, "Direct Cost of Sales", "التكلفة المباشرة للمبيعات", "cogs", "debit", False, False, None),
    ("610000", "600000", 2, "General & Operating Expenses", "المصروفات التشغيلية والإدارية", "expense", "debit", False, False, None),
    ("111000", "110000", 3, "Cash, Banks & E-Wallets", "النقدية والبنوك والمحافظ الإلكترونية", "asset", "debit", False, False, None),
    ("112000", "110000", 3, "Trade Accounts Receivable", "الذمم المدينة التجارية", "asset", "debit", False, False, None),
    ("114000", "110000", 3, "Spare Parts Inventory", "المخزون السلعي لقطع الغيار", "asset", "debit", False, False, None),
    ("211000", "210000", 3, "Trade Accounts Payable", "الذمم الدائنة التجارية", "liability", "credit", False, False, None),
    ("212000", "210000", 3, "Customer deposits & advances control", "حساب مراقبة دفعات العملاء المقدمة", "liability", "credit", True, True, "2100"),
    ("213000", "210000", 3, "Core deposit liability control", "حساب مراقبة تأمين القطع المرتجعة (Core)", "liability", "credit", True, True, None),
    ("214000", "210000", 3, "Accrued Operating Liabilities", "المصروفات والالتزامات المستحقة", "liability", "credit", False, False, None),
    ("311000", "310000", 3, "Paid-In Store Capital", "رأس المال المدفوع للمتجر", "equity", "credit", False, False, None),
    ("312000", "310000", 3, "Retained Earnings & Reserves", "الأرباح المبقاة والاحتياطيات", "equity", "credit", False, False, None),
    ("411000", "410000", 3, "Spare Parts & Genset Sales", "مبيعات قطع الغيار والمولدات", "revenue", "credit", False, False, None),
    ("412000", "410000", 3, "Sales Returns & Allowances", "مردودات ومسموحات المبيعات", "revenue", "credit", False, False, None),
    ("511000", "510000", 3, "Fulfilled Parts Cost of Sales", "تكلفة قطع الغيار المنصرفة", "cogs", "debit", False, False, None),
    ("611000", "610000", 3, "Warehouse & Branch Operating Expenses", "مصروفات المستودعات والفروع", "expense", "debit", False, False, None),
    ("111100", "111000", 4, "Cash Vaults", "الصناديق النقدية", "asset", "debit", False, False, None),
    ("111200", "111000", 4, "Banks & E-Wallets", "البنوك والمحافظ الإلكترونية", "asset", "debit", False, False, None),
    ("111300", "111000", 4, "Payment Clearing & Transit", "حسابات التحصيل والمقاصة", "asset", "debit", False, False, None),
    ("112100", "112000", 4, "Accounts receivable control", "حساب مراقبة ذمم العملاء", "asset", "debit", True, True, "1100"),
    ("114100", "114000", 4, "Merchandise inventory control", "حساب مراقبة المخزون السلعي", "asset", "debit", True, True, "1200"),
    ("211100", "211000", 4, "Accounts payable control", "حساب مراقبة ذمم الموردين", "liability", "credit", True, True, "2000"),
    ("214100", "214000", 4, "Accrued Operating Payables", "مستحقات المصروفات التشغيلية", "liability", "credit", False, False, None),
    ("311100", "311000", 4, "Founding Store Capital", "رأس المال التأسيسي", "equity", "credit", False, False, None),
    ("312100", "312000", 4, "Accumulated Retained Earnings", "الأرباح المحتجزة المتراكمة", "equity", "credit", False, False, None),
    ("411100", "411000", 4, "Wholesale, Workshop & Portal Sales", "مبيعات الجملة والورش وبوابة العملاء", "revenue", "credit", False, False, None),
    ("412100", "412000", 4, "Customer Sales Returns", "مرتجعات مبيعات العملاء", "revenue", "credit", False, False, None),
    ("511100", "511000", 4, "Delivered Inventory COGS", "تكلفة المخزون المسلّم للعملاء", "cogs", "debit", False, False, None),
    ("611100", "611000", 4, "Operations & Stock Variance", "مصروفات التشغيل وفروقات الجرد", "expense", "debit", False, False, None),
    ("111110", "111100", 5, "Main Branch Cash Vaults", "خزائن الفرع الرئيسي", "asset", "debit", False, False, None),
    ("111210", "111200", 5, "Commercial Banks & Mobile Wallets", "الحسابات البنكية والمحافظ", "asset", "debit", False, False, None),
    ("111310", "111300", 5, "Operational Payment Clearing", "مقاصة المدفوعات الإلكترونية", "asset", "debit", False, False, None),
    ("114110", "114100", 5, "Warehouse Merchandise Sub-Accounts", "حسابات مخزون المستودعات", "asset", "debit", False, False, None),
    ("214110", "214100", 5, "Branch Accrued Expenses", "مصروفات الفروع المستحقة", "liability", "credit", False, False, None),
    ("311110", "311100", 5, "Opening Capital Accounts", "رأس المال والأرصدة الافتتاحية", "equity", "credit", False, False, None),
    ("312110", "312100", 5, "Period Retained Earnings", "أرباح وخسائر محتجزة", "equity", "credit", False, False, None),
    ("411110", "411100", 5, "Branch Parts Sales Revenue", "إيرادات مبيعات الفروع", "revenue", "credit", False, False, None),
    ("412110", "412100", 5, "Branch Sales Returns", "مردودات مبيعات الفروع", "revenue", "credit", False, False, None),
    ("511110", "511100", 5, "Branch Cost of Goods Sold", "تكلفة البضاعة المباعة بالفروع", "cogs", "debit", False, False, None),
    ("611110", "611100", 5, "Branch Operating Expenses", "مصروفات تشغيل الفروع", "expense", "debit", False, False, None),
    ("111111", "111110", 6, "Cash on hand (Main Vault)", "الصندوق النقدي الرئيسي", "asset", "debit", True, False, "1000"),
    ("111211", "111210", 6, "Kuraimi Bank & M-Floos", "بنك الكريمي وإم فلوس", "asset", "debit", True, False, None),
    ("111212", "111210", 6, "Jawali Mobile Wallet", "محفظة جوالي الإلكترونية", "asset", "debit", True, False, None),
    ("111213", "111210", 6, "OneCash Digital Wallet", "محفظة ون كاش", "asset", "debit", True, False, None),
    ("111214", "111210", 6, "Jeeb Wallet", "محفظة جيب", "asset", "debit", True, False, None),
    ("111215", "111210", 6, "Corporate Bank Account", "الحساب البنكي التجاري", "asset", "debit", True, False, None),
    ("111311", "111310", 6, "Payment clearing account", "حسابات التحصيل والمقاصة", "asset", "debit", True, False, "1010"),
    ("114111", "114110", 6, "Inventory Valuation Variance", "تسويات تقييم المخزون", "asset", "debit", True, False, None),
    ("214111", "214110", 6, "Accrued Operating Expenses", "مصروفات تشغيلية مستحقة", "liability", "credit", True, False, None),
    ("311111", "311110", 6, "Owner capital & opening equity", "رأس المال والأرصدة الافتتاحية", "equity", "credit", True, False, "3000"),
    ("312111", "312110", 6, "Retained Earnings", "الأرباح المبقاة", "equity", "credit", True, False, None),
    ("411111", "411110", 6, "Spare parts sales revenue", "إيرادات مبيعات قطع الغيار", "revenue", "credit", True, False, "4000"),
    ("412111", "412110", 6, "Sales returns & allowances", "مردودات ومسموحات المبيعات", "revenue", "credit", True, False, None),
    ("511111", "511110", 6, "Cost of goods sold", "تكلفة البضاعة المباعة", "cogs", "debit", True, False, "5000"),
    ("611111", "611110", 6, "Operating & stock variance expenses", "المصروفات التشغيلية وتسويات المخزون", "expense", "debit", True, False, "6000"),
)


def upgrade() -> None:
    bind = op.get_bind()

    # 1. Extend accounting_accounts for unified COA-6 hierarchy and control-account enforcement.
    op.add_column("accounting_accounts", sa.Column("parent_code", sa.String(24), nullable=True))
    op.add_column(
        "accounting_accounts",
        sa.Column("level", sa.SmallInteger(), nullable=False, server_default=sa.text("6")),
    )
    op.add_column("accounting_accounts", sa.Column("account_nature", sa.String(8), nullable=True))
    op.add_column(
        "accounting_accounts",
        sa.Column("is_postable", sa.Boolean(), nullable=False, server_default=sa.text("true")),
    )
    op.add_column(
        "accounting_accounts",
        sa.Column(
            "is_control_account", sa.Boolean(), nullable=False, server_default=sa.text("false")
        ),
    )
    op.add_column("accounting_accounts", sa.Column("subledger_type", sa.String(16), nullable=True))
    op.add_column("accounting_accounts", sa.Column("partner_ref", sa.String(120), nullable=True))
    op.add_column("accounting_accounts", sa.Column("legacy_code", sa.String(24), nullable=True))

    op.execute("UPDATE accounting_accounts SET account_nature = upper(normal_balance)")
    op.alter_column("accounting_accounts", "account_nature", nullable=False)

    # Migrate legacy 4-digit default accounts in place so any referenced UUIDs remain intact.
    for old_code, new_code, name_en, name_ar, level, parent_code, is_postable, is_control in LEGACY_TO_COA6_UPDATES:
        bind.execute(
            sa.text(
                """
                UPDATE accounting_accounts AS a
                SET code = :new_code,
                    name_en = :name_en,
                    name_ar = :name_ar,
                    level = :level,
                    parent_code = :parent_code,
                    is_postable = :is_postable,
                    is_control_account = :is_control,
                    legacy_code = COALESCE(a.legacy_code, :old_code)
                WHERE a.code = :old_code
                  AND NOT EXISTS (
                      SELECT 1 FROM accounting_accounts b
                      WHERE b.tenant_id = a.tenant_id AND b.code = :new_code
                  )
                """
            ),
            {
                "old_code": old_code,
                "new_code": new_code,
                "name_en": name_en,
                "name_ar": name_ar,
                "level": level,
                "parent_code": parent_code,
                "is_postable": is_postable,
                "is_control": is_control,
            },
        )

    # Seed full COA-6 hierarchy across all existing tenants (Level 1 -> Level 6).
    tenant_ids = [row[0] for row in bind.execute(sa.text("SELECT id FROM tenants")).all()]
    for tid in tenant_ids:
        for (
            code,
            parent_code,
            level,
            name_en,
            name_ar,
            category,
            normal_balance,
            is_postable,
            is_control,
            legacy_code,
        ) in COA6_CANONICAL_SEEDS:
            bind.execute(
                sa.text(
                    """
                    INSERT INTO accounting_accounts (
                        tenant_id, code, parent_code, level, name_en, name_ar, category,
                        normal_balance, account_nature, is_system, is_active,
                        is_postable, is_control_account, legacy_code
                    )
                    VALUES (
                        :tenant_id, :code, :parent_code, :level, :name_en, :name_ar, :category,
                        :normal_balance, :account_nature, TRUE, TRUE,
                        :is_postable, :is_control, :legacy_code
                    )
                    ON CONFLICT (tenant_id, code) DO UPDATE
                    SET parent_code = COALESCE(accounting_accounts.parent_code, EXCLUDED.parent_code),
                        level = EXCLUDED.level,
                        is_postable = EXCLUDED.is_postable,
                        is_control_account = EXCLUDED.is_control_account,
                        legacy_code = COALESCE(accounting_accounts.legacy_code, EXCLUDED.legacy_code)
                    """
                ),
                {
                    "tenant_id": tid,
                    "code": code,
                    "parent_code": parent_code,
                    "level": level,
                    "name_en": name_en,
                    "name_ar": name_ar,
                    "category": category,
                    "normal_balance": normal_balance,
                    "account_nature": normal_balance.upper(),
                    "is_postable": is_postable,
                    "is_control": is_control,
                    "legacy_code": legacy_code,
                },
            )

    op.create_check_constraint(
        "ck_accounting_accounts_level",
        "accounting_accounts",
        "level BETWEEN 1 AND 6",
    )
    op.create_check_constraint(
        "ck_accounting_accounts_nature",
        "accounting_accounts",
        "account_nature IN ('DEBIT', 'CREDIT') AND lower(account_nature) = normal_balance",
    )
    op.create_check_constraint(
        "ck_accounting_accounts_coa6_code",
        "accounting_accounts",
        "code ~ '^[1-6][0-9]{5}([0-9]{2})?$'",
    )
    op.create_check_constraint(
        "ck_accounting_accounts_subledger",
        "accounting_accounts",
        "subledger_type IS NULL OR subledger_type IN ('customer', 'vendor')",
    )
    op.create_check_constraint(
        "ck_accounting_accounts_parent_root",
        "accounting_accounts",
        "(level = 1 AND parent_code IS NULL) OR (level > 1 AND parent_code IS NOT NULL)",
    )
    op.execute(
        """
        ALTER TABLE accounting_accounts
        ADD CONSTRAINT fk_accounting_accounts_parent
        FOREIGN KEY (tenant_id, parent_code)
        REFERENCES accounting_accounts(tenant_id, code)
        ON UPDATE CASCADE
        ON DELETE RESTRICT
        DEFERRABLE INITIALLY DEFERRED
        """
    )
    op.create_index(
        "ix_accounting_accounts_tenant_parent",
        "accounting_accounts",
        ["tenant_id", "parent_code"],
    )
    op.execute(
        """
        CREATE UNIQUE INDEX uq_accounting_accounts_subledger_partner
        ON accounting_accounts (tenant_id, subledger_type, partner_ref)
        WHERE subledger_type IS NOT NULL AND partner_ref IS NOT NULL
        """
    )

    # 2. Replace ON DELETE CASCADE on accounting_journal_lines -> accounting_accounts with ON DELETE RESTRICT.
    op.drop_constraint(
        "fk_accounting_journal_lines_tenant_account",
        "accounting_journal_lines",
        type_="foreignkey",
    )
    op.create_foreign_key(
        "fk_accounting_journal_lines_tenant_account",
        "accounting_journal_lines",
        "accounting_accounts",
        ["tenant_id", "account_id"],
        ["tenant_id", "id"],
        ondelete="RESTRICT",
    )

    # 3. Extend accounting_journal_entries for Maker-Checker SoD lifecycle.
    op.drop_constraint("ck_accounting_journal_status", "accounting_journal_entries", type_="check")
    op.alter_column("accounting_journal_entries", "posted_by", nullable=True)
    op.alter_column("accounting_journal_entries", "posted_at", nullable=True, server_default=None)

    op.add_column("accounting_journal_entries", sa.Column("created_by", sa.String(120), nullable=True))
    op.add_column(
        "accounting_journal_entries",
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.add_column("accounting_journal_entries", sa.Column("submitted_by", sa.String(120), nullable=True))
    op.add_column(
        "accounting_journal_entries",
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("accounting_journal_entries", sa.Column("approved_by", sa.String(120), nullable=True))
    op.add_column(
        "accounting_journal_entries",
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("accounting_journal_entries", sa.Column("rejected_by", sa.String(120), nullable=True))
    op.add_column(
        "accounting_journal_entries",
        sa.Column("rejected_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "accounting_journal_entries", sa.Column("rejection_reason", sa.String(300), nullable=True)
    )

    op.execute(
        "UPDATE accounting_journal_entries SET created_by = posted_by WHERE created_by IS NULL AND posted_by IS NOT NULL"
    )
    op.execute(
        "UPDATE accounting_journal_entries SET created_at = posted_at WHERE posted_at IS NOT NULL"
    )

    op.create_check_constraint(
        "ck_accounting_journal_status",
        "accounting_journal_entries",
        "status IN ('draft', 'pending_approval', 'posted', 'rejected')",
    )
    op.create_check_constraint(
        "ck_accounting_journal_posted_meta",
        "accounting_journal_entries",
        "status <> 'posted' OR (posted_by IS NOT NULL AND posted_at IS NOT NULL)",
    )
    op.create_check_constraint(
        "ck_accounting_journal_maker_checker",
        "accounting_journal_entries",
        "submitted_by IS NULL OR approved_by IS NULL OR submitted_by <> approved_by",
    )

    op.drop_constraint("uq_accounting_journal_source", "accounting_journal_entries", type_="unique")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_accounting_journal_source_active
        ON accounting_journal_entries (tenant_id, source_type, source_id)
        WHERE source_type IS NOT NULL AND source_id IS NOT NULL AND status <> 'rejected'
        """
    )

    # 4. Harden PostgreSQL immutability, balance verification (INSERT/UPDATE/DELETE), and clean tenant teardown.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION normalize_accounting_journal_defaults()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF NEW.status = 'posted' AND NEW.posted_at IS NULL THEN
                NEW.posted_at := now();
            END IF;
            IF NEW.status IN ('draft', 'pending_approval') THEN
                NEW.posted_by := NULL;
                NEW.posted_at := NULL;
            END IF;
            RETURN NEW;
        END;
        $$
        """
    )
    op.execute(
        "DROP TRIGGER IF EXISTS trg_accounting_journal_entries_defaults ON accounting_journal_entries"
    )
    op.execute(
        """
        CREATE TRIGGER trg_accounting_journal_entries_defaults
        BEFORE INSERT ON accounting_journal_entries
        FOR EACH ROW EXECUTE FUNCTION normalize_accounting_journal_defaults()
        """
    )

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
    op.execute(
        "DROP TRIGGER IF EXISTS trg_tenants_purge_accounting ON tenants"
    )
    op.execute(
        """
        CREATE TRIGGER trg_tenants_purge_accounting
        BEFORE DELETE ON tenants
        FOR EACH ROW EXECUTE FUNCTION purge_tenant_accounting_on_delete()
        """
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION reject_accounting_account_delete()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF COALESCE(current_setting('spmp.tenant_teardown', true), '') = OLD.tenant_id::text THEN
                RETURN OLD;
            END IF;
            IF EXISTS (
                SELECT 1 FROM accounting_journal_lines
                WHERE tenant_id = OLD.tenant_id AND account_id = OLD.id
            ) THEN
                RAISE EXCEPTION 'Accounts referenced by journal entries cannot be deleted';
            END IF;
            RETURN OLD;
        END;
        $$
        """
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION reject_accounting_journal_mutation()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        DECLARE
            parent_status text;
        BEGIN
            IF COALESCE(current_setting('spmp.tenant_teardown', true), '') = OLD.tenant_id::text THEN
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
            END IF;

            IF TG_TABLE_NAME = 'accounting_journal_entries' THEN
                IF OLD.status IN ('posted', 'rejected') THEN
                    RAISE EXCEPTION 'Posted or rejected journal records are immutable; post a reversal instead';
                END IF;
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
            END IF;

            -- accounting_journal_lines: lock lines once parent journal is posted or rejected
            SELECT status INTO parent_status
              FROM accounting_journal_entries
             WHERE tenant_id = OLD.tenant_id AND id = OLD.journal_entry_id;

            IF parent_status IN ('posted', 'rejected') THEN
                RAISE EXCEPTION 'Posted journal lines are immutable; post a reversal instead';
            END IF;
            RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
        END;
        $$
        """
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION assert_balanced_journal_by_id(tid uuid, jid uuid)
        RETURNS void
        LANGUAGE plpgsql
        AS $$
        DECLARE
            parent_status text;
            line_count integer;
            debit_total numeric(18, 2);
            credit_total numeric(18, 2);
        BEGIN
            IF tid IS NULL OR jid IS NULL THEN
                RETURN;
            END IF;
            IF COALESCE(current_setting('spmp.tenant_teardown', true), '') = tid::text THEN
                RETURN;
            END IF;
            SELECT status INTO parent_status
              FROM accounting_journal_entries
             WHERE tenant_id = tid AND id = jid;
            IF NOT FOUND OR parent_status = 'rejected' THEN
                RETURN;
            END IF;
            SELECT COUNT(*), COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0)
              INTO line_count, debit_total, credit_total
              FROM accounting_journal_lines
             WHERE tenant_id = tid AND journal_entry_id = jid;
            IF line_count < 2 OR debit_total <= 0 OR debit_total <> credit_total THEN
                RAISE EXCEPTION 'Journal entry must contain balanced debit and credit lines';
            END IF;
        END;
        $$
        """
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION assert_balanced_journal_entry_trg()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF TG_OP IN ('INSERT', 'UPDATE') THEN
                PERFORM assert_balanced_journal_by_id(NEW.tenant_id, NEW.id);
            END IF;
            IF TG_OP IN ('UPDATE', 'DELETE') THEN
                PERFORM assert_balanced_journal_by_id(OLD.tenant_id, OLD.id);
            END IF;
            RETURN NULL;
        END;
        $$
        """
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION assert_balanced_journal_line_trg()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF TG_OP IN ('INSERT', 'UPDATE') THEN
                PERFORM assert_balanced_journal_by_id(NEW.tenant_id, NEW.journal_entry_id);
            END IF;
            IF TG_OP IN ('UPDATE', 'DELETE') THEN
                PERFORM assert_balanced_journal_by_id(OLD.tenant_id, OLD.journal_entry_id);
            END IF;
            RETURN NULL;
        END;
        $$
        """
    )

    op.execute("DROP TRIGGER IF EXISTS trg_accounting_journal_entries_balanced ON accounting_journal_entries")
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_accounting_journal_entries_balanced
        AFTER INSERT OR UPDATE OR DELETE ON accounting_journal_entries
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION assert_balanced_journal_entry_trg()
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_accounting_journal_lines_balanced ON accounting_journal_lines")
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_accounting_journal_lines_balanced
        AFTER INSERT OR UPDATE OR DELETE ON accounting_journal_lines
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION assert_balanced_journal_line_trg()
        """
    )


def downgrade() -> None:
    # Phase 1 constraints and triggers should only be rolled back via snapshot restore if needed.
    op.execute("DROP TRIGGER IF EXISTS trg_accounting_journal_lines_balanced ON accounting_journal_lines")
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_accounting_journal_lines_balanced
        AFTER INSERT ON accounting_journal_lines
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION assert_balanced_accounting_journal()
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_accounting_journal_entries_balanced ON accounting_journal_entries")
    op.execute(
        """
        CREATE CONSTRAINT TRIGGER trg_accounting_journal_entries_balanced
        AFTER INSERT ON accounting_journal_entries
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION assert_balanced_accounting_journal()
        """
    )
    op.execute("DROP FUNCTION IF EXISTS assert_balanced_journal_line_trg()")
    op.execute("DROP FUNCTION IF EXISTS assert_balanced_journal_entry_trg()")
    op.execute("DROP FUNCTION IF EXISTS assert_balanced_journal_by_id(uuid, uuid)")
    op.execute("DROP TRIGGER IF EXISTS trg_accounting_journal_entries_defaults ON accounting_journal_entries")
    op.execute("DROP FUNCTION IF EXISTS normalize_accounting_journal_defaults()")
    op.execute("DROP TRIGGER IF EXISTS trg_tenants_purge_accounting ON tenants")
    op.execute("DROP FUNCTION IF EXISTS purge_tenant_accounting_on_delete()")
    op.execute("DROP INDEX IF EXISTS uq_accounting_journal_source_active")
    op.create_unique_constraint(
        "uq_accounting_journal_source",
        "accounting_journal_entries",
        ["tenant_id", "source_type", "source_id"],
    )
    op.drop_constraint("ck_accounting_journal_maker_checker", "accounting_journal_entries", type_="check")
    op.drop_constraint("ck_accounting_journal_posted_meta", "accounting_journal_entries", type_="check")
    op.drop_constraint("ck_accounting_journal_status", "accounting_journal_entries", type_="check")
    op.execute("DELETE FROM accounting_journal_entries WHERE status <> 'posted'")
    op.create_check_constraint("ck_accounting_journal_status", "accounting_journal_entries", "status = 'posted'")
    for col in (
        "rejection_reason",
        "rejected_at",
        "rejected_by",
        "approved_at",
        "approved_by",
        "submitted_at",
        "submitted_by",
        "created_at",
        "created_by",
    ):
        op.drop_column("accounting_journal_entries", col)
    op.alter_column("accounting_journal_entries", "posted_by", nullable=False)
    op.alter_column(
        "accounting_journal_entries", "posted_at", nullable=False, server_default=sa.text("now()")
    )
    op.drop_constraint(
        "fk_accounting_journal_lines_tenant_account", "accounting_journal_lines", type_="foreignkey"
    )
    op.create_foreign_key(
        "fk_accounting_journal_lines_tenant_account",
        "accounting_journal_lines",
        "accounting_accounts",
        ["tenant_id", "account_id"],
        ["tenant_id", "id"],
        ondelete="CASCADE",
    )
    op.execute("DROP INDEX IF EXISTS uq_accounting_accounts_subledger_partner")
    op.drop_index("ix_accounting_accounts_tenant_parent", table_name="accounting_accounts")
    op.drop_constraint("fk_accounting_accounts_parent", "accounting_accounts", type_="foreignkey")
    for ck in (
        "ck_accounting_accounts_parent_root",
        "ck_accounting_accounts_subledger",
        "ck_accounting_accounts_coa6_code",
        "ck_accounting_accounts_nature",
        "ck_accounting_accounts_level",
    ):
        op.drop_constraint(ck, "accounting_accounts", type_="check")
    for col in (
        "legacy_code",
        "partner_ref",
        "subledger_type",
        "is_control_account",
        "is_postable",
        "account_nature",
        "level",
        "parent_code",
    ):
        op.drop_column("accounting_accounts", col)
