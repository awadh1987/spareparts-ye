import React, { useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ClipboardCheck,
  Cloud,
  CloudOff,
  Database,
  Download,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  FolderClock,
  HardDriveDownload,
  Monitor,
  Palette,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useSpmp } from "../context/SpmpContext.tsx";
import type {
  AccentThemeId,
  ApprovalActionType,
  GlowIntensityId,
  OperationalDraftRecord,
  OperationalModuleId,
} from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";
import { downloadNativePackageBundle } from "../utils/localDbSyncEngine.ts";
import { QrMatrixSvg } from "../utils/qrVerify.tsx";
import {
  exportToExcelWorkbook,
  extractStructuredPayloadFromDom,
  type UniversalExportPayload,
} from "../utils/universalExport.ts";
import { usePWAInstall } from "../utils/usePWAInstall.ts";
import { IDENTITY_THEME_CATALOG, getIdentityThemeMeta } from "../utils/identityThemes.ts";
import { refreshStoreBranding } from "../utils/storeBranding.tsx";

/* ============================================================================
   1. UNIVERSAL BRANDED PDF / PRINT DOCUMENT SHEET MODAL
   ============================================================================ */
export const UniversalPdfPrintOverlay: React.FC<{
  payload: UniversalExportPayload | null;
  onClose: () => void;
}> = ({ payload, onClose }) => {
  if (!payload) return null;
  const isAr = payload.lang === "ar";
  const title = isAr ? payload.titleAr : payload.titleEn;
  const subtitle = isAr ? payload.subtitleAr : payload.subtitleEn;
  const entity = isAr ? payload.entityNameAr : payload.entityNameEn;
  const footer = isAr
    ? payload.footerAr || "مستند رسمي صادر وموثّق عبر منصة قطع الغيار والمستودعات الموحدة (SPMP Enterprise)"
    : payload.footerEn || "Official verified operational sheet generated via SPMP Enterprise Platform";
  const docCode = payload.docCode || `DOC-SPMP-${Date.now().toString().slice(-6)}`;
  const nowStr = new Date().toISOString().slice(0, 16).replace("T", " ");

  return (
    <div
      dir={isAr ? "rtl" : "ltr"}
      className="spmp-print-modal fixed inset-0 z-50 bg-black/70 backdrop-blur-xs p-4 sm:p-6 overflow-y-auto flex items-start justify-center"
    >
      <div className="spmp-print-sheet w-full max-w-4xl rounded-2xl bg-white text-slate-900 border border-slate-200 p-6 sm:p-8 space-y-6 shadow-2xl">
        {/* Top Action Strip (Hidden on Print) */}
        <div className="no-print flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div className="text-xs font-semibold text-slate-600">
            {tr(
              payload.lang,
              "معاينة التصدير الرسمي إلى PDF / الطباعة القياسية (A4)",
              "Official Branded PDF Export / A4 Print Sheet Preview"
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => exportToExcelWorkbook(payload)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-600 text-emerald-700 hover:bg-emerald-50 text-xs font-bold"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{tr(payload.lang, "تنزيل Excel (.xls)", "Download Excel (.xls)")}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{tr(payload.lang, "حفظ كـ PDF / طباعة", "Save as PDF / Print")}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Official Branded Letterhead */}
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b-2 border-slate-900">
          <div className="space-y-1">
            <p className="text-xs font-bold text-emerald-700">{entity}</p>
            <h1 className="text-xl font-extrabold text-slate-900">{title}</h1>
            {subtitle && <p className="text-xs text-slate-600">{subtitle}</p>}
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-500 pt-1">
              {payload.entityHost && <span dir="ltr">{payload.entityHost}</span>}
              {payload.taxOrCrNumber && (
                <>
                  <span>·</span>
                  <span>CR/Tax: {payload.taxOrCrNumber}</span>
                </>
              )}
              {payload.contactPhone && (
                <>
                  <span>·</span>
                  <span dir="ltr">{payload.contactPhone}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-end font-mono text-[11px] space-y-1">
              <div className="font-bold text-slate-900">{docCode}</div>
              <div className="text-slate-500">{nowStr}</div>
              <div className="text-emerald-700 font-semibold">QR VERIFIED</div>
            </div>
            <QrMatrixSvg value={docCode} size={64} />
          </div>
        </div>

        {/* Summary Pairs Grid */}
        {payload.summaryPairs && payload.summaryPairs.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs">
            {payload.summaryPairs.map((sp, idx) => (
              <div key={idx} className="space-y-0.5">
                <span className="block text-[11px] text-slate-500">
                  {isAr ? sp.labelAr : sp.labelEn}
                </span>
                <span className="block font-mono font-bold text-slate-900 tabular-nums">
                  {sp.value}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Structured Data / Form Fields Table */}
        <div className="overflow-x-auto border border-slate-300 rounded-xl">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white">
                {payload.columns.map((col) => (
                  <th
                    key={col.key}
                    className="px-3 py-2.5 text-start font-bold border-b border-slate-800"
                  >
                    {isAr ? col.headerAr : col.headerEn}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {payload.rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={payload.columns.length}
                    className="px-3 py-6 text-center text-slate-500"
                  >
                    {tr(payload.lang, "لا توجد سجلات معروضة حالياً", "No rows in current view")}
                  </td>
                </tr>
              ) : (
                payload.rows.map((row, rIdx) => (
                  <tr key={rIdx} className={rIdx % 2 === 1 ? "bg-slate-50/70" : "bg-white"}>
                    {payload.columns.map((col) => {
                      const v = row[col.key];
                      const display =
                        typeof v === "boolean"
                          ? v
                            ? isAr
                              ? "نعم"
                              : "Yes"
                            : isAr
                              ? "لا"
                              : "No"
                          : typeof v === "number"
                            ? v.toLocaleString()
                            : String(v ?? "—");
                      return (
                        <td
                          key={col.key}
                          className={`px-3 py-2 text-slate-800 ${
                            typeof v === "number" ? "font-mono font-semibold tabular-nums" : ""
                          }`}
                        >
                          {display}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Operational Approval Signatures Footer */}
        <div className="pt-4 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-4 text-[11px] text-slate-600">
          <div className="border border-dashed border-slate-300 rounded-lg p-3 space-y-4">
            <span className="font-bold text-slate-800">
              {tr(payload.lang, "إعداد / مدخل العملية (Maker)", "Prepared By (Maker)")}
            </span>
            <div className="border-t border-slate-200 pt-1 text-slate-400">
              {tr(payload.lang, "التوقيع والتاريخ", "Signature & Date")}
            </div>
          </div>
          <div className="border border-dashed border-slate-300 rounded-lg p-3 space-y-4">
            <span className="font-bold text-slate-800">
              {tr(payload.lang, "المراجعة والتدقيق (Reviewer)", "Reviewed By (Checker)")}
            </span>
            <div className="border-t border-slate-200 pt-1 text-slate-400">
              {tr(payload.lang, "التوقيع والتاريخ", "Signature & Date")}
            </div>
          </div>
          <div className="border border-dashed border-slate-300 rounded-lg p-3 space-y-4">
            <span className="font-bold text-slate-800">
              {tr(payload.lang, "الاعتماد التنفيذي (Approver)", "Final Approval")}
            </span>
            <div className="border-t border-slate-200 pt-1 text-slate-400">
              {tr(payload.lang, "الختم الرسمي", "Official Stamp")}
            </div>
          </div>
        </div>

        <p className="text-[11px] text-center text-slate-500">{footer}</p>
      </div>
    </div>
  );
};

/* ============================================================================
   2. UNIVERSAL WORKING FORM & VIEW ACTION BAR
      (PDF Export + Excel Export + Save as Draft + Resume Draft + Submit for Approval)
   ============================================================================ */
export interface UniversalFormOpsBarProps {
  scope: "platform" | "store";
  storeSlug?: string;
  module: OperationalModuleId;
  formKey: string;
  titleAr: string;
  titleEn: string;
  subtitleAr?: string;
  subtitleEn?: string;
  /** Optional ref to a specific form/section container; if omitted, auto-detects nearest section/main */
  targetRef?: React.RefObject<HTMLElement | null>;
  /** Optional explicit structured export builder (overrides DOM auto-extractor when provided) */
  buildExportPayload?: () => UniversalExportPayload;
  /** Optional explicit form data serializer for drafts & approvals */
  getFormData?: () => Record<string, unknown>;
  /** Optional callback when user loads a saved draft */
  onApplyDraft?: (data: Record<string, unknown>) => void;
  /** Optional executable approval action type */
  approvalActionType?: ApprovalActionType;
  /** Only required internal work forms should enable Drafts & Operational Approvals (defaults to false) */
  enableDraftsAndApprovals?: boolean;
  compact?: boolean;
}

function serializeDomControls(root: HTMLElement | null): Record<string, unknown> {
  if (!root) return {};
  const result: Record<string, unknown> = {};
  const controls = root.querySelectorAll<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >("input:not([type='file']):not([type='password']), select, textarea");
  controls.forEach((ctrl, idx) => {
    const key =
      ctrl.id ||
      ctrl.name ||
      ctrl.getAttribute("placeholder") ||
      `field_${idx}`;
    if (ctrl instanceof HTMLInputElement && (ctrl.type === "checkbox" || ctrl.type === "radio")) {
      if (ctrl.type === "radio" && !ctrl.checked) return;
      result[key] = ctrl.checked;
    } else {
      result[key] = ctrl.value;
    }
  });
  return result;
}

function hydrateDomControls(root: HTMLElement | null, data: Record<string, unknown>): void {
  if (!root || !data) return;
  const controls = root.querySelectorAll<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >("input:not([type='file']):not([type='password']), select, textarea");
  controls.forEach((ctrl, idx) => {
    const key =
      ctrl.id ||
      ctrl.name ||
      ctrl.getAttribute("placeholder") ||
      `field_${idx}`;
    if (!(key in data)) return;
    const nextVal = data[key];
    if (ctrl instanceof HTMLInputElement && ctrl.type === "checkbox") {
      if (ctrl.checked !== Boolean(nextVal)) {
        ctrl.click();
      }
      return;
    }
    const strVal = String(nextVal ?? "");
    const proto =
      ctrl instanceof HTMLSelectElement
        ? window.HTMLSelectElement.prototype
        : ctrl instanceof HTMLTextAreaElement
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (nativeSetter) {
      nativeSetter.call(ctrl, strVal);
    } else {
      ctrl.value = strVal;
    }
    ctrl.dispatchEvent(new Event("input", { bubbles: true }));
    ctrl.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

export const UniversalFormOpsBar: React.FC<UniversalFormOpsBarProps> = ({
  scope,
  storeSlug,
  module,
  formKey,
  titleAr,
  titleEn,
  subtitleAr,
  subtitleEn,
  targetRef,
  buildExportPayload,
  getFormData,
  onApplyDraft,
  approvalActionType = "none",
  enableDraftsAndApprovals = false,
  compact = false,
}) => {
  const {
    state,
    lang,
    activeStore,
    saveOperationalDraft,
    deleteOperationalDraft,
    submitOperationalApproval,
    showToast,
  } = useSpmp();

  const selfRef = useRef<HTMLDivElement | null>(null);
  const [pdfPayload, setPdfPayload] = useState<UniversalExportPayload | null>(null);
  const [draftsDrawerOpen, setDraftsDrawerOpen] = useState(false);
  const [approvalModalOpen, setApprovalModalOpen] = useState(false);
  const [approvalNote, setApprovalNote] = useState("");

  const resolveContainer = (): HTMLElement | null => {
    if (targetRef?.current) return targetRef.current;
    if (!selfRef.current) return null;
    return (
      (selfRef.current.closest("form") as HTMLElement | null) ||
      (selfRef.current.closest("section") as HTMLElement | null) ||
      (selfRef.current.closest("main") as HTMLElement | null) ||
      selfRef.current.parentElement
    );
  };

  const matchingDrafts = useMemo(() => {
    return (state.operationalDrafts || []).filter((d) => {
      if (d.scope !== scope) return false;
      if (scope === "store" && storeSlug && d.storeSlug && d.storeSlug !== storeSlug) return false;
      return d.formKey === formKey || d.module === module;
    });
  }, [state.operationalDrafts, scope, storeSlug, formKey, module]);

  const buildPayload = (): UniversalExportPayload => {
    if (buildExportPayload) return buildExportPayload();
    const container = resolveContainer();
    const isPlatform = scope === "platform";
    return extractStructuredPayloadFromDom(container, {
      filenameBase: `${scope}-${storeSlug || "spmp"}-${formKey}`,
      sheetName: formKey.slice(0, 24),
      titleAr,
      titleEn,
      subtitleAr,
      subtitleEn,
      docCode: `EXP-${formKey.slice(0, 8).toUpperCase()}-${Date.now().toString().slice(-4)}`,
      entityNameAr: isPlatform
        ? state.platformConfig?.platformBrandAr || "منصة قطع الغيار الموحدة (SPMP)"
        : activeStore.nameAr,
      entityNameEn: isPlatform
        ? state.platformConfig?.platformBrandEn || "SPMP Enterprise Platform"
        : activeStore.nameEn,
      entityHost: isPlatform
        ? "https://spareparts-ye.online"
        : `https://${storeSlug || activeStore.slug}.spareparts-ye.online`,
      taxOrCrNumber: isPlatform ? "SPMP-PLATFORM-HQ" : activeStore.taxOrCrNumber,
      contactPhone: isPlatform ? state.platformConfig?.supportPhone : activeStore.phone,
      footerAr: isPlatform ? undefined : activeStore.invoiceFooterAr,
      footerEn: isPlatform ? undefined : activeStore.invoiceFooterEn,
      lang,
    });
  };

  const handleSaveDraft = () => {
    const container = resolveContainer();
    const data = getFormData ? getFormData() : serializeDomControls(container);
    const nonEmptyEntries = Object.entries(data)
      .filter(([, v]) => v !== "" && v !== false && v !== null && v !== undefined)
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${String(v).slice(0, 28)}`)
      .join(" · ");

    saveOperationalDraft({
      scope,
      storeSlug: scope === "store" ? storeSlug || activeStore.slug : undefined,
      module,
      formKey,
      titleAr,
      titleEn,
      summary:
        nonEmptyEntries ||
        tr(lang, `مسودة محفوظة لنموذج ${titleAr}`, `Saved draft for ${titleEn}`),
      formData: data,
    });
  };

  const handleLoadDraft = (drf: OperationalDraftRecord) => {
    if (onApplyDraft) {
      onApplyDraft(drf.formData);
    } else {
      hydrateDomControls(resolveContainer(), drf.formData);
    }
    setDraftsDrawerOpen(false);
    showToast(
      `تم استرجاع بيانات المسودة (${drf.code}) داخل النموذج`,
      `Restored draft (${drf.code}) into working form`
    );
  };

  const handleSubmitForApproval = (e: React.FormEvent) => {
    e.preventDefault();
    const container = resolveContainer();
    const data = getFormData ? getFormData() : serializeDomControls(container);
    const preview = Object.entries(data)
      .filter(([, v]) => v !== "" && v !== false && v !== null && v !== undefined)
      .slice(0, 4)
      .map(([k, v]) => `${k}=${String(v).slice(0, 24)}`)
      .join(" · ");

    submitOperationalApproval({
      scope,
      storeSlug: scope === "store" ? storeSlug || activeStore.slug : undefined,
      module,
      titleAr: `${titleAr}${approvalNote.trim() ? ` — ${approvalNote.trim()}` : ""}`,
      titleEn: `${titleEn}${approvalNote.trim() ? ` — ${approvalNote.trim()}` : ""}`,
      impactSummary: approvalNote.trim() || preview || titleEn,
      actionType: approvalActionType,
      actionPayload: data,
    });
    setApprovalNote("");
    setApprovalModalOpen(false);
  };

  return (
    <div ref={selfRef} className="no-print">
      <div
        className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/90 dark:bg-[#091713] ${
          compact ? "px-3 py-2" : "px-3.5 py-2.5"
        } text-xs`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <FileCheck2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span className="font-semibold text-slate-700 dark:text-slate-200 truncate">
            {tr(lang, titleAr, titleEn)}
          </span>
          <span className="hidden md:inline text-slate-400">·</span>
          <span className="hidden md:inline text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {enableDraftsAndApprovals
              ? tr(
                  lang,
                  "معالجة وترحيل محاسبي / تشغيلي — مسودات واعتمادات وتصدير PDF / Excel",
                  "Ledger Posting & Operational Processing — Drafts, Approvals & Export"
                )
              : tr(
                  lang,
                  "تصدير التقرير والسجل PDF / Excel",
                  "PDF / Excel Report Export"
                )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {enableDraftsAndApprovals && (
            <>
              {/* Save as Draft */}
              <button
                type="button"
                onClick={handleSaveDraft}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d211b] hover:border-emerald-500 text-slate-700 dark:text-slate-200 font-semibold whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{tr(lang, "حفظ كمسودة", "Save Draft")}</span>
              </button>

              {/* Load / Manage Drafts */}
              <button
                type="button"
                onClick={() => setDraftsDrawerOpen((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d211b] hover:border-emerald-500 text-slate-700 dark:text-slate-200 font-semibold whitespace-nowrap shrink-0"
              >
                <FolderClock className="w-3.5 h-3.5 text-amber-500" />
                <span>
                  {tr(lang, "المسودات", "Drafts")} ({matchingDrafts.length})
                </span>
              </button>

              {/* Submit for Operational Approval */}
              <button
                type="button"
                onClick={() => setApprovalModalOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-500/45 bg-amber-500/10 hover:border-amber-500 text-amber-800 dark:text-amber-300 font-semibold whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{tr(lang, "رفع للاعتماد", "Submit Approval")}</span>
              </button>
            </>
          )}

          {/* Excel Export */}
          <button
            type="button"
            onClick={() => {
              const p = buildPayload();
              exportToExcelWorkbook(p);
              showToast(
                "تم تصدير النموذج/البيانات إلى ملف Excel (.xls) بنجاح",
                "Exported working form/table to Excel (.xls)"
              );
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-600/50 bg-emerald-600/10 hover:bg-emerald-600 text-emerald-800 dark:text-emerald-300 hover:text-white font-semibold whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Excel</span>
          </button>

          {/* Branded PDF Export */}
          <button
            type="button"
            onClick={() => setPdfPayload(buildPayload())}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 text-white font-semibold whitespace-nowrap shrink-0"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>PDF</span>
          </button>
        </div>
      </div>

      {/* Inline Saved Drafts Drawer */}
      {enableDraftsAndApprovals && draftsDrawerOpen && (
        <div className="mt-2 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-3.5 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "المسودات المحفوظة لهذا القسم / النموذج",
                "Saved Operational Drafts for this Form / Module"
              )}
            </span>
            <button
              type="button"
              onClick={() => setDraftsDrawerOpen(false)}
              className="text-slate-400 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          {matchingDrafts.length === 0 ? (
            <p className="text-slate-500">
              {tr(
                lang,
                "لا توجد مسودات محفوظة بعد — اضغط «حفظ كمسودة» لحفظ مدخلات النموذج الحالي.",
                "No saved drafts yet — click 'Save Draft' to snapshot current form inputs."
              )}
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-lg">
              {matchingDrafts.map((drf) => (
                <div
                  key={drf.id}
                  className="p-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 dark:text-emerald-50 truncate">
                      <span className="font-mono text-emerald-700 dark:text-emerald-400 me-1.5">
                        {drf.code}
                      </span>
                      {tr(lang, drf.titleAr, drf.titleEn)}
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">
                      {drf.summary} · <span className="font-mono">{drf.updatedAt}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleLoadDraft(drf)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold"
                    >
                      <Play className="w-3 h-3" />
                      <span>{tr(lang, "استكمال", "Resume")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        submitOperationalApproval({
                          draftId: drf.id,
                          scope: drf.scope,
                          storeSlug: drf.storeSlug,
                          module: drf.module,
                          titleAr: drf.titleAr,
                          titleEn: drf.titleEn,
                          impactSummary: drf.summary,
                          actionType: approvalActionType,
                          actionPayload: drf.formData,
                        });
                      }}
                      className="px-2.5 py-1 rounded-lg border border-amber-500/50 text-amber-700 dark:text-amber-300 font-semibold"
                    >
                      {tr(lang, "للاعتماد", "To Approval")}
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteOperationalDraft(drf.id)}
                      className="p-1 rounded-lg border border-slate-200 dark:border-[#214237] text-rose-600"
                      aria-label="Delete draft"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Submit for Operational Approval Modal */}
      {approvalModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs p-4 flex items-center justify-center">
          <form
            onSubmit={handleSubmitForApproval}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "رفع العملية إلى دورة الاعتمادات التشغيلية",
                  "Submit Process to Operational Approval Workflow"
                )}
              </h3>
              <button
                type="button"
                onClick={() => setApprovalModalOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              {tr(
                lang,
                `سيتم توثيق بيانات «${titleAr}» وإرسالها لطابور المراجعة والاعتماد المزدوج (Maker-Checker) قبل الترحيل النهائي.`,
                `Snapshots '${titleEn}' and routes it to the Maker-Checker Operational Approvals queue.`
              )}
            </p>
            <div>
              <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-200">
                {tr(lang, "بيان الأثر المالي/التشغيلي أو ملاحظة المراجع:", "Operational Impact / Note for Approver:")}
              </label>
              <textarea
                rows={3}
                value={approvalNote}
                onChange={(e) => setApprovalNote(e.target.value)}
                placeholder={tr(
                  lang,
                  "اكتب ملخص العملية أو سبب طلب الاعتماد...",
                  "Describe the operational impact or reason for approval..."
                )}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setApprovalModalOpen(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold"
              >
                {tr(lang, "إلغاء", "Cancel")}
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{tr(lang, "تأكيد الرفع للاعتماد", "Submit for Approval")}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Branded PDF Print Sheet Overlay */}
      <UniversalPdfPrintOverlay payload={pdfPayload} onClose={() => setPdfPayload(null)} />
    </div>
  );
};

/* ============================================================================
   3. UNIFIED OPERATIONAL APPROVALS & DRAFTS CONTROL CENTER
      (Used in both Super-Admin Portal and Store ERP Workspace)
   ============================================================================ */
export const UnifiedApprovalsAndDraftsCenter: React.FC<{
  scope: "platform" | "store";
  storeSlug?: string;
}> = ({ scope, storeSlug }) => {
  const {
    state,
    lang,
    activeStore,
    saveOperationalDraft,
    deleteOperationalDraft,
    submitOperationalApproval,
    decideOperationalApproval,
    reviewGovernanceItem,
    submitGovernanceDraft,
    updateStoreBranding,
    updatePlatformStudioConfig,
  } = useSpmp();

  const [tab, setTab] = useState<"approvals" | "drafts" | "legacy_gov" | "new_request">("approvals");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [moduleFilter, setModuleFilter] = useState<string>("all");
  const [notesById, setNotesById] = useState<Record<string, string>>({});

  // New Ad-Hoc Draft / Operational Approval Request Form
  const [reqModule, setReqModule] = useState<OperationalModuleId>("treasury_gl");
  const [reqTitleAr, setReqTitleAr] = useState("");
  const [reqTitleEn, setReqTitleEn] = useState("");
  const [reqImpact, setReqImpact] = useState("");

  const scopedApprovals = useMemo(() => {
    return (state.operationalApprovals || []).filter((item) => {
      if (scope === "store" && item.storeSlug !== storeSlug && item.scope !== "store") return false;
      if (scope === "store" && item.storeSlug && item.storeSlug !== storeSlug) return false;
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (moduleFilter !== "all" && item.module !== moduleFilter) return false;
      return true;
    });
  }, [state.operationalApprovals, scope, storeSlug, statusFilter, moduleFilter]);

  const scopedDrafts = useMemo(() => {
    return (state.operationalDrafts || []).filter((d) => {
      if (scope === "store") return d.scope === "store" && d.storeSlug === storeSlug;
      return true; // Super-Admin sees platform + cross-store drafts!
    });
  }, [state.operationalDrafts, scope, storeSlug]);

  const legacyStoreGov = useMemo(() => {
    if (scope === "platform") return state.governanceItems;
    return state.governanceItems.filter((g) => g.storeSlug === storeSlug);
  }, [state.governanceItems, scope, storeSlug]);

  const pendingCount = scopedApprovals.filter((a) => a.status === "pending_approval").length;
  const strictPreApproval =
    scope === "platform"
      ? Boolean(state.platformConfig?.platformPreApprovalRequired)
      : Boolean(activeStore.preApprovalRequired);

  const handleCreateCustomOp = (mode: "draft" | "approval") => {
    if (!reqTitleAr.trim()) return;
    if (mode === "draft") {
      saveOperationalDraft({
        scope,
        storeSlug: scope === "store" ? storeSlug : undefined,
        module: reqModule,
        formKey: `manual_${reqModule}`,
        titleAr: reqTitleAr.trim(),
        titleEn: reqTitleEn.trim() || reqTitleAr.trim(),
        summary: reqImpact.trim() || reqModule,
        formData: { titleAr: reqTitleAr, titleEn: reqTitleEn, impact: reqImpact },
      });
      setTab("drafts");
    } else {
      submitOperationalApproval({
        scope,
        storeSlug: scope === "store" ? storeSlug : undefined,
        module: reqModule,
        titleAr: reqTitleAr.trim(),
        titleEn: reqTitleEn.trim() || reqTitleAr.trim(),
        impactSummary: reqImpact.trim() || reqTitleAr.trim(),
      });
      setTab("approvals");
    }
    setReqTitleAr("");
    setReqTitleEn("");
    setReqImpact("");
  };

  return (
    <section className="space-y-5">
      <UniversalFormOpsBar
        scope={scope}
        storeSlug={storeSlug}
        module={scope === "platform" ? "platform_stores" : "warehouse"}
        formKey={`${scope}_approvals_and_drafts_register`}
        titleAr={
          scope === "platform"
            ? "سجل الاعتمادات التشغيلية والمسودات الموحد للمنصة والمتاجر"
            : `مركز المسودات والاعتمادات التشغيلية — ${activeStore.nameAr}`
        }
        titleEn={
          scope === "platform"
            ? "Platform & Multi-Store Operational Approvals & Drafts Register"
            : `Store Operational Approvals & Drafts Center — ${activeStore.nameEn}`
        }
        buildExportPayload={() => ({
          filenameBase: `${scope}-approvals-drafts`,
          sheetName: "Approvals_Drafts",
          titleAr:
            scope === "platform"
              ? "سجل الاعتمادات التشغيلية والمسودات للمنصة"
              : `سجل الاعتمادات والمسودات — ${activeStore.nameAr}`,
          titleEn: "Operational Approvals & Drafts Register",
          entityNameAr:
            scope === "platform" ? "إدارة منصة SPMP المركزية" : activeStore.nameAr,
          entityNameEn:
            scope === "platform" ? "SPMP Platform Super-Admin" : activeStore.nameEn,
          lang,
          summaryPairs: [
            {
              labelAr: "الاعتمادات المعلقة",
              labelEn: "Pending Approvals",
              value: String(pendingCount),
            },
            {
              labelAr: "المسودات المحفوظة",
              labelEn: "Active Drafts",
              value: String(scopedDrafts.length),
            },
          ],
          columns: [
            { key: "code", headerAr: "المرجع", headerEn: "Reference" },
            { key: "scope", headerAr: "النطاق", headerEn: "Scope" },
            { key: "module", headerAr: "الوحدة التشغيلية", headerEn: "Module" },
            { key: "title", headerAr: "العملية", headerEn: "Operation" },
            { key: "impact", headerAr: "الأثر التشغيلي", headerEn: "Impact" },
            { key: "status", headerAr: "الحالة", headerEn: "Status" },
            { key: "actor", headerAr: "مقدم الطلب", headerEn: "Requested By" },
            { key: "date", headerAr: "التاريخ", headerEn: "Timestamp" },
          ],
          rows: [
            ...scopedApprovals.map((a) => ({
              code: a.code,
              scope: a.storeSlug || "PLATFORM",
              module: a.module,
              title: tr(lang, a.titleAr, a.titleEn),
              impact: a.impactSummary,
              status: a.status.toUpperCase(),
              actor: a.requestedBy,
              date: a.updatedAt,
            })),
            ...scopedDrafts.map((d) => ({
              code: d.code,
              scope: d.storeSlug || "PLATFORM",
              module: d.module,
              title: tr(lang, d.titleAr, d.titleEn),
              impact: d.summary,
              status: "DRAFT",
              actor: d.author,
              date: d.updatedAt,
            })),
          ],
        })}
      />

      {/* KPI & Strict Maker-Checker Policy Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(lang, "طلبات بانتظار الاعتماد التنفيذي", "Pending Executive Approvals")}
          </p>
          <p className="font-mono text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1">
            {pendingCount}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {tr(lang, "المرحلة 2 من 3 (مراجعة واعتماد)", "Stage 2 of 3 (Maker-Checker Review)")}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(lang, "المسودات التشغيلية المحفوظة", "Saved Operational Drafts")}
          </p>
          <p className="font-mono text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-1">
            {scopedDrafts.length}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {tr(lang, "قابلة للاستكمال أو الترقية للاعتماد", "Ready to resume or promote")}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(lang, "العمليات المعتمدة والمنفذة", "Approved & Executed Processes")}
          </p>
          <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
            {scopedApprovals.filter((a) => a.status === "approved").length}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {tr(lang, "مرتبطة بسجل التدقيق غير القابل للتعديل", "Linked to immutable audit ledger")}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-800 dark:text-emerald-50">
              {tr(lang, "سياسة إلزام الاعتماد المسبق", "Mandatory Pre-Approval Policy")}
            </span>
            <input
              type="checkbox"
              checked={strictPreApproval}
              onChange={(e) => {
                if (scope === "platform") {
                  updatePlatformStudioConfig({ platformPreApprovalRequired: e.target.checked });
                } else if (storeSlug) {
                  updateStoreBranding(storeSlug, { preApprovalRequired: e.target.checked });
                }
              }}
              className="w-4 h-4 rounded accent-emerald-600"
            />
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            {strictPreApproval
              ? tr(
                  lang,
                  "مفعّل: تُحوّل العمليات الحساسة لطابور الاعتماد تلقائياً.",
                  "Active: sensitive mutations route through Maker-Checker queue."
                )
              : tr(
                  lang,
                  "اختياري: يمكن الحفظ كمسودة أو الرفع للاعتماد حسب الحاجة.",
                  "Flexible: save drafts or submit for approval per operation."
                )}
          </p>
        </div>
      </div>

      {/* Segmented Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#091612] border border-slate-200 dark:border-[#1c382f] text-xs font-semibold">
          <button
            type="button"
            onClick={() => setTab("approvals")}
            className={`px-3.5 py-2 rounded-lg whitespace-nowrap ${
              tab === "approvals"
                ? "bg-white dark:bg-emerald-600 text-slate-900 dark:text-white shadow-xs"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "طابور الاعتمادات التشغيلية", "Operational Approvals")} ({scopedApprovals.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("drafts")}
            className={`px-3.5 py-2 rounded-lg whitespace-nowrap ${
              tab === "drafts"
                ? "bg-white dark:bg-emerald-600 text-slate-900 dark:text-white shadow-xs"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "مركز المسودات", "Drafts Vault")} ({scopedDrafts.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("legacy_gov")}
            className={`px-3.5 py-2 rounded-lg whitespace-nowrap ${
              tab === "legacy_gov"
                ? "bg-white dark:bg-emerald-600 text-slate-900 dark:text-white shadow-xs"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "تسويات الحوكمة المخزنية والمالية", "Stock & GL Governance")} ({legacyStoreGov.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("new_request")}
            className={`px-3.5 py-2 rounded-lg whitespace-nowrap inline-flex items-center gap-1 ${
              tab === "new_request"
                ? "bg-white dark:bg-emerald-600 text-slate-900 dark:text-white shadow-xs"
                : "text-emerald-700 dark:text-emerald-400"
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{tr(lang, "إنشاء مسودة / طلب اعتماد", "New Draft / Approval")}</span>
          </button>
        </div>

        {tab === "approvals" && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0c1d17]"
            >
              <option value="all">{tr(lang, "كل الحالات", "All Statuses")}</option>
              <option value="pending_approval">{tr(lang, "بانتظار الاعتماد", "Pending Approval")}</option>
              <option value="approved">{tr(lang, "معتمد ومنفذ", "Approved")}</option>
              <option value="returned_to_draft">{tr(lang, "معاد للمسودة", "Returned to Draft")}</option>
              <option value="rejected">{tr(lang, "مرفوض", "Rejected")}</option>
            </select>

            <select
              value={moduleFilter}
              onChange={(e) => setModuleFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0c1d17]"
            >
              <option value="all">{tr(lang, "كل الوحدات", "All Modules")}</option>
              <option value="catalog">{tr(lang, "الكتالوج والأصناف", "Catalog")}</option>
              <option value="warehouse">{tr(lang, "المستودعات والجرد", "Warehouses")}</option>
              <option value="procurement">{tr(lang, "المشتريات وGRN", "Procurement")}</option>
              <option value="sales_rfqs">{tr(lang, "المبيعات وعروض الأسعار", "Sales & RFQs")}</option>
              <option value="treasury_gl">{tr(lang, "المالية والقيود", "Treasury & GL")}</option>
              <option value="clients">{tr(lang, "العملاء والائتمان", "Clients & Credit")}</option>
              <option value="platform_stores">{tr(lang, "متاجر المنصة", "Platform Stores")}</option>
              <option value="platform_plans">{tr(lang, "باقات SaaS", "SaaS Plans")}</option>
              <option value="landing_studio">{tr(lang, "استوديو الواجهة", "Landing Studio")}</option>
            </select>
          </div>
        )}
      </div>

      {/* TAB 1: OPERATIONAL APPROVALS */}
      {tab === "approvals" && (
        <div className="space-y-3">
          {scopedApprovals.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-8 text-center text-xs text-slate-500">
              {tr(
                lang,
                "لا توجد طلبات اعتماد مطابقة للفلتر الحالي.",
                "No operational approval requests match the current filter."
              )}
            </div>
          ) : (
            scopedApprovals.map((apr) => (
              <div
                key={apr.id}
                className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-3 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-500">
                      <span className="font-bold text-emerald-700 dark:text-emerald-400">
                        {apr.code}
                      </span>
                      <span>·</span>
                      <span>{(apr.storeSlug || "PLATFORM").toUpperCase()}</span>
                      <span>·</span>
                      <span>{apr.module.toUpperCase()}</span>
                      <span>·</span>
                      <span>{apr.createdAt}</span>
                    </div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      {tr(lang, apr.titleAr, apr.titleEn)}
                    </h3>
                    <p className="text-slate-600 dark:text-slate-300">{apr.impactSummary}</p>
                    <p className="text-[11px] text-slate-500">
                      {tr(lang, "مقدم الطلب:", "Maker:")} {apr.requestedBy}
                      {apr.reviewedBy ? ` · ${tr(lang, "المعتمد:", "Reviewer:")} ${apr.reviewedBy}` : ""}
                    </p>
                  </div>

                  {/* 3-Stage Pipeline Indicator */}
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                    <span className="text-slate-400">
                      {tr(lang, "1. مسودة", "1. Draft")}
                    </span>
                    <span className="text-slate-400">→</span>
                    <span
                      className={
                        apr.status === "pending_approval"
                          ? "text-amber-600 dark:text-amber-400 font-bold"
                          : "text-slate-400"
                      }
                    >
                      {tr(lang, "2. قيد المراجعة", "2. Review")}
                    </span>
                    <span className="text-slate-400">→</span>
                    <span
                      className={
                        apr.status === "approved"
                          ? "text-emerald-600 dark:text-emerald-400 font-bold"
                          : apr.status === "rejected"
                            ? "text-rose-600 dark:text-rose-400 font-bold"
                            : "text-slate-400"
                      }
                    >
                      {apr.status === "approved"
                        ? tr(lang, "3. معتمد ومنفذ", "3. Executed")
                        : apr.status === "rejected"
                          ? tr(lang, "3. مرفوض", "3. Rejected")
                          : apr.status === "returned_to_draft"
                            ? tr(lang, "معاد لمسودة", "Returned")
                            : tr(lang, "3. التنفيذ", "3. Execute")}
                    </span>
                  </div>
                </div>

                {apr.status === "pending_approval" ? (
                  <div className="pt-3 border-t border-slate-200 dark:border-[#1c382f] flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={notesById[apr.id] || ""}
                      onChange={(e) =>
                        setNotesById((prev) => ({ ...prev, [apr.id]: e.target.value }))
                      }
                      placeholder={tr(
                        lang,
                        "ملاحظة الاعتماد أو سبب الإعادة للمسودة...",
                        "Approval note or return-to-draft feedback..."
                      )}
                      className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        decideOperationalApproval(apr.id, "approved", notesById[apr.id])
                      }
                      className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{tr(lang, "اعتماد وتنفيذ", "Approve & Execute")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        decideOperationalApproval(apr.id, "returned_to_draft", notesById[apr.id])
                      }
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-amber-500/50 text-amber-700 dark:text-amber-300 font-semibold"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{tr(lang, "إعادة كمسودة", "Return to Draft")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        decideOperationalApproval(apr.id, "rejected", notesById[apr.id])
                      }
                      className="px-3 py-1.5 rounded-lg border border-rose-400/50 text-rose-600 dark:text-rose-400 font-semibold"
                    >
                      {tr(lang, "رفض", "Reject")}
                    </button>
                  </div>
                ) : (
                  apr.reviewerNote && (
                    <p className="pt-2 border-t border-slate-200 dark:border-[#1c382f] text-[11px] text-slate-500">
                      {tr(lang, "قرار المراجعة:", "Decision Note:")} {apr.reviewerNote}
                    </p>
                  )
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 2: DRAFTS VAULT */}
      {tab === "drafts" && (
        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#1c382f] text-slate-500">
                <th className="px-4 py-3 text-start">{tr(lang, "كود المسودة", "Draft Code")}</th>
                <th className="px-4 py-3 text-start">{tr(lang, "النطاق / الوحدة", "Scope / Module")}</th>
                <th className="px-4 py-3 text-start">{tr(lang, "العنوان والملخص", "Title & Summary")}</th>
                <th className="px-4 py-3 text-start">{tr(lang, "الكاتب والتحديث", "Author & Updated")}</th>
                <th className="px-4 py-3 text-end">{tr(lang, "إجراءات المسودة", "Actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
              {scopedDrafts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    {tr(lang, "لا توجد مسودات محفوظة حالياً.", "No operational drafts saved.")}
                  </td>
                </tr>
              ) : (
                scopedDrafts.map((drf) => (
                  <tr key={drf.id}>
                    <td className="px-4 py-3 font-mono font-bold text-emerald-700 dark:text-emerald-400">
                      {drf.code}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                      {(drf.storeSlug || "PLATFORM").toUpperCase()} · {drf.module}
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-bold text-slate-900 dark:text-white">
                        {tr(lang, drf.titleAr, drf.titleEn)}
                      </p>
                      <p className="text-[11px] text-slate-500">{drf.summary}</p>
                    </td>
                    <td className="px-4 py-3 text-[11px] text-slate-500">
                      <div>{drf.author}</div>
                      <div className="font-mono">{drf.updatedAt}</div>
                    </td>
                    <td className="px-4 py-3 text-end">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            submitOperationalApproval({
                              draftId: drf.id,
                              scope: drf.scope,
                              storeSlug: drf.storeSlug,
                              module: drf.module,
                              titleAr: drf.titleAr,
                              titleEn: drf.titleEn,
                              impactSummary: drf.summary,
                              actionPayload: drf.formData,
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                        >
                          <Send className="w-3 h-3" />
                          <span>{tr(lang, "إرسال للاعتماد", "Promote to Approval")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteOperationalDraft(drf.id)}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-[#214237] text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 3: LEGACY STOCK & GL GOVERNANCE */}
      {tab === "legacy_gov" && (
        <div className="space-y-3">
          {legacyStoreGov.map((g) => (
            <div
              key={g.id}
              className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <div className="space-y-1">
                <p className="font-mono text-[11px] text-slate-500">
                  {g.code} · {g.storeSlug} · {g.category} · {g.status.toUpperCase()}
                </p>
                <p className="font-bold text-slate-900 dark:text-white">
                  {tr(lang, g.titleAr, g.titleEn)}
                </p>
                <p className="text-slate-500">{g.impactSummary}</p>
              </div>
              <div className="flex items-center gap-2">
                {g.status === "draft" && (
                  <button
                    type="button"
                    onClick={() => submitGovernanceDraft(g.id)}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-semibold"
                  >
                    {tr(lang, "رفع للاعتماد", "Submit Draft")}
                  </button>
                )}
                {g.status === "pending_approval" && (
                  <>
                    <button
                      type="button"
                      onClick={() => reviewGovernanceItem(g.id, "approved", "Approved")}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold"
                    >
                      {tr(lang, "اعتماد", "Approve")}
                    </button>
                    <button
                      type="button"
                      onClick={() => reviewGovernanceItem(g.id, "rejected", "Rejected")}
                      className="px-3 py-1.5 rounded-lg border border-rose-400 text-rose-600 font-semibold"
                    >
                      {tr(lang, "رفض", "Reject")}
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 4: CREATE NEW DRAFT OR OPERATIONAL APPROVAL */}
      {tab === "new_request" && (
        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4 text-xs">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            {tr(
              lang,
              "إنشاء مسودة عملية جديدة أو طلب اعتماد تشغيلي",
              "Create New Operational Process Draft or Approval Request"
            )}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "الوحدة التشغيلية", "Operational Module")}
              </label>
              <select
                value={reqModule}
                onChange={(e) => setReqModule(e.target.value as OperationalModuleId)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
              >
                <option value="treasury_gl">{tr(lang, "الخزينة والترحيل لدفتر الأستاذ (GL)", "Treasury & GL Posting")}</option>
                <option value="procurement">{tr(lang, "المشتريات واستلام GRN وفواتير الموردين", "Procurement, GRN & Vendor AP")}</option>
                <option value="warehouse">{tr(lang, "التسويات الجردية والتحويلات المخزنية", "Stock Adjustments & Transfers")}</option>
                <option value="dispatch">{tr(lang, "التحضير ورحلات التوصيل وإثبات POD", "Pick/Pack, Dispatch & POD")}</option>
                <option value="clients">{tr(lang, "سقوف الائتمان والذمم المدينة (COA-6)", "Client Credit & AR Ledger")}</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "عنوان العملية (عربي) *", "Operation Title (AR) *")}
              </label>
              <input
                type="text"
                value={reqTitleAr}
                onChange={(e) => setReqTitleAr(e.target.value)}
                placeholder={tr(lang, "مثال: اعتماد خصم جملة خاص لورشة...", "Operation title in Arabic")}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "عنوان العملية (English)", "Operation Title (EN)")}
              </label>
              <input
                type="text"
                value={reqTitleEn}
                onChange={(e) => setReqTitleEn(e.target.value)}
                placeholder="Wholesale tier override..."
                dir="ltr"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
              />
            </div>
          </div>
          <div>
            <label className="block font-semibold mb-1">
              {tr(lang, "ملخص الأثر المالي / المخزني والتفاصيل", "Financial / Inventory Impact Details")}
            </label>
            <textarea
              rows={3}
              value={reqImpact}
              onChange={(e) => setReqImpact(e.target.value)}
              placeholder={tr(lang, "القيم، الكميات، الحسابات المتأثرة، والمبررات...", "Quantities, accounts affected, and justification...")}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleCreateCustomOp("draft")}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237] font-bold"
            >
              <Save className="w-3.5 h-3.5 text-emerald-600" />
              <span>{tr(lang, "حفظ في المسودات", "Save as Draft")}</span>
            </button>
            <button
              type="button"
              onClick={() => handleCreateCustomOp("approval")}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{tr(lang, "إرسال مباشر لطابور الاعتمادات", "Submit to Approvals Queue")}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
};

/* ============================================================================
   4. STANDALONE, LOCAL DB (IndexedDB / SQLite), OFFLINE SYNC & APK/.EXE HUB
   ============================================================================ */
export const StandaloneOfflineAndNativeAppsHub: React.FC<{
  embedded?: boolean;
  storeSlug?: string;
}> = ({ embedded = false, storeSlug }) => {
  const {
    state,
    lang,
    activeStore,
    localDbTelemetry,
    setSimulatedOffline,
    syncOfflineOutboxNow,
    clearSyncedOutbox,
    importSnapshotJson,
    offlineArchModalOpen,
    setOfflineArchModalOpen,
    showToast,
  } = useSpmp();

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);

  const handleImportLocalDbFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        const snap = parsed?.snapshot ? JSON.stringify({ data: parsed.snapshot }) : String(reader.result);
        importSnapshotJson(snap);
      } catch {
        showToast("تعذر استيراد ملف قاعدة البيانات المحلية", "Failed to parse local DB file");
      }
    };
    reader.readAsText(file);
  };

  const content = (
    <div className="space-y-5 text-xs">
      {/* Live Local DB & Offline Sync Telemetry */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4">
          <p className="text-slate-500">
            {tr(lang, "حالة الاتصال والتشغيل المحلي", "Connectivity & Local Mode")}
          </p>
          <p className="font-bold text-base mt-1 flex items-center gap-1.5">
            {localDbTelemetry.effectiveOnline ? (
              <>
                <Cloud className="w-4 h-4 text-emerald-500" />
                <span className="text-emerald-700 dark:text-emerald-400">
                  {tr(lang, "متصل · مزامنة فورية", "Online · Live Sync")}
                </span>
              </>
            ) : (
              <>
                <CloudOff className="w-4 h-4 text-amber-500" />
                <span className="text-amber-600 dark:text-amber-400">
                  {tr(lang, "يعمل محلياً بدون إنترنت", "Working Offline (Local DB)")}
                </span>
              </>
            )}
          </p>
          <p className="text-[11px] font-mono text-slate-500 mt-1">{localDbTelemetry.deviceId}</p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4">
          <p className="text-slate-500">
            {tr(lang, "محرك قاعدة البيانات المحلية", "Embedded Local Database")}
          </p>
          <p className="font-mono text-base font-bold text-slate-900 dark:text-white tabular-nums mt-1">
            {(localDbTelemetry.snapshotBytes / 1024).toFixed(1)} KB
          </p>
          <p className="text-[11px] font-mono text-slate-500 mt-1 truncate">
            IndexedDB ({localDbTelemetry.dbName})
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4">
          <p className="text-slate-500">
            {tr(lang, "طابور المزامنة المحلي (Outbox)", "Pending Sync Outbox")}
          </p>
          <p className="font-mono text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1">
            {localDbTelemetry.queuedCount}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {localDbTelemetry.syncedCount} {tr(lang, "عملية متزامنة", "synced")} · Vector v
            {localDbTelemetry.serverVectorClock}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 flex flex-col justify-between gap-2">
          <span className="text-slate-500">
            {tr(lang, "وضع التطبيق المستقل (Standalone)", "Standalone App Status")}
          </span>
          {isInstalled ? (
            <span className="font-bold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" />
              {tr(lang, "مثبّت ويعمل بوضع Standalone", "Running in Standalone Mode")}
            </span>
          ) : isInstallable ? (
            <button
              type="button"
              onClick={() => void install()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{tr(lang, "تثبيت التطبيق المستقل الآن", "Install Standalone App")}</span>
            </button>
          ) : isIOS ? (
            <button
              type="button"
              onClick={() => setShowIosGuide((v) => !v)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-600 text-emerald-700 dark:text-emerald-300 font-bold"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>{tr(lang, "تثبيت على iPhone / iPad", "Install on iOS")}</span>
            </button>
          ) : (
            <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
              {tr(
                lang,
                "Service Worker نشط · جاهز للتثبيت من المتصفح أو حزم APK/EXE",
                "Service Worker active · Ready for Standalone / APK / EXE"
              )}
            </span>
          )}
        </div>
      </div>

      {showIosGuide && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-1">
          <p className="font-bold text-slate-900 dark:text-white">
            {tr(lang, "خطوات التثبيت على iOS Safari:", "Install on iPhone / iPad:")}
          </p>
          <p className="text-slate-600 dark:text-slate-300">
            {tr(
              lang,
              "1. اضغط زر المشاركة (Share) في متصفح Safari · 2. اختر «إضافة إلى الشاشة الرئيسية» (Add to Home Screen).",
              "1. Tap the Share button in Safari · 2. Tap 'Add to Home Screen' to launch in full Standalone mode."
            )}
          </p>
        </div>
      )}

      {/* Interactive Offline Controls + Local DB Export/Import */}
      <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            {tr(
              lang,
              "محاكي واختبار العمل بدون إنترنت والمزامنة الذكية",
              "Offline Operation Control & Vector-Clock Batch Sync"
            )}
          </h3>
          <p className="text-slate-500">
            {tr(
              lang,
              "يمكنك فصل الاتصال والعمل بالكامل على قاعدة البيانات المحلية (فواتير، مخزون، مسودات، قيود) ثم المزامنة بضغطة واحدة.",
              "Work 100% offline against local IndexedDB (invoices, 4-bucket stock, drafts, GL journals) and batch-sync anytime."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSimulatedOffline(!localDbTelemetry.simulatedOffline)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-bold border ${
              localDbTelemetry.simulatedOffline
                ? "border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300"
                : "border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511]"
            }`}
          >
            {localDbTelemetry.simulatedOffline ? (
              <>
                <Cloud className="w-3.5 h-3.5" />
                <span>{tr(lang, "إعادة الاتصال بالخادم", "Reconnect Online")}</span>
              </>
            ) : (
              <>
                <CloudOff className="w-3.5 h-3.5" />
                <span>{tr(lang, "تفعيل وضع العمل بدون إنترنت", "Switch to Work Offline")}</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={localDbTelemetry.isSyncing}
            onClick={() => void syncOfflineOutboxNow()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${localDbTelemetry.isSyncing ? "animate-spin" : ""}`}
            />
            <span>{tr(lang, "مزامنة فورية (Sync Now)", "Sync Outbox Now")}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              downloadNativePackageBundle("local_db_dump", {
                storeSlug: storeSlug || activeStore.slug,
                storeName: activeStore.nameEn,
                stateSnapshot: state,
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold"
          >
            <HardDriveDownload className="w-3.5 h-3.5 text-emerald-600" />
            <span>{tr(lang, "تصدير قاعدة البيانات المحلية (.spmpdb)", "Export Local DB")}</span>
          </button>

          <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold cursor-pointer">
            <Upload className="w-3.5 h-3.5 text-emerald-600" />
            <span>{tr(lang, "استيراد DB محلية", "Import Local DB")}</span>
            <input
              type="file"
              accept=".json,.spmpdb,.spmpbak"
              onChange={handleImportLocalDbFile}
              className="hidden"
            />
          </label>
        </div>
      </div>

      {/* Native Windows .EXE (Desktop / LAN) & Android .APK Architecture Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-600 dark:text-indigo-400">
                <Monitor className="w-5 h-5" />
              </span>
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  {tr(
                    lang,
                    "معمارية تطبيق ويندوز المكتبي والشبكي (Desktop / LAN .exe)",
                    "Windows Desktop & Local LAN Server Architecture (.exe)"
                  )}
                </h4>
                <p className="font-mono text-[11px] text-slate-500">
                  Tauri v2 / WebView2 + Embedded SQLite WAL + LAN Peer Sync · v
                  {state.platformConfig?.winExeVersion || "2.5.0"}
                </p>
              </div>
            </div>
          </div>
          <ul className="space-y-1.5 text-slate-600 dark:text-slate-300">
            <li>
              •{" "}
              {tr(
                lang,
                "قاعدة بيانات SQLite WAL محلية مدمجة مع مزامنة شبكة داخلية LAN بين كاشيرات المبيعات وأمناء المستودعات بدون إنترنت.",
                "Embedded SQLite WAL local database with LAN peer-to-peer counter & warehouse terminal sync without internet."
              )}
            </li>
            <li>
              •{" "}
              {tr(
                lang,
                "تحقق محلي من شهادة الترخيص الموقعة (Ed25519) وطباعة فورية للفواتير وسندات الجرد بـ QR.",
                "Offline Ed25519 store workspace license verification and direct A4/thermal QR invoice printing."
              )}
            </li>
          </ul>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button
              type="button"
              onClick={() =>
                downloadNativePackageBundle("windows_exe", {
                  storeSlug: storeSlug || activeStore.slug,
                  storeName: activeStore.nameEn,
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {tr(
                  lang,
                  "تنزيل حزمة ومعمارية Windows Desktop/LAN (.exe Config)",
                  "Download Win64 .EXE & LAN Bundle Spec"
                )}
              </span>
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400">
                <Smartphone className="w-5 h-5" />
              </span>
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  {tr(
                    lang,
                    "معمارية تطبيق أندرويد الميداني والمستودعات (.apk)",
                    "Android Field, Warehouse & POD App Architecture (.apk)"
                  )}
                </h4>
                <p className="font-mono text-[11px] text-slate-500">
                  Capacitor 6 / TWA Hybrid APK + Offline SQLite/IndexedDB · v
                  {state.platformConfig?.androidApkVersion || "2.5.0"}
                </p>
              </div>
            </div>
          </div>
          <ul className="space-y-1.5 text-slate-600 dark:text-slate-300">
            <li>
              •{" "}
              {tr(
                lang,
                "مخصص لأمناء المستودعات (الجرد الفعلي وفحص أرقام الرفوف والـ OEM) ومندوبي التوصيل (إثبات التسليم POD بدون تغطية).",
                "Built for warehouse cycle-counting, bin scanning, and offline driver Proof-of-Delivery (POD)."
              )}
            </li>
            <li>
              •{" "}
              {tr(
                lang,
                "تفريغ تلقائي لطابور العمليات المحلي فور عودة شبكة الجوال أو الـ Wi-Fi.",
                "Automatic background outbox flush upon cellular or Wi-Fi reconnection."
              )}
            </li>
          </ul>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button
              type="button"
              onClick={() =>
                downloadNativePackageBundle("android_apk", {
                  storeSlug: storeSlug || activeStore.slug,
                  storeName: activeStore.nameEn,
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {tr(
                  lang,
                  "تنزيل حزمة ومعمارية Android Field (.apk Manifest)",
                  "Download Android .APK Manifest Bundle"
                )}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Live Local Sync Outbox Queue Table */}
      <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">
            {tr(
              lang,
              "سجل طابور المزامنة المحلي (IndexedDB Outbox Queue)",
              "Local IndexedDB Outbox & Sync Ledger"
            )}
          </h4>
          {localDbTelemetry.syncedCount > 0 && (
            <button
              type="button"
              onClick={() => void clearSyncedOutbox()}
              className="text-xs font-semibold text-slate-500 hover:text-rose-600"
            >
              {tr(lang, "مسح العمليات المتزامنة المكتملة", "Clear Synced History")}
            </button>
          )}
        </div>

        <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-[#081511] text-slate-500 border-b border-slate-200 dark:border-[#1c382f]">
                <th className="px-3 py-2 text-start">{tr(lang, "المعرف", "Mutation ID")}</th>
                <th className="px-3 py-2 text-start">{tr(lang, "النطاق", "Workspace")}</th>
                <th className="px-3 py-2 text-start">{tr(lang, "العملية", "Operation")}</th>
                <th className="px-3 py-2 text-start">{tr(lang, "الحالة", "Sync Status")}</th>
                <th className="px-3 py-2 text-start">{tr(lang, "التوقيت", "Timestamp")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
              {localDbTelemetry.outbox.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                    {tr(
                      lang,
                      "جميع البيانات المحلية متزامنة بالكامل — أي عملية جديدة ستظهر هنا.",
                      "Local IndexedDB is cleanly in sync — new offline/local mutations appear here."
                    )}
                  </td>
                </tr>
              ) : (
                localDbTelemetry.outbox.slice(0, 15).map((item) => (
                  <tr key={item.id}>
                    <td className="px-3 py-2 font-mono text-[11px]">{item.id.slice(0, 16)}</td>
                    <td className="px-3 py-2 font-mono text-[11px]">{item.storeSlug}</td>
                    <td className="px-3 py-2 font-semibold">
                      {tr(lang, item.summaryAr, item.summaryEn)}
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {item.syncStatus === "synced" ? (
                        <span className="text-emerald-600 dark:text-emerald-400">
                          SYNCED (v{item.vectorClock || 1})
                        </span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">QUEUED LOCAL</span>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                      {item.createdAt.slice(0, 19).replace("T", " ")}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );

  if (embedded) return content;
  if (!offlineArchModalOpen) return null;

  return (
    <div className="no-print fixed inset-0 z-50 bg-black/65 backdrop-blur-xs p-4 sm:p-6 overflow-y-auto flex items-start justify-center">
      <div className="w-full max-w-5xl rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#071410] p-5 sm:p-6 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#1c382f]">
          <div className="flex items-center gap-2">
            <Database className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              {tr(
                lang,
                "التشغيل المستقل (Standalone) · قاعدة البيانات المحلية والمزامنة · حزم APK و EXE",
                "Standalone Mode · Local IndexedDB & Offline Sync · Android APK & Windows EXE"
              )}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setOfflineArchModalOpen(false)}
            className="p-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-slate-600 dark:text-slate-300"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {content}
      </div>
    </div>
  );
};

/* ============================================================================
   5. HEADER COMPACT CONTROLS: PWA INSTALL + OFFLINE SYNC PILL + THEME CYCLER
   ============================================================================ */
export const HeaderStandaloneAndThemeControls: React.FC<{
  showInstall?: boolean;
}> = ({ showInstall = true }) => {
  const {
    lang,
    activeShell,
    activeStore,
    accentTheme,
    setAccentTheme,
    glowIntensity,
    setGlowIntensity,
    localDbTelemetry,
    setOfflineArchModalOpen,
  } = useSpmp();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [themePopoverOpen, setThemePopoverOpen] = useState(false);

  const isStoreSurface =
    activeShell === "hub" ||
    activeShell === "storefront" ||
    activeShell === "portal" ||
    activeShell === "store_login" ||
    activeShell === "workspace";

  const activeThemeMeta = getIdentityThemeMeta(accentTheme);

  const glows: Array<{ id: GlowIntensityId; labelAr: string; labelEn: string }> = [
    { id: "subtle", labelAr: "إضاءة هادئة", labelEn: "Subtle Line" },
    { id: "balanced", labelAr: "إضاءة متوازنة", labelEn: "Balanced Cycle" },
    { id: "dynamic", labelAr: "إضاءة ديناميكية", labelEn: "Dynamic Cycle" },
    { id: "off", labelAr: "إيقاف التوهج", labelEn: "Glow Off" },
  ];

  const handleSelectIdentityTheme = (nextId: AccentThemeId) => {
    setAccentTheme(nextId);
    if (isStoreSurface && activeStore?.slug) {
      refreshStoreBranding(activeStore.slug);
    }
  };

  const scopeTitle =
    activeShell === "admin"
      ? tr(lang, "هوية لوحة الإدارة العليا", "Super Admin Identity Theme")
      : isStoreSurface
        ? tr(
            lang,
            `هوية المتجر: ${activeStore.nameAr}`,
            `Store Identity: ${activeStore.nameEn}`
          )
        : tr(lang, "هوية الواجهة العامة للمنصة", "Public Platform Theme");

  return (
    <div className="relative inline-flex flex-wrap items-center gap-1.5 text-xs">
      {/* Standalone PWA Install Button (auto-hides when already installed in standalone mode) */}
      {showInstall && !isInstalled && (isInstallable || isIOS) && (
        <button
          type="button"
          onClick={() => {
            if (isInstallable) void install();
            else setOfflineArchModalOpen(true);
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border spmp-identity-border spmp-identity-soft spmp-identity-text font-semibold whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{tr(lang, "تثبيت التطبيق", "Install App")}</span>
        </button>
      )}

      {/* Offline Local DB & Sync Status Trigger */}
      <button
        type="button"
        onClick={() => setOfflineArchModalOpen(true)}
        title={tr(
          lang,
          "قاعدة البيانات المحلية والمزامنة وتطبيقات APK / EXE",
          "Local DB, Offline Sync & Native APK/EXE"
        )}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border font-semibold whitespace-nowrap shrink-0 ${
          localDbTelemetry.effectiveOnline
            ? "border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-slate-700 dark:text-slate-200"
            : "border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300"
        }`}
      >
        {localDbTelemetry.effectiveOnline ? (
          <Database className="w-3.5 h-3.5 spmp-identity-text" />
        ) : (
          <CloudOff className="w-3.5 h-3.5 text-amber-500" />
        )}
        <span className="hidden xl:inline">
          {localDbTelemetry.effectiveOnline
            ? tr(lang, "مزامنة محلية", "Local DB")
            : tr(lang, "أوفلاين", "Offline")}
        </span>
        {localDbTelemetry.queuedCount > 0 && (
          <span className="font-mono text-[11px] text-amber-600 dark:text-amber-400 font-bold">
            ({localDbTelemetry.queuedCount})
          </span>
        )}
      </button>

      {/* Multi-Color Identity & Lighten-Line Cycle Theme Picker */}
      <button
        type="button"
        onClick={() => setThemePopoverOpen((v) => !v)}
        title={tr(lang, "سمات الهوية اللونية وإضاءة الحواف المتحركة", "Identity Color Themes & Lighten-Line Cycle")}
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-slate-700 dark:text-slate-200 font-semibold whitespace-nowrap shrink-0"
      >
        <span
          className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-black/10 dark:ring-white/25"
          style={{ backgroundColor: activeThemeMeta.accentHex }}
        />
        <Palette className="w-3.5 h-3.5 spmp-identity-text" />
        <span className="hidden xl:inline">{tr(lang, "السمات", "Themes")}</span>
      </button>

      {themePopoverOpen && (
        <div className="absolute top-full mt-2 end-0 z-50 w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-3.5 shadow-xl space-y-3 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5 spmp-identity-text shrink-0" />
                <span className="truncate">{scopeTitle}</span>
              </span>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {activeShell === "admin"
                  ? tr(lang, "سمة موحدة خاصة بلوحة الإدارة العليا", "Dedicated unified palette for Super Admin")
                  : isStoreSurface
                    ? tr(lang, "سمة معزولة خاصة بهذا المتجر وبوابته", "Isolated brand theme for this store")
                    : tr(lang, "سمة الصفحة الرئيسية والسوق الموحد", "Theme for landing & unified marketplace")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setThemePopoverOpen(false)}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-white shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {IDENTITY_THEME_CATALOG.map((ac) => {
              const isSelected = accentTheme === ac.id;
              return (
                <button
                  key={ac.id}
                  type="button"
                  onClick={() => handleSelectIdentityTheme(ac.id)}
                  className={`px-2.5 py-2 rounded-lg border text-start font-semibold flex items-center gap-2 transition-colors ${
                    isSelected
                      ? "spmp-identity-border spmp-identity-soft text-slate-900 dark:text-white"
                      : "border-slate-200 dark:border-[#214237] text-slate-600 dark:text-slate-300 hover:border-slate-400"
                  }`}
                >
                  <span
                    className="w-3 h-3 rounded-full shrink-0 ring-1 ring-black/10 dark:ring-white/20"
                    style={{ backgroundColor: ac.accentHex }}
                  />
                  <span className="truncate">{tr(lang, ac.labelAr, ac.labelEn)}</span>
                </button>
              );
            })}
          </div>

          <div className="pt-2 border-t border-slate-200 dark:border-[#1c382f] space-y-1.5">
            <span className="block font-bold text-slate-900 dark:text-white">
              {tr(lang, "شدة إضاءة الحواف (Line Cycle)", "Lighten-Line Cycle Intensity")}
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {glows.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setGlowIntensity(g.id)}
                  className={`px-2 py-1 rounded-lg border font-semibold text-center truncate ${
                    glowIntensity === g.id
                      ? "spmp-identity-border spmp-identity-soft text-slate-900 dark:text-white"
                      : "border-slate-200 dark:border-[#214237] text-slate-600 dark:text-slate-300"
                  }`}
                >
                  {tr(lang, g.labelAr, g.labelEn)}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
