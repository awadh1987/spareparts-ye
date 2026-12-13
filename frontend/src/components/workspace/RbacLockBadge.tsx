import React, { createContext, useContext, useEffect, useMemo, useRef } from "react";
import { Lock, ShieldAlert, CalendarOff } from "lucide-react";
import type {
  ActionLockState,
  RbacPermissionKey,
  StorePermission,
  StoreWorkspaceContext,
} from "../../types/spmp.ts";

export interface WorkspaceLockScope {
  serverContext?: StoreWorkspaceContext | null;
  isOfflineReadOnly?: boolean;
  canRole?: (perm: RbacPermissionKey) => boolean;
  isStoreWriteLocked?: boolean;
  storeLockReason?: string | null;
  fiscalLockDate?: string | null;
  activeDateIso?: string;
  onRefreshContext?: () => void;
}

const WorkspaceLockContext = createContext<WorkspaceLockScope | null>(null);

export const WorkspaceLockProvider: React.FC<{
  value: WorkspaceLockScope;
  children: React.ReactNode;
}> = ({ value, children }) => (
  <WorkspaceLockContext.Provider value={value}>{children}</WorkspaceLockContext.Provider>
);

const RBAC_TO_STORE_PERMISSION: Record<RbacPermissionKey, StorePermission> = {
  manage_catalog: "catalog:write",
  manage_sales_rfqs: "catalog:read",
  manage_procurement: "procurement:write",
  manage_warehouse_stock: "procurement:receive",
  manage_dispatch_pod: "dispatch:ship",
  manage_treasury_accounting: "treasury:post",
  manage_governance: "rbac:manage",
  manage_settings_backup: "backup:manage",
};

function isPermissionGranted(
  scope: WorkspaceLockScope | null,
  permission?: string,
  secondaryPermission?: string,
): boolean {
  if (!permission && !secondaryPermission) return true;
  if (!scope) return true;

  if (scope.canRole) {
    const primaryOk = permission ? scope.canRole(permission as RbacPermissionKey) : false;
    const secondaryOk = secondaryPermission
      ? scope.canRole(secondaryPermission as RbacPermissionKey)
      : false;
    if (!primaryOk && !secondaryOk) return false;
  }

  const serverPerms = scope.serverContext?.permissions;
  if (scope.serverContext && Array.isArray(serverPerms) && serverPerms.length > 0) {
    const pStore = permission
      ? RBAC_TO_STORE_PERMISSION[permission as RbacPermissionKey] ??
        (permission as StorePermission)
      : undefined;
    const sStore = secondaryPermission
      ? RBAC_TO_STORE_PERMISSION[secondaryPermission as RbacPermissionKey] ??
        (secondaryPermission as StorePermission)
      : undefined;
    const serverOk =
      (pStore ? serverPerms.includes(pStore) : false) ||
      (sStore ? serverPerms.includes(sStore) : false);
    if (!serverOk) return false;
  }

  return true;
}

export function evaluateActionLock(
  context: Pick<
    StoreWorkspaceContext,
    "permissions" | "isWriteLocked" | "lockReason" | "activePeriodCode" | "closedPeriodCodes"
  > | null | undefined,
  requiredPermission?: StorePermission,
  targetPeriodCode?: string,
): ActionLockState {
  if (!context) {
    return {
      locked: true,
      kind: "STORE_LOCKED",
      reason: "Workspace context unavailable",
      requiredAction: "Refresh workspace context",
    };
  }

  // 1. PERMISSION first so unauthorized users never learn sensitive store lock reasons
  if (requiredPermission && !context.permissions.includes(requiredPermission)) {
    return {
      locked: true,
      kind: "PERMISSION",
      reason: `Missing required permission (${requiredPermission})`,
      requiredAction: "Request role permission from store owner",
    };
  }

  // 2. STORE_LOCKED second
  if (context.isWriteLocked) {
    return {
      locked: true,
      kind: "STORE_LOCKED",
      reason: context.lockReason || "Store database is locked for maintenance or restore",
      requiredAction: "Wait until store write lock is cleared",
    };
  }

  // 3. FISCAL_PERIOD third
  const effectivePeriod = targetPeriodCode || context.activePeriodCode;
  if (effectivePeriod && context.closedPeriodCodes.includes(effectivePeriod)) {
    return {
      locked: true,
      kind: "FISCAL_PERIOD",
      reason: `Accounting period ${effectivePeriod} is closed`,
      requiredAction: "Select an open accounting period",
    };
  }

  return { locked: false };
}

function shouldKeepInteractiveWhenLocked(el: HTMLElement): boolean {
  if (el.closest("[data-readonly-exempt]")) return true;
  if (el instanceof HTMLInputElement && el.type === "search") return true;
  if (el instanceof HTMLButtonElement) {
    if (el.type === "submit") return false;
    const text = (el.textContent || "").trim().toLowerCase();
    const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase();
    const hint = `${text} ${aria}`;
    // Allow purely read-only view switches, search, print, export, close/cancel navigation
    if (
      /\b(refresh|print|export|csv|excel|pdf|search|filter|close|cancel|inspect|view|tab)\b/.test(
        hint,
      ) ||
      /(طباعة|تصدير|بحث|تصفية|إغلاق|إلغاء|معاينة|تحديث)/.test(hint)
    ) {
      return true;
    }
    return Boolean(el.closest("form"));
  }
  return false;
}

export const RbacReadOnlyBanner: React.FC<{
  lockState?: ActionLockState;
  permission?: string;
  secondaryPermission?: string;
  syncStatus?: string;
  onRefreshContext?: () => void;
}> = ({ lockState, permission, secondaryPermission, syncStatus, onRefreshContext }) => {
  const scope = useContext(WorkspaceLockContext);
  const bannerRef = useRef<HTMLDivElement | null>(null);

  const effectiveLock: ActionLockState = useMemo(() => {
    if (lockState?.locked) return lockState;

    const effectiveOffline =
      syncStatus === "offline_readonly" || Boolean(scope?.isOfflineReadOnly);
    if (effectiveOffline) {
      return {
        locked: true,
        kind: "STORE_LOCKED",
        reason: "Offline read-only mode active (offline_readonly); mutations are paused.",
        requiredAction: "Reconnect to refresh live store state",
      };
    }

    if ((permission || secondaryPermission) && !isPermissionGranted(scope, permission, secondaryPermission)) {
      const label = [permission, secondaryPermission].filter(Boolean).join(" / ");
      return {
        locked: true,
        kind: "PERMISSION",
        reason: `Read-only mode: current role lacks required permission (${label})`,
        requiredAction: "Switch to an authorized role or request store owner grant",
      };
    }

    if (scope?.isStoreWriteLocked || scope?.serverContext?.isWriteLocked) {
      return {
        locked: true,
        kind: "STORE_LOCKED",
        reason:
          scope?.storeLockReason ||
          scope?.serverContext?.lockReason ||
          "Store is write-locked or inactive",
        requiredAction: "Wait until store write lock is cleared",
      };
    }

    const activeDate = scope?.activeDateIso || new Date().toISOString().slice(0, 10);
    if (scope?.fiscalLockDate && activeDate <= scope.fiscalLockDate) {
      return {
        locked: true,
        kind: "FISCAL_PERIOD",
        reason: `Fiscal lock active through ${scope.fiscalLockDate}`,
        requiredAction: "Post only to an open period after fiscal lock date",
      };
    }

    if (scope?.serverContext) {
      const periodCheck = evaluateActionLock(scope.serverContext);
      if (periodCheck.locked) return periodCheck;
    }

    return { locked: false };
  }, [lockState, permission, secondaryPermission, scope, syncStatus]);

  useEffect(() => {
    const bannerEl = bannerRef.current;
    const container = bannerEl?.parentElement;
    if (!container) return;

    const unlockControls = () => {
      container.removeAttribute("data-readonly-locked");
      container.querySelectorAll<HTMLElement>("[data-rbac-locked-disabled='true']").forEach((el) => {
        el.removeAttribute("data-rbac-locked-disabled");
        if ("disabled" in el) {
          (el as HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).disabled =
            false;
        }
      });
    };

    if (!effectiveLock.locked) {
      unlockControls();
      return;
    }

    const applyLocks = () => {
      container.setAttribute("data-readonly-locked", "true");
      const controls = container.querySelectorAll<
        HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >("button, input:not([type='hidden']), select, textarea");
      controls.forEach((el) => {
        if (bannerEl && bannerEl.contains(el)) return;
        if (shouldKeepInteractiveWhenLocked(el)) return;
        if (!el.disabled) {
          el.setAttribute("data-rbac-locked-disabled", "true");
          el.disabled = true;
        }
      });
    };

    const blockSubmit = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };

    applyLocks();
    container.addEventListener("submit", blockSubmit, true);
    const observer = new MutationObserver(() => applyLocks());
    observer.observe(container, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      container.removeEventListener("submit", blockSubmit, true);
      unlockControls();
    };
  }, [effectiveLock.locked]);

  const isOffline = syncStatus === "offline_readonly" || Boolean(scope?.isOfflineReadOnly);
  if (!effectiveLock.locked && !isOffline) return null;

  const Icon = isOffline
    ? CalendarOff
    : effectiveLock.locked && effectiveLock.kind === "PERMISSION"
      ? ShieldAlert
      : effectiveLock.locked && effectiveLock.kind === "FISCAL_PERIOD"
        ? CalendarOff
        : Lock;

  const message = effectiveLock.locked
    ? `${effectiveLock.reason} — ${effectiveLock.requiredAction}`
    : "Offline read-only mode active (offline_readonly); mutations are paused.";

  const refreshFn = onRefreshContext ?? scope?.onRefreshContext;

  return (
    <div
      ref={bannerRef}
      role="status"
      data-rbac-locked="true"
      className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
    >
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {refreshFn && (
        <button
          type="button"
          data-readonly-exempt="true"
          onClick={refreshFn}
          className="rounded border border-amber-500/50 px-2 py-0.5 font-medium hover:bg-amber-400/20"
        >
          Refresh
        </button>
      )}
    </div>
  );
};

export const RbacInlineLock: React.FC<{
  lockState?: ActionLockState;
  label?: string;
}> = ({ lockState, label }) => {
  const effectiveLock: ActionLockState = lockState ?? { locked: false };
  if (!effectiveLock.locked) return null;
  return (
    <span
      title={`${effectiveLock.kind}: ${effectiveLock.reason}`}
      className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-200"
    >
      <Lock className="h-3 w-3" aria-hidden="true" />
      <span>{label ?? effectiveLock.kind}</span>
    </span>
  );
};
