"""initial spareparts marketplace and erp schema

Revision ID: 20261209_0001
Revises:
Create Date: 2026-12-09 03:18:00
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "20261209_0001"
down_revision: str | None = None
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.execute('CREATE EXTENSION IF NOT EXISTS "pgcrypto"')

    part_vertical = postgresql.ENUM(
        "auto_vehicle",
        "industrial_generator_machinery",
        name="part_vertical",
        create_type=False,
    )
    condition_grade = postgresql.ENUM(
        "oem",
        "aftermarket",
        "refurbished",
        "used",
        name="condition_grade",
        create_type=False,
    )
    order_status = postgresql.ENUM(
        "draft",
        "submitted",
        "confirmed",
        "fulfilled",
        "cancelled",
        name="order_status",
        create_type=False,
    )

    part_vertical.create(op.get_bind(), checkfirst=True)
    condition_grade.create(op.get_bind(), checkfirst=True)
    order_status.create(op.get_bind(), checkfirst=True)

    op.create_table(
        "tenants",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            primary_key=True,
        ),
        sa.Column("slug", sa.String(64), nullable=False, unique=True),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("default_currency", sa.String(8), nullable=False, server_default="YER"),
        sa.Column(
            "marketplace_opt_in", sa.Boolean(), nullable=False, server_default=sa.text("true")
        ),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    )

    op.create_table(
        "warehouses",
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
        sa.Column("code", sa.String(32), nullable=False),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("city", sa.String(100), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint("tenant_id", "code", name="uq_warehouses_tenant_code"),
    )
    op.create_index("ix_warehouses_tenant_id", "warehouses", ["tenant_id"])

    op.create_table(
        "spare_parts",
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
        sa.Column("sku", sa.String(64), nullable=False),
        sa.Column("oem_part_number", sa.String(96), nullable=False),
        sa.Column("brand", sa.String(96), nullable=True),
        sa.Column("name", sa.String(220), nullable=False),
        sa.Column("vertical", part_vertical, nullable=False),
        sa.Column("condition_grade", condition_grade, nullable=False, server_default="aftermarket"),
        sa.Column("unit_label", sa.String(32), nullable=False, server_default="piece"),
        sa.Column("currency", sa.String(8), nullable=False, server_default="YER"),
        sa.Column("unit_price", sa.Numeric(14, 2), nullable=False, server_default="0.00"),
        sa.Column("warranty_notes", sa.Text(), nullable=True),
        sa.Column("image_url", sa.Text(), nullable=True),
        sa.Column("is_published", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint("tenant_id", "sku", name="uq_spare_parts_tenant_sku"),
    )
    op.create_index("ix_spare_parts_tenant_id", "spare_parts", ["tenant_id"])
    op.create_index("ix_spare_parts_oem_part_number", "spare_parts", ["oem_part_number"])
    op.create_index("ix_spare_parts_vertical_grade", "spare_parts", ["vertical", "condition_grade"])

    op.create_table(
        "part_cross_references",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            primary_key=True,
        ),
        sa.Column(
            "part_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("spare_parts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("reference_number", sa.String(96), nullable=False),
        sa.Column("source_brand", sa.String(96), nullable=True),
        sa.UniqueConstraint("part_id", "reference_number", name="uq_part_cross_ref"),
    )
    op.create_index("ix_part_cross_references_ref", "part_cross_references", ["reference_number"])

    op.create_table(
        "part_fitments",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            primary_key=True,
        ),
        sa.Column(
            "part_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("spare_parts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("make", sa.String(100), nullable=True),
        sa.Column("model", sa.String(120), nullable=True),
        sa.Column("year_from", sa.Integer(), nullable=True),
        sa.Column("year_to", sa.Integer(), nullable=True),
        sa.Column("equipment_spec", sa.String(180), nullable=True),
    )
    op.create_index("ix_part_fitments_part_id", "part_fitments", ["part_id"])
    op.create_index("ix_part_fitments_make_model", "part_fitments", ["make", "model"])

    op.create_table(
        "warehouse_stock",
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
        sa.Column("qty_on_hand", sa.Numeric(14, 3), nullable=False, server_default="0.000"),
        sa.Column("qty_reserved", sa.Numeric(14, 3), nullable=False, server_default="0.000"),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint("warehouse_id", "part_id", name="uq_warehouse_stock_wh_part"),
    )
    op.create_index("ix_warehouse_stock_tenant_part", "warehouse_stock", ["tenant_id", "part_id"])

    op.create_table(
        "orders",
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
        sa.Column("order_number", sa.String(48), nullable=False),
        sa.Column("status", order_status, nullable=False, server_default="draft"),
        sa.Column("currency", sa.String(8), nullable=False, server_default="YER"),
        sa.Column("total_amount", sa.Numeric(14, 2), nullable=False, server_default="0.00"),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint("tenant_id", "order_number", name="uq_orders_tenant_number"),
    )
    op.create_index("ix_orders_tenant_id", "orders", ["tenant_id"])

    op.create_table(
        "order_items",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            primary_key=True,
        ),
        sa.Column(
            "order_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("orders.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "part_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("spare_parts.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("quantity", sa.Numeric(14, 3), nullable=False),
        sa.Column("unit_price", sa.Numeric(14, 2), nullable=False),
        sa.Column("line_total", sa.Numeric(14, 2), nullable=False),
    )
    op.create_index("ix_order_items_order_id", "order_items", ["order_id"])

    op.create_table(
        "order_thread_messages",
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
            "order_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("orders.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("sender_role", sa.String(32), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("attachment_url", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    )
    op.create_index(
        "ix_order_thread_messages_order_created",
        "order_thread_messages",
        ["order_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_table("order_thread_messages")
    op.drop_table("order_items")
    op.drop_table("orders")
    op.drop_table("warehouse_stock")
    op.drop_table("part_fitments")
    op.drop_table("part_cross_references")
    op.drop_table("spare_parts")
    op.drop_table("warehouses")
    op.drop_table("tenants")

    op.execute("DROP TYPE IF EXISTS order_status")
    op.execute("DROP TYPE IF EXISTS condition_grade")
    op.execute("DROP TYPE IF EXISTS part_vertical")
