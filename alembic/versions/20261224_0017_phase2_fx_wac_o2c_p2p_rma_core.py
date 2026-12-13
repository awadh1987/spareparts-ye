"""Phase 2: IAS 21 multi-currency FX snapshots, IAS 2 perpetual WAC & 4-bucket stock, O2C/P2P subledgers, RMA, and qty-scaled core deposits

Revision ID: 20261224_0017
Revises: 20261223_0016
Create Date: 2026-12-13 21:20:00
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_0017"
down_revision: str | None = "20261223_0016"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


COA6_PHASE2_SEEDS: tuple[tuple[str, str | None, int, str, str, str, str, bool, bool], ...] = (
    # code, parent_code, level, name_en, name_ar, category, normal_balance, is_postable, is_control_account
    ("112200", "112000", 4, "Warranty & Claims Receivables", "ذمم مطالبات الضمان والتعويضات", "asset", "debit", False, False),
    ("112210", "112200", 5, "Supplier Warranty Claims", "مطالبات ضمان الموردين", "asset", "debit", False, False),
    ("112211", "112210", 6, "Supplier Warranty Claims Receivable", "مطالبات ضمان الموردين المدينة", "asset", "debit", True, False),
    ("214112", "214110", 6, "Goods Received Not Invoiced (GRNI) Control", "حساب مراقبة بضاعة مستلمة غير مفوترة (GRNI)", "liability", "credit", True, True),
    ("214113", "214110", 6, "Accrued Freight, Customs & Landed Cost Clearing", "مقاصة الشحن والجمارك والتكاليف المضافة", "liability", "credit", True, False),
    ("420000", "400000", 2, "Other Operating & FX Income", "إيرادات تشغيلية وفروقات عملة", "revenue", "credit", False, False),
    ("421000", "420000", 3, "Core Forfeitures & Exchange Gains", "إيرادات مصادرة Core وأرباح العملات", "revenue", "credit", False, False),
    ("421100", "421000", 4, "Other Operating Gains", "أرباح تشغيلية أخرى", "revenue", "credit", False, False),
    ("421110", "421100", 5, "Core & FX Realization Accounts", "حسابات مصادرة Core وفروقات الصرف", "revenue", "credit", False, False),
    ("421111", "421110", 6, "Forfeited Core Deposit Income", "إيرادات مصادرة تأمين القطع المرتجعة (Core)", "revenue", "credit", True, False),
    ("421112", "421110", 6, "Realized FX Gain", "أرباح فروقات العملة المحققة", "revenue", "credit", True, False),
    ("421113", "421110", 6, "Unrealized FX Revaluation Gain", "أرباح إعادة تقييم العملات غير المحققة", "revenue", "credit", True, False),
    ("511112", "511110", 6, "Purchase Price Variance (PPV)", "فروقات أسعار الشراء (3-Way Match)", "cogs", "debit", True, False),
    ("611112", "611110", 6, "Damaged / Scrap & Warranty Loss Expense", "خسائر التالف والمرتجعات غير الصالحة للبيع", "expense", "debit", True, False),
    ("611113", "611110", 6, "Realized FX Loss", "خسائر فروقات العملة المحققة", "expense", "debit", True, False),
    ("611114", "611110", 6, "Unrealized FX Revaluation Loss", "خسائر إعادة تقييم العملات غير المحققة", "expense", "debit", True, False),
)


def upgrade() -> None:
    bind = op.get_bind()

    # 1. Extend COA-6 across all existing tenants for GRNI control, FX gain/loss, warranty claims, and core forfeiture.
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
        ) in COA6_PHASE2_SEEDS:
            bind.execute(
                sa.text(
                    """
                    INSERT INTO accounting_accounts (
                        tenant_id, code, parent_code, level, name_en, name_ar, category,
                        normal_balance, account_nature, is_system, is_active,
                        is_postable, is_control_account
                    )
                    VALUES (
                        :tenant_id, :code, :parent_code, :level, :name_en, :name_ar, :category,
                        :normal_balance, :account_nature, TRUE, TRUE,
                        :is_postable, :is_control
                    )
                    ON CONFLICT (tenant_id, code) DO UPDATE
                    SET parent_code = COALESCE(accounting_accounts.parent_code, EXCLUDED.parent_code),
                        level = EXCLUDED.level,
                        is_postable = EXCLUDED.is_postable,
                        is_control_account = EXCLUDED.is_control_account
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
                },
            )

    # 2. IAS 21 FX rates ledger & revaluation runs.
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS fx_rates (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NULL REFERENCES tenants(id) ON DELETE CASCADE,
            from_currency VARCHAR(8) NOT NULL,
            to_currency VARCHAR(8) NOT NULL,
            rate NUMERIC(18, 8) NOT NULL,
            effective_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            source VARCHAR(80) NOT NULL DEFAULT 'manual_spot',
            created_by VARCHAR(120) NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_fx_rates_currencies CHECK (
                from_currency IN ('YER', 'USD', 'SAR')
                AND to_currency IN ('YER', 'USD', 'SAR')
                AND from_currency <> to_currency
            ),
            CONSTRAINT ck_fx_rates_positive CHECK (rate > 0)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_fx_rates_lookup
        ON fx_rates (tenant_id, from_currency, to_currency, effective_at DESC)
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION reject_fx_rate_mutation()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF OLD.tenant_id IS NOT NULL
               AND COALESCE(current_setting('spmp.tenant_teardown', true), '') = OLD.tenant_id::text THEN
                RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
            END IF;
            RAISE EXCEPTION 'FX rate history rows are append-only and immutable';
        END;
        $$
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_fx_rates_immutable ON fx_rates")
    op.execute(
        """
        CREATE TRIGGER trg_fx_rates_immutable
        BEFORE UPDATE OR DELETE ON fx_rates
        FOR EACH ROW EXECUTE FUNCTION reject_fx_rate_mutation()
        """
    )
    # Seed baseline global spot FX rates idempotently if missing.
    op.execute(
        """
        INSERT INTO fx_rates (tenant_id, from_currency, to_currency, rate, effective_at, source, created_by)
        SELECT NULL, v.from_curr, v.to_curr, v.rate_val, '2020-01-01T00:00:00Z'::timestamptz, 'platform_bootstrap_spot', 'system'
        FROM (
            VALUES
                ('USD', 'YER', 535.00000000::numeric(18,8)),
                ('YER', 'USD', 0.00186916::numeric(18,8)),
                ('SAR', 'YER', 142.00000000::numeric(18,8)),
                ('YER', 'SAR', 0.00704225::numeric(18,8)),
                ('USD', 'SAR', 3.76760563::numeric(18,8)),
                ('SAR', 'USD', 0.26542056::numeric(18,8))
        ) AS v(from_curr, to_curr, rate_val)
        WHERE NOT EXISTS (
            SELECT 1 FROM fx_rates r
            WHERE r.tenant_id IS NULL AND r.from_currency = v.from_curr AND r.to_currency = v.to_curr
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS fx_revaluation_runs (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            valuation_date DATE NOT NULL,
            base_currency_code VARCHAR(8) NOT NULL,
            journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            revalued_accounts_count INTEGER NOT NULL DEFAULT 0,
            net_gain_loss_base NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            details_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_fx_revaluation_runs_tenant ON fx_revaluation_runs (tenant_id, valuation_date DESC, created_at DESC)"
    )

    # 3. Dual-currency immutable FX snapshots on accounting_journal_entries & accounting_journal_lines.
    op.add_column("accounting_journal_entries", sa.Column("currency_code", sa.String(8), nullable=True))
    op.add_column(
        "accounting_journal_entries",
        sa.Column("base_currency_code", sa.String(8), nullable=False, server_default="YER"),
    )
    op.add_column(
        "accounting_journal_entries",
        sa.Column(
            "fx_rate_to_base",
            sa.Numeric(18, 8),
            nullable=False,
            server_default=sa.text("1.00000000"),
        ),
    )
    op.add_column(
        "accounting_journal_entries",
        sa.Column(
            "fx_rate_captured_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.add_column("accounting_journal_entries", sa.Column("revalued_currency", sa.String(8), nullable=True))

    op.execute(
        """
        UPDATE accounting_journal_entries e
        SET currency_code = e.currency,
            base_currency_code = COALESCE(t.default_currency, 'YER'),
            fx_rate_captured_at = COALESCE(e.posted_at, e.created_at, now())
        FROM tenants t
        WHERE t.id = e.tenant_id AND e.currency_code IS NULL
        """
    )
    op.execute("UPDATE accounting_journal_entries SET currency_code = currency WHERE currency_code IS NULL")
    op.alter_column("accounting_journal_entries", "currency_code", nullable=False)
    op.create_check_constraint(
        "ck_accounting_journal_currency_match",
        "accounting_journal_entries",
        "currency_code = currency",
    )
    op.create_check_constraint(
        "ck_accounting_journal_fx_positive",
        "accounting_journal_entries",
        "fx_rate_to_base > 0 AND (currency_code <> base_currency_code OR fx_rate_to_base = 1.00000000)",
    )

    op.add_column(
        "accounting_journal_lines",
        sa.Column("base_debit", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.add_column(
        "accounting_journal_lines",
        sa.Column("base_credit", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.execute(
        """
        UPDATE accounting_journal_lines l
        SET base_debit = ROUND(l.debit * e.fx_rate_to_base, 2),
            base_credit = ROUND(l.credit * e.fx_rate_to_base, 2)
        FROM accounting_journal_entries e
        WHERE e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
        """
    )
    op.create_check_constraint(
        "ck_accounting_journal_line_base_one_side",
        "accounting_journal_lines",
        "((debit > 0 AND base_debit > 0 AND credit = 0 AND base_credit = 0) "
        "OR (credit > 0 AND base_credit > 0 AND debit = 0 AND base_debit = 0))",
    )

    # Update insert defaults & dual-currency balanced-journal triggers.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION normalize_accounting_journal_defaults()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF NEW.currency_code IS NULL THEN
                NEW.currency_code := COALESCE(NEW.currency, 'YER');
            END IF;
            IF NEW.currency IS NULL THEN
                NEW.currency := NEW.currency_code;
            END IF;
            IF NEW.base_currency_code IS NULL THEN
                SELECT COALESCE(default_currency, 'YER') INTO NEW.base_currency_code
                FROM tenants WHERE id = NEW.tenant_id;
                NEW.base_currency_code := COALESCE(NEW.base_currency_code, 'YER');
            END IF;
            IF NEW.fx_rate_to_base IS NULL OR NEW.fx_rate_to_base <= 0 THEN
                NEW.fx_rate_to_base := 1.00000000;
            END IF;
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
        """
        CREATE OR REPLACE FUNCTION populate_accounting_journal_line_base_defaults()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        DECLARE
            rate numeric(18, 8);
        BEGIN
            IF (NEW.base_debit = 0 AND NEW.debit > 0) OR (NEW.base_credit = 0 AND NEW.credit > 0) THEN
                SELECT COALESCE(fx_rate_to_base, 1.00000000) INTO rate
                FROM accounting_journal_entries
                WHERE tenant_id = NEW.tenant_id AND id = NEW.journal_entry_id;
                rate := COALESCE(rate, 1.00000000);
                IF NEW.debit > 0 AND NEW.base_debit = 0 THEN
                    NEW.base_debit := ROUND(NEW.debit * rate, 2);
                END IF;
                IF NEW.credit > 0 AND NEW.base_credit = 0 THEN
                    NEW.base_credit := ROUND(NEW.credit * rate, 2);
                END IF;
            END IF;
            RETURN NEW;
        END;
        $$
        """
    )
    op.execute(
        "DROP TRIGGER IF EXISTS trg_accounting_journal_lines_fx_defaults ON accounting_journal_lines"
    )
    op.execute(
        """
        CREATE TRIGGER trg_accounting_journal_lines_fx_defaults
        BEFORE INSERT ON accounting_journal_lines
        FOR EACH ROW EXECUTE FUNCTION populate_accounting_journal_line_base_defaults()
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
            base_debit_total numeric(18, 2);
            base_credit_total numeric(18, 2);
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
            SELECT COUNT(*),
                   COALESCE(SUM(debit), 0),
                   COALESCE(SUM(credit), 0),
                   COALESCE(SUM(base_debit), 0),
                   COALESCE(SUM(base_credit), 0)
              INTO line_count, debit_total, credit_total, base_debit_total, base_credit_total
              FROM accounting_journal_lines
             WHERE tenant_id = tid AND journal_entry_id = jid;
            IF line_count < 2
               OR debit_total <= 0
               OR debit_total <> credit_total
               OR base_debit_total <= 0
               OR base_debit_total <> base_credit_total THEN
                RAISE EXCEPTION 'Journal entry must contain balanced debit/credit and base_debit/base_credit lines';
            END IF;
        END;
        $$
        """
    )

    # 4. Operational FX snapshots, IAS 2 WAC & 4-bucket stock, packaging UOM, and O2C/Payment columns.
    op.add_column(
        "spare_parts",
        sa.Column("unit_cost", sa.Numeric(18, 6), nullable=False, server_default=sa.text("0.000000")),
    )
    op.add_column(
        "spare_parts",
        sa.Column("core_deposit_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.add_column(
        "spare_parts",
        sa.Column("core_return_window_days", sa.Integer(), nullable=False, server_default=sa.text("30")),
    )
    op.create_check_constraint("ck_spare_parts_unit_cost_nonnegative", "spare_parts", "unit_cost >= 0")
    op.create_check_constraint("ck_spare_parts_core_nonnegative", "spare_parts", "core_deposit_amount >= 0")
    op.create_check_constraint("ck_spare_parts_core_window_positive", "spare_parts", "core_return_window_days > 0")

    op.add_column("part_unit_tiers", sa.Column("unit_price", sa.Numeric(14, 2), nullable=True))
    op.create_check_constraint(
        "ck_part_unit_tiers_price_nonnegative",
        "part_unit_tiers",
        "unit_price IS NULL OR unit_price >= 0",
    )

    op.add_column(
        "warehouse_stock",
        sa.Column("qty_damaged", sa.Numeric(14, 3), nullable=False, server_default=sa.text("0.000")),
    )
    op.add_column(
        "warehouse_stock",
        sa.Column("unit_cost_avg", sa.Numeric(18, 6), nullable=False, server_default=sa.text("0.000000")),
    )
    op.add_column(
        "warehouse_stock",
        sa.Column("total_cost_value", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.drop_constraint("ck_warehouse_stock_allocated", "warehouse_stock", type_="check")
    op.drop_constraint("ck_warehouse_stock_nonnegative", "warehouse_stock", type_="check")
    op.create_check_constraint(
        "ck_warehouse_stock_nonnegative",
        "warehouse_stock",
        "qty_on_hand >= 0 AND qty_reserved >= 0 AND qty_staged >= 0 AND qty_damaged >= 0 "
        "AND unit_cost_avg >= 0 AND total_cost_value >= 0",
    )
    op.create_check_constraint(
        "ck_warehouse_stock_allocated",
        "warehouse_stock",
        "(qty_reserved + qty_staged + qty_damaged) <= qty_on_hand",
    )

    op.add_column(
        "stock_movements",
        sa.Column("delta_damaged", sa.Numeric(14, 3), nullable=False, server_default=sa.text("0.000")),
    )
    op.add_column(
        "stock_movements",
        sa.Column("qty_damaged_after", sa.Numeric(14, 3), nullable=False, server_default=sa.text("0.000")),
    )
    op.add_column(
        "stock_movements",
        sa.Column("unit_cost_snapshot", sa.Numeric(18, 6), nullable=False, server_default=sa.text("0.000000")),
    )
    op.add_column(
        "stock_movements",
        sa.Column("total_cost_delta", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )

    op.add_column("orders", sa.Column("currency_code", sa.String(8), nullable=True))
    op.add_column(
        "orders",
        sa.Column("base_currency_code", sa.String(8), nullable=False, server_default="YER"),
    )
    op.add_column(
        "orders",
        sa.Column("fx_rate_to_base", sa.Numeric(18, 8), nullable=False, server_default=sa.text("1.00000000")),
    )
    op.add_column(
        "orders",
        sa.Column(
            "fx_rate_captured_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.add_column(
        "orders",
        sa.Column("base_total_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.add_column(
        "orders",
        sa.Column("core_deposit_total", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.add_column(
        "orders",
        sa.Column("portal_client_id", sa.UUID(), sa.ForeignKey("portal_clients.id", ondelete="SET NULL"), nullable=True),
    )
    op.add_column("orders", sa.Column("invoiced_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "orders",
        sa.Column("short_pick_flag", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column("orders", sa.Column("short_pick_note", sa.Text(), nullable=True))
    op.add_column("orders", sa.Column("pack_box_count", sa.Integer(), nullable=True))
    op.add_column("orders", sa.Column("pod_status", sa.String(32), nullable=True))
    op.add_column("orders", sa.Column("pod_receiver_name", sa.String(160), nullable=True))
    op.add_column("orders", sa.Column("pod_note", sa.Text(), nullable=True))
    op.execute(
        """
        UPDATE orders o
        SET currency_code = o.currency,
            base_currency_code = COALESCE(t.default_currency, 'YER'),
            base_total_amount = ROUND(o.total_amount * o.fx_rate_to_base, 2),
            fx_rate_captured_at = COALESCE(o.created_at, now())
        FROM tenants t
        WHERE t.id = o.tenant_id AND o.currency_code IS NULL
        """
    )

    op.add_column(
        "order_items",
        sa.Column("unit_label", sa.String(32), nullable=False, server_default="piece"),
    )
    op.add_column(
        "order_items",
        sa.Column("pack_multiplier", sa.Numeric(14, 3), nullable=False, server_default=sa.text("1.000")),
    )
    op.add_column(
        "order_items",
        sa.Column("base_quantity", sa.Numeric(14, 3), nullable=False, server_default=sa.text("0.000")),
    )
    op.add_column("order_items", sa.Column("picked_quantity", sa.Numeric(14, 3), nullable=True))
    op.add_column("order_items", sa.Column("delivered_quantity", sa.Numeric(14, 3), nullable=True))
    op.add_column(
        "order_items",
        sa.Column("part_currency_code", sa.String(8), nullable=False, server_default="YER"),
    )
    op.add_column(
        "order_items",
        sa.Column("fx_rate_part_to_order", sa.Numeric(18, 8), nullable=False, server_default=sa.text("1.00000000")),
    )
    op.add_column(
        "order_items",
        sa.Column("unit_cost_snapshot", sa.Numeric(18, 6), nullable=False, server_default=sa.text("0.000000")),
    )
    op.add_column(
        "order_items",
        sa.Column("core_deposit_unit", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.add_column(
        "order_items",
        sa.Column("core_deposit_total", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.create_check_constraint("ck_order_items_pack_positive", "order_items", "pack_multiplier > 0")
    op.execute(
        """
        UPDATE order_items oi
        SET base_quantity = ROUND(oi.quantity * oi.pack_multiplier, 3),
            part_currency_code = COALESCE(p.currency, 'YER')
        FROM spare_parts p
        WHERE p.id = oi.part_id
        """
    )

    op.add_column("rfq_requests", sa.Column("base_currency_code", sa.String(8), nullable=True))
    op.add_column("rfq_requests", sa.Column("fx_rate_to_base", sa.Numeric(18, 8), nullable=True))
    op.add_column("rfq_requests", sa.Column("fx_rate_captured_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("rfq_requests", sa.Column("base_quote_amount", sa.Numeric(14, 2), nullable=True))

    op.add_column(
        "payment_transactions",
        sa.Column("base_currency_code", sa.String(8), nullable=False, server_default="YER"),
    )
    op.add_column(
        "payment_transactions",
        sa.Column("fx_rate_to_base", sa.Numeric(18, 8), nullable=False, server_default=sa.text("1.00000000")),
    )
    op.add_column(
        "payment_transactions",
        sa.Column(
            "fx_rate_captured_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.add_column(
        "payment_transactions",
        sa.Column("base_amount", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.add_column(
        "payment_transactions",
        sa.Column("realized_fx_gain_loss_base", sa.Numeric(14, 2), nullable=False, server_default=sa.text("0.00")),
    )
    op.execute(
        """
        UPDATE payment_transactions p
        SET base_currency_code = COALESCE(t.default_currency, 'YER'),
            base_amount = ROUND(p.amount * p.fx_rate_to_base, 2),
            fx_rate_captured_at = COALESCE(p.settled_at, p.created_at, now())
        FROM tenants t
        WHERE t.id = p.tenant_id
        """
    )
    # Fix DEF-019: deleting an order must not set order_id = NULL (which violates single_reference CHECK).
    op.drop_constraint("payment_transactions_order_id_fkey", "payment_transactions", type_="foreignkey")
    op.create_foreign_key(
        "payment_transactions_order_id_fkey",
        "payment_transactions",
        "orders",
        ["order_id"],
        ["id"],
        ondelete="CASCADE",
    )

    # 5. P2P Subledgers (Vendors, Multi-line POs, QC GRNs, Landed Costs, 3-Way Match Bills, Memos, AP Payments).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS vendors (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            code VARCHAR(32) NOT NULL,
            name_ar VARCHAR(160) NOT NULL,
            name_en VARCHAR(160) NOT NULL,
            city_ar VARCHAR(100) NULL,
            city_en VARCHAR(100) NULL,
            phone VARCHAR(64) NULL,
            email VARCHAR(160) NULL,
            tax_number VARCHAR(64) NULL,
            currency VARCHAR(8) NOT NULL DEFAULT 'YER',
            payment_terms_ar VARCHAR(120) NULL,
            payment_terms_en VARCHAR(120) NULL,
            specialty_vertical VARCHAR(64) NULL,
            coa_account_code VARCHAR(24) NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_vendors_tenant_code UNIQUE (tenant_id, code),
            CONSTRAINT ck_vendors_currency CHECK (currency IN ('YER', 'USD', 'SAR'))
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS purchase_orders (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            po_number VARCHAR(48) NOT NULL,
            vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
            warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
            status VARCHAR(24) NOT NULL DEFAULT 'po_draft',
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            base_currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            fx_rate_captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (total_amount >= 0),
            base_total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (base_total_amount >= 0),
            expected_date DATE NULL,
            notes TEXT NULL,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_purchase_orders_number UNIQUE (tenant_id, po_number),
            CONSTRAINT ck_purchase_orders_status CHECK (status IN ('po_draft', 'po_sent', 'grn_receiving', 'grn_posted', 'cancelled'))
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS purchase_order_lines (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            po_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
            part_id UUID NOT NULL REFERENCES spare_parts(id) ON DELETE RESTRICT,
            unit_label VARCHAR(32) NOT NULL DEFAULT 'piece',
            pack_multiplier NUMERIC(14, 3) NOT NULL DEFAULT 1.000 CHECK (pack_multiplier > 0),
            ordered_qty NUMERIC(14, 3) NOT NULL CHECK (ordered_qty > 0),
            ordered_base_qty NUMERIC(14, 3) NOT NULL CHECK (ordered_base_qty > 0),
            received_qty NUMERIC(14, 3) NOT NULL DEFAULT 0.000 CHECK (received_qty >= 0),
            rejected_qc_qty NUMERIC(14, 3) NOT NULL DEFAULT 0.000 CHECK (rejected_qc_qty >= 0),
            billed_qty NUMERIC(14, 3) NOT NULL DEFAULT 0.000 CHECK (billed_qty >= 0),
            unit_cost NUMERIC(18, 6) NOT NULL CHECK (unit_cost > 0),
            line_total NUMERIC(14, 2) NOT NULL CHECK (line_total >= 0),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS goods_receipt_notes (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            grn_number VARCHAR(48) NOT NULL,
            po_id UUID NULL REFERENCES purchase_orders(id) ON DELETE SET NULL,
            vendor_id UUID NULL REFERENCES vendors(id) ON DELETE SET NULL,
            warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
            receipt_date DATE NOT NULL DEFAULT CURRENT_DATE,
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            base_currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            fx_rate_captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            qc_status VARCHAR(24) NOT NULL DEFAULT 'passed',
            variance_note TEXT NULL,
            total_goods_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            total_goods_base_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            total_landed_cost_base NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            received_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_grn_number UNIQUE (tenant_id, grn_number),
            CONSTRAINT ck_grn_qc_status CHECK (qc_status IN ('passed', 'variance_noted'))
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS goods_receipt_lines (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            grn_id UUID NOT NULL REFERENCES goods_receipt_notes(id) ON DELETE CASCADE,
            po_line_id UUID NULL REFERENCES purchase_order_lines(id) ON DELETE SET NULL,
            part_id UUID NOT NULL REFERENCES spare_parts(id) ON DELETE RESTRICT,
            unit_label VARCHAR(32) NOT NULL DEFAULT 'piece',
            pack_multiplier NUMERIC(14, 3) NOT NULL DEFAULT 1.000 CHECK (pack_multiplier > 0),
            received_qty NUMERIC(14, 3) NOT NULL CHECK (received_qty >= 0),
            rejected_qc_qty NUMERIC(14, 3) NOT NULL DEFAULT 0.000 CHECK (rejected_qc_qty >= 0),
            accepted_qty NUMERIC(14, 3) NOT NULL CHECK (accepted_qty > 0),
            accepted_base_qty NUMERIC(14, 3) NOT NULL CHECK (accepted_base_qty > 0),
            unit_cost NUMERIC(18, 6) NOT NULL CHECK (unit_cost > 0),
            line_goods_total NUMERIC(14, 2) NOT NULL,
            line_goods_base_total NUMERIC(14, 2) NOT NULL,
            allocated_landed_cost_base NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            billed_qty NUMERIC(14, 3) NOT NULL DEFAULT 0.000 CHECK (billed_qty >= 0),
            wac_after_base NUMERIC(18, 6) NOT NULL DEFAULT 0.000000
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS grn_landed_costs (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            grn_id UUID NOT NULL REFERENCES goods_receipt_notes(id) ON DELETE CASCADE,
            charge_type VARCHAR(32) NOT NULL,
            allocation_method VARCHAR(16) NOT NULL DEFAULT 'value',
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            base_currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
            base_amount NUMERIC(14, 2) NOT NULL CHECK (base_amount > 0),
            credit_account_code VARCHAR(24) NOT NULL DEFAULT '214113',
            vendor_id UUID NULL REFERENCES vendors(id) ON DELETE SET NULL,
            reference VARCHAR(120) NULL,
            journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_grn_landed_method CHECK (allocation_method IN ('value', 'quantity'))
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS vendor_bills (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            bill_number VARCHAR(48) NOT NULL,
            supplier_invoice_number VARCHAR(120) NOT NULL,
            vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
            po_id UUID NULL REFERENCES purchase_orders(id) ON DELETE SET NULL,
            grn_id UUID NULL REFERENCES goods_receipt_notes(id) ON DELETE SET NULL,
            bill_date DATE NOT NULL DEFAULT CURRENT_DATE,
            due_date DATE NULL,
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            base_currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            fx_rate_captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            total_amount NUMERIC(14, 2) NOT NULL CHECK (total_amount > 0),
            base_total_amount NUMERIC(14, 2) NOT NULL CHECK (base_total_amount > 0),
            price_variance_base NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (paid_amount >= 0),
            credited_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (credited_amount >= 0),
            status VARCHAR(24) NOT NULL DEFAULT 'unpaid',
            journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_vendor_bills_number UNIQUE (tenant_id, bill_number),
            CONSTRAINT uq_vendor_bills_supplier_invoice UNIQUE (tenant_id, vendor_id, supplier_invoice_number),
            CONSTRAINT ck_vendor_bills_status CHECK (status IN ('unpaid', 'partially_paid', 'paid'))
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS vendor_bill_lines (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            bill_id UUID NOT NULL REFERENCES vendor_bills(id) ON DELETE CASCADE,
            grn_line_id UUID NULL REFERENCES goods_receipt_lines(id) ON DELETE SET NULL,
            part_id UUID NOT NULL REFERENCES spare_parts(id) ON DELETE RESTRICT,
            billed_qty NUMERIC(14, 3) NOT NULL CHECK (billed_qty > 0),
            unit_cost NUMERIC(18, 6) NOT NULL CHECK (unit_cost > 0),
            line_total NUMERIC(14, 2) NOT NULL CHECK (line_total > 0),
            grni_base_amount NUMERIC(14, 2) NOT NULL,
            variance_base_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS vendor_memos (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            memo_number VARCHAR(48) NOT NULL,
            memo_type VARCHAR(16) NOT NULL,
            vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
            bill_id UUID NOT NULL REFERENCES vendor_bills(id) ON DELETE RESTRICT,
            memo_date DATE NOT NULL DEFAULT CURRENT_DATE,
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            base_currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
            base_amount NUMERIC(14, 2) NOT NULL CHECK (base_amount > 0),
            offset_account_code VARCHAR(24) NOT NULL DEFAULT '511112',
            reason VARCHAR(300) NOT NULL,
            journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_vendor_memos_number UNIQUE (tenant_id, memo_number),
            CONSTRAINT ck_vendor_memos_type CHECK (memo_type IN ('debit_memo', 'credit_memo'))
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS vendor_payments (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            payment_number VARCHAR(48) NOT NULL,
            bill_id UUID NOT NULL REFERENCES vendor_bills(id) ON DELETE RESTRICT,
            vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
            payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
            payment_method VARCHAR(32) NOT NULL,
            reference VARCHAR(120) NOT NULL,
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            base_currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
            base_amount NUMERIC(14, 2) NOT NULL CHECK (base_amount > 0),
            realized_fx_gain_loss_base NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            created_by VARCHAR(120) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_vendor_payments_ref UNIQUE (tenant_id, reference)
        )
        """
    )

    # 6. RMA Cases, Non-Sellable Quarantine Stock, and Core Deposit Lifecycle (scaled by qty_cores).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS rma_cases (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            rma_number VARCHAR(40) NOT NULL,
            idempotency_key VARCHAR(128) NULL,
            order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            order_item_id UUID NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
            part_id UUID NOT NULL REFERENCES spare_parts(id) ON DELETE RESTRICT,
            warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
            reason_code VARCHAR(32) NOT NULL,
            disposition VARCHAR(32) NOT NULL DEFAULT 'PENDING_INSPECTION',
            resolution_type VARCHAR(24) NOT NULL DEFAULT 'REFUND',
            qty_requested NUMERIC(14, 3) NOT NULL CHECK (qty_requested > 0),
            qty_accepted NUMERIC(14, 3) NOT NULL DEFAULT 0.000 CHECK (qty_accepted >= 0 AND qty_accepted <= qty_requested),
            unit_price_snapshot NUMERIC(14, 2) NOT NULL CHECK (unit_price_snapshot >= 0),
            unit_cost_snapshot NUMERIC(18, 6) NOT NULL DEFAULT 0.000000 CHECK (unit_cost_snapshot >= 0),
            refund_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (refund_amount >= 0),
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            base_currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            fx_rate_captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            base_refund_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (base_refund_amount >= 0),
            status VARCHAR(32) NOT NULL DEFAULT 'REQUESTED',
            quarantine_bin VARCHAR(64) NULL,
            inspection_notes TEXT NULL,
            rejection_reason TEXT NULL,
            refund_journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            cost_journal_entry_id UUID NULL REFERENCES accounting_journal_entries(id) ON DELETE SET NULL,
            created_by VARCHAR(120) NOT NULL,
            inspected_by VARCHAR(120) NULL,
            inspected_at TIMESTAMPTZ NULL,
            resolved_at TIMESTAMPTZ NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_rma_number UNIQUE (tenant_id, rma_number),
            CONSTRAINT uq_rma_idempotency UNIQUE (tenant_id, idempotency_key),
            CONSTRAINT ck_rma_reason CHECK (reason_code IN ('WRONG_FITMENT', 'DEFECTIVE_WARRANTY', 'DAMAGED_IN_TRANSIT', 'NO_LONGER_NEEDED')),
            CONSTRAINT ck_rma_disposition CHECK (disposition IN ('PENDING_INSPECTION', 'RESTOCK_SELLABLE', 'SCRAP_DAMAGED', 'SUPPLIER_WARRANTY')),
            CONSTRAINT ck_rma_resolution CHECK (resolution_type IN ('REFUND', 'CREDIT_MEMO', 'REPLACEMENT')),
            CONSTRAINT ck_rma_status CHECK (status IN ('REQUESTED', 'RESOLVED', 'REJECTED')),
            CONSTRAINT ck_rma_base_refund_math CHECK (base_refund_amount = ROUND(refund_amount * fx_rate_to_base, 2))
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS non_sellable_stock_items (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            rma_id UUID NULL REFERENCES rma_cases(id) ON DELETE SET NULL,
            warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
            part_id UUID NOT NULL REFERENCES spare_parts(id) ON DELETE RESTRICT,
            bucket_state VARCHAR(24) NOT NULL,
            quantity NUMERIC(14, 3) NOT NULL CHECK (quantity > 0),
            unit_cost_snapshot NUMERIC(18, 6) NOT NULL DEFAULT 0.000000,
            quarantine_bin VARCHAR(64) NULL,
            supplier_claim_ref VARCHAR(80) NULL,
            supplier_claim_status VARCHAR(24) NULL,
            notes TEXT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_non_sellable_bucket CHECK (bucket_state IN ('QUARANTINE_INSPECT', 'DAMAGED_SCRAP', 'AWAITING_SUPPLIER'))
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS core_deposit_records (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            order_item_id UUID NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
            part_id UUID NOT NULL REFERENCES spare_parts(id) ON DELETE RESTRICT,
            customer_ref VARCHAR(120) NULL,
            qty_cores NUMERIC(14, 3) NOT NULL CHECK (qty_cores > 0),
            qty_returned NUMERIC(14, 3) NOT NULL DEFAULT 0.000 CHECK (qty_returned >= 0),
            qty_forfeited NUMERIC(14, 3) NOT NULL DEFAULT 0.000 CHECK (qty_forfeited >= 0),
            unit_core_amount NUMERIC(14, 2) NOT NULL CHECK (unit_core_amount > 0),
            total_core_amount NUMERIC(14, 2) NOT NULL CHECK (total_core_amount > 0),
            currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            base_currency_code VARCHAR(8) NOT NULL DEFAULT 'YER',
            fx_rate_to_base NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000 CHECK (fx_rate_to_base > 0),
            base_unit_core_amount NUMERIC(14, 2) NOT NULL CHECK (base_unit_core_amount >= 0),
            base_total_core_amount NUMERIC(14, 2) NOT NULL CHECK (base_total_core_amount >= 0),
            core_status VARCHAR(32) NOT NULL DEFAULT 'AWAITING_CORE_RETURN',
            return_due_at TIMESTAMPTZ NOT NULL,
            received_at TIMESTAMPTZ NULL,
            resolved_at TIMESTAMPTZ NULL,
            forfeited_at TIMESTAMPTZ NULL,
            disposition_notes TEXT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_core_deposit_order_item UNIQUE (tenant_id, order_item_id),
            CONSTRAINT ck_core_deposit_qty_bounds CHECK ((qty_returned + qty_forfeited) <= qty_cores),
            CONSTRAINT ck_core_deposit_total_math CHECK (total_core_amount = ROUND(unit_core_amount * qty_cores, 2)),
            CONSTRAINT ck_core_deposit_status CHECK (
                core_status IN ('AWAITING_CORE_RETURN', 'PARTIALLY_RETURNED', 'CREDITED_REFUNDED', 'FORFEITED_EXPIRED', 'REJECTED_NON_REBUILDABLE')
            )
        )
        """
    )

    # Extend purge_tenant_accounting_on_delete so tenant teardown cleanly removes P2P/RMA/Core/FX rows before accounting rows.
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
    op.execute("DROP TABLE IF EXISTS core_deposit_records")
    op.execute("DROP TABLE IF EXISTS non_sellable_stock_items")
    op.execute("DROP TABLE IF EXISTS rma_cases")
    op.execute("DROP TABLE IF EXISTS vendor_payments")
    op.execute("DROP TABLE IF EXISTS vendor_memos")
    op.execute("DROP TABLE IF EXISTS vendor_bill_lines")
    op.execute("DROP TABLE IF EXISTS vendor_bills")
    op.execute("DROP TABLE IF EXISTS grn_landed_costs")
    op.execute("DROP TABLE IF EXISTS goods_receipt_lines")
    op.execute("DROP TABLE IF EXISTS goods_receipt_notes")
    op.execute("DROP TABLE IF EXISTS purchase_order_lines")
    op.execute("DROP TABLE IF EXISTS purchase_orders")
    op.execute("DROP TABLE IF EXISTS vendors")
    op.execute("DROP TABLE IF EXISTS fx_revaluation_runs")
    op.execute("DROP TRIGGER IF EXISTS trg_fx_rates_immutable ON fx_rates")
    op.execute("DROP FUNCTION IF EXISTS reject_fx_rate_mutation()")
    op.execute("DROP TABLE IF EXISTS fx_rates")
