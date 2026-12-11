"""store branding studio fields, member last-login tracking

Revision ID: 20261211_0013
Revises: 20261211_0012
Create Date: 2026-12-11 12:10:00

- ``tenant_branding``: banner_url, primary_color, secondary_color,
  invoice_footer_ar, invoice_footer_en (``primary_color`` backfilled from the
  legacy ``brand_color`` which stays in sync for SSR theming).
- ``platform_users.last_login_at``.
- ``store_memberships.membership_id`` gets a ``gen_random_uuid()`` default.
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "20261211_0013"
down_revision: str | None = "20261211_0012"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.add_column("tenant_branding", sa.Column("banner_url", sa.Text(), nullable=True))
    op.add_column("tenant_branding", sa.Column("primary_color", sa.String(16), nullable=True))
    op.add_column("tenant_branding", sa.Column("secondary_color", sa.String(16), nullable=True))
    op.add_column("tenant_branding", sa.Column("invoice_footer_ar", sa.Text(), nullable=True))
    op.add_column("tenant_branding", sa.Column("invoice_footer_en", sa.Text(), nullable=True))
    op.execute(
        "UPDATE tenant_branding SET primary_color = brand_color "
        "WHERE primary_color IS NULL AND brand_color ~ '^#[0-9A-Fa-f]{6}$'"
    )
    op.create_check_constraint(
        "ck_tenant_branding_primary_color",
        "tenant_branding",
        "primary_color IS NULL OR primary_color ~ '^#[0-9A-Fa-f]{6}$'",
    )
    op.create_check_constraint(
        "ck_tenant_branding_secondary_color",
        "tenant_branding",
        "secondary_color IS NULL OR secondary_color ~ '^#[0-9A-Fa-f]{6}$'",
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_branding_subdomain_host "
        "ON tenant_branding (lower(subdomain_host)) WHERE subdomain_host IS NOT NULL AND subdomain_host <> ''"
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_branding_custom_domain "
        "ON tenant_branding (lower(custom_domain)) WHERE custom_domain IS NOT NULL AND custom_domain <> ''"
    )

    op.add_column("platform_users", sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True))
    op.execute(
        """
        UPDATE platform_users u SET last_login_at = s.last_at
        FROM (SELECT user_id, max(created_at) AS last_at FROM platform_user_sessions GROUP BY user_id) s
        WHERE s.user_id = u.user_id
        """
    )
    op.execute("ALTER TABLE store_memberships ALTER COLUMN membership_id SET DEFAULT gen_random_uuid()")
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_store_memberships_store_active ON store_memberships (store_id, is_active)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_store_memberships_store_active")
    op.execute("ALTER TABLE store_memberships ALTER COLUMN membership_id DROP DEFAULT")
    op.drop_column("platform_users", "last_login_at")
    op.execute("DROP INDEX IF EXISTS uq_tenant_branding_custom_domain")
    op.execute("DROP INDEX IF EXISTS uq_tenant_branding_subdomain_host")
    op.drop_constraint("ck_tenant_branding_secondary_color", "tenant_branding", type_="check")
    op.drop_constraint("ck_tenant_branding_primary_color", "tenant_branding", type_="check")
    for column in ("invoice_footer_en", "invoice_footer_ar", "secondary_color", "primary_color", "banner_url"):
        op.drop_column("tenant_branding", column)
