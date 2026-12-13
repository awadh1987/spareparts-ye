import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import { requestLiveJson } from "../../api/liveState.ts";
import type { Currency, OrderRecord } from "../../types/spmp.ts";
import { formatMoney } from "../../utils/formatters.ts";
import { downloadAuthenticatedExport } from "../../utils/universalExport.ts";

export type AuthoritativeReportKind =
  | "trial_balance"
  | "balance_sheet"
  | "income_statement"
  | "cash_flow"
  | "changes_in_equity"
  | "ar_aging"
  | "ap_aging"
  | "partner_statement";

interface StatementLineRow {
  account_code: string;
  name_en: string;
  name_ar: string;
  amount: string;
  prior_amount?: string;
  variance?: string;
}

interface TrialBalanceRow {
  account_code: string;
  name_en: string;
  name_ar: string;
  category: string;
  opening_debit: string;
  opening_credit: string;
  movement_debit: string;
  movement_credit: string;
  closing_debit: string;
  closing_credit: string;
  net_balance: string;
  prior_closing_debit?: string;
  prior_closing_credit?: string;
  variance_net?: string;
}

interface TrialBalancePayload {
  base_currency_code: string;
  period_start: string;
  period_end: string;
  compare_start?: string | null;
  compare_end?: string | null;
  post_close: boolean;
  is_balanced: boolean;
  totals: TrialBalanceRow;
  rows: TrialBalanceRow[];
}

interface IncomeStatementPayload {
  base_currency_code: string;
  period_start: string;
  period_end: string;
  compare_start?: string | null;
  compare_end?: string | null;
  revenue_lines: StatementLineRow[];
  sales_returns_lines: StatementLineRow[];
  cogs_lines: StatementLineRow[];
  operating_expense_lines: StatementLineRow[];
  other_and_fx_lines: StatementLineRow[];
  gross_revenue: string;
  sales_returns: string;
  net_revenue: string;
  total_cogs: string;
  gross_profit: string;
  total_operating_expenses: string;
  operating_income: string;
  net_other_fx: string;
  net_income: string;
  prior_net_revenue?: string | null;
  prior_gross_profit?: string | null;
  prior_net_income?: string | null;
  net_income_variance?: string | null;
}

interface BalanceSheetPayload {
  base_currency_code: string;
  as_of: string;
  compare_as_of?: string | null;
  post_close: boolean;
  current_assets: StatementLineRow[];
  non_current_assets: StatementLineRow[];
  current_liabilities: StatementLineRow[];
  non_current_liabilities: StatementLineRow[];
  equity_lines: StatementLineRow[];
  unclosed_net_income: string;
  total_current_assets: string;
  total_non_current_assets: string;
  total_assets: string;
  total_current_liabilities: string;
  total_non_current_liabilities: string;
  total_liabilities: string;
  total_equity: string;
  total_liabilities_and_equity: string;
  equilibrium_difference: string;
  is_balanced: boolean;
  prior_total_assets?: string | null;
  prior_total_liabilities?: string | null;
  prior_total_equity?: string | null;
}

interface CashFlowLine {
  account_code: string;
  name_en: string;
  name_ar: string;
  cash_impact_base: string;
}

interface CashFlowPayload {
  base_currency_code: string;
  period_start: string;
  period_end: string;
  operating_lines: CashFlowLine[];
  investing_lines: CashFlowLine[];
  financing_lines: CashFlowLine[];
  net_cash_from_operating: string;
  net_cash_from_investing: string;
  net_cash_from_financing: string;
  fx_effect_on_cash: string;
  opening_cash_base: string;
  net_change_in_cash_base: string;
  closing_cash_base: string;
  reconciliation_difference_base: string;
  is_reconciled: boolean;
  indirect_operating_bridge?: {
    period_net_income_base: string;
    working_capital_and_non_cash_adjustments_base: string;
    net_cash_from_operating_base: string;
  };
  wallet_reconciliation?: Array<{
    account_code: string;
    name_en: string;
    name_ar: string;
    opening_base: string;
    closing_base: string;
    net_change_base: string;
  }>;
}

interface EquityChangeRow {
  component: string;
  paid_in_capital: string;
  owner_drawings: string;
  retained_earnings: string;
  total_equity: string;
}

interface EquityChangesPayload {
  base_currency_code: string;
  period_start: string;
  period_end: string;
  opening_equity_base: string;
  capital_injections_base: string;
  owner_drawings_base: string;
  other_equity_movements_base: string;
  net_income_base: string;
  closing_equity_base: string;
  balance_sheet_equity_base: string;
  is_reconciled: boolean;
  rows: EquityChangeRow[];
}

interface AgingRow {
  account_code: string;
  partner_ref: string;
  partner_name: string;
  bucket_0_30: string;
  bucket_31_60: string;
  bucket_61_90: string;
  bucket_90_plus: string;
  unapplied_credit: string;
  net_balance: string;
}

interface AgingPayload {
  scope: "ar" | "ap";
  control_account_code: string;
  base_currency_code: string;
  as_of: string;
  gl_control_total_base: string;
  aging_total_base: string;
  variance_to_gl_base: string;
  is_reconciled_to_gl: boolean;
  totals: AgingRow;
  rows: AgingRow[];
}

interface PartnerStatementEntry {
  entry_id: string;
  entry_number: string;
  entry_date: string;
  currency: string;
  fx_rate_to_base: string;
  description: string;
  account_code: string;
  debit: string;
  credit: string;
  base_debit: string;
  base_credit: string;
  running_balance: string;
  is_memo_only?: boolean;
}

interface PartnerStatementPayload {
  counterparty_type: "client" | "vendor";
  counterparty_ref: string;
  base_currency_code: string;
  closing_balance: string;
  entries: PartnerStatementEntry[];
}

interface AccountLedgerEntry {
  journal_entry_id: string;
  entry_number: string;
  entry_date: string;
  account_code: string;
  description: string;
  source_type?: string | null;
  source_id?: string | null;
  counterparty_type?: string | null;
  counterparty_ref?: string | null;
  currency: string;
  fx_rate_to_base: string;
  debit: string;
  credit: string;
  base_debit: string;
  base_credit: string;
  running_balance_base: string;
  has_source_document: boolean;
}

interface AccountLedgerPayload {
  account_code: string;
  name_en: string;
  name_ar: string;
  category: string;
  normal_balance: string;
  included_account_codes: string[];
  base_currency_code: string;
  period_start: string;
  period_end: string;
  opening_balance_base: string;
  total_debit_base: string;
  total_credit_base: string;
  closing_balance_base: string;
  entries: AccountLedgerEntry[];
}

interface JournalDrilldownPayload {
  journal: {
    id: string;
    entry_number: string;
    entry_date: string;
    status: string;
    description: string;
    source_type?: string | null;
    source_id?: string | null;
    counterparty_type?: string | null;
    counterparty_ref?: string | null;
    currency: string;
    base_currency_code: string;
    fx_rate_to_base: string;
    submitted_by?: string | null;
    approved_by?: string | null;
    posted_at?: string | null;
  };
  lines: Array<{
    id: string;
    account_code: string;
    name_en: string;
    name_ar: string;
    description: string;
    debit: string;
    credit: string;
    base_debit: string;
    base_credit: string;
  }>;
  source_document: {
    document_kind: string;
    header: Record<string, unknown>;
    lines: Array<Record<string, unknown>>;
  } | null;
}

const n = (v: unknown): number => {
  const parsed = Number(v ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

const fmtCur = (val: unknown, curr: string): string =>
  formatMoney(n(val), (curr || "YER") as Currency);

export const AuthoritativeStatementsPanel: React.FC<{
  onOpenPrintableInvoice?: (order: OrderRecord) => void;
  externalAccountDrilldown?: { code: string; token: number } | null;
}> = ({ onOpenPrintableInvoice, externalAccountDrilldown }) => {
  const { lang, activeStore, state } = useSpmp();
  const activeStoreSlug = activeStore.slug;
  const isAr = lang === "ar";
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const yearStartIso = useMemo(() => `${todayIso.slice(0, 4)}-01-01`, [todayIso]);

  const [reportKind, setReportKind] = useState<AuthoritativeReportKind>("trial_balance");
  const [periodStart, setPeriodStart] = useState<string>(yearStartIso);
  const [periodEnd, setPeriodEnd] = useState<string>(todayIso);
  const [asOfDate, setAsOfDate] = useState<string>(todayIso);
  const [comparePrior, setComparePrior] = useState<boolean>(false);
  const [compareAsOf, setCompareAsOf] = useState<string>("");
  const [postClose, setPostClose] = useState<boolean>(false);

  const [partnerScope, setPartnerScope] = useState<"client" | "vendor">("client");
  const [partnerRef, setPartnerRef] = useState<string>("");

  const [loading, setLoading] = useState<boolean>(false);
  const [exportingFmt, setExportingFmt] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [tbData, setTbData] = useState<TrialBalancePayload | null>(null);
  const [isData, setIsData] = useState<IncomeStatementPayload | null>(null);
  const [bsData, setBsData] = useState<BalanceSheetPayload | null>(null);
  const [cfData, setCfData] = useState<CashFlowPayload | null>(null);
  const [eqData, setEqData] = useState<EquityChangesPayload | null>(null);
  const [agingData, setAgingData] = useState<AgingPayload | null>(null);
  const [partnerData, setPartnerData] = useState<PartnerStatementPayload | null>(null);

  const [ledgerModal, setLedgerModal] = useState<{
    accountCode: string;
    loading: boolean;
    error: string | null;
    data: AccountLedgerPayload | null;
  } | null>(null);

  const [drillModal, setDrillModal] = useState<{
    entryId: string;
    loading: boolean;
    error: string | null;
    data: JournalDrilldownPayload | null;
  } | null>(null);

  const [showPrintModal, setShowPrintModal] = useState<boolean>(false);

  const storeClients = useMemo(
    () => state.workshopClients.filter((c) => c.storeSlug === activeStoreSlug),
    [state.workshopClients, activeStoreSlug]
  );
  const storeVendors = useMemo(
    () => state.vendors.filter((v) => v.storeSlug === activeStoreSlug),
    [state.vendors, activeStoreSlug]
  );

  useEffect(() => {
    if (reportKind !== "partner_statement") return;
    if (partnerScope === "client" && storeClients.length > 0 && !storeClients.some((c) => c.code === partnerRef)) {
      setPartnerRef(storeClients[0].code);
    } else if (partnerScope === "vendor" && storeVendors.length > 0 && !storeVendors.some((v) => v.code === partnerRef)) {
      setPartnerRef(storeVendors[0].code);
    }
  }, [reportKind, partnerScope, partnerRef, storeClients, storeVendors]);

  const buildEndpointUrl = useCallback(
    (fmt: "json" | "csv" | "xlsx" | "pdf", overrideKind?: AuthoritativeReportKind): string | null => {
      const kind = overrideKind ?? reportKind;
      const params = new URLSearchParams();
      params.set("format", fmt);
      params.set("lang", isAr ? "ar" : "en");

      if (kind === "trial_balance") {
        params.set("period_start", periodStart);
        params.set("period_end", periodEnd);
        params.set("post_close", String(postClose));
        if (comparePrior) params.set("compare_prior", "true");
        return `/api/v1/accounting/statements/trial-balance?${params.toString()}`;
      }
      if (kind === "income_statement") {
        params.set("period_start", periodStart);
        params.set("period_end", periodEnd);
        if (comparePrior) params.set("compare_prior", "true");
        return `/api/v1/accounting/statements/income-statement?${params.toString()}`;
      }
      if (kind === "balance_sheet") {
        params.set("as_of", asOfDate);
        params.set("post_close", String(postClose));
        if (compareAsOf.trim()) params.set("compare_as_of", compareAsOf.trim());
        return `/api/v1/accounting/statements/balance-sheet?${params.toString()}`;
      }
      if (kind === "cash_flow") {
        params.set("period_start", periodStart);
        params.set("period_end", periodEnd);
        return `/api/v1/accounting/statements/cash-flow?${params.toString()}`;
      }
      if (kind === "changes_in_equity") {
        params.set("period_start", periodStart);
        params.set("period_end", periodEnd);
        return `/api/v1/accounting/statements/changes-in-equity?${params.toString()}`;
      }
      if (kind === "ar_aging" || kind === "ap_aging") {
        params.set("scope", kind === "ar_aging" ? "ar" : "ap");
        params.set("as_of", asOfDate);
        return `/api/v1/accounting/statements/aging?${params.toString()}`;
      }
      if (kind === "partner_statement") {
        if (!partnerRef.trim()) return null;
        const segment = partnerScope === "client" ? "clients" : "vendors";
        return `/api/v1/accounting/${segment}/${encodeURIComponent(partnerRef.trim())}/statement?${params.toString()}`;
      }
      return null;
    },
    [reportKind, isAr, periodStart, periodEnd, postClose, comparePrior, asOfDate, compareAsOf, partnerRef, partnerScope]
  );

  const loadStatement = useCallback(async () => {
    if (!activeStoreSlug) return;
    const url = buildEndpointUrl("json");
    if (!url) {
      setPartnerData(null);
      setErrorMsg(isAr ? "اختر العميل أو المورد لعرض كشف الحساب." : "Select a customer or vendor to load the statement.");
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      if (reportKind === "trial_balance") {
        setTbData(await requestLiveJson<TrialBalancePayload>(url, "GET", undefined, activeStoreSlug));
      } else if (reportKind === "income_statement") {
        setIsData(await requestLiveJson<IncomeStatementPayload>(url, "GET", undefined, activeStoreSlug));
      } else if (reportKind === "balance_sheet") {
        setBsData(await requestLiveJson<BalanceSheetPayload>(url, "GET", undefined, activeStoreSlug));
      } else if (reportKind === "cash_flow") {
        setCfData(await requestLiveJson<CashFlowPayload>(url, "GET", undefined, activeStoreSlug));
      } else if (reportKind === "changes_in_equity") {
        setEqData(await requestLiveJson<EquityChangesPayload>(url, "GET", undefined, activeStoreSlug));
      } else if (reportKind === "ar_aging" || reportKind === "ap_aging") {
        setAgingData(await requestLiveJson<AgingPayload>(url, "GET", undefined, activeStoreSlug));
      } else if (reportKind === "partner_statement") {
        setPartnerData(await requestLiveJson<PartnerStatementPayload>(url, "GET", undefined, activeStoreSlug));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [activeStoreSlug, buildEndpointUrl, isAr, reportKind]);

  useEffect(() => {
    void loadStatement();
  }, [loadStatement]);

  const openAccountLedger = useCallback(
    async (accountCode: string) => {
      if (!activeStoreSlug || !accountCode || accountCode === "TOTAL" || accountCode === "NET-INC") return;
      const clean = accountCode.trim();
      setLedgerModal({ accountCode: clean, loading: true, error: null, data: null });
      const params = new URLSearchParams({
        period_start: periodStart,
        period_end: periodEnd,
        post_close: String(postClose),
        format: "json",
        lang: isAr ? "ar" : "en",
      });
      try {
        const payload = await requestLiveJson<AccountLedgerPayload>(
          `/api/v1/accounting/ledger/${encodeURIComponent(clean)}?${params.toString()}`,
          "GET",
          undefined,
          activeStoreSlug
        );
        setLedgerModal({ accountCode: clean, loading: false, error: null, data: payload });
      } catch (err) {
        setLedgerModal({
          accountCode: clean,
          loading: false,
          error: err instanceof Error ? err.message : String(err),
          data: null,
        });
      }
    },
    [activeStoreSlug, isAr, periodEnd, periodStart, postClose]
  );

  useEffect(() => {
    if (externalAccountDrilldown?.code) {
      void openAccountLedger(externalAccountDrilldown.code);
    }
  }, [externalAccountDrilldown, openAccountLedger]);

  const openJournalDrilldown = useCallback(
    async (entryId: string) => {
      if (!activeStoreSlug || !entryId) return;
      setDrillModal({ entryId, loading: true, error: null, data: null });
      try {
        const payload = await requestLiveJson<JournalDrilldownPayload>(
          `/api/v1/accounting/drilldown/journals/${encodeURIComponent(entryId)}`,
          "GET",
          undefined,
          activeStoreSlug
        );
        setDrillModal({ entryId, loading: false, error: null, data: payload });
      } catch (err) {
        setDrillModal({
          entryId,
          loading: false,
          error: err instanceof Error ? err.message : String(err),
          data: null,
        });
      }
    },
    [activeStoreSlug]
  );

  const handleServerExport = async (fmt: "xlsx" | "csv" | "pdf") => {
    const url = buildEndpointUrl(fmt);
    if (!url || !activeStoreSlug) return;
    setExportingFmt(fmt);
    setErrorMsg(null);
    try {
      await downloadAuthenticatedExport(url, activeStoreSlug, `${reportKind}-${activeStoreSlug}.${fmt}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingFmt(null);
    }
  };

  const reportTabs: Array<{ id: AuthoritativeReportKind; labelEn: string; labelAr: string }> = useMemo(
    () => [
      { id: "trial_balance", labelEn: "6-Col Trial Balance", labelAr: "ميزان المراجعة (6 أعمدة)" },
      { id: "balance_sheet", labelEn: "Balance Sheet (IAS 1)", labelAr: "المركز المالي (IAS 1)" },
      { id: "income_statement", labelEn: "Income Statement (IAS 1)", labelAr: "قائمة الدخل (IAS 1)" },
      { id: "cash_flow", labelEn: "Cash Flow (IAS 7)", labelAr: "التدفقات النقدية (IAS 7)" },
      { id: "changes_in_equity", labelEn: "Changes in Equity", labelAr: "التغيرات في حقوق الملكية" },
      { id: "ar_aging", labelEn: "AR Aging", labelAr: "أعمار ذمم العملاء" },
      { id: "ap_aging", labelEn: "AP Aging", labelAr: "أعمار ذمم الموردين" },
      { id: "partner_statement", labelEn: "Partner Statement", labelAr: "كشف حساب طرف" },
    ],
    []
  );

  const activeTitle = useMemo(() => {
    const found = reportTabs.find((t) => t.id === reportKind);
    return found ? (isAr ? found.labelAr : found.labelEn) : "";
  }, [reportTabs, reportKind, isAr]);

  const baseCurr = useMemo(() => {
    return (
      tbData?.base_currency_code ||
      bsData?.base_currency_code ||
      isData?.base_currency_code ||
      cfData?.base_currency_code ||
      eqData?.base_currency_code ||
      agingData?.base_currency_code ||
      partnerData?.base_currency_code ||
      activeStore.defaultCurrency ||
      "YER"
    );
  }, [tbData, bsData, isData, cfData, eqData, agingData, partnerData, activeStore.defaultCurrency]);

  const renderSectionLines = (
    titleEn: string,
    titleAr: string,
    lines: StatementLineRow[],
    totalValue: string,
    accentClass = "text-slate-900",
    priorValue?: string | null
  ) => (
    <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] px-3 py-2 text-xs font-black text-slate-800 dark:text-emerald-100">
        <span>{isAr ? titleAr : titleEn}</span>
        <span className="flex items-center gap-3">
          {priorValue != null && (
            <span className="text-[11px] font-bold text-slate-500">
              {isAr ? "المقارن:" : "Prior:"} {fmtCur(priorValue, baseCurr)}
            </span>
          )}
          <span className={`font-mono tabular-nums ${accentClass}`}>{fmtCur(totalValue, baseCurr)}</span>
        </span>
      </div>
      {lines.length === 0 ? (
        <div className="px-3 py-3 text-xs text-slate-500">
          {isAr ? "لا توجد حركات مرحلة في هذا البند." : "No posted movements in this section."}
        </div>
      ) : (
        <table className="w-full text-xs">
          <tbody>
            {lines.map((ln) => (
              <tr
                key={`${titleEn}-${ln.account_code}`}
                onClick={() => void openAccountLedger(ln.account_code)}
                className="cursor-pointer border-b border-slate-100 dark:border-[#162d26] transition hover:bg-emerald-50/50 dark:hover:bg-[#102920]"
                title={isAr ? "اضغط لعرض دفتر الأستاذ والمستندات" : "Click to drill down to Account Ledger"}
              >
                <td className="px-3 py-2 font-mono font-bold text-emerald-800 dark:text-emerald-400 underline decoration-dotted">
                  {ln.account_code}
                </td>
                <td className="px-3 py-2 text-slate-800 dark:text-slate-200">{isAr ? ln.name_ar : ln.name_en}</td>
                {ln.prior_amount !== undefined && (
                  <td className="px-3 py-2 text-end font-mono tabular-nums text-slate-500">
                    {fmtCur(ln.prior_amount, baseCurr)}
                  </td>
                )}
                {ln.variance !== undefined && (
                  <td className="px-3 py-2 text-end font-mono tabular-nums font-semibold text-indigo-700 dark:text-indigo-400">
                    {fmtCur(ln.variance, baseCurr)}
                  </td>
                )}
                <td className="px-3 py-2 text-end font-mono tabular-nums font-bold text-slate-900 dark:text-emerald-50">
                  {fmtCur(ln.amount, baseCurr)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-black text-slate-900 dark:text-emerald-50">
              {isAr
                ? "القوائم المالية المعتمدة من دفتر الأستاذ العام (PostgreSQL)"
                : "Server-Authoritative Financial Statements & Drill-Down"}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {isAr
                ? "جميع الأرقام بالعملة الأساسية للنظام بناءً على القيود المرحلة فقط. اضغط على أي حساب لفتح دفتر الأستاذ والمستند المصدر."
                : "All balances are translated to tenant base currency strictly from posted PostgreSQL journals. Click any account row to drill down."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadStatement()}
              disabled={loading}
              className="rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] px-2.5 py-1.5 text-xs font-bold text-slate-800 dark:text-emerald-100 hover:bg-slate-50 disabled:opacity-50"
            >
              {loading ? (isAr ? "جاري التحديث..." : "Loading...") : isAr ? "تحديث" : "Refresh"}
            </button>
            <button
              type="button"
              onClick={() => void handleServerExport("xlsx")}
              disabled={Boolean(exportingFmt)}
              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              {exportingFmt === "xlsx" ? "..." : "Excel (.xlsx)"}
            </button>
            <button
              type="button"
              onClick={() => void handleServerExport("csv")}
              disabled={Boolean(exportingFmt)}
              className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-900 disabled:opacity-50"
            >
              {exportingFmt === "csv" ? "..." : "CSV (.csv)"}
            </button>
            <button
              type="button"
              onClick={() => void handleServerExport("pdf")}
              disabled={Boolean(exportingFmt)}
              className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-800 disabled:opacity-50"
            >
              {exportingFmt === "pdf" ? "..." : "PDF (.pdf)"}
            </button>
            <button
              type="button"
              onClick={() => setShowPrintModal(true)}
              className="rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-100 dark:bg-[#0e221c] px-3 py-1.5 text-xs font-bold text-slate-800 dark:text-emerald-100 hover:bg-slate-200"
            >
              {isAr ? "معاينة الطباعة" : "Print Preview"}
            </button>
          </div>
        </div>

        {/* Statement selector pills */}
        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-100 dark:border-[#1c382f] pt-3">
          {reportTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setReportKind(tab.id)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                reportKind === tab.id
                  ? "bg-emerald-700 text-white shadow-sm"
                  : "bg-slate-100 dark:bg-[#0e221c] text-slate-700 dark:text-slate-300 hover:bg-slate-200"
              }`}
            >
              {isAr ? tab.labelAr : tab.labelEn}
            </button>
          ))}
        </div>

        {/* Dynamic Parameter Controls */}
        <div className="mt-3 flex flex-wrap items-end gap-3 rounded-lg bg-slate-50 dark:bg-[#0e221c] p-2.5 text-xs">
          {(reportKind === "trial_balance" ||
            reportKind === "income_statement" ||
            reportKind === "cash_flow" ||
            reportKind === "changes_in_equity") && (
            <>
              <label className="flex flex-col gap-1 font-bold text-slate-700 dark:text-slate-300">
                <span>{isAr ? "من تاريخ" : "Period Start"}</span>
                <input
                  type="date"
                  value={periodStart}
                  onChange={(e) => setPeriodStart(e.target.value)}
                  className="rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] px-2 py-1 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1 font-bold text-slate-700 dark:text-slate-300">
                <span>{isAr ? "إلى تاريخ" : "Period End"}</span>
                <input
                  type="date"
                  value={periodEnd}
                  onChange={(e) => setPeriodEnd(e.target.value)}
                  className="rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] px-2 py-1 font-mono"
                />
              </label>
            </>
          )}

          {(reportKind === "balance_sheet" || reportKind === "ar_aging" || reportKind === "ap_aging") && (
            <label className="flex flex-col gap-1 font-bold text-slate-700 dark:text-slate-300">
              <span>{isAr ? "كما في تاريخ" : "As Of Date"}</span>
              <input
                type="date"
                value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value)}
                className="rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] px-2 py-1 font-mono"
              />
            </label>
          )}

          {reportKind === "balance_sheet" && (
            <label className="flex flex-col gap-1 font-bold text-slate-700 dark:text-slate-300">
              <span>{isAr ? "تاريخ مقارن (اختياري)" : "Compare As Of (Optional)"}</span>
              <input
                type="date"
                value={compareAsOf}
                onChange={(e) => setCompareAsOf(e.target.value)}
                className="rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] px-2 py-1 font-mono"
              />
            </label>
          )}

          {(reportKind === "trial_balance" || reportKind === "income_statement") && (
            <label className="inline-flex items-center gap-1.5 pb-1 font-bold text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={comparePrior}
                onChange={(e) => setComparePrior(e.target.checked)}
              />
              <span>{isAr ? "مقارنة مع الفترة السابقة" : "Compare Prior Period"}</span>
            </label>
          )}

          {(reportKind === "trial_balance" || reportKind === "balance_sheet") && (
            <label className="inline-flex items-center gap-1.5 pb-1 font-bold text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={postClose}
                onChange={(e) => setPostClose(e.target.checked)}
              />
              <span>{isAr ? "شامل قيود الإقفال السنوي" : "Post-Close View"}</span>
            </label>
          )}

          {reportKind === "partner_statement" && (
            <>
              <label className="flex flex-col gap-1 font-bold text-slate-700 dark:text-slate-300">
                <span>{isAr ? "نوع الطرف" : "Counterparty Type"}</span>
                <select
                  value={partnerScope}
                  onChange={(e) => {
                    setPartnerScope(e.target.value as "client" | "vendor");
                    setPartnerRef("");
                  }}
                  className="rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] px-2 py-1 font-bold"
                >
                  <option value="client">{isAr ? "عميل / ورشة" : "Customer / Workshop"}</option>
                  <option value="vendor">{isAr ? "مورد" : "Vendor / Supplier"}</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 font-bold text-slate-700 dark:text-slate-300">
                <span>{isAr ? "الحساب المرجعي" : "Partner Ref"}</span>
                <select
                  value={partnerRef}
                  onChange={(e) => setPartnerRef(e.target.value)}
                  className="min-w-[200px] rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] px-2 py-1 font-bold"
                >
                  <option value="">{isAr ? "-- اختر --" : "-- Select --"}</option>
                  {partnerScope === "client"
                    ? storeClients.map((c) => (
                        <option key={c.id} value={c.code}>
                          {c.code} — {isAr ? c.nameAr : c.nameEn}
                        </option>
                      ))
                    : storeVendors.map((v) => (
                        <option key={v.id} value={v.code}>
                          {v.code} — {isAr ? v.nameAr : v.nameEn}
                        </option>
                      ))}
                </select>
              </label>
            </>
          )}
        </div>

        {errorMsg && (
          <div className="mt-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Rendered Statement Body */}
      <div id="authoritative-statement-printable" className="space-y-4">
        {reportKind === "trial_balance" && tbData && (
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] px-4 py-2.5 text-xs">
              <span className="font-black text-slate-900 dark:text-emerald-50">
                {activeTitle} ({tbData.period_start} → {tbData.period_end})
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 font-black ${
                  tbData.is_balanced ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
                }`}
              >
                {tbData.is_balanced
                  ? isAr
                    ? "متزن: إجمالي المدين = إجمالي الدائن"
                    : "BALANCED: SUM DR = SUM CR"
                  : isAr
                    ? "غير متزن!"
                    : "UNBALANCED!"}
              </span>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1c382f] bg-slate-100 dark:bg-[#0e221c] text-slate-700 dark:text-slate-300">
                  <th className="px-3 py-2 text-start">{isAr ? "الكود" : "GL Code"}</th>
                  <th className="px-3 py-2 text-start">{isAr ? "الحساب" : "Account Name"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "مدين أول" : "Open DR"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "دائن أول" : "Open CR"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "حركة مدين" : "Move DR"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "حركة دائن" : "Move CR"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "رصيد مدين" : "Close DR"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "رصيد دائن" : "Close CR"}</th>
                </tr>
              </thead>
              <tbody>
                {tbData.rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                      {isAr ? "لا توجد قيود مرحلة في هذه الفترة." : "No posted entries in this period."}
                    </td>
                  </tr>
                ) : (
                  tbData.rows.map((row) => (
                    <tr
                      key={row.account_code}
                      onClick={() => void openAccountLedger(row.account_code)}
                      className="cursor-pointer border-b border-slate-100 dark:border-[#162d26] hover:bg-emerald-50/50 dark:hover:bg-[#102920]"
                    >
                      <td className="px-3 py-2 font-mono font-bold text-emerald-800 dark:text-emerald-400 underline decoration-dotted">
                        {row.account_code}
                      </td>
                      <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-200">
                        {isAr ? row.name_ar : row.name_en}
                      </td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums" data-export-number={row.opening_debit}>
                        {fmtCur(row.opening_debit, baseCurr)}
                      </td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums" data-export-number={row.opening_credit}>
                        {fmtCur(row.opening_credit, baseCurr)}
                      </td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums" data-export-number={row.movement_debit}>
                        {fmtCur(row.movement_debit, baseCurr)}
                      </td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums" data-export-number={row.movement_credit}>
                        {fmtCur(row.movement_credit, baseCurr)}
                      </td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums font-bold" data-export-number={row.closing_debit}>
                        {fmtCur(row.closing_debit, baseCurr)}
                      </td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums font-bold" data-export-number={row.closing_credit}>
                        {fmtCur(row.closing_credit, baseCurr)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-300 bg-emerald-50 font-mono tabular-nums font-black text-emerald-950">
                  <td colSpan={2} className="px-3 py-2 font-sans">
                    {isAr ? tbData.totals.name_ar : tbData.totals.name_en}
                  </td>
                  <td className="px-3 py-2 text-end">{fmtCur(tbData.totals.opening_debit, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(tbData.totals.opening_credit, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(tbData.totals.movement_debit, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(tbData.totals.movement_credit, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(tbData.totals.closing_debit, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(tbData.totals.closing_credit, baseCurr)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {reportKind === "balance_sheet" && bsData && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] px-4 py-3 text-xs">
              <div className="font-black text-slate-900 dark:text-emerald-50">
                {activeTitle} ({bsData.as_of}
                {bsData.compare_as_of ? ` vs ${bsData.compare_as_of}` : ""})
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-bold text-slate-700 dark:text-slate-200">
                  {isAr ? "الأصول:" : "Assets:"}{" "}
                  <span className="font-mono tabular-nums">{fmtCur(bsData.total_assets, baseCurr)}</span>
                </span>
                <span className="font-bold text-slate-700 dark:text-slate-200">
                  {isAr ? "الالتزامات + الحقوق:" : "L + E:"}{" "}
                  <span className="font-mono tabular-nums">{fmtCur(bsData.total_liabilities_and_equity, baseCurr)}</span>
                </span>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-black ${
                    bsData.is_balanced ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
                  }`}
                >
                  {bsData.is_balanced
                    ? isAr
                      ? "الأصول = الالتزامات + حقوق الملكية"
                      : "EQUILIBRIUM: Assets = L + E"
                    : `${isAr ? "فارق:" : "Variance:"} ${bsData.equilibrium_difference}`}
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="space-y-3">
                {renderSectionLines(
                  "Current Assets",
                  "الأصول المتداولة",
                  bsData.current_assets,
                  bsData.total_current_assets,
                  "text-emerald-800"
                )}
                {renderSectionLines(
                  "Non-Current Assets",
                  "الأصول غير المتداولة",
                  bsData.non_current_assets,
                  bsData.total_non_current_assets,
                  "text-emerald-800"
                )}
              </div>
              <div className="space-y-3">
                {renderSectionLines(
                  "Current Liabilities",
                  "الالتزامات المتداولة",
                  bsData.current_liabilities,
                  bsData.total_current_liabilities,
                  "text-amber-800"
                )}
                {renderSectionLines(
                  "Non-Current Liabilities",
                  "الالتزامات غير المتداولة",
                  bsData.non_current_liabilities,
                  bsData.total_non_current_liabilities,
                  "text-amber-800"
                )}
                {renderSectionLines(
                  "Shareholders' Equity (+ Unclosed P&L)",
                  "حقوق الملكية (+ صافي ربح غير مقفل)",
                  [
                    ...bsData.equity_lines,
                    ...(n(bsData.unclosed_net_income) !== 0
                      ? [
                          {
                            account_code: "NET-INC",
                            name_en: "Unclosed Current Period Net Profit / (Loss)",
                            name_ar: "صافي ربح / خسارة الفترة غير المقفل",
                            amount: bsData.unclosed_net_income,
                          },
                        ]
                      : []),
                  ],
                  bsData.total_equity,
                  "text-indigo-800"
                )}
              </div>
            </div>
          </div>
        )}

        {reportKind === "income_statement" && isData && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-3 text-xs">
                <div className="text-slate-500">{isAr ? "صافي الإيرادات" : "Net Revenue"}</div>
                <div className="mt-1 font-mono tabular-nums text-base font-black text-slate-900 dark:text-emerald-50">
                  {fmtCur(isData.net_revenue, baseCurr)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-3 text-xs">
                <div className="text-slate-500">{isAr ? "مجمل الربح" : "Gross Profit"}</div>
                <div className="mt-1 font-mono tabular-nums text-base font-black text-emerald-700 dark:text-emerald-400">
                  {fmtCur(isData.gross_profit, baseCurr)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-3 text-xs">
                <div className="text-slate-500">{isAr ? "الربح التشغيلي" : "Operating Income"}</div>
                <div className="mt-1 font-mono tabular-nums text-base font-black text-indigo-700 dark:text-indigo-400">
                  {fmtCur(isData.operating_income, baseCurr)}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-xs">
                <div className="text-emerald-800">{isAr ? "صافي الربح / الخسارة" : "Net Profit / (Loss)"}</div>
                <div className="mt-1 font-mono tabular-nums text-base font-black text-emerald-950">
                  {fmtCur(isData.net_income, baseCurr)}
                </div>
                {isData.net_income_variance != null && (
                  <div className="mt-0.5 font-mono text-[11px] font-bold text-slate-600">
                    {isAr ? "التغير عن المقارن:" : "Var:"} {fmtCur(isData.net_income_variance, baseCurr)}
                  </div>
                )}
              </div>
            </div>
            {renderSectionLines("Operating Revenue", "إيرادات التشغيل", isData.revenue_lines, isData.gross_revenue, "text-emerald-800")}
            {isData.sales_returns_lines.length > 0 &&
              renderSectionLines(
                "Sales Returns & Allowances",
                "مردودات ومسموحات المبيعات",
                isData.sales_returns_lines,
                isData.sales_returns,
                "text-rose-700"
              )}
            {renderSectionLines("Cost of Goods Sold (COGS)", "تكلفة المبيعات (COGS)", isData.cogs_lines, isData.total_cogs, "text-amber-800")}
            {renderSectionLines("Operating Expenses", "المصروفات التشغيلية", isData.operating_expense_lines, isData.total_operating_expenses, "text-rose-800")}
            {isData.other_and_fx_lines.length > 0 &&
              renderSectionLines("Other & FX Gain / (Loss)", "إيرادات أخرى وفروقات عملة", isData.other_and_fx_lines, isData.net_other_fx)}
          </div>
        )}

        {reportKind === "cash_flow" && cfData && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                <span>
                  {isAr ? "رصيد أول المدة:" : "Opening:"}{" "}
                  <strong className="font-mono tabular-nums">{fmtCur(cfData.opening_cash_base, baseCurr)}</strong>
                </span>
                <span>
                  {isAr ? "صافي التغير:" : "Net Change:"}{" "}
                  <strong className="font-mono tabular-nums">{fmtCur(cfData.net_change_in_cash_base, baseCurr)}</strong>
                </span>
                <span>
                  {isAr ? "رصيد آخر المدة:" : "Closing:"}{" "}
                  <strong className="font-mono tabular-nums">{fmtCur(cfData.closing_cash_base, baseCurr)}</strong>
                </span>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 font-black ${
                  cfData.is_reconciled ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
                }`}
              >
                {cfData.is_reconciled ? (isAr ? "مطابق لأرصدة الخزينة والمحافظ" : "RECONCILED TO TREASURY") : "UNRECONCILED"}
              </span>
            </div>
            {(["operating", "investing", "financing"] as const).map((sec) => {
              const secRows =
                sec === "operating"
                  ? cfData.operating_lines
                  : sec === "investing"
                    ? cfData.investing_lines
                    : cfData.financing_lines;
              const secNet =
                sec === "operating"
                  ? cfData.net_cash_from_operating
                  : sec === "investing"
                    ? cfData.net_cash_from_investing
                    : cfData.net_cash_from_financing;
              const title =
                sec === "operating"
                  ? isAr
                    ? "الأنشطة التشغيلية"
                    : "Operating Activities"
                  : sec === "investing"
                    ? isAr
                      ? "الأنشطة الاستثمارية"
                      : "Investing Activities"
                    : isAr
                      ? "الأنشطة التمويلية"
                      : "Financing Activities";
              return renderSectionLines(
                title,
                title,
                secRows.map((r) => ({
                  account_code: r.account_code,
                  name_en: r.name_en,
                  name_ar: r.name_ar,
                  amount: r.cash_impact_base,
                })),
                secNet
              );
            })}
            {cfData.wallet_reconciliation && cfData.wallet_reconciliation.length > 0 && (
              <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                <div className="border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] px-3 py-2 text-xs font-black text-slate-800 dark:text-emerald-100">
                  {isAr ? "تفصيل مطابقة الصناديق والبنوك والمحافظ" : "Cash, Bank & Mobile Wallet Tie-Out"}
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#1c382f] bg-slate-100 dark:bg-[#0e221c]">
                      <th className="px-3 py-1.5 text-start">{isAr ? "الحساب" : "Account"}</th>
                      <th className="px-3 py-1.5 text-end">{isAr ? "أول المدة" : "Opening"}</th>
                      <th className="px-3 py-1.5 text-end">{isAr ? "الحركة" : "Net Change"}</th>
                      <th className="px-3 py-1.5 text-end">{isAr ? "الرصيد الختامي" : "Closing"}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cfData.wallet_reconciliation.map((w) => (
                      <tr
                        key={w.account_code}
                        onClick={() => void openAccountLedger(w.account_code)}
                        className="cursor-pointer border-b border-slate-100 dark:border-[#162d26] hover:bg-emerald-50/50 dark:hover:bg-[#102920]"
                      >
                        <td className="px-3 py-1.5 font-bold text-slate-800 dark:text-slate-200">
                          <span className="font-mono text-emerald-800 dark:text-emerald-400 underline">{w.account_code}</span> —{" "}
                          {isAr ? w.name_ar : w.name_en}
                        </td>
                        <td className="px-3 py-1.5 text-end font-mono tabular-nums">{fmtCur(w.opening_base, baseCurr)}</td>
                        <td className="px-3 py-1.5 text-end font-mono tabular-nums">{fmtCur(w.net_change_base, baseCurr)}</td>
                        <td className="px-3 py-1.5 text-end font-mono tabular-nums font-bold">{fmtCur(w.closing_base, baseCurr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {reportKind === "changes_in_equity" && eqData && (
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] px-4 py-2.5 text-xs">
              <span className="font-black text-slate-900 dark:text-emerald-50">
                {activeTitle} ({eqData.period_start} → {eqData.period_end})
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 font-black ${
                  eqData.is_reconciled ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
                }`}
              >
                {eqData.is_reconciled
                  ? isAr
                    ? "مطابق للميزانية"
                    : "RECONCILED TO BALANCE SHEET"
                  : isAr
                    ? "غير مطابق"
                    : "MISMATCH"}
              </span>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1c382f] bg-slate-100 dark:bg-[#0e221c]">
                  <th className="px-3 py-2 text-start">{isAr ? "البيان" : "Component"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "رأس المال" : "Paid-In Capital"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "المسحوبات" : "Drawings"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "الأرباح المبقاة" : "Retained Earnings"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "الإجمالي" : "Total Equity"}</th>
                </tr>
              </thead>
              <tbody>
                {eqData.rows.map((r, idx) => (
                  <tr
                    key={idx}
                    className={`border-b border-slate-100 dark:border-[#162d26] ${
                      idx === eqData.rows.length - 1 ? "bg-emerald-50 font-black text-emerald-950" : ""
                    }`}
                  >
                    <td className="px-3 py-2">{r.component}</td>
                    <td className="px-3 py-2 text-end font-mono tabular-nums">{fmtCur(r.paid_in_capital, baseCurr)}</td>
                    <td className="px-3 py-2 text-end font-mono tabular-nums">{fmtCur(r.owner_drawings, baseCurr)}</td>
                    <td className="px-3 py-2 text-end font-mono tabular-nums">{fmtCur(r.retained_earnings, baseCurr)}</td>
                    <td className="px-3 py-2 text-end font-mono tabular-nums">{fmtCur(r.total_equity, baseCurr)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {(reportKind === "ar_aging" || reportKind === "ap_aging") && agingData && (
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] px-4 py-2.5 text-xs">
              <span className="font-black text-slate-900 dark:text-emerald-50">
                {activeTitle} ({isAr ? "كما في" : "As Of"} {agingData.as_of}) · GL {agingData.control_account_code}
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 font-black ${
                  agingData.is_reconciled_to_gl ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
                }`}
              >
                {agingData.is_reconciled_to_gl
                  ? `${isAr ? "مطابق لحساب الرقابة:" : "GL Control Reconciled:"} ${agingData.gl_control_total_base}`
                  : `${isAr ? "فارق عن الأستاذ:" : "GL Variance:"} ${agingData.variance_to_gl_base}`}
              </span>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1c382f] bg-slate-100 dark:bg-[#0e221c]">
                  <th className="px-3 py-2 text-start">{isAr ? "الحساب" : "GL Code"}</th>
                  <th className="px-3 py-2 text-start">{isAr ? "الطرف" : "Counterparty"}</th>
                  <th className="px-3 py-2 text-end">0–30</th>
                  <th className="px-3 py-2 text-end">31–60</th>
                  <th className="px-3 py-2 text-end">61–90</th>
                  <th className="px-3 py-2 text-end">90+</th>
                  <th className="px-3 py-2 text-end">{isAr ? "دفعات غير موزعة" : "Unapplied"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "الصافي" : "Net Balance"}</th>
                </tr>
              </thead>
              <tbody>
                {agingData.rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                      {isAr ? "لا توجد أرصدة ذمم مفتوحة." : "No open subledger balances."}
                    </td>
                  </tr>
                ) : (
                  agingData.rows.map((r) => (
                    <tr
                      key={`${r.account_code}-${r.partner_ref}`}
                      onClick={() => void openAccountLedger(r.account_code)}
                      className="cursor-pointer border-b border-slate-100 dark:border-[#162d26] hover:bg-emerald-50/50 dark:hover:bg-[#102920]"
                    >
                      <td className="px-3 py-2 font-mono font-bold text-emerald-800 dark:text-emerald-400 underline decoration-dotted">
                        {r.account_code}
                      </td>
                      <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-200">{r.partner_name}</td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums">{fmtCur(r.bucket_0_30, baseCurr)}</td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums">{fmtCur(r.bucket_31_60, baseCurr)}</td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums">{fmtCur(r.bucket_61_90, baseCurr)}</td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums text-rose-700 font-semibold">
                        {fmtCur(r.bucket_90_plus, baseCurr)}
                      </td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums text-indigo-700">
                        {fmtCur(r.unapplied_credit, baseCurr)}
                      </td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums font-bold">{fmtCur(r.net_balance, baseCurr)}</td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-300 bg-emerald-50 font-mono tabular-nums font-black text-emerald-950">
                  <td colSpan={2} className="px-3 py-2 font-sans">{agingData.totals.partner_name}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(agingData.totals.bucket_0_30, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(agingData.totals.bucket_31_60, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(agingData.totals.bucket_61_90, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(agingData.totals.bucket_90_plus, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(agingData.totals.unapplied_credit, baseCurr)}</td>
                  <td className="px-3 py-2 text-end">{fmtCur(agingData.totals.net_balance, baseCurr)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {reportKind === "partner_statement" && partnerData && (
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] px-4 py-2.5 text-xs">
              <span className="font-black text-slate-900 dark:text-emerald-50">
                {partnerData.counterparty_type === "client" ? (isAr ? "كشف حساب عميل:" : "Customer:") : isAr ? "كشف حساب مورد:" : "Vendor:"}{" "}
                {partnerData.counterparty_ref}
              </span>
              <span className="font-black text-emerald-900 dark:text-emerald-300">
                {isAr ? "الرصيد الختامي:" : "Closing Balance:"}{" "}
                <span className="font-mono tabular-nums">{fmtCur(partnerData.closing_balance, baseCurr)}</span>
              </span>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1c382f] bg-slate-100 dark:bg-[#0e221c]">
                  <th className="px-3 py-2 text-start">{isAr ? "رقم القيد" : "Entry #"}</th>
                  <th className="px-3 py-2 text-start">{isAr ? "التاريخ" : "Date"}</th>
                  <th className="px-3 py-2 text-start">{isAr ? "الحساب" : "Account"}</th>
                  <th className="px-3 py-2 text-start">{isAr ? "البيان" : "Description"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "مدين" : "Base DR"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "دائن" : "Base CR"}</th>
                  <th className="px-3 py-2 text-end">{isAr ? "الرصيد" : "Running Bal"}</th>
                </tr>
              </thead>
              <tbody>
                {partnerData.entries.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                      {isAr ? "لا توجد قيود مرحلة لهذا الطرف." : "No posted entries for this counterparty."}
                    </td>
                  </tr>
                ) : (
                  partnerData.entries.map((en) => (
                    <tr
                      key={`${en.entry_id}-${en.account_code}`}
                      onClick={() => void openJournalDrilldown(en.entry_id)}
                      className="cursor-pointer border-b border-slate-100 dark:border-[#162d26] hover:bg-emerald-50/50 dark:hover:bg-[#102920]"
                    >
                      <td className="px-3 py-2 font-mono font-bold text-indigo-700 dark:text-indigo-400 underline">{en.entry_number}</td>
                      <td className="px-3 py-2 font-mono">{en.entry_date}</td>
                      <td className="px-3 py-2 font-mono">{en.account_code}</td>
                      <td className="px-3 py-2">{en.description}</td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums">{fmtCur(en.base_debit, baseCurr)}</td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums">{fmtCur(en.base_credit, baseCurr)}</td>
                      <td className="px-3 py-2 text-end font-mono tabular-nums font-bold">{fmtCur(en.running_balance, baseCurr)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Account Ledger Drill-Down Drawer / Modal */}
      {ledgerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white dark:bg-[#0b1b16] shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] px-4 py-3">
              <div>
                <h4 className="text-sm font-black text-slate-900 dark:text-emerald-50">
                  {isAr ? "دفتر الأستاذ التفصيلي:" : "Account Ledger Drill-Down:"}{" "}
                  <span className="font-mono text-emerald-700 dark:text-emerald-400">{ledgerModal.accountCode}</span>{" "}
                  {ledgerModal.data ? `— ${isAr ? ledgerModal.data.name_ar : ledgerModal.data.name_en}` : ""}
                </h4>
                {ledgerModal.data && (
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {ledgerModal.data.period_start} → {ledgerModal.data.period_end} ·{" "}
                    {isAr ? "رصيد أول:" : "Open:"} {ledgerModal.data.opening_balance_base} ·{" "}
                    {isAr ? "الختامي:" : "Close:"} <strong>{ledgerModal.data.closing_balance_base}</strong>{" "}
                    {ledgerModal.data.base_currency_code}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {(["xlsx", "csv", "pdf"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => {
                      const p = new URLSearchParams({
                        period_start: periodStart,
                        period_end: periodEnd,
                        post_close: String(postClose),
                        format: fmt,
                        lang: isAr ? "ar" : "en",
                      });
                      void downloadAuthenticatedExport(
                        `/api/v1/accounting/ledger/${encodeURIComponent(ledgerModal.accountCode)}?${p.toString()}`,
                        activeStoreSlug,
                        `ledger-${ledgerModal.accountCode}.${fmt}`
                      );
                    }}
                    className="rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] px-2 py-1 text-[11px] font-bold uppercase hover:bg-slate-100"
                  >
                    {fmt}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setLedgerModal(null)}
                  className="rounded-lg bg-slate-800 px-3 py-1 text-xs font-bold text-white"
                >
                  {isAr ? "إغلاق" : "Close"}
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4">
              {ledgerModal.loading ? (
                <div className="py-8 text-center text-xs font-bold text-slate-500">
                  {isAr ? "جاري تحميل حركات الحساب..." : "Loading account ledger..."}
                </div>
              ) : ledgerModal.error ? (
                <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs font-bold text-rose-800">
                  {ledgerModal.error}
                </div>
              ) : ledgerModal.data && ledgerModal.data.entries.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  {isAr ? "لا توجد حركات مرحلة لهذا الحساب في الفترة المحددة." : "No posted entries for this account in the selected period."}
                </div>
              ) : (
                ledgerModal.data && (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-[#1c382f] bg-slate-100 dark:bg-[#0e221c]">
                        <th className="px-2.5 py-2 text-start">{isAr ? "التاريخ" : "Date"}</th>
                        <th className="px-2.5 py-2 text-start">{isAr ? "رقم القيد" : "Journal #"}</th>
                        <th className="px-2.5 py-2 text-start">{isAr ? "المصدر" : "Source"}</th>
                        <th className="px-2.5 py-2 text-start">{isAr ? "البيان" : "Description"}</th>
                        <th className="px-2.5 py-2 text-end">{isAr ? "مدين" : "Base DR"}</th>
                        <th className="px-2.5 py-2 text-end">{isAr ? "دائن" : "Base CR"}</th>
                        <th className="px-2.5 py-2 text-end">{isAr ? "الرصيد" : "Balance"}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledgerModal.data.entries.map((row, idx) => (
                        <tr
                          key={`${row.journal_entry_id}-${idx}`}
                          onClick={() => void openJournalDrilldown(row.journal_entry_id)}
                          className="cursor-pointer border-b border-slate-100 dark:border-[#162d26] hover:bg-indigo-50/60 dark:hover:bg-[#102920]"
                        >
                          <td className="px-2.5 py-1.5 font-mono">{row.entry_date}</td>
                          <td className="px-2.5 py-1.5 font-mono font-bold text-indigo-700 dark:text-indigo-400 underline">
                            {row.entry_number}
                          </td>
                          <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                            {row.source_type || "manual"}
                          </td>
                          <td className="px-2.5 py-1.5">{row.description}</td>
                          <td className="px-2.5 py-1.5 text-end font-mono tabular-nums">
                            {fmtCur(row.base_debit, ledgerModal.data!.base_currency_code)}
                          </td>
                          <td className="px-2.5 py-1.5 text-end font-mono tabular-nums">
                            {fmtCur(row.base_credit, ledgerModal.data!.base_currency_code)}
                          </td>
                          <td className="px-2.5 py-1.5 text-end font-mono tabular-nums font-bold">
                            {fmtCur(row.running_balance_base, ledgerModal.data!.base_currency_code)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {/* Journal & Source Document Drill-Down Modal */}
      {drillModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/70 p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white dark:bg-[#0b1b16] shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] px-4 py-3">
              <h4 className="text-sm font-black text-slate-900 dark:text-emerald-50">
                {isAr ? "تفاصيل القيد والمستند المصدر" : "Journal Entry & Source Document Inspector"}
              </h4>
              <button
                type="button"
                onClick={() => setDrillModal(null)}
                className="rounded-lg bg-slate-800 px-3 py-1 text-xs font-bold text-white"
              >
                {isAr ? "إغلاق" : "Close"}
              </button>
            </div>
            <div className="flex-1 space-y-4 overflow-auto p-4 text-xs">
              {drillModal.loading ? (
                <div className="py-8 text-center font-bold text-slate-500">
                  {isAr ? "جاري فحص القيد والمستند..." : "Resolving journal & source document..."}
                </div>
              ) : drillModal.error ? (
                <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 font-bold text-rose-800">
                  {drillModal.error}
                </div>
              ) : (
                drillModal.data && (
                  <>
                    <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] p-3 md:grid-cols-4">
                      <div>
                        <span className="text-slate-500">{isAr ? "رقم القيد" : "Entry #"}</span>
                        <div className="font-mono font-black">{drillModal.data.journal.entry_number}</div>
                      </div>
                      <div>
                        <span className="text-slate-500">{isAr ? "التاريخ" : "Date"}</span>
                        <div className="font-mono font-bold">{drillModal.data.journal.entry_date}</div>
                      </div>
                      <div>
                        <span className="text-slate-500">{isAr ? "العملة وسعر الصرف" : "CCY / FX"}</span>
                        <div className="font-mono font-bold">
                          {drillModal.data.journal.currency} @ {drillModal.data.journal.fx_rate_to_base}
                        </div>
                      </div>
                      <div>
                        <span className="text-slate-500">{isAr ? "المصدر" : "Source Type"}</span>
                        <div className="font-mono font-bold text-indigo-700 dark:text-indigo-400">
                          {drillModal.data.journal.source_type || "manual"}
                        </div>
                      </div>
                    </div>

                    <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-[#1c382f]">
                      <div className="bg-slate-100 dark:bg-[#0e221c] px-3 py-2 font-black text-slate-800 dark:text-emerald-100">
                        {isAr ? "أسطر القيد المحاسبي" : "Double-Entry Lines"}
                      </div>
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c]">
                            <th className="px-3 py-1.5 text-start">{isAr ? "الحساب" : "Account"}</th>
                            <th className="px-3 py-1.5 text-start">{isAr ? "البيان" : "Memo"}</th>
                            <th className="px-3 py-1.5 text-end">{isAr ? "مدين" : "Base DR"}</th>
                            <th className="px-3 py-1.5 text-end">{isAr ? "دائن" : "Base CR"}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {drillModal.data.lines.map((ln) => (
                            <tr key={ln.id} className="border-b border-slate-100 dark:border-[#162d26]">
                              <td className="px-3 py-1.5 font-semibold">
                                <span className="font-mono text-emerald-800 dark:text-emerald-400">{ln.account_code}</span> —{" "}
                                {isAr ? ln.name_ar : ln.name_en}
                              </td>
                              <td className="px-3 py-1.5">{ln.description}</td>
                              <td className="px-3 py-1.5 text-end font-mono">{ln.base_debit}</td>
                              <td className="px-3 py-1.5 text-end font-mono">{ln.base_credit}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {drillModal.data.source_document ? (
                      <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-black text-emerald-900">
                            {isAr ? "المستند التشغيلي المصدر:" : "Resolved Source Document:"}{" "}
                            <span className="uppercase">{drillModal.data.source_document.document_kind}</span>
                          </span>
                          {drillModal.data.source_document.document_kind === "order" &&
                            onOpenPrintableInvoice &&
                            typeof drillModal.data.source_document.header.id === "string" && (() => {
                              const ord = state.orders.find(
                                (o) => o.id === String(drillModal.data!.source_document!.header.id)
                              );
                              return ord ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenPrintableInvoice(ord)}
                                  className="rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white"
                                >
                                  {isAr ? "عرض الفاتورة للطباعة" : "Open Printable Invoice"}
                                </button>
                              ) : null;
                            })()}
                        </div>
                        <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
                          {Object.entries(drillModal.data.source_document.header).map(([k, v]) => (
                            <div key={k} className="rounded border border-emerald-100 bg-white px-2 py-1">
                              <div className="text-[10px] font-bold uppercase text-slate-400">{k}</div>
                              <div className="truncate font-mono text-[11px] font-semibold text-slate-800">
                                {String(v ?? "—")}
                              </div>
                            </div>
                          ))}
                        </div>
                        {drillModal.data.source_document.lines.length > 0 && (
                          <div className="overflow-x-auto rounded border border-emerald-100 bg-white">
                            <table className="w-full text-[11px]">
                              <thead>
                                <tr className="border-b border-slate-200 bg-slate-50">
                                  {Object.keys(drillModal.data.source_document.lines[0]).map((col) => (
                                    <th key={col} className="px-2 py-1 text-start font-bold uppercase text-slate-600">
                                      {col}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {drillModal.data.source_document.lines.map((item, idx) => (
                                  <tr key={idx} className="border-b border-slate-100">
                                    {Object.keys(drillModal.data!.source_document!.lines[0]).map((col) => (
                                      <td key={col} className="px-2 py-1 font-mono">
                                        {String(item[col] ?? "—")}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-slate-600">
                        {isAr ? "قيد يدوي مباشر بدون مستند تشغيلي خارجي." : "Direct manual/closing journal entry (no external subledger header)."}
                      </div>
                    )}
                  </>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {/* Clean HTML Print Preview Modal (Zero <pre>{csv}</pre>) */}
      {showPrintModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white text-slate-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3 print:hidden">
              <div className="font-black text-slate-900">
                {isAr ? "معاينة الطباعة الرسمية:" : "Official Statement Print Preview:"} {activeTitle}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleServerExport("pdf")}
                  className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-bold text-white"
                >
                  {isAr ? "تنزيل PDF رسمي" : "Download PDF"}
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white"
                >
                  {isAr ? "طباعة" : "Print"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowPrintModal(false)}
                  className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-white"
                >
                  {isAr ? "إغلاق" : "Close"}
                </button>
              </div>
            </div>
            <div dir={isAr ? "rtl" : "ltr"} className="flex-1 overflow-auto p-6 text-xs">
              <div className="mb-4 flex items-center justify-between border-b-2 border-emerald-700 pb-3">
                <div>
                  <div className="text-base font-black text-slate-900">
                    {isAr ? activeStore.nameAr : activeStore.nameEn}
                  </div>
                  <div className="text-slate-600">{activeTitle}</div>
                </div>
                <div className="text-end font-mono text-slate-700">
                  <div>{baseCurr}</div>
                  <div>{asOfDate}</div>
                </div>
              </div>
              <div
                dangerouslySetInnerHTML={{
                  __html: document.getElementById("authoritative-statement-printable")?.innerHTML || "",
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
