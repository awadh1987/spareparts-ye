from __future__ import annotations

import json
import uuid

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def write_governance_audit(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None,
    entity_type: str,
    entity_id: str | None,
    action: str,
    actor: str,
    notes: str | None,
    details: dict[str, object],
) -> None:
    await db.execute(
        text(
            """
            INSERT INTO governance_audit_log
                (id, tenant_id, entity_type, entity_id, action, actor, notes, details)
            VALUES
                (:id, :tenant_id, :entity_type, :entity_id, :action, :actor, :notes,
                 CAST(:details AS JSON))
            """
        ),
        {
            "id": uuid.uuid4(),
            "tenant_id": tenant_id,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "action": action,
            "actor": actor,
            "notes": notes,
            "details": json.dumps(details),
        },
    )
