"""client portal access and governance records

Revision ID: 20261215_0003
Revises: 20261209_0002
Create Date: 2026-12-15 00:00:00
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "20261215_0003"
down_revision: str | None = "20261209_0002"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def _column_names(inspector: sa.Inspector, table_name: str) -> set[str]:
    return {column["name"] for column in inspector.get_columns(table_name)}


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if "buyer_access_token_hash" not in _column_names(inspector, "orders"):
        op.add_column(
            "orders",
            sa.Column("buyer_access_token_hash", sa.String(64), nullable=True),
        )
    if "reviewed_by" not in _column_names(inspector, "saas_payments"):
        op.add_column(
            "saas_payments",
            sa.Column("reviewed_by", sa.String(160), nullable=True),
        )
    order_indexes = {
        index["name"] for index in sa.inspect(bind).get_indexes("orders") if index.get("name")
    }
    if "ix_orders_buyer_access_token_hash" not in order_indexes:
        op.create_index(
            "ix_orders_buyer_access_token_hash",
            "orders",
            ["buyer_access_token_hash"],
        )

    if not inspector.has_table("governance_requests"):
        op.create_table(
            "governance_requests",
            sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True),
            sa.Column(
                "tenant_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                nullable=True,
            ),
            sa.Column("entity_type", sa.String(48), nullable=False),
            sa.Column("entity_id", sa.String(128), nullable=True),
            sa.Column("requested_action", sa.String(48), nullable=False),
            sa.Column("payload", sa.JSON(), nullable=False),
            sa.Column("status", sa.String(32), nullable=False, server_default="draft"),
            sa.Column("submitted_by", sa.String(160), nullable=False),
            sa.Column(
                "submitted_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("CURRENT_TIMESTAMP"),
            ),
            sa.Column("reviewed_by", sa.String(160), nullable=True),
            sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("review_notes", sa.Text(), nullable=True),
        )
    request_indexes = {
        index["name"]
        for index in sa.inspect(bind).get_indexes("governance_requests")
        if index.get("name")
    }
    if "ix_governance_requests_tenant_status" not in request_indexes:
        op.create_index(
            "ix_governance_requests_tenant_status",
            "governance_requests",
            ["tenant_id", "status", "submitted_at"],
        )

    if not inspector.has_table("governance_audit_log"):
        op.create_table(
            "governance_audit_log",
            sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True),
            sa.Column(
                "tenant_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("tenants.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("entity_type", sa.String(48), nullable=False),
            sa.Column("entity_id", sa.String(128), nullable=True),
            sa.Column("action", sa.String(48), nullable=False),
            sa.Column("actor", sa.String(160), nullable=False),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("details", sa.JSON(), nullable=False),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("CURRENT_TIMESTAMP"),
            ),
        )
    audit_indexes = {
        index["name"]
        for index in sa.inspect(bind).get_indexes("governance_audit_log")
        if index.get("name")
    }
    if "ix_governance_audit_log_tenant_type_action" not in audit_indexes:
        op.create_index(
            "ix_governance_audit_log_tenant_type_action",
            "governance_audit_log",
            ["tenant_id", "entity_type", "action", "created_at"],
        )


def downgrade() -> None:
    op.drop_index("ix_governance_audit_log_tenant_type_action", table_name="governance_audit_log")
    op.drop_table("governance_audit_log")
    op.drop_index("ix_governance_requests_tenant_status", table_name="governance_requests")
    op.drop_table("governance_requests")
    op.drop_index("ix_orders_buyer_access_token_hash", table_name="orders")
    op.drop_column("orders", "buyer_access_token_hash")
    op.drop_column("saas_payments", "reviewed_by")
