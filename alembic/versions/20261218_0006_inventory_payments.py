"""multi-warehouse inventory buckets and payment settlement ledger

Revision ID: 20261218_0006
Revises: 20261217_0005
Create Date: 2026-12-18 00:00:00
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "20261218_0006"
down_revision: str | None = "20261217_0005"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def _column_names(table_name: str) -> set[str]:
    return {column["name"] for column in sa.inspect(op.get_bind()).get_columns(table_name)}


def _constraint_names(table_name: str) -> set[str]:
    inspector = sa.inspect(op.get_bind())
    return {
        constraint.get("name")
        for constraint in inspector.get_check_constraints(table_name)
        if constraint.get("name")
    }


def upgrade() -> None:
    stock_columns = _column_names("warehouse_stock")
    if "qty_staged" not in stock_columns:
        op.add_column(
            "warehouse_stock",
            sa.Column("qty_staged", sa.Numeric(14, 3), nullable=False, server_default="0.000"),
        )
    stock_checks = _constraint_names("warehouse_stock")
    for name, condition in (
        (
            "ck_warehouse_stock_nonnegative",
            "qty_on_hand >= 0 AND qty_reserved >= 0 AND qty_staged >= 0",
        ),
        ("ck_warehouse_stock_allocated", "qty_reserved + qty_staged <= qty_on_hand"),
    ):
        if name not in stock_checks:
            op.create_check_constraint(name, "warehouse_stock", condition)

    part_columns = _column_names("spare_parts")
    if "base_unit_label" not in part_columns:
        op.add_column(
            "spare_parts",
            sa.Column("base_unit_label", sa.String(32), nullable=False, server_default="piece"),
        )
    if "pack_multiplier" not in part_columns:
        op.add_column(
            "spare_parts",
            sa.Column("pack_multiplier", sa.Numeric(14, 3), nullable=False, server_default="1.000"),
        )
    if "reorder_qty" not in part_columns:
        op.add_column(
            "spare_parts",
            sa.Column("reorder_qty", sa.Numeric(14, 3), nullable=False, server_default="5.000"),
        )
    part_checks = _constraint_names("spare_parts")
    if "ck_spare_parts_pack_multiplier_positive" not in part_checks:
        op.create_check_constraint(
            "ck_spare_parts_pack_multiplier_positive",
            "spare_parts",
            "pack_multiplier > 0",
        )
    if "ck_spare_parts_reorder_nonnegative" not in part_checks:
        op.create_check_constraint(
            "ck_spare_parts_reorder_nonnegative",
            "spare_parts",
            "reorder_qty >= 0",
        )

    if not sa.inspect(op.get_bind()).has_table("part_unit_tiers"):
        op.create_table(
            "part_unit_tiers",
            sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True),
            sa.Column(
                "tenant_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "part_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("spare_parts.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("unit_label", sa.String(32), nullable=False),
            sa.Column("base_unit_label", sa.String(32), nullable=False),
            sa.Column("pack_multiplier", sa.Numeric(14, 3), nullable=False),
            sa.Column("is_default", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.CheckConstraint(
                "pack_multiplier > 0", name="ck_part_unit_tiers_multiplier_positive"
            ),
            sa.UniqueConstraint("part_id", "unit_label", name="uq_part_unit_tiers_part_unit"),
        )
        op.create_index(
            "ix_part_unit_tiers_tenant_part", "part_unit_tiers", ["tenant_id", "part_id"]
        )
    op.execute(
        """
        INSERT INTO part_unit_tiers
            (id, tenant_id, part_id, unit_label, base_unit_label, pack_multiplier, is_default)
        SELECT gen_random_uuid(), tenant_id, id, unit_label, base_unit_label, pack_multiplier, TRUE
        FROM spare_parts
        ON CONFLICT (part_id, unit_label) DO NOTHING
        """
    )

    movement_columns = _column_names("stock_movements")
    movement_additions = (
        ("delta_staged", sa.Numeric(14, 3), False, "0.000"),
        ("qty_staged_after", sa.Numeric(14, 3), False, "0.000"),
        ("from_bin", sa.String(64), True, None),
        ("to_bin", sa.String(64), True, None),
        ("reference", sa.String(128), True, None),
        ("actor", sa.String(120), True, None),
    )
    for name, column_type, nullable, default in movement_additions:
        if name not in movement_columns:
            op.add_column(
                "stock_movements",
                sa.Column(
                    name,
                    column_type,
                    nullable=nullable,
                    server_default=default,
                ),
            )

    if not sa.inspect(op.get_bind()).has_table("payment_transactions"):
        op.create_table(
            "payment_transactions",
            sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True),
            sa.Column(
                "tenant_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "order_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("orders.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column(
                "parent_payment_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("payment_transactions.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("kind", sa.String(16), nullable=False, server_default="payment"),
            sa.Column("invoice_ref", sa.String(120), nullable=True),
            sa.Column("subscription_ref", sa.String(120), nullable=True),
            sa.Column("amount", sa.Numeric(14, 2), nullable=False),
            sa.Column("currency", sa.String(8), nullable=False),
            sa.Column("payment_method", sa.String(32), nullable=False),
            sa.Column("transaction_ref", sa.String(120), nullable=False),
            sa.Column("proof_url", sa.Text(), nullable=True),
            sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("created_by", sa.String(120), nullable=False),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
            sa.Column("settled_by", sa.String(120), nullable=True),
            sa.Column("settled_at", sa.DateTime(timezone=True), nullable=True),
            sa.CheckConstraint(
                "kind IN ('payment', 'refund')", name="ck_payment_transactions_kind"
            ),
            sa.CheckConstraint(
                "status IN ('pending', 'settled')", name="ck_payment_transactions_status"
            ),
            sa.CheckConstraint("amount > 0", name="ck_payment_transactions_amount_positive"),
            sa.CheckConstraint(
                "payment_method IN ('kuraimi', 'jawali', 'onecash', 'jeeb', 'bank_transfer', 'cash', 'wallet_other')",
                name="ck_payment_transactions_method",
            ),
            sa.CheckConstraint(
                "(order_id IS NOT NULL)::int + (invoice_ref IS NOT NULL)::int + (subscription_ref IS NOT NULL)::int = 1",
                name="ck_payment_transactions_single_reference",
            ),
            sa.UniqueConstraint(
                "tenant_id", "transaction_ref", name="uq_payment_transactions_tenant_ref"
            ),
        )
        op.create_index(
            "ix_payment_transactions_tenant_created",
            "payment_transactions",
            ["tenant_id", "created_at"],
        )
        op.create_index(
            "ix_payment_transactions_order_status",
            "payment_transactions",
            ["order_id", "status"],
        )
        op.create_index(
            "ix_payment_transactions_parent",
            "payment_transactions",
            ["parent_payment_id"],
        )

    if not sa.inspect(op.get_bind()).has_table("payment_events"):
        op.create_table(
            "payment_events",
            sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True),
            sa.Column(
                "tenant_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "payment_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("payment_transactions.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("event_type", sa.String(32), nullable=False),
            sa.Column("actor", sa.String(120), nullable=False),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("now()"),
            ),
        )
        op.create_index(
            "ix_payment_events_payment_created", "payment_events", ["payment_id", "created_at"]
        )


def downgrade() -> None:
    op.drop_index("ix_payment_events_payment_created", table_name="payment_events")
    op.drop_table("payment_events")
    op.drop_index("ix_payment_transactions_parent", table_name="payment_transactions")
    op.drop_index("ix_payment_transactions_order_status", table_name="payment_transactions")
    op.drop_index("ix_payment_transactions_tenant_created", table_name="payment_transactions")
    op.drop_table("payment_transactions")
    for column in ("actor", "reference", "to_bin", "from_bin", "qty_staged_after", "delta_staged"):
        op.drop_column("stock_movements", column)
    op.drop_index("ix_part_unit_tiers_tenant_part", table_name="part_unit_tiers")
    op.drop_table("part_unit_tiers")
    op.drop_constraint("ck_spare_parts_pack_multiplier_positive", "spare_parts", type_="check")
    op.drop_constraint("ck_spare_parts_reorder_nonnegative", "spare_parts", type_="check")
    op.drop_column("spare_parts", "reorder_qty")
    op.drop_column("spare_parts", "pack_multiplier")
    op.drop_column("spare_parts", "base_unit_label")
    op.drop_constraint("ck_warehouse_stock_allocated", "warehouse_stock", type_="check")
    op.drop_constraint("ck_warehouse_stock_nonnegative", "warehouse_stock", type_="check")
    op.drop_column("warehouse_stock", "qty_staged")
