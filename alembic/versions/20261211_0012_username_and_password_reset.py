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

    op.execute("ALTER TABLE platform_users ALTER COLUMN user_id SET DEFAULT gen_random_uuid()")
    op.add_column("platform_users", sa.Column("username", sa.String(64), nullable=True))

    rows = bind.execute(
        sa.text("SELECT user_id, email FROM platform_users ORDER BY created_at, user_id")
    ).all()
    taken: set[str] = set()
    for user_id, email in rows:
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

    op.create_check_constraint(
        "ck_platform_users_username_format",
        "platform_users",
        f"username IS NULL OR username ~ '{USERNAME_PATTERN}'",
    )
    op.execute(
        "CREATE UNIQUE INDEX uq_platform_users_username_lower ON platform_users (lower(username))"
    )
    op.execute("CREATE INDEX IF NOT EXISTS ix_platform_users_email_lower ON platform_users (lower(email))")

    op.execute(
        """
        CREATE TABLE password_reset_tokens (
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
        "CREATE INDEX ix_password_reset_tokens_user ON password_reset_tokens (user_id, created_at DESC)"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS password_reset_tokens")
    op.execute("DROP INDEX IF EXISTS ix_platform_users_email_lower")
    op.execute("DROP INDEX IF EXISTS uq_platform_users_username_lower")
    op.drop_constraint("ck_platform_users_username_format", "platform_users", type_="check")
    op.drop_column("platform_users", "username")
    op.execute("ALTER TABLE platform_users ALTER COLUMN user_id DROP DEFAULT")
