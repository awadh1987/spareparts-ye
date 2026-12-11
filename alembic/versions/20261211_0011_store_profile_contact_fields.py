"""add the optional store profile contact and domain fields

Revision ID: 20261211_0011
Revises: 20261219_0010
Create Date: 2026-12-11 00:00:00
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision: str = "20261211_0011"
down_revision: str | None = "20261219_0010"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.add_column("tenant_branding", sa.Column("support_email", sa.String(255), nullable=True))
    op.add_column("tenant_branding", sa.Column("address_ar", sa.Text(), nullable=True))
    op.add_column("tenant_branding", sa.Column("address_en", sa.Text(), nullable=True))
    op.add_column("tenant_branding", sa.Column("working_hours", sa.Text(), nullable=True))
    op.add_column("tenant_branding", sa.Column("tax_or_cr_number", sa.String(120), nullable=True))
    op.add_column("tenant_branding", sa.Column("custom_domain", sa.String(255), nullable=True))
    op.add_column("tenant_branding", sa.Column("subdomain_host", sa.String(255), nullable=True))


def downgrade() -> None:
    op.drop_column("tenant_branding", "subdomain_host")
    op.drop_column("tenant_branding", "custom_domain")
    op.drop_column("tenant_branding", "tax_or_cr_number")
    op.drop_column("tenant_branding", "working_hours")
    op.drop_column("tenant_branding", "address_en")
    op.drop_column("tenant_branding", "address_ar")
    op.drop_column("tenant_branding", "support_email")
