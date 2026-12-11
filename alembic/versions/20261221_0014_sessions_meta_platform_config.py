"""session device metadata and platform landing/theme config (additive)

Revision ID: 20261221_0014
Revises: 20261211_0013
Create Date: 2026-12-11 20:30:00

- ``platform_user_sessions``: nullable ``user_agent``, ``ip_address``, ``last_seen_at``.
- ``platform_config``: singleton JSONB row for landing-studio / theme settings.
"""

from __future__ import annotations

from alembic import op

revision: str = "20261221_0014"
down_revision: str | None = "20261211_0013"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE platform_user_sessions ADD COLUMN IF NOT EXISTS user_agent TEXT")
    op.execute("ALTER TABLE platform_user_sessions ADD COLUMN IF NOT EXISTS ip_address VARCHAR(64)")
    op.execute("ALTER TABLE platform_user_sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS platform_config (
            config_key VARCHAR(64) PRIMARY KEY,
            config_value JSONB NOT NULL DEFAULT '{}'::jsonb,
            updated_by VARCHAR(255),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS platform_config")
    op.execute("ALTER TABLE platform_user_sessions DROP COLUMN IF EXISTS last_seen_at")
    op.execute("ALTER TABLE platform_user_sessions DROP COLUMN IF EXISTS ip_address")
    op.execute("ALTER TABLE platform_user_sessions DROP COLUMN IF EXISTS user_agent")
