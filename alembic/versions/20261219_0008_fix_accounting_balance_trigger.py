"""resolve journal trigger row fields by trigger table

Revision ID: 20261219_0008
Revises: 20261219_0007
Create Date: 2026-12-19 01:00:00
"""

from __future__ import annotations

from alembic import op

revision: str = "20261219_0008"
down_revision: str | None = "20261219_0007"
branch_labels: str | tuple[str, ...] | None = None
depends_on: str | tuple[str, ...] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE OR REPLACE FUNCTION assert_balanced_accounting_journal()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        DECLARE
            journal_id uuid;
            journal_tenant_id uuid;
            line_count integer;
            debit_total numeric(18, 2);
            credit_total numeric(18, 2);
        BEGIN
            journal_tenant_id := NEW.tenant_id;
            IF TG_TABLE_NAME = 'accounting_journal_entries' THEN
                journal_id := NEW.id;
            ELSE
                journal_id := NEW.journal_entry_id;
            END IF;
            SELECT COUNT(*), COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0)
              INTO line_count, debit_total, credit_total
              FROM accounting_journal_lines
             WHERE tenant_id = journal_tenant_id AND journal_entry_id = journal_id;
            IF line_count < 2 OR debit_total <= 0 OR debit_total <> credit_total THEN
                RAISE EXCEPTION 'Journal entry must contain balanced debit and credit lines';
            END IF;
            RETURN NULL;
        END;
        $$
        """
    )


def downgrade() -> None:
    # Keep the corrected trigger function when reverting later schema revisions.
    pass
