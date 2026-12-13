"""add platform_users.username and password_reset_tokens

Revision ID: 20261211_0012
Revises: 20261211_0011
Create Date: 2026-12-11 12:00:00

- ``platform_users.username``: nullable, case-insensitively unique login handle.
  Existing users are backfilled from the local part of their e-mail address,
  sanitised to ``[a-z0-9._-]`` and de-duplicated with a numeric suffix.
- ``password_reset_tokens``: single-use, short-lived, hashed reset tokens.
- ``platform_users.user_id`` gets a ``gen_random_uuid()`` default so the admin
  "create user" endpoint (which omits ``user_id``) can insert rows.
"""

from __future__ import annotations

import re

import sqlalchemy as sa

from alembic import op

revision: str = "20261211_0012"
down_revision: str | None = "20261211_0011"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None

USERNAME_PATTERN = r"^[a-z0-9][a-z0-9._-]{2,63}$"


def _base_username(email: str) -> str:
    local = (email or "").split("@", 1)[0].lower()
    base = re.sub(r"[^a-z0-9._-]", "", local)
    base = re.sub(r"^[^a-z0-9]+", "", base)[:56]
    if len(base) < 3:
        base = f"user{base}" if base else "user"
        base = base.ljust(3, "0")
    return base


def upgrade() -> None:
    bind = op.get_bind()

    # Bootstrap hybrid/out-of-band platform tables and tenant columns idempotently
    # so `alembic upgrade head` replays cleanly from an empty PostgreSQL database.
    op.execute(
        """
        ALTER TABLE tenants
            ADD COLUMN IF NOT EXISTS subscription_status VARCHAR(24) NOT NULL DEFAULT 'TRIALING',
            ADD COLUMN IF NOT EXISTS trial_started_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS trial_used_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS selected_plan VARCHAR(64),
            ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS suspension_reason VARCHAR(128)
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS platform_users (
            user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            email VARCHAR(255) NOT NULL UNIQUE,
            full_name VARCHAR(160) NOT NULL,
            platform_role VARCHAR(32) NOT NULL DEFAULT 'BUYER',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            phone VARCHAR(40),
            whatsapp VARCHAR(40),
            city VARCHAR(100),
            job_title VARCHAR(120),
            avatar_url TEXT,
            bio TEXT,
            preferred_lang VARCHAR(8) NOT NULL DEFAULT 'ar',
            preferred_currency VARCHAR(8) NOT NULL DEFAULT 'YER',
            password_hash TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS stores (
            store_id UUID PRIMARY KEY,
            slug VARCHAR(80) NOT NULL UNIQUE,
            display_name VARCHAR(160) NOT NULL,
            provisioning_state VARCHAR(24) NOT NULL DEFAULT 'READY',
            status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
            lock_reason TEXT,
            db_name VARCHAR(128) NOT NULL UNIQUE,
            db_host VARCHAR(255) NOT NULL DEFAULT '127.0.0.1',
            db_port INTEGER NOT NULL DEFAULT 5432,
            db_secret_ref VARCHAR(255) NOT NULL DEFAULT 'env://SPMP_STORE_DB_PASSWORD',
            schema_version VARCHAR(64) NOT NULL DEFAULT '0004_rma_and_core',
            currency_code CHAR(3) NOT NULL DEFAULT 'YER',
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS platform_user_sessions (
            session_id UUID PRIMARY KEY,
            user_id UUID NOT NULL REFERENCES platform_users(user_id) ON DELETE CASCADE,
            token_hash VARCHAR(128) NOT NULL UNIQUE,
            revoked_at TIMESTAMPTZ,
            expires_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS store_memberships (
            membership_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id UUID NOT NULL REFERENCES platform_users(user_id) ON DELETE CASCADE,
            store_id UUID NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
            role_code VARCHAR(32) NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            title_label VARCHAR(120),
            permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (user_id, store_id, role_code)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS admin_async_jobs (
            job_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            job_type VARCHAR(64) NOT NULL,
            target_store_id UUID,
            params_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            status VARCHAR(24) NOT NULL DEFAULT 'QUEUED',
            progress_pct INTEGER NOT NULL DEFAULT 0,
            result_json JSONB,
            error_text TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS canonical_parts (
            part_id UUID PRIMARY KEY,
            sku_canonical VARCHAR(100) NOT NULL,
            sku_normalized VARCHAR(100) NOT NULL,
            title VARCHAR(255) NOT NULL,
            brand VARCHAR(120),
            category VARCHAR(120)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS marketplace_offer_index (
            offer_id UUID PRIMARY KEY,
            store_id UUID NOT NULL,
            store_slug VARCHAR(80),
            store_name VARCHAR(160),
            store_status VARCHAR(24),
            is_listable BOOLEAN NOT NULL DEFAULT FALSE,
            part_id UUID NOT NULL,
            sku_canonical VARCHAR(100),
            sku_normalized VARCHAR(100),
            store_sku_normalized VARCHAR(100),
            title VARCHAR(255),
            brand VARCHAR(120),
            category VARCHAR(120),
            condition_grade VARCHAR(24),
            unit_price NUMERIC(14,2),
            currency_code CHAR(3),
            available_qty INTEGER NOT NULL DEFAULT 0,
            source_updated_at TIMESTAMPTZ,
            projected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (store_id, part_id, condition_grade)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS order_outbox_events (
            event_id UUID PRIMARY KEY,
            target_store_id UUID,
            event_type VARCHAR(64) NOT NULL,
            payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
            retry_count INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            processed_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS parent_orders (
            parent_order_id UUID PRIMARY KEY,
            composite_status VARCHAR(32),
            updated_at TIMESTAMPTZ
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS rfq_store_quotes (
            quote_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            rfq_id UUID,
            store_id UUID,
            status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
            expires_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS store_event_dedup (
            event_id UUID PRIMARY KEY,
            store_id UUID,
            event_type VARCHAR(64),
            processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS sub_order_routing_index (
            sub_order_id UUID PRIMARY KEY,
            sub_order_status VARCHAR(32),
            synced_at TIMESTAMPTZ,
            updated_at TIMESTAMPTZ
        )
        """
    )

    op.execute("ALTER TABLE platform_users ALTER COLUMN user_id SET DEFAULT gen_random_uuid()")
    op.execute("ALTER TABLE platform_users ADD COLUMN IF NOT EXISTS username VARCHAR(64)")

    rows = bind.execute(
        sa.text("SELECT user_id, email, username FROM platform_users ORDER BY created_at, user_id")
    ).all()
    taken: set[str] = {str(r[2]).lower() for r in rows if r[2]}
    for user_id, email, existing_username in rows:
        if existing_username:
            continue
        base = _base_username(email)
        candidate, n = base, 1
        while candidate in taken:
            n += 1
            candidate = f"{base}_{n}"
        taken.add(candidate)
        bind.execute(
            sa.text("UPDATE platform_users SET username = :u WHERE user_id = :id"),
            {"u": candidate, "id": user_id},
        )

    op.execute(
        f"""
        DO $$
        BEGIN
            ALTER TABLE platform_users
                ADD CONSTRAINT ck_platform_users_username_format
                CHECK (username IS NULL OR username ~ '{USERNAME_PATTERN}');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_platform_users_username_lower ON platform_users (lower(username))"
    )
    op.execute("CREATE INDEX IF NOT EXISTS ix_platform_users_email_lower ON platform_users (lower(email))")

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid NOT NULL REFERENCES platform_users(user_id) ON DELETE CASCADE,
          token_hash char(64) NOT NULL UNIQUE,
          expires_at timestamptz NOT NULL,
          used_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now(),
          CHECK (expires_at > created_at)
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_password_reset_tokens_user ON password_reset_tokens (user_id, created_at DESC)"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS password_reset_tokens")
    op.execute("DROP INDEX IF EXISTS ix_platform_users_email_lower")
    op.execute("DROP INDEX IF EXISTS uq_platform_users_username_lower")
    op.drop_constraint("ck_platform_users_username_format", "platform_users", type_="check")
    op.drop_column("platform_users", "username")
    op.execute("ALTER TABLE platform_users ALTER COLUMN user_id DROP DEFAULT")
