"""preserve posted-account protection while allowing tenant deletion

Revision ID: 20261219_0009
Revises: 20261219_0008
Create Date: 2026-12-19 02:00:00
"""

from __future__ import annotations

from alembic import op

revision: str = "20261219_0009"
down_revision: str | None = "20261219_0008"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.drop_constraint(
        "accounting_journal_lines_tenant_id_account_id_fkey",
        "accounting_journal_lines",
        type_="foreignkey",
    )
    op.create_foreign_key(
        "fk_accounting_journal_lines_tenant_account",
        "accounting_journal_lines",
        "accounting_accounts",
        ["tenant_id", "account_id"],
        ["tenant_id", "id"],
        ondelete="CASCADE",
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION reject_accounting_account_delete()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF pg_trigger_depth() <= 1 AND EXISTS (
                SELECT 1 FROM accounting_journal_lines
                WHERE tenant_id = OLD.tenant_id AND account_id = OLD.id
            ) THEN
                RAISE EXCEPTION 'Accounts referenced by posted journal entries cannot be deleted';
            END IF;
            RETURN OLD;
        END;
        $$
        """
    )
    op.execute(
        "DROP TRIGGER IF EXISTS trg_accounting_accounts_immutable_delete ON accounting_accounts"
    )
    op.execute(
        """
        CREATE TRIGGER trg_accounting_accounts_immutable_delete
        BEFORE DELETE ON accounting_accounts
        FOR EACH ROW EXECUTE FUNCTION reject_accounting_account_delete()
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER trg_accounting_accounts_immutable_delete ON accounting_accounts")
    op.execute("DROP FUNCTION reject_accounting_account_delete()")
    op.drop_constraint(
        "fk_accounting_journal_lines_tenant_account",
        "accounting_journal_lines",
        type_="foreignkey",
    )
    op.create_foreign_key(
        "accounting_journal_lines_tenant_id_account_id_fkey",
        "accounting_journal_lines",
        "accounting_accounts",
        ["tenant_id", "account_id"],
        ["tenant_id", "id"],
        ondelete="RESTRICT",
    )
