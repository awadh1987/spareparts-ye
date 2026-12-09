"""enforce quote currency and quoted RFQ fields

Revision ID: 20261219_0010
Revises: 20261219_0009
Create Date: 2026-12-19 03:00:00
"""

from __future__ import annotations

from alembic import op

revision: str = "20261219_0010"
down_revision: str | None = "20261219_0009"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.create_check_constraint(
        "ck_rfq_quote_currency",
        "rfq_requests",
        "quote_currency IS NULL OR quote_currency IN ('YER', 'USD', 'SAR')",
    )
    op.create_check_constraint(
        "ck_rfq_quoted_has_amount_currency",
        "rfq_requests",
        "status <> 'quoted' OR (quote_amount IS NOT NULL AND quote_currency IS NOT NULL)",
    )


def downgrade() -> None:
    op.drop_constraint("ck_rfq_quoted_has_amount_currency", "rfq_requests", type_="check")
    op.drop_constraint("ck_rfq_quote_currency", "rfq_requests", type_="check")
