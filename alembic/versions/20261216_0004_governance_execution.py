"""persist governance payload execution outcomes

Revision ID: 20261216_0004
Revises: 20261215_0003
Create Date: 2026-12-16 00:00:00
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "20261216_0004"
down_revision: str | None = "20261215_0003"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {column["name"] for column in inspector.get_columns("governance_requests")}
    additions: list[sa.Column[object]] = [
        sa.Column("execution_status", sa.String(24), nullable=True),
        sa.Column("execution_result", sa.JSON(), nullable=True),
        sa.Column("execution_attempted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("executed_at", sa.DateTime(timezone=True), nullable=True),
    ]
    for column in additions:
        if column.name not in columns:
            op.add_column("governance_requests", column)


def downgrade() -> None:
    columns = {
        column["name"] for column in sa.inspect(op.get_bind()).get_columns("governance_requests")
    }
    for column_name in (
        "executed_at",
        "execution_attempted_at",
        "execution_result",
        "execution_status",
    ):
        if column_name in columns:
            op.drop_column("governance_requests", column_name)
