"""saas branding, payments, orders metadata, and stock_movements audit table

Revision ID: 20261209_0002
Revises: 20261209_0001
Create Date: 2026-12-09 11:15:00
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "20261209_0002"
down_revision: str | None = "20261209_0001"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def _column_names(inspector: sa.Inspector, table_name: str) -> set[str]:
    return {col["name"] for col in inspector.get_columns(table_name)}


def _index_names(inspector: sa.Inspector, table_name: str) -> set[str]:
    return {idx["name"] for idx in inspector.get_indexes(table_name) if idx.get("name")}


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    # 1. tenant_branding
    if not inspector.has_table("tenant_branding"):
        op.create_table(
            "tenant_branding",
            sa.Column(
                "tenant_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column("brand_name_ar", sa.String(160), nullable=False),
            sa.Column("brand_name_en", sa.String(160), nullable=False),
            sa.Column("tagline_ar", sa.String(240), nullable=True),
            sa.Column("tagline_en", sa.String(240), nullable=True),
            sa.Column("logo_url", sa.Text(), nullable=True),
            sa.Column("favicon_url", sa.Text(), nullable=True),
            sa.Column("city", sa.String(100), nullable=True),
            sa.Column("phone", sa.String(64), nullable=True),
            sa.Column("whatsapp", sa.String(64), nullable=True),
            sa.Column("brand_color", sa.String(32), nullable=True),
            sa.Column(
                "accent_theme",
                sa.String(32),
                nullable=False,
                server_default="trading_emerald",
            ),
            sa.Column("plan_tier", sa.String(32), nullable=False, server_default="pro"),
            sa.Column("billing_cycle", sa.String(32), nullable=False, server_default="monthly"),
            sa.Column("billing_status", sa.String(32), nullable=False, server_default="active"),
            sa.Column("payment_method", sa.String(32), nullable=False, server_default="kuraimi"),
            sa.Column("subscription_expires_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column(
                "updated_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
        )
    else:
        tb_cols = _column_names(inspector, "tenant_branding")
        tb_additions: list[sa.Column[object]] = [
            sa.Column("tagline_ar", sa.String(240), nullable=True),
            sa.Column("tagline_en", sa.String(240), nullable=True),
            sa.Column("logo_url", sa.Text(), nullable=True),
            sa.Column("favicon_url", sa.Text(), nullable=True),
            sa.Column("whatsapp", sa.String(64), nullable=True),
            sa.Column("brand_color", sa.String(32), nullable=True),
            sa.Column("plan_tier", sa.String(32), nullable=False, server_default="pro"),
            sa.Column("billing_cycle", sa.String(32), nullable=False, server_default="monthly"),
            sa.Column("billing_status", sa.String(32), nullable=False, server_default="active"),
            sa.Column("payment_method", sa.String(32), nullable=False, server_default="kuraimi"),
            sa.Column("subscription_expires_at", sa.DateTime(timezone=True), nullable=True),
        ]
        for col in tb_additions:
            if col.name not in tb_cols:
                op.add_column("tenant_branding", col)

    # Backfill default branding rows for any existing tenants without branding
    op.execute(
        """
        INSERT INTO tenant_branding (
            tenant_id, brand_name_ar, brand_name_en, tagline_ar, tagline_en,
            city, accent_theme, plan_tier, billing_cycle, billing_status, payment_method
        )
        SELECT
            t.id,
            CASE
                WHEN t.slug = 'yemen-power-gen' THEN 'مؤسسة اليمن للطاقة والمولدات'
                WHEN t.slug = 'sanaa-auto-parts' THEN 'مؤسسة صنعاء لقطع الغيار الأصلية'
                ELSE t.name
            END,
            t.name,
            CASE
                WHEN t.slug = 'yemen-power-gen'
                    THEN 'قطع غيار بيركنز وكاتربيلر وفلاتر المولدات الصناعية'
                WHEN t.slug = 'sanaa-auto-parts'
                    THEN 'قطع غيار تويوتا وهيونداي الأصلية والبديلة مع التوصيل السريع'
                ELSE NULL
            END,
            CASE
                WHEN t.slug = 'yemen-power-gen'
                    THEN 'Perkins & Caterpillar genset filters and industrial spare parts'
                WHEN t.slug = 'sanaa-auto-parts'
                    THEN 'Genuine & aftermarket Toyota and Hyundai parts with fast delivery'
                ELSE NULL
            END,
            CASE WHEN t.slug = 'yemen-power-gen' THEN 'صنعاء / عدن' ELSE 'صنعاء' END,
            CASE WHEN t.slug = 'yemen-power-gen' THEN 'slate_dark' ELSE 'trading_emerald' END,
            CASE WHEN t.slug = 'yemen-power-gen' THEN 'enterprise' ELSE 'pro' END,
            'monthly',
            'active',
            CASE WHEN t.slug = 'yemen-power-gen' THEN 'bank_transfer' ELSE 'kuraimi' END
        FROM tenants t
        ON CONFLICT (tenant_id) DO NOTHING
        """
    )

    # 2. saas_payments
    if not inspector.has_table("saas_payments"):
        op.create_table(
            "saas_payments",
            sa.Column(
                "id",
                postgresql.UUID(as_uuid=True),
                server_default=sa.text("gen_random_uuid()"),
                primary_key=True,
            ),
            sa.Column("tenant_slug", sa.String(64), nullable=False),
            sa.Column("plan_tier", sa.String(32), nullable=False),
            sa.Column("billing_cycle", sa.String(32), nullable=False, server_default="monthly"),
            sa.Column("amount", sa.Numeric(14, 2), nullable=False),
            sa.Column("currency", sa.String(8), nullable=False, server_default="YER"),
            sa.Column("payment_method", sa.String(32), nullable=False),
            sa.Column("reference_no", sa.String(120), nullable=False),
            sa.Column("payer_name", sa.String(160), nullable=True),
            sa.Column("proof_url", sa.Text(), nullable=True),
            sa.Column("status", sa.String(32), nullable=False, server_default="paid"),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
        )
    else:
        op.alter_column(
            "saas_payments",
            "id",
            server_default=sa.text("gen_random_uuid()"),
        )
        sp_cols = _column_names(inspector, "saas_payments")
        sp_additions: list[sa.Column[object]] = [
            sa.Column("billing_cycle", sa.String(32), nullable=False, server_default="monthly"),
            sa.Column("payer_name", sa.String(160), nullable=True),
            sa.Column("proof_url", sa.Text(), nullable=True),
            sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("notes", sa.Text(), nullable=True),
        ]
        for col in sp_additions:
            if col.name not in sp_cols:
                op.add_column("saas_payments", col)

    sp_indexes = _index_names(sa.inspect(bind), "saas_payments")
    if "ix_saas_payments_tenant_created" not in sp_indexes:
        op.create_index(
            "ix_saas_payments_tenant_created",
            "saas_payments",
            ["tenant_slug", "created_at"],
        )

    # 3. orders customer & warehouse reservation columns
    ord_cols = _column_names(inspector, "orders")
    if "customer_name" not in ord_cols:
        op.add_column("orders", sa.Column("customer_name", sa.String(160), nullable=True))
    if "customer_phone" not in ord_cols:
        op.add_column("orders", sa.Column("customer_phone", sa.String(64), nullable=True))
    if "customer_city" not in ord_cols:
        op.add_column("orders", sa.Column("customer_city", sa.String(100), nullable=True))
    if "notes" not in ord_cols:
        op.add_column("orders", sa.Column("notes", sa.Text(), nullable=True))
    if "reserved_warehouse_id" not in ord_cols:
        op.add_column(
            "orders",
            sa.Column(
                "reserved_warehouse_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("warehouses.id", ondelete="SET NULL"),
                nullable=True,
            ),
        )

    ord_indexes = _index_names(sa.inspect(bind), "orders")
    if "ix_orders_reserved_warehouse_id" not in ord_indexes:
        op.create_index(
            "ix_orders_reserved_warehouse_id",
            "orders",
            ["reserved_warehouse_id"],
        )

    # 4. stock_movements audit table
    if not inspector.has_table("stock_movements"):
        op.create_table(
            "stock_movements",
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
            sa.Column(
                "warehouse_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("warehouses.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "part_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("spare_parts.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "order_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("orders.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("movement_type", sa.String(32), nullable=False),
            sa.Column(
                "delta_on_hand",
                sa.Numeric(14, 3),
                nullable=False,
                server_default="0.000",
            ),
            sa.Column(
                "delta_reserved",
                sa.Numeric(14, 3),
                nullable=False,
                server_default="0.000",
            ),
            sa.Column("qty_on_hand_after", sa.Numeric(14, 3), nullable=False),
            sa.Column("qty_reserved_after", sa.Numeric(14, 3), nullable=False),
            sa.Column("reason", sa.String(240), nullable=True),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
        )
        op.create_index(
            "ix_stock_movements_tenant_created",
            "stock_movements",
            ["tenant_id", "created_at"],
        )
        op.create_index("ix_stock_movements_part_id", "stock_movements", ["part_id"])
        op.create_index("ix_stock_movements_order_id", "stock_movements", ["order_id"])


def downgrade() -> None:
    op.drop_index("ix_stock_movements_order_id", table_name="stock_movements")
    op.drop_index("ix_stock_movements_part_id", table_name="stock_movements")
    op.drop_index("ix_stock_movements_tenant_created", table_name="stock_movements")
    op.drop_table("stock_movements")

    op.drop_index("ix_orders_reserved_warehouse_id", table_name="orders")
    op.drop_column("orders", "reserved_warehouse_id")
    op.drop_column("orders", "notes")
    op.drop_column("orders", "customer_city")
    op.drop_column("orders", "customer_phone")
    op.drop_column("orders", "customer_name")

    op.drop_index("ix_saas_payments_tenant_created", table_name="saas_payments")
    op.drop_table("saas_payments")
    op.drop_table("tenant_branding")
