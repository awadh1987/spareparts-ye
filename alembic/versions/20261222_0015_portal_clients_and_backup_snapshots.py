"""workshop portal clients/sessions and store backup snapshots (additive)

Revision ID: 20261222_0015
Revises: 20261221_0014
Create Date: 2026-12-11 20:45:00
"""

from __future__ import annotations

from alembic import op

revision: str = "20261222_0015"
down_revision: str | None = "20261221_0014"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS portal_clients (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            store_slug VARCHAR(63) NOT NULL REFERENCES tenants(slug) ON DELETE CASCADE,
            client_code VARCHAR(32) NOT NULL,
            workshop_name VARCHAR(160) NOT NULL,
            contact_name VARCHAR(160),
            phone VARCHAR(32),
            email VARCHAR(160),
            password_hash TEXT NOT NULL,
            status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
            credit_status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
            credit_limit NUMERIC(14,2) NOT NULL DEFAULT 0,
            currency VARCHAR(8) NOT NULL DEFAULT 'YER',
            coa_account_code VARCHAR(16),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_portal_clients_status CHECK (status IN ('ACTIVE','SUSPENDED')),
            CONSTRAINT ck_portal_clients_credit_status CHECK (credit_status IN ('NONE','PENDING','APPROVED')),
            CONSTRAINT ck_portal_clients_credit_limit CHECK (credit_limit >= 0),
            CONSTRAINT ck_portal_clients_contact CHECK (phone IS NOT NULL OR email IS NOT NULL),
            CONSTRAINT ck_portal_clients_coa CHECK (coa_account_code IS NULL OR coa_account_code ~ '^1121[0-9]{2,6}$')
        )
        """
    )
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_portal_clients_code ON portal_clients (store_slug, client_code)")
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_portal_clients_email ON portal_clients (store_slug, lower(email)) "
        "WHERE email IS NOT NULL"
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_portal_clients_phone ON portal_clients (store_slug, phone) "
        "WHERE phone IS NOT NULL"
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS portal_client_sessions (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            client_id UUID NOT NULL REFERENCES portal_clients(id) ON DELETE CASCADE,
            store_slug VARCHAR(63) NOT NULL,
            token_hash VARCHAR(64) NOT NULL UNIQUE,
            expires_at TIMESTAMPTZ NOT NULL,
            revoked_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            ip_address VARCHAR(64),
            user_agent TEXT
        )
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS ix_portal_sessions_client ON portal_client_sessions (client_id)")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS store_backup_snapshots (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            store_slug VARCHAR(63) NOT NULL REFERENCES tenants(slug) ON DELETE CASCADE,
            kind VARCHAR(32) NOT NULL,
            created_by VARCHAR(255),
            payload_json JSONB NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_store_backup_kind CHECK (
                kind IN ('manual_export','pre_reset_safety','pre_restore_safety','restored_from')
            )
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_store_backup_snapshots_store ON store_backup_snapshots (store_slug, created_at DESC)"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS store_backup_snapshots")
    op.execute("DROP TABLE IF EXISTS portal_client_sessions")
    op.execute("DROP TABLE IF EXISTS portal_clients")
