"""Shared store-scoped RBAC catalog (roles, permission keys, effective permissions).

Used by the identity/profile router (store team management) and by the isolated
workspace dependency so that both enforce the same role -> permission mapping.
"""

from __future__ import annotations

from collections.abc import Iterable

# Roles a store owner/manager can assign from the Store Control Panel.
STORE_ROLES: tuple[str, ...] = (
    "STORE_OWNER",
    "STORE_MANAGER",
    "SALES_AGENT",
    "WAREHOUSE_KEEPER",
    "ACCOUNTANT",
    "DISPATCHER",
)
# Roles created by earlier provisioning flows; still honoured and assignable.
LEGACY_STORE_ROLES: tuple[str, ...] = ("PROCUREMENT_OFFICER", "DISPATCH_OPERATOR", "BACKUP_ADMIN")
ALL_STORE_ROLES: tuple[str, ...] = STORE_ROLES + LEGACY_STORE_ROLES
ROLE_RANK: dict[str, int] = {role: index for index, role in enumerate(ALL_STORE_ROLES)}

MANAGE_ROLES = frozenset({"STORE_OWNER", "STORE_MANAGER"})

PERMISSION_CATALOG: frozenset[str] = frozenset(
    {
        "catalog:read",
        "catalog:write",
        "inventory:read",
        "inventory:write",
        "sales:write",
        "procurement:read",
        "procurement:write",
        "procurement:receive",
        "dispatch:read",
        "dispatch:ship",
        "dispatch:override",
        "treasury:read",
        "treasury:post",
        "store:manage",
        "rbac:manage",
        "backup:manage",
    }
)
# Only a STORE_OWNER (or platform admin) may grant these as custom permissions.
OWNER_ONLY_PERMISSIONS: frozenset[str] = frozenset({"store:manage", "rbac:manage", "backup:manage"})

ROLE_PERMISSIONS: dict[str, set[str]] = {
    "STORE_OWNER": {
        "catalog:read",
        "catalog:write",
        "inventory:read",
        "inventory:write",
        "sales:write",
        "procurement:read",
        "procurement:write",
        "procurement:receive",
        "dispatch:read",
        "dispatch:ship",
        "dispatch:override",
        "treasury:read",
        "treasury:post",
        "store:manage",
        "rbac:manage",
        "backup:manage",
    },
    "STORE_MANAGER": {
        "catalog:read",
        "catalog:write",
        "inventory:read",
        "inventory:write",
        "sales:write",
        "procurement:read",
        "procurement:write",
        "procurement:receive",
        "dispatch:read",
        "dispatch:ship",
        "dispatch:override",
        "treasury:read",
        "treasury:post",
    },
    "SALES_AGENT": {"catalog:read", "inventory:read", "sales:write", "dispatch:read"},
    "WAREHOUSE_KEEPER": {"catalog:read", "inventory:read", "inventory:write", "procurement:receive", "dispatch:read"},
    "ACCOUNTANT": {"catalog:read", "inventory:read", "treasury:read", "treasury:post"},
    "DISPATCHER": {"catalog:read", "inventory:read", "dispatch:read", "dispatch:ship", "dispatch:override"},
    "PROCUREMENT_OFFICER": {
        "catalog:read",
        "inventory:read",
        "inventory:write",
        "procurement:read",
        "procurement:write",
        "procurement:receive",
    },
    "DISPATCH_OPERATOR": {"catalog:read", "inventory:read", "dispatch:read", "dispatch:ship", "dispatch:override"},
    "BACKUP_ADMIN": {"catalog:read", "store:manage", "backup:manage"},
}


def effective_permissions(role: str | None, custom: Iterable[object] | None = None) -> set[str]:
    """Role permissions plus any valid custom grants stored on the membership."""
    granted = set(ROLE_PERMISSIONS.get(str(role or ""), set()))
    for item in custom or ():
        if isinstance(item, str) and item in PERMISSION_CATALOG:
            granted.add(item)
    return granted
