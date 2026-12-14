import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Download,
  Lock,
  Plus,
  RefreshCw,
} from "lucide-react";
import { LiveApiError, requestLiveJson } from "../../api/liveState.ts";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { Currency } from "../../types/spmp.ts";
import { STANDARD_CHART_OF_ACCOUNTS, formatMoney, tr } from "../../utils/formatters.ts";

type CostCenterType = "BRANCH" | "DEPARTMENT" | "WORKSHOP" | "WAREHOUSE";
type VarianceStatus =
  | "UNDER_BUDGET"
  | "OVER_BUDGET"
  | "ON_BUDGET"
  | "ABOVE_TARGET"
  | "BELOW_TARGET"
  | "UNBUDGETED";

interface CostCenterRow {
  id: string;
  code: string;
  name_ar: string;
  name_en: string;
  center_type: CostCenterType;
  is_active: boolean;
}

interface BudgetVarianceRow {
  cost_center_id: string;
  cost_center_code: string;
  cost_center_name_ar: string;
  cost_center_name_en: string;
  center_type: CostCenterType;
  account_code: string;
  account_name_ar: string;
  account_name_en: string;
  account_category: string;
  normal_balance: "debit" | "credit";
  period_code: string;
  currency_code: string;
  budget_amount: string;
  actual_amount: string;
  variance_amount: string;
  over_under_amount: string;
  variance_pct: string;
  utilization_pct: string;
  variance_status: VarianceStatus;
  is_unbudgeted: boolean;
  notes: string | null;
}

interface BudgetVarianceReport {
  store_slug: string;
  period: string;
  period_start: string;
  period_end: string;
  base_currency: string;
  totals: {
    currency_code: string;
    total_budget: string;
    total_actual: string;
    total_variance: string;
    total_variance_pct: string;
    total_utilization_pct: string;
    line_count: number;
    over_budget_count: number;
    unbudgeted_count: number;
  };
  items: BudgetVarianceRow[];
}

interface AccountOption {
  code: string;
  name_ar: string;
  name_en: string;
  category: string;
}

const CENTER_TYPES: Array<{ value: CostCenterType; labelAr: string; labelEn: string }> = [
  { value: "BRANCH", labelAr: "فرع", labelEn: "Branch" },
  { value: "DEPARTMENT", labelAr: "إدارة / قسم", labelEn: "Department" },
  { value: "WORKSHOP", labelAr: "ورشة", labelEn: "Workshop" },
  { value: "WAREHOUSE", labelAr: "مستودع", labelEn: "Warehouse" },
];

function labelCenterType(lang: "ar" | "en", centerType: CostCenterType): string {
  const found = CENTER_TYPES.find((c) => c.value === centerType);
  return found ? tr(lang, found.labelAr, found.labelEn) : centerType;
}

function sanitizeCsvCell(value: string | number): string {
  const strVal = String(value ?? "");
  const trimmed = strVal.trimStart();
  const safe =
    /^[=@\t\r]/.test(trimmed) || (/^[+-]/.test(trimmed) && !/^[+-]\d+(?:\.\d+)?$/.test(trimmed))
      ? `'${strVal}`
      : strVal;
  return `"${safe.replace(/"/g, '""')}"`;
}

export const CostCentersAndBudgetsTab: React.FC = () => {
  const { lang, activeStore, canCurrentRole } = useSpmp();
  const canAccounting = canCurrentRole("manage_treasury_accounting");

  const [period, setPeriod] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [typeFilter, setTypeFilter] = useState<"ALL" | CostCenterType>("ALL");
  const [costCenters, setCostCenters] = useState<CostCenterRow[]>([]);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [report, setReport] = useState<BudgetVarianceReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [okMsg, setOkMsg] = useState<string>("");

  // Create Cost Center Form
  const [ccCode, setCcCode] = useState<string>("");
  const [ccNameAr, setCcNameAr] = useState<string>("");
  const [ccNameEn, setCcNameEn] = useState<string>("");
  const [ccType, setCcType] = useState<CostCenterType>("BRANCH");

  // Upsert Budget Line Form
  const [budgetCcId, setBudgetCcId] = useState<string>("");
  const [budgetAccountCode, setBudgetAccountCode] = useState<string>("611111");
  const [budgetPeriod, setBudgetPeriod] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [budgetAmount, setBudgetAmount] = useState<string>("");
  const [budgetCurrency, setBudgetCurrency] = useState<Currency>(activeStore.defaultCurrency);
  const [budgetNotes, setBudgetNotes] = useState<string>("");

  useEffect(() => {
    setBudgetCurrency(activeStore.defaultCurrency);
  }, [activeStore.defaultCurrency]);

  const fallbackAccounts = useMemo<AccountOption[]>(
    () =>
      STANDARD_CHART_OF_ACCOUNTS.map((a) => ({
        code: a.code,
        name_ar: a.nameAr,
        name_en: a.nameEn,
        category: a.category,
      })),
    []
  );

  const accountOptions = accounts.length > 0 ? accounts : fallbackAccounts;

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg("");
    const slugEnc = encodeURIComponent(activeStore.slug);
    try {
      const [ccList, varianceData, acctList] = await Promise.all([
        requestLiveJson<CostCenterRow[]>(
          `/api/v1/stores/${slugEnc}/erp/cost-centers?include_inactive=true`,
          "GET",
          undefined,
          activeStore.slug
        ),
        requestLiveJson<BudgetVarianceReport>(
          `/api/v1/stores/${slugEnc}/erp/budgets/variance?period=${encodeURIComponent(period)}`,
          "GET",
          undefined,
          activeStore.slug
        ),
        requestLiveJson<Array<{ code: string; name_ar: string; name_en: string; category: string; is_postable?: boolean }>>(
          "/api/v1/accounting/accounts",
          "GET",
          undefined,
          activeStore.slug
        ).catch(() => []),
      ]);
      setCostCenters(ccList);
      setReport(varianceData);
      if (Array.isArray(acctList) && acctList.length > 0) {
        const postable = acctList.filter((a) => a.is_postable !== false);
        setAccounts(
          postable.map((a) => ({
            code: a.code,
            name_ar: a.name_ar,
            name_en: a.name_en,
            category: a.category,
          }))
        );
      }
      const firstActive = ccList.find((c) => c.is_active);
      setBudgetCcId((prev) =>
        prev && ccList.some((c) => c.id === prev && c.is_active) ? prev : firstActive?.id || ""
      );
    } catch (err) {
      const msg = err instanceof LiveApiError ? err.message : tr(lang, "تعذر تحميل بيانات مراكز التكلفة", "Failed to load cost centers and budgets");
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [activeStore.slug, lang, period]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateCostCenter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAccounting || busy) return;
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const created = await requestLiveJson<CostCenterRow>(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/erp/cost-centers`,
        "POST",
        {
          code: ccCode.trim().toUpperCase(),
          name_ar: ccNameAr.trim(),
          name_en: ccNameEn.trim(),
          center_type: ccType,
          is_active: true,
        },
        activeStore.slug
      );
      setCcCode("");
      setCcNameAr("");
      setCcNameEn("");
      setBudgetCcId(created.id);
      setOkMsg(
        tr(
          lang,
          `تم إنشاء مركز التكلفة ${created.code} بنجاح`,
          `Created cost center ${created.code}`
        )
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr(lang, "فشل إنشاء مركز التكلفة", "Failed to create cost center"));
    } finally {
      setBusy(false);
    }
  };

  const handleUpsertBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAccounting || busy || !budgetCcId) return;
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const saved = await requestLiveJson<{ cost_center_code: string; account_code: string; period_code: string }>(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/erp/budgets`,
        "POST",
        {
          cost_center_id: budgetCcId,
          account_code: budgetAccountCode,
          period_code: budgetPeriod,
          budget_amount: budgetAmount,
          currency_code: budgetCurrency,
          notes: budgetNotes.trim() || null,
        },
        activeStore.slug
      );
      if (budgetPeriod !== period) {
        setPeriod(budgetPeriod);
      }
      setBudgetAmount("");
      setBudgetNotes("");
      setOkMsg(
        tr(
          lang,
          `تم حفظ الموازنة لمركز ${saved.cost_center_code} / حساب ${saved.account_code} (${saved.period_code})`,
          `Saved budget for ${saved.cost_center_code} / ${saved.account_code} (${saved.period_code})`
        )
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr(lang, "فشل حفظ الموازنة", "Failed to save budget"));
    } finally {
      setBusy(false);
    }
  };

  const visibleItems = useMemo(() => {
    const items = report?.items || [];
    if (typeFilter === "ALL") return items;
    return items.filter((row) => row.center_type === typeFilter);
  }, [report, typeFilter]);

  const handleExportCsv = () => {
    if (visibleItems.length === 0) return;
    const headers = [
      "Period",
      "Cost Center Code",
      "Cost Center (AR)",
      "Cost Center (EN)",
      "Type",
      "Account Code",
      "Account (AR)",
      "Account (EN)",
      "Currency",
      "Budget Amount",
      "Actual Amount",
      "Variance Amount",
      "Variance %",
      "Utilization %",
      "Status",
      "Notes",
    ];
    const lines = [
      headers.map(sanitizeCsvCell).join(","),
      ...visibleItems.map((row) =>
        [
          row.period_code,
          row.cost_center_code,
          row.cost_center_name_ar,
          row.cost_center_name_en,
          row.center_type,
          row.account_code,
          row.account_name_ar,
          row.account_name_en,
          row.currency_code,
          row.budget_amount,
          row.actual_amount,
          row.variance_amount,
          row.variance_pct,
          row.utilization_pct,
          row.variance_status,
          row.notes || "",
        ]
          .map(sanitizeCsvCell)
          .join(",")
      ),
    ];
    const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `budget_variance_${activeStore.slug}_${period}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const renderVarianceBadge = (statusVal: VarianceStatus) => {
    if (statusVal === "OVER_BUDGET") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
          <AlertTriangle className="w-3 h-3" />
          {tr(lang, "تجاوز الموازنة", "Over Budget")}
        </span>
      );
    }
    if (statusVal === "UNBUDGETED") {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
          {tr(lang, "منصرف بدون موازنة", "Unbudgeted")}
        </span>
      );
    }
    if (statusVal === "ON_BUDGET") {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
          {tr(lang, "مطابق للموازنة", "On Budget")}
        </span>
      );
    }
    if (statusVal === "ABOVE_TARGET") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
          <CheckCircle2 className="w-3 h-3" />
          {tr(lang, "أعلى من المستهدف", "Above Target")}
        </span>
      );
    }
    if (statusVal === "BELOW_TARGET") {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
          {tr(lang, "أقل من المستهدف", "Below Target")}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
        <CheckCircle2 className="w-3 h-3" />
        {tr(lang, "ضمن الموازنة", "Under Budget")}
      </span>
    );
  };

  const baseCurr = (report?.base_currency || activeStore.defaultCurrency) as Currency;
  const totalBudget = Number(report?.totals.total_budget || 0);
  const totalActual = Number(report?.totals.total_actual || 0);
  const totalVariance = Number(report?.totals.total_variance || 0);
  const totalUtilPct = Number(report?.totals.total_utilization_pct || 0);

  return (
    <div className="space-y-6">
      {/* Header & Period / Export Toolbar */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-2">
              <Building2 className="w-4 h-4 text-emerald-600" />
              {tr(
                lang,
                "مراكز التكلفة وموازنات الفروع والأقسام (الموازنة مقابل الفعلي)",
                "Cost Centers & Departmental / Branch Budgets (Budget vs. Actual)"
              )}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "تتبع الأداء الشهري للفروع والإدارات والورش والمستودعات مقابل قيود الأستاذ العام المرحلة.",
                "Track monthly branch, department, workshop, and warehouse budgets against posted GL journal lines."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1.5 font-semibold text-slate-600 dark:text-slate-300">
              <span>{tr(lang, "الشهر:", "Period:")}</span>
              <input
                type="month"
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
              />
            </label>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as "ALL" | CostCenterType)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
            >
              <option value="ALL">{tr(lang, "كل الأنواع", "All Center Types")}</option>
              {CENTER_TYPES.map((ct) => (
                <option key={ct.value} value={ct.value}>
                  {tr(lang, ct.labelAr, ct.labelEn)}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:bg-slate-50 dark:hover:bg-[#132b23] font-semibold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              {tr(lang, "تحديث", "Refresh")}
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={visibleItems.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
            >
              <Download className="w-3.5 h-3.5" />
              {tr(lang, "تصدير CSV", "Export CSV")}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 dark:border-rose-900/60 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}
        {okMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-950/30 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            {okMsg}
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              {tr(lang, "إجمالي الموازنة الشهرية", "Total Monthly Budget")}
            </p>
            <p className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-emerald-50">
              {formatMoney(totalBudget, baseCurr)}
            </p>
          </div>
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              {tr(lang, "الفعلي المرحّل (GL)", "Posted GL Actuals")}
            </p>
            <p className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-emerald-50">
              {formatMoney(totalActual, baseCurr)}
            </p>
          </div>
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              {tr(lang, "صافي الانحراف (المتبقي)", "Net Budget Variance")}
            </p>
            <p
              className={`mt-1 text-base font-bold font-mono tabular-nums ${
                totalVariance < 0
                  ? "text-rose-600 dark:text-rose-400"
                  : "text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {formatMoney(totalVariance, baseCurr)}
            </p>
          </div>
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              {tr(lang, "نسبة الاستهلاك / التجاوزات", "Utilization % / Over-Budget")}
            </p>
            <p className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-emerald-50">
              {totalUtilPct.toFixed(2)}%{" "}
              <span className="text-xs font-semibold text-slate-500">
                ({report?.totals.over_budget_count || 0} {tr(lang, "تجاوز", "over")})
              </span>
            </p>
          </div>
        </div>
      </section>

      {/* Creation & Budget Allocation Forms */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Create Cost Center */}
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
              {tr(lang, "إضافة مركز تكلفة جديد", "Create Cost Center")}
            </h3>
            {!canAccounting && (
              <span className="inline-flex items-center gap-1 text-[11px] text-amber-600">
                <Lock className="w-3.5 h-3.5" />
                {tr(lang, "للقراءة فقط", "Read-only")}
              </span>
            )}
          </div>

          <form onSubmit={handleCreateCostCenter} className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block font-semibold mb-1">{tr(lang, "الرمز", "Code")}</label>
              <input
                type="text"
                required
                disabled={!canAccounting || busy}
                value={ccCode}
                onChange={(e) => setCcCode(e.target.value)}
                placeholder="BR-SAN-01"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono uppercase"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{tr(lang, "النوع", "Center Type")}</label>
              <select
                disabled={!canAccounting || busy}
                value={ccType}
                onChange={(e) => setCcType(e.target.value as CostCenterType)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
              >
                {CENTER_TYPES.map((ct) => (
                  <option key={ct.value} value={ct.value}>
                    {tr(lang, ct.labelAr, ct.labelEn)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{tr(lang, "الاسم بالعربية", "Arabic Name")}</label>
              <input
                type="text"
                required
                disabled={!canAccounting || busy}
                value={ccNameAr}
                onChange={(e) => setCcNameAr(e.target.value)}
                placeholder="فرع صنعاء الرئيسي"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{tr(lang, "الاسم بالإنجليزية", "English Name")}</label>
              <input
                type="text"
                required
                disabled={!canAccounting || busy}
                value={ccNameEn}
                onChange={(e) => setCcNameEn(e.target.value)}
                placeholder="Sanaa Main Branch"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
              />
            </div>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={!canAccounting || busy}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                {tr(lang, "حفظ مركز التكلفة", "Save Cost Center")}
              </button>
            </div>
          </form>

          {costCenters.length > 0 && (
            <div className="pt-2 border-t border-slate-100 dark:border-[#1c382f] flex flex-wrap gap-1.5">
              {costCenters.map((cc) => (
                <span
                  key={cc.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#112720] text-[11px] font-medium text-slate-700 dark:text-slate-200"
                >
                  <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                    {cc.code}
                  </span>
                  <span>{tr(lang, cc.name_ar, cc.name_en)}</span>
                  <span className="text-[10px] text-slate-500">
                    ({labelCenterType(lang, cc.center_type)})
                  </span>
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Set Monthly Account Budget */}
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
            {tr(lang, "تحديد موازنة شهرية لحساب", "Set Monthly Account Budget")}
          </h3>

          <form onSubmit={handleUpsertBudget} className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block font-semibold mb-1">{tr(lang, "مركز التكلفة", "Cost Center")}</label>
              <select
                required
                disabled={!canAccounting || busy || costCenters.length === 0}
                value={budgetCcId}
                onChange={(e) => setBudgetCcId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
              >
                <option value="">{tr(lang, "اختر مركز تكلفة...", "Select cost center...")}</option>
                {costCenters
                  .filter((c) => c.is_active)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} — {tr(lang, c.name_ar, c.name_en)}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{tr(lang, "الحساب المحاسبي", "GL Account")}</label>
              <select
                required
                disabled={!canAccounting || busy}
                value={budgetAccountCode}
                onChange={(e) => setBudgetAccountCode(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
              >
                {accountOptions.map((a) => (
                  <option key={a.code} value={a.code}>
                    {a.code} — {tr(lang, a.name_ar, a.name_en)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{tr(lang, "الشهر (YYYY-MM)", "Period (YYYY-MM)")}</label>
              <input
                type="month"
                required
                disabled={!canAccounting || busy}
                value={budgetPeriod}
                onChange={(e) => setBudgetPeriod(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="block font-semibold mb-1">{tr(lang, "مبلغ الموازنة", "Budget Amount")}</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  disabled={!canAccounting || busy}
                  value={budgetAmount}
                  onChange={(e) => setBudgetAmount(e.target.value)}
                  placeholder="250000.00"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "العملة", "CCY")}</label>
                <select
                  disabled={!canAccounting || busy}
                  value={budgetCurrency}
                  onChange={(e) => setBudgetCurrency(e.target.value as Currency)}
                  className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono"
                >
                  <option value="YER">YER</option>
                  <option value="USD">USD</option>
                  <option value="SAR">SAR</option>
                </select>
              </div>
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">{tr(lang, "ملاحظات", "Notes")}</label>
              <input
                type="text"
                disabled={!canAccounting || busy}
                value={budgetNotes}
                onChange={(e) => setBudgetNotes(e.target.value)}
                placeholder={tr(lang, "سقف المصاريف التشغيلية الشهري", "Monthly operating allocation")}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
              />
            </div>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={!canAccounting || busy || !budgetCcId}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                {tr(lang, "حفظ / تحديث الموازنة", "Save / Update Budget")}
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Budget vs. Actual Variance Table */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1c382f] flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
            {tr(lang, "تقرير الموازنة مقابل الفعلي", "Budget vs. Actual Variance")} —{" "}
            <span className="font-mono tabular-nums">{period}</span>
          </h3>
          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {visibleItems.length} {tr(lang, "بند", "lines")}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] text-slate-600 dark:text-slate-300">
              <tr>
                <th className="py-2.5 px-3 text-start">{tr(lang, "مركز التكلفة", "Cost Center")}</th>
                <th className="py-2.5 px-3 text-start">{tr(lang, "الحساب", "GL Account")}</th>
                <th className="py-2.5 px-3 text-end">{tr(lang, "الموازنة", "Budget")}</th>
                <th className="py-2.5 px-3 text-end">{tr(lang, "الفعلي", "Actual")}</th>
                <th className="py-2.5 px-3 text-end">{tr(lang, "الانحراف", "Variance")}</th>
                <th className="py-2.5 px-3 text-end">{tr(lang, "نسبة الانحراف", "Var %")}</th>
                <th className="py-2.5 px-3 text-end">{tr(lang, "الاستهلاك %", "Util %")}</th>
                <th className="py-2.5 px-3 text-start">{tr(lang, "الحالة", "Status")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#152d25]">
              {visibleItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500 dark:text-slate-400">
                    {loading
                      ? tr(lang, "جارٍ تحميل بيانات الانحراف...", "Loading variance report...")
                      : tr(
                          lang,
                          "لا توجد بنود موازنة أو قيود مرتبطة بمراكز تكلفة في هذا الشهر.",
                          "No budget lines or cost-center journal postings found for this period."
                        )}
                  </td>
                </tr>
              ) : (
                visibleItems.map((row) => {
                  const curr = (row.currency_code || baseCurr) as Currency;
                  const varVal = Number(row.variance_amount);
                  const pctBar = Math.min(100, Math.max(0, Number(row.utilization_pct)));
                  return (
                    <tr
                      key={`${row.cost_center_id}-${row.account_code}`}
                      className="hover:bg-slate-50/70 dark:hover:bg-[#0e221c]/60"
                    >
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900 dark:text-emerald-50">
                          <span className="font-mono text-emerald-700 dark:text-emerald-400 me-1.5">
                            {row.cost_center_code}
                          </span>
                          {tr(lang, row.cost_center_name_ar, row.cost_center_name_en)}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {labelCenterType(lang, row.center_type)}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {row.account_code}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {tr(lang, row.account_name_ar, row.account_name_en)}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                        {formatMoney(Number(row.budget_amount), curr)}
                      </td>
                      <td className="py-2.5 px-3 text-end font-mono tabular-nums font-semibold">
                        {formatMoney(Number(row.actual_amount), curr)}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-end font-mono tabular-nums font-bold ${
                          varVal < 0
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-emerald-600 dark:text-emerald-400"
                        }`}
                      >
                        {formatMoney(varVal, curr)}
                      </td>
                      <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                        {row.variance_pct}%
                      </td>
                      <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                        <div>{row.utilization_pct}%</div>
                        <div className="mt-1 h-1.5 w-20 ms-auto rounded-full bg-slate-200 dark:bg-[#1a342c] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              row.variance_status === "OVER_BUDGET"
                                ? "bg-rose-500"
                                : "bg-emerald-500"
                            }`}
                            style={{ width: `${pctBar}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-2.5 px-3">{renderVarianceBadge(row.variance_status)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {visibleItems.length > 0 && report && typeFilter === "ALL" && (
              <tfoot className="bg-slate-50 dark:bg-[#0e221c] border-t border-slate-200 dark:border-[#1c382f] font-mono font-bold tabular-nums">
                <tr>
                  <td colSpan={2} className="py-2.5 px-3 font-sans">
                    {tr(lang, "الإجمالي (العملة الأساسية)", "Grand Total (Base Currency)")}
                  </td>
                  <td className="py-2.5 px-3 text-end">{formatMoney(totalBudget, baseCurr)}</td>
                  <td className="py-2.5 px-3 text-end">{formatMoney(totalActual, baseCurr)}</td>
                  <td
                    className={`py-2.5 px-3 text-end ${
                      totalVariance < 0
                        ? "text-rose-600 dark:text-rose-400"
                        : "text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {formatMoney(totalVariance, baseCurr)}
                  </td>
                  <td className="py-2.5 px-3 text-end">{report.totals.total_variance_pct}%</td>
                  <td className="py-2.5 px-3 text-end">{report.totals.total_utilization_pct}%</td>
                  <td className="py-2.5 px-3" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>
    </div>
  );
};
