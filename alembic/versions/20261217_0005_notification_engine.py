"""add tenant and role-scoped notification storage

Revision ID: 20261217_0005
Revises: 20261216_0004
Create Date: 2026-12-17 00:00:00
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "20261217_0005"
down_revision: str | None = "20261216_0004"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    if not sa.inspect(op.get_bind()).has_table("notifications"):
        op.create_table(
            "notifications",
            sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True),
            sa.Column(
                "tenant_id",
                sa.Uuid(as_uuid=True),
                sa.ForeignKey("tenants.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("recipient_scope", sa.String(16), nullable=False),
            sa.Column("category", sa.String(48), nullable=False),
            sa.Column("title_en", sa.Text(), nullable=False),
            sa.Column("title_ar", sa.Text(), nullable=False),
            sa.Column("body_en", sa.Text(), nullable=False),
            sa.Column("body_ar", sa.Text(), nullable=False),
            sa.Column("entity_type", sa.String(48), nullable=True),
            sa.Column("entity_id", sa.String(128), nullable=True),
            sa.Column(
                "is_read",
                sa.Boolean(),
                nullable=False,
                server_default=sa.text("false"),
            ),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("CURRENT_TIMESTAMP"),
            ),
            sa.CheckConstraint(
                "recipient_scope IN ('staff', 'admin', 'portal')",
                name="ck_notifications_recipient_scope",
            ),
        )
    indexes = {index["name"] for index in sa.inspect(op.get_bind()).get_indexes("notifications")}
    if "ix_notifications_scope_read_created" not in indexes:
        op.create_index(
            "ix_notifications_scope_read_created",
            "notifications",
            ["recipient_scope", "is_read", "created_at"],
        )
    if "ix_notifications_tenant_scope_created" not in indexes:
        op.create_index(
            "ix_notifications_tenant_scope_created",
            "notifications",
            ["tenant_id", "recipient_scope", "created_at"],
        )
    if "ix_notifications_entity" not in indexes:
        op.create_index(
            "ix_notifications_entity",
            "notifications",
            ["entity_type", "entity_id"],
        )


def downgrade() -> None:
    op.drop_index("ix_notifications_entity", table_name="notifications")
    op.drop_index("ix_notifications_tenant_scope_created", table_name="notifications")
    op.drop_index("ix_notifications_scope_read_created", table_name="notifications")
    op.drop_table("notifications")
