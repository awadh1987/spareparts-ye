"""Add additive multi-image gallery and 15s short video columns to spare_parts."""

from __future__ import annotations

from alembic import op

revision: str = "20261231_0025"
down_revision: str | None = "20261231_0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE spare_parts
            ADD COLUMN IF NOT EXISTS media_gallery JSONB NOT NULL DEFAULT '[]'::jsonb,
            ADD COLUMN IF NOT EXISTS short_video_url TEXT NULL,
            ADD COLUMN IF NOT EXISTS video_poster_url TEXT NULL,
            ADD COLUMN IF NOT EXISTS video_duration_sec DOUBLE PRECISION NULL;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE spare_parts
            DROP COLUMN IF EXISTS video_duration_sec,
            DROP COLUMN IF EXISTS video_poster_url,
            DROP COLUMN IF EXISTS short_video_url,
            DROP COLUMN IF EXISTS media_gallery;
        """
    )
