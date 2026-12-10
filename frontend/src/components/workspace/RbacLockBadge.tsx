import React from "react";
import { Lock, ShieldAlert, CalendarOff } from "lucide-react";
import type { ActionLockState, StorePermission, StoreWorkspaceContext } from "../../types/spmp.ts";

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

export const RbacReadOnlyBanner: React.FC<{
  lockState?: ActionLockState;
  permission?: string;
  secondaryPermission?: string;
  syncStatus?: string;
  onRefreshContext?: () => void;
}> = ({ lockState, permission, secondaryPermission, syncStatus, onRefreshContext }) => {
  void permission;
  void secondaryPermission;
  const effectiveLock: ActionLockState = lockState ?? { locked: false };
  if (!effectiveLock.locked && syncStatus !== "offline_readonly") return null;

  const isOffline = syncStatus === "offline_readonly";
  const Icon = isOffline
    ? CalendarOff
    : effectiveLock.locked && effectiveLock.kind === "PERMISSION"
      ? ShieldAlert
      : effectiveLock.locked && effectiveLock.kind === "FISCAL_PERIOD"
        ? CalendarOff
        : Lock;

  const message = isOffline
    ? "Offline read-only mode active (offline_readonly); mutations are paused."
    : effectiveLock.locked
      ? `${effectiveLock.reason} — ${effectiveLock.requiredAction}`
      : "";

  return (
    <div
      role="status"
      className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
    >
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {onRefreshContext && (
        <button
          type="button"
          onClick={onRefreshContext}
          className="rounded border border-amber-400/50 px-2 py-0.5 font-medium hover:bg-amber-400/20"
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
