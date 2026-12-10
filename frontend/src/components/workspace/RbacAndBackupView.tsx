import React, { useState } from "react";
import {
  Check,
  Download,
  Lock,
  RotateCcw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { RbacPermissionKey } from "../../types/spmp.ts";
import {
  RBAC_PERMISSION_LABELS,
  STAFF_ROLES,
  tr,
} from "../../utils/formatters.ts";

const ALL_PERMISSION_KEYS: RbacPermissionKey[] = [
  "manage_catalog",
  "manage_sales_rfqs",
  "manage_procurement",
  "manage_warehouse_stock",
  "manage_dispatch_pod",
  "manage_treasury_accounting",
  "manage_governance",
  "manage_settings_backup",
];

export const RbacAndBackupView: React.FC = () => {
  const {
    lang,
    activeStore,
    activeStaffRole,
    setActiveStaffRole,
    canCurrentRole,
    exportSnapshotJson,
    importSnapshotJson,
    resetSampleData,
    showToast,
  } = useSpmp();

  const canBackup = canCurrentRole("manage_settings_backup");

  const [snapshotText, setSnapshotText] = useState<string>("");
  const [confirmResetArmed, setConfirmResetArmed] = useState<boolean>(false);

  const handleExportDownload = () => {
    const json = exportSnapshotJson();
    setSnapshotText(json);
    const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `spmp-${activeStore.slug}-snapshot.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(
      "تم تصدير وتنزيل نسخة JSON الاحتياطية لبيانات المتجر والمنصة",
      "Exported and downloaded JSON snapshot"
    );
  };

  const handleLoadCurrentPreview = () => {
    setSnapshotText(exportSnapshotJson());
  };

  const handleJsonFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setSnapshotText(reader.result);
        showToast(
          "تم تحميل ملف JSON في مربع المعاينة — اضغط استعادة لتطبيقه",
          "Loaded JSON file into preview — click Restore Snapshot to apply"
        );
      }
    };
    reader.readAsText(file);
  };

  const handleImportApply = () => {
    if (!canBackup || !snapshotText.trim()) return;
    importSnapshotJson(snapshotText);
  };

  return (
    <div className="space-y-6">
      {/* 1. 6-ROLE STAFF RBAC SWITCHER & PERMISSION MATRIX */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
            {tr(
              lang,
              "صلاحيات موظفي المتجر (RBAC — 6 أدوار تشغيلية ومالية)",
              "Store Staff Roles & RBAC Permission Enforcement (6 Roles)"
            )}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {tr(
              lang,
              "بدّل الدور النشط أدناه لمعاينة كيف تبقى جميع أقسام المتجر قابلة للتصفح مع قفل إجراءات الإنشاء والاعتماد غير المصرح بها تلقائياً.",
              "Switch active staff persona below to inspect read-only lock indicators across restricted workspace actions."
            )}
          </p>
        </div>

        {/* 6 Role Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {STAFF_ROLES.map((role) => {
            const isSelected = activeStaffRole === role.id;
            return (
              <button
                key={role.id}
                type="button"
                onClick={() => setActiveStaffRole(role.id)}
                className={`p-4 rounded-xl border text-start transition-colors space-y-1.5 ${
                  isSelected
                    ? "border-emerald-600 bg-emerald-50/60 dark:bg-[#112a22]"
                    : "border-slate-200 dark:border-[#1c382f] bg-slate-50/60 dark:bg-[#0e221c] hover:border-emerald-600/60"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, role.nameAr, role.nameEn)}
                  </span>
                  {isSelected && (
                    <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  )}
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  {tr(lang, role.summaryAr, role.summaryEn)}
                </p>
              </button>
            );
          })}
        </div>

        {/* 6x8 RBAC Matrix Table */}
        <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
              <tr>
                <th className="py-3 px-3.5 text-start font-semibold">
                  {tr(lang, "النطاق التشغيلي / الصلاحية", "Capability Domain")}
                </th>
                {STAFF_ROLES.map((role) => (
                  <th
                    key={role.id}
                    className={`py-3 px-2.5 text-center font-semibold whitespace-nowrap ${
                      activeStaffRole === role.id
                        ? "text-emerald-700 dark:text-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/25"
                        : ""
                    }`}
                  >
                    {role.nameEn}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
              {ALL_PERMISSION_KEYS.map((perm) => (
                <tr key={perm}>
                  <td className="py-2.5 px-3.5 font-medium">
                    {RBAC_PERMISSION_LABELS[perm][lang]}
                  </td>
                  {STAFF_ROLES.map((role) => {
                    const allowed = role.permissions[perm];
                    const isColActive = activeStaffRole === role.id;
                    return (
                      <td
                        key={role.id}
                        className={`py-2.5 px-2.5 text-center ${
                          isColActive ? "bg-emerald-50/30 dark:bg-emerald-950/15" : ""
                        }`}
                      >
                        {allowed ? (
                          <span className="inline-flex items-center justify-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                            <Check className="w-3.5 h-3.5" />
                            <span>{tr(lang, "مسموح", "Write")}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center justify-center gap-1 text-slate-400 dark:text-slate-500">
                            <Lock className="w-3 h-3" />
                            <span>{tr(lang, "قراءة", "Read")}</span>
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. STORE JSON SNAPSHOT EXPORT / IMPORT & SAMPLE RESET */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "النسخ الاحتياطي واستعادة الحالة وإعادة ضبط البيانات (JSON Snapshot & Reset)",
                "Store JSON Snapshot Backup, Restore & Sample Data Reset"
              )}
            </h2>
            <p className="text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "صدّر كامل حالة المتاجر والطلبات والمستودعات والقيود بصيغة JSON محلياً في المتصفح، أو استعد نسخة سابقة دون أي اتصال خارجي.",
                "Export the entire in-browser SPMP state to a local JSON snapshot, restore a saved JSON file, or reset to clean factory sample data."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadCurrentPreview}
              className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold whitespace-nowrap"
            >
              {tr(lang, "معاينة JSON الحالي", "Inspect Current JSON")}
            </button>
            <button
              type="button"
              onClick={handleExportDownload}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{tr(lang, "تصدير وتنزيل JSON", "Export JSON Snapshot")}</span>
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="font-semibold text-slate-700 dark:text-slate-200">
              {tr(
                lang,
                "رفع ملف نسخة احتياطية (.json) أو لصق محتوى اللقطة:",
                "Upload a .json snapshot file or paste snapshot JSON below:"
              )}
            </label>
            <input
              type="file"
              accept="application/json,.json"
              disabled={!canBackup}
              onChange={handleJsonFileUpload}
              className="text-xs text-slate-500 file:me-2 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:bg-slate-900 dark:file:bg-emerald-600 file:text-white file:font-semibold disabled:opacity-45"
            />
          </div>

          <textarea
            rows={7}
            value={snapshotText}
            onChange={(e) => setSnapshotText(e.target.value)}
            placeholder={tr(
              lang,
              'اضغط "معاينة JSON الحالي" أو الصق نسخة JSON هنا لاستعادتها...',
              'Click "Inspect Current JSON" or paste a saved JSON snapshot here to restore...'
            )}
            className="w-full p-3 font-mono text-[11px] rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#081511] text-slate-800 dark:text-emerald-100"
          />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button
              type="button"
              disabled={!canBackup || !snapshotText.trim()}
              onClick={handleImportApply}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 dark:bg-emerald-600 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold"
            >
              {!canBackup ? <Lock className="w-3.5 h-3.5" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{tr(lang, "استعادة النسخة الاحتياطية (Import)", "Restore JSON Snapshot")}</span>
            </button>

            <div className="flex items-center gap-2">
              {!confirmResetArmed ? (
                <button
                  type="button"
                  disabled={!canBackup}
                  onClick={() => setConfirmResetArmed(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-800/70 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-45 disabled:cursor-not-allowed font-semibold"
                >
                  {!canBackup ? (
                    <Lock className="w-3.5 h-3.5" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )}
                  <span>{tr(lang, "إعادة ضبط البيانات النموذجية", "Reset Sample Data")}</span>
                </button>
              ) : (
                <div className="inline-flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      resetSampleData();
                      setConfirmResetArmed(false);
                      setSnapshotText("");
                    }}
                    className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold"
                  >
                    {tr(lang, "تأكيد إعادة الضبط للمصنع", "Confirm Factory Reset")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmResetArmed(false)}
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                  >
                    {tr(lang, "تراجع", "Cancel")}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
