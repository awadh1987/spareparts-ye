import React, { useEffect, useMemo, useState } from "react";
import {
  Archive,
  Check,
  Download,
  Globe,
  Lock,
  QrCode,
  RotateCcw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { RbacPermissionKey } from "../../types/spmp.ts";
import { RbacReadOnlyBanner } from "./RbacLockBadge.tsx";
import {
  RBAC_PERMISSION_LABELS,
  STAFF_ROLES,
  formatDateDdMmYyyy,
  formatMoney,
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
    state,
    lang,
    activeStore,
    activeStaffRole,
    setActiveStaffRole,
    canCurrentRole,
    updateStoreBranding,
    updatePartInline,
    createStoreBackupSnapshot,
    controlledResetStore,
    exportSnapshotJson,
    importSnapshotJson,
    showToast,
  } = useSpmp();

  const canBackup = canCurrentRole("manage_settings_backup");
  const canCatalog = canCurrentRole("manage_catalog");
  const canGovernance = canCurrentRole("manage_governance");

  // Financial & System Governance Controls
  const [fiscalLockDate, setFiscalLockDate] = useState<string>(
    activeStore.fiscalLockDate || ""
  );
  const [preApprovalRequired, setPreApprovalRequired] = useState<boolean>(
    activeStore.preApprovalRequired ?? true
  );
  const [publicQrVerifyEnabled, setPublicQrVerifyEnabled] = useState<boolean>(
    activeStore.publicQrVerifyEnabled ?? true
  );

  // Client Portal CMS State
  const [portalWelcomeAr, setPortalWelcomeAr] = useState<string>(
    activeStore.portalWelcomeAr ||
      `مرحباً بكم في بوابة عملاء ${activeStore.nameAr} — أسعار الجملة والورش المحدّثة وطلبات التوريد المباشرة.`
  );
  const [portalWelcomeEn, setPortalWelcomeEn] = useState<string>(
    activeStore.portalWelcomeEn ||
      `Welcome to ${activeStore.nameEn} B2B Workshop Portal — live wholesale pricing and direct ordering.`
  );
  const [portalPriceListDate, setPortalPriceListDate] = useState<string>(
    activeStore.portalPriceListDate || "2026-12-11"
  );

  // Snapshot & 2-Step Controlled Reset State
  const [snapshotText, setSnapshotText] = useState<string>("");
  const [resetMode, setResetMode] = useState<"transactions_only" | "full_factory_reset">(
    "transactions_only"
  );
  const [resetStep, setResetStep] = useState<0 | 1>(0);
  const [resetSlugConfirm, setResetSlugConfirm] = useState<string>("");

  useEffect(() => {
    setFiscalLockDate(activeStore.fiscalLockDate || "");
    setPreApprovalRequired(activeStore.preApprovalRequired ?? true);
    setPublicQrVerifyEnabled(activeStore.publicQrVerifyEnabled ?? true);
    setPortalWelcomeAr(
      activeStore.portalWelcomeAr ||
        `مرحباً بكم في بوابة عملاء ${activeStore.nameAr} — أسعار الجملة والورش المحدّثة وطلبات التوريد المباشرة.`
    );
    setPortalWelcomeEn(
      activeStore.portalWelcomeEn ||
        `Welcome to ${activeStore.nameEn} B2B Workshop Portal — live wholesale pricing and direct ordering.`
    );
    setPortalPriceListDate(activeStore.portalPriceListDate || "2026-12-11");
    setResetStep(0);
    setResetSlugConfirm("");
  }, [activeStore]);

  const storeParts = useMemo(
    () => state.parts.filter((p) => p.storeSlug === activeStore.slug),
    [state.parts, activeStore.slug]
  );

  const storeSnapshots = useMemo(
    () => (state.backupSnapshots || []).filter((b) => b.storeSlug === activeStore.slug),
    [state.backupSnapshots, activeStore.slug]
  );

  const handleSaveGovernanceControls = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canBackup && !canGovernance) return;
    updateStoreBranding(activeStore.slug, {
      fiscalLockDate,
      preApprovalRequired,
      publicQrVerifyEnabled,
    });
  };

  const handleSavePortalCms = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canBackup && !canCatalog) return;
    updateStoreBranding(activeStore.slug, {
      portalWelcomeAr: portalWelcomeAr.trim(),
      portalWelcomeEn: portalWelcomeEn.trim(),
      portalPriceListDate,
    });
  };

  const handleCreateAndDownloadSpmpBak = async () => {
    const meta = createStoreBackupSnapshot(activeStore.slug, "manual");
    const json = exportSnapshotJson();
    setSnapshotText(json);

    // Sync backup metadata to backend API quietly
    try {
      await fetch(`/api/v1/stores/${encodeURIComponent(activeStore.slug)}/backups`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "manual", filename: meta.filename }),
      });
    } catch {
      // Offline / local fallback already persisted in state
    }

    const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = meta.filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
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
          "تم تحميل ملف النسخة الاحتياطية في مربع المعاينة — اضغط استعادة لتطبيقه",
          "Loaded backup file into preview — click Restore Snapshot to apply"
        );
      }
    };
    reader.readAsText(file);
  };

  const handleImportApply = () => {
    if (!canBackup || !snapshotText.trim()) return;
    importSnapshotJson(snapshotText);
  };

  const handleControlledResetExecute = () => {
    if (!canBackup) return;
    if (resetSlugConfirm.trim() !== activeStore.slug) return;
    controlledResetStore(activeStore.slug, resetMode);
    setResetStep(0);
    setResetSlugConfirm("");
    setSnapshotText("");
  };

  return (
    <div className="space-y-6">
      <RbacReadOnlyBanner
        permission="manage_settings_backup"
        secondaryPermission="manage_governance"
      />
      {/* 1. SYSTEM & FINANCIAL GOVERNANCE CONTROLS + PUBLIC QR TOGGLE */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "ضوابط الحوكمة المالية وإقفال الفترات والتحقق العام QR",
                "Financial Period Lock, Maker-Checker & Public QR Verification"
              )}
            </h2>
            <p className="text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "منع الترحيل على فترات مقفلة، إلزام الاعتماد المزدوج، وتفعيل ختم التحقق العام QR على الفواتير وكشوف الحساب.",
                "Enforce fiscal period lock dates, maker-checker pre-approval, and public QR verification stamps on commercial printouts."
              )}
            </p>
          </div>
          <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
            Ed25519 · {activeStore.slug}.spareparts-ye.online
          </span>
        </div>

        <form
          onSubmit={handleSaveGovernanceControls}
          className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1"
        >
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] space-y-1.5">
            <label className="block font-bold text-slate-900 dark:text-emerald-50">
              {tr(lang, "تاريخ إقفال الفترة المالية", "Fiscal Period Lock Date")}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="date"
                dir="ltr"
                disabled={!canBackup && !canGovernance}
                value={fiscalLockDate}
                onChange={(e) => setFiscalLockDate(e.target.value)}
                className="w-full px-3 py-1.5 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713]"
              />
              {fiscalLockDate && (
                <button
                  type="button"
                  disabled={!canBackup && !canGovernance}
                  onClick={() => {
                    setFiscalLockDate("");
                    updateStoreBranding(activeStore.slug, { fiscalLockDate: undefined });
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-[11px] font-semibold hover:bg-slate-100 dark:hover:bg-[#132c24] disabled:opacity-45"
                >
                  {tr(lang, "مسح", "Clear")}
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500">
              {tr(lang, "يُقفل تعديل القيود قبل هذا التاريخ", "Blocks back-dated GL edits prior to date")}
            </p>
          </div>

          <label className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canBackup && !canGovernance}
              checked={preApprovalRequired}
              onChange={(e) => setPreApprovalRequired(e.target.checked)}
              className="mt-1 rounded border-slate-300 text-emerald-600"
            />
            <div className="space-y-1">
              <span className="block font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "إلزام الاعتماد المسبق (Maker-Checker)", "Maker-Checker Pre-Approval")}
              </span>
              <span className="block text-[11px] text-slate-500">
                {tr(
                  lang,
                  "تحويل التسويات المخزنية والخصومات الكبيرة لطابور الحوكمة قبل التنفيذ.",
                  "Route stock adjustments and credit overrides through governance approval."
                )}
              </span>
            </div>
          </label>

          <label className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canBackup && !canGovernance}
              checked={publicQrVerifyEnabled}
              onChange={(e) => setPublicQrVerifyEnabled(e.target.checked)}
              className="mt-1 rounded border-slate-300 text-emerald-600"
            />
            <div className="space-y-1">
              <span className="font-bold text-slate-900 dark:text-emerald-50 inline-flex items-center gap-1.5">
                <QrCode className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {tr(lang, "ختم التحقق العام برمز QR", "Public QR Document Verification")}
                </span>
              </span>
              <span className="block text-[11px] text-slate-500">
                {tr(
                  lang,
                  "إدراج مصفوفة QR ورمز التحقق الرقمي على الفواتير وعروض الأسعار وسندات القبض وكشوف الحساب.",
                  "Stamp SVG QR codes on printed invoices, quotes, receipts, and statements."
                )}
              </span>
            </div>
          </label>

          <div className="md:col-span-3 flex justify-end">
            <button
              type="submit"
              disabled={!canBackup && !canGovernance}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
            >
              {tr(lang, "حفظ ضوابط الحوكمة والتحقق QR", "Save Governance & QR Settings")}
            </button>
          </div>
        </form>
      </section>

      {/* 2. CLIENT PORTAL CATALOG PUBLISHER CMS */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>
                {tr(
                  lang,
                  "إدارة ونشر كتالوج بوابة العملاء (Client Portal Catalog CMS)",
                  "Client Portal Catalog Publisher & Price-List CMS"
                )}
              </span>
            </h2>
            <p className="text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "تحكّم برسالة الترحيب وتاريخ نشرة الأسعار وحالة نشر كل صنف في بوابة الورش (مع حجب تكلفة الشراء الداخلية تلقائياً عن العملاء).",
                "Control workshop portal welcome copy, price-list effective date, and per-SKU visibility (internal unitCost is strictly redacted from public/portal views)."
              )}
            </p>
          </div>

          <span className="text-[11px] text-slate-500 font-mono">
            {storeParts.filter((p) => (p.portalPublishStatus || "published") === "published").length} /{" "}
            {storeParts.length} {tr(lang, "صنف منشور", "published SKUs")}
          </span>
        </div>

        <form onSubmit={handleSavePortalCms} className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5">
            <label className="block font-semibold mb-1">
              {tr(lang, "رسالة ترحيب بوابة العملاء (عربي)", "Portal Welcome Banner (Arabic)")}
            </label>
            <input
              type="text"
              disabled={!canBackup && !canCatalog}
              value={portalWelcomeAr}
              onChange={(e) => setPortalWelcomeAr(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
            />
          </div>
          <div className="md:col-span-4">
            <label className="block font-semibold mb-1">
              {tr(lang, "رسالة الترحيب (English)", "Portal Welcome Banner (English)")}
            </label>
            <input
              type="text"
              dir="ltr"
              disabled={!canBackup && !canCatalog}
              value={portalWelcomeEn}
              onChange={(e) => setPortalWelcomeEn(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
            />
          </div>
          <div className="md:col-span-3 flex items-end gap-2">
            <div className="flex-1">
              <label className="block font-semibold mb-1">
                {tr(lang, "تاريخ نشرة الأسعار", "Price List Date")}
              </label>
              <input
                type="date"
                dir="ltr"
                disabled={!canBackup && !canCatalog}
                value={portalPriceListDate}
                onChange={(e) => setPortalPriceListDate(e.target.value)}
                className="w-full px-2.5 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              />
            </div>
            <button
              type="submit"
              disabled={!canBackup && !canCatalog}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold whitespace-nowrap"
            >
              {tr(lang, "نشر", "Publish")}
            </button>
          </div>
        </form>

        <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl max-h-64 overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] sticky top-0">
              <tr>
                <th className="py-2.5 px-3.5 text-start font-semibold">SKU / OEM</th>
                <th className="py-2.5 px-3.5 text-start font-semibold">
                  {tr(lang, "اسم الصنف", "Part Name")}
                </th>
                <th className="py-2.5 px-3.5 text-end font-semibold">
                  {tr(lang, "سعر التجزئة / الجملة المنشور", "Published Retail / Wholesale")}
                </th>
                <th className="py-2.5 px-3.5 text-end font-semibold">
                  {tr(lang, "حالة الظهور في البوابة", "Portal Visibility")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
              {storeParts.map((part) => {
                const pubState =
                  part.portalPublishStatus || (part.isPublished ? "published" : "hidden");
                return (
                  <tr key={part.id}>
                    <td className="py-2 px-3.5 font-mono">
                      <span className="font-semibold">{part.sku}</span> ·{" "}
                      <span className="text-slate-500">{part.oemNumber}</span>
                    </td>
                    <td className="py-2 px-3.5">{tr(lang, part.nameAr, part.nameEn)}</td>
                    <td className="py-2 px-3.5 text-end font-mono tabular-nums">
                      {formatMoney(part.unitPrice, part.currency)}
                      {part.wholesalePrice
                        ? ` / ${formatMoney(part.wholesalePrice, part.currency)}`
                        : ""}
                    </td>
                    <td className="py-2 px-3.5 text-end">
                      <select
                        disabled={!canCatalog && !canBackup}
                        value={pubState}
                        onChange={(e) => {
                          const next = e.target.value as "published" | "draft" | "hidden";
                          updatePartInline(part.id, {
                            portalPublishStatus: next,
                            isPublished: next === "published",
                          });
                        }}
                        className="px-2.5 py-1 rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] font-semibold"
                      >
                        <option value="published">
                          {tr(lang, "منشور للعملاء (Published)", "Published")}
                        </option>
                        <option value="draft">
                          {tr(lang, "مسودة داخلية (Draft)", "Draft")}
                        </option>
                        <option value="hidden">
                          {tr(lang, "مخفي عن البوابة (Hidden)", "Hidden")}
                        </option>
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 3. 7-ROLE ENTERPRISE STAFF RBAC SWITCHER & PERMISSION MATRIX */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
            {tr(
              lang,
              "صلاحيات موظفي المتجر (RBAC — 7 أدوار تشغيلية ومالية ورقابية)",
              "Store Staff Roles & RBAC Permission Matrix (7 Enterprise Roles)"
            )}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {tr(
              lang,
              "تشمل المدير العام، المحاسب المالي، المبيعات وبوابة العملاء، المشتريات، أمين المستودع، منسق التوصيل POD، والمراجع الرقابي (قراءة فقط).",
              "Switch active staff persona below to inspect read-only lock enforcement across all 7 enterprise roles including Internal Auditor."
            )}
          </p>
        </div>

        {/* 7 Role Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {STAFF_ROLES.map((role) => {
            const isSelected = activeStaffRole === role.id;
            return (
              <button
                key={role.id}
                type="button"
                onClick={() => setActiveStaffRole(role.id)}
                className={`p-3.5 rounded-xl border text-start transition-colors space-y-1.5 ${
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
                <p className="text-[10px] font-mono text-slate-500 pt-0.5">
                  {role.readOnlyFlag
                    ? tr(lang, "رقابي قراءة فقط", "Strict Read-Only")
                    : [
                        role.financialApprove ? "FinApprove" : null,
                        role.glPosting ? "GLPost" : null,
                        role.periodClosing ? "PeriodLock" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || tr(lang, "تشغيلي", "Operational")}
                </p>
              </button>
            );
          })}
        </div>

        {/* 7x8 RBAC Matrix Table */}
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

      {/* 4. .SPMPBAK SNAPSHOT BACKUPS & 2-STEP CONTROLLED RESET */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-2">
              <Archive className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>
                {tr(
                  lang,
                  "النسخ الاحتياطي المؤسسي (.spmpbak) والاستعادة والتصفير الآمن",
                  "Enterprise Store Snapshots (.spmpbak), Restore & Controlled Reset"
                )}
              </span>
            </h2>
            <p className="text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "أنشئ لقطة احتياطية مختومة زمنياً لبيانات المتجر والقيود بصيغة .spmpbak، أو استعد نسخة محفوظة، أو نفّذ تصفير العمليات مع لقطة أمان تلقائية.",
                "Create timestamped .spmpbak store backups, restore from a snapshot file, or execute a 2-step controlled reset with an automatic safety backup."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadCurrentPreview}
              className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold whitespace-nowrap"
            >
              {tr(lang, "معاينة اللقطة الحالية", "Inspect Snapshot JSON")}
            </button>
            <button
              type="button"
              onClick={() => void handleCreateAndDownloadSpmpBak()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{tr(lang, "إنشاء وتنزيل نسخة .spmpbak", "Create & Download .spmpbak")}</span>
            </button>
          </div>
        </div>

        {/* Recorded Snapshots Log */}
        {storeSnapshots.length > 0 && (
          <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                <tr>
                  <th className="py-2.5 px-3.5 text-start font-semibold">
                    {tr(lang, "ملف النسخة الاحتياطية", "Snapshot Filename")}
                  </th>
                  <th className="py-2.5 px-3.5 text-start font-semibold">
                    {tr(lang, "النوع", "Type")}
                  </th>
                  <th className="py-2.5 px-3.5 text-start font-semibold">
                    {tr(lang, "محتوى السجلات", "Records Summary")}
                  </th>
                  <th className="py-2.5 px-3.5 text-end font-semibold">
                    {tr(lang, "الحجم والتاريخ", "Size & Date")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                {storeSnapshots.slice(0, 6).map((snap) => (
                  <tr key={snap.id}>
                    <td className="py-2 px-3.5 font-mono font-semibold text-slate-900 dark:text-emerald-100">
                      {snap.filename}
                    </td>
                    <td className="py-2 px-3.5">
                      {snap.kind === "pre_reset_safety"
                        ? tr(lang, "لقطة أمان قبل التصفير", "Pre-Reset Safety")
                        : tr(lang, "نسخة يدوية معتمدة", "Manual Backup")}
                    </td>
                    <td className="py-2 px-3.5 font-mono text-[11px] text-slate-500">
                      {snap.partsCount} SKUs · {snap.ordersCount} Orders · {snap.journalsCount} GL
                    </td>
                    <td className="py-2 px-3.5 text-end font-mono text-[11px] text-slate-500 tabular-nums">
                      {(snap.sizeBytes / 1024).toFixed(1)} KB · {formatDateDdMmYyyy(snap.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Upload / Paste Restore Area */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="font-semibold text-slate-700 dark:text-slate-200">
              {tr(
                lang,
                "رفع ملف نسخة احتياطية (.spmpbak أو .json) أو لصق محتواها:",
                "Upload a .spmpbak / .json snapshot file or paste snapshot content:"
              )}
            </label>
            <input
              type="file"
              accept=".spmpbak,application/json,.json"
              disabled={!canBackup}
              onChange={handleJsonFileUpload}
              className="text-xs text-slate-500 file:me-2 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:bg-slate-900 dark:file:bg-emerald-600 file:text-white file:font-semibold disabled:opacity-45"
            />
          </div>

          <textarea
            rows={5}
            value={snapshotText}
            onChange={(e) => setSnapshotText(e.target.value)}
            placeholder={tr(
              lang,
              'اضغط "معاينة اللقطة الحالية" أو ارفع ملف .spmpbak لاستعادته...',
              'Click "Inspect Snapshot JSON" or upload a .spmpbak file to restore...'
            )}
            className="w-full p-3 font-mono text-[11px] rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#081511] text-slate-800 dark:text-emerald-100"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              disabled={!canBackup || !snapshotText.trim()}
              onClick={handleImportApply}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 dark:bg-emerald-600 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold"
            >
              {!canBackup ? <Lock className="w-3.5 h-3.5" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{tr(lang, "استعادة النسخة الاحتياطية", "Restore Snapshot")}</span>
            </button>
          </div>
        </div>

        {/* 2-Step Controlled Reset Panel (Zero window.confirm) */}
        <div className="pt-4 border-t border-slate-200 dark:border-[#1c382f] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-rose-700 dark:text-rose-400">
                {tr(
                  lang,
                  "التصفير المحكوم للمتجر مع نسخة أمان تلقائية (Controlled Reset)",
                  "Controlled Store Reset with Automatic Pre-Reset Safety Backup"
                )}
              </h3>
              <p className="text-[11px] text-slate-500">
                {tr(
                  lang,
                  "يحفظ النظام تلقائياً لقطة أمان قبل التصفير، ويمكنك اختيار تصفير الحركات فقط مع إبقاء الكتالوج وشجرة الحسابات أو استعادة بيانات المصنع.",
                  "Automatically captures a pre-reset safety snapshot before clearing store transactions or restoring factory seed state."
                )}
              </p>
            </div>

            {resetStep === 0 && (
              <button
                type="button"
                disabled={!canBackup}
                onClick={() => setResetStep(1)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-800/70 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-45 font-semibold whitespace-nowrap"
              >
                {!canBackup ? (
                  <Lock className="w-3.5 h-3.5" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )}
                <span>{tr(lang, "فتح معالج التصفير المحكوم", "Controlled Reset Wizard")}</span>
              </button>
            )}
          </div>

          {resetStep === 1 && (
            <div className="p-4 rounded-xl border border-rose-300 dark:border-rose-800/70 bg-rose-50/50 dark:bg-rose-950/20 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="p-3 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#0b1b16] flex items-start gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="resetMode"
                    checked={resetMode === "transactions_only"}
                    onChange={() => setResetMode("transactions_only")}
                    className="mt-0.5 text-rose-600"
                  />
                  <div>
                    <span className="block font-bold">
                      {tr(
                        lang,
                        "تصفير الحركات والطلبات والقيود فقط",
                        "Clear Transactions Only (Keep Catalog & COA-6)"
                      )}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {tr(
                        lang,
                        "يبقي الأصناف والمستودعات وشجرة الحسابات والورش كما هي.",
                        "Preserves SKUs, warehouses, COA-6 accounts, and workshop profiles."
                      )}
                    </span>
                  </div>
                </label>

                <label className="p-3 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#0b1b16] flex items-start gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="resetMode"
                    checked={resetMode === "full_factory_reset"}
                    onChange={() => setResetMode("full_factory_reset")}
                    className="mt-0.5 text-rose-600"
                  />
                  <div>
                    <span className="block font-bold">
                      {tr(
                        lang,
                        "إعادة ضبط كاملة للبيانات النموذجية",
                        "Full Factory Sample Data Reset"
                      )}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {tr(
                        lang,
                        "يعيد المنصة والمتاجر إلى الحالة التشغيلية النموذجية الأولية.",
                        "Restores initial seeded stores, catalog, orders, and ledgers."
                      )}
                    </span>
                  </div>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="text-[11px] font-semibold text-rose-800 dark:text-rose-300">
                  {tr(
                    lang,
                    `اكتب معرّف المتجر (${activeStore.slug}) للتأكيد:`,
                    `Type store slug (${activeStore.slug}) to confirm:`
                  )}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={resetSlugConfirm}
                  onChange={(e) => setResetSlugConfirm(e.target.value)}
                  placeholder={activeStore.slug}
                  className="px-3 py-1.5 font-mono rounded-lg border border-rose-300 dark:border-rose-800 bg-white dark:bg-[#091511]"
                />
                <button
                  type="button"
                  disabled={resetSlugConfirm.trim() !== activeStore.slug}
                  onClick={handleControlledResetExecute}
                  className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white font-semibold"
                >
                  {tr(lang, "حفظ لقطة الأمان وتنفيذ التصفير", "Backup & Execute Reset")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResetStep(0);
                    setResetSlugConfirm("");
                  }}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
