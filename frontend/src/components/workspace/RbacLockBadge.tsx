import React from "react";
import { Lock } from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { RbacPermissionKey } from "../../types/spmp.ts";
import { RBAC_PERMISSION_LABELS, labelStaffRole, tr } from "../../utils/formatters.ts";

interface RbacBannerProps {
  permission: RbacPermissionKey;
  secondaryPermission?: RbacPermissionKey;
}

export const RbacReadOnlyBanner: React.FC<RbacBannerProps> = ({
  permission,
  secondaryPermission,
}) => {
  const { lang, activeStaffRole, canCurrentRole } = useSpmp();
  const allowed =
    canCurrentRole(permission) ||
    (secondaryPermission ? canCurrentRole(secondaryPermission) : false);

  if (allowed) return null;

  const permLabel = RBAC_PERMISSION_LABELS[permission][lang];
  const roleLabel = labelStaffRole(lang, activeStaffRole);

  return (
    <div className="px-4 py-2.5 rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
      <div className="inline-flex items-center gap-2">
        <Lock className="w-3.5 h-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
        <span>
          {tr(
            lang,
            `وضع القراءة فقط لدور (${roleLabel}) — إجراءات التعديل في (${permLabel}) مقفلة.`,
            `Read-only mode for ${roleLabel} — write actions in (${permLabel}) are locked.`
          )}
        </span>
      </div>
      <span className="font-mono text-[11px] text-amber-700 dark:text-amber-300">
        RBAC: {activeStaffRole}
      </span>
    </div>
  );
};

interface RbacLockTagProps {
  permission: RbacPermissionKey;
}

export const RbacInlineLock: React.FC<RbacLockTagProps> = ({ permission }) => {
  const { lang, activeStaffRole, canCurrentRole } = useSpmp();
  if (canCurrentRole(permission)) return null;
  return (
    <span
      title={tr(
        lang,
        `مقفل لدور ${labelStaffRole(lang, activeStaffRole)}`,
        `Locked for ${labelStaffRole(lang, activeStaffRole)}`
      )}
      className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400 whitespace-nowrap"
    >
      <Lock className="w-3 h-3 shrink-0" />
      <span>{tr(lang, "للقراءة فقط", "Read-only")}</span>
    </span>
  );
};
