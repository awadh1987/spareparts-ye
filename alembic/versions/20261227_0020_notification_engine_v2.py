"""Notification Engine v2: severity, target_route, dedup_key, portal_client_id, archived_at."""

from __future__ import annotations

from alembic import op

revision: str = "20261227_0020"
down_revision: str | None = "20261226_0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    statements = [
        "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS severity VARCHAR(16) NOT NULL DEFAULT 'info'",
        "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS target_route VARCHAR(160)",
        "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS dedup_key VARCHAR(160)",
        "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS portal_client_id UUID",
        "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ",
        "ALTER TABLE notifications DROP CONSTRAINT IF EXISTS ck_notifications_recipient_scope",
        "ALTER TABLE notifications ADD CONSTRAINT ck_notifications_recipient_scope CHECK (recipient_scope IN ('staff', 'admin', 'portal', 'client'))",
        "CREATE INDEX IF NOT EXISTS ix_notifications_scope_active ON notifications (recipient_scope, tenant_id, is_read, created_at DESC) WHERE archived_at IS NULL",
        "CREATE INDEX IF NOT EXISTS ix_notifications_client_active ON notifications (tenant_id, portal_client_id, is_read, created_at DESC) WHERE archived_at IS NULL",
        "CREATE INDEX IF NOT EXISTS ix_notifications_dedup_active ON notifications (tenant_id, recipient_scope, dedup_key) WHERE dedup_key IS NOT NULL AND is_read = FALSE AND archived_at IS NULL",
    ]
    for sql in statements:
        op.execute(sql)


def downgrade() -> None:
    statements = [
        "DROP INDEX IF EXISTS ix_notifications_dedup_active",
        "DROP INDEX IF EXISTS ix_notifications_client_active",
        "DROP INDEX IF EXISTS ix_notifications_scope_active",
        "ALTER TABLE notifications DROP CONSTRAINT IF EXISTS ck_notifications_recipient_scope",
        "ALTER TABLE notifications ADD CONSTRAINT ck_notifications_recipient_scope CHECK (recipient_scope IN ('staff', 'admin', 'portal'))",
        "ALTER TABLE notifications DROP COLUMN IF EXISTS archived_at",
        "ALTER TABLE notifications DROP COLUMN IF EXISTS portal_client_id",
        "ALTER TABLE notifications DROP COLUMN IF EXISTS dedup_key",
        "ALTER TABLE notifications DROP COLUMN IF EXISTS target_route",
        "ALTER TABLE notifications DROP COLUMN IF EXISTS severity",
    ]
    for sql in statements:
        op.execute(sql)
