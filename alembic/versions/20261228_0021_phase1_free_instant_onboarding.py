"""Phase 1: free instant onboarding status and payment_status columns."""

from __future__ import annotations

from alembic import op

revision: str = "20261228_0021"
down_revision: str | None = "20261227_0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    statements = [
        "ALTER TABLE tenants ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'active'",
        "ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_status VARCHAR(32) NOT NULL DEFAULT 'not_required'",
        "ALTER TABLE tenant_branding ADD COLUMN IF NOT EXISTS payment_status VARCHAR(32) NOT NULL DEFAULT 'not_required'",
    ]
    for sql in statements:
        op.execute(sql)


def downgrade() -> None:
    statements = [
        "ALTER TABLE tenant_branding DROP COLUMN IF EXISTS payment_status",
        "ALTER TABLE tenants DROP COLUMN IF EXISTS payment_status",
        "ALTER TABLE tenants DROP COLUMN IF EXISTS status",
    ]
    for sql in statements:
        op.execute(sql)
