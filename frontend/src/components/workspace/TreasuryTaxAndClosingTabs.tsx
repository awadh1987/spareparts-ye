import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  Lock,
  Plus,
  RefreshCw,
  Scale,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import { requestLiveJson } from "../../api/liveState.ts";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { Currency } from "../../types/spmp.ts";
import { formatMoney, tr } from "../../utils/formatters.ts";

export type Phase3TreasuryTabId = "banking_pdc_petty" | "tax_vat_wht" | "fiscal_closing";

interface TreasuryAccountRow {
  id: string;
  code: string;
  name_en: string;
  name_ar: string;
  balance_base: string;
  overdraft_protected: boolean;
}

interface BankReconLine {
  id: string;
  line_no: number;
  txn_date: string;
  external_ref: string | null;
  description: string;
  amount: string;
  match_status: string;
  matched_journal_entry_id: string | null;
}

interface BankReconSession {
  id: string;
  account_code: string;
  statement_ref: string;
  period_start: string;
  period_end: string;
  currency_code: string;
  opening_balance: string;
  closing_balance: string;
  matched_count: number;
  unmatched_count: number;
  gl_book_balance_base: string;
  difference_base: string;
  status: string;
  lines?: BankReconLine[];
}

interface ChequeRow {
  id: string;
  cheque_number: string;
  direction: "INBOUND" | "OUTBOUND";
  counterparty_type: "client" | "vendor";
  counterparty_ref: string;
  bank_account_code: string;
  drawer_bank_name: string;
  issue_date: string;
  maturity_date: string;
  currency_code: string;
  amount: string;
  status: string;
}

interface PettyCashFundRow {
  id: string;
  fund_code: string;
  name_en: string;
  name_ar: string;
  custodian_name: string;
  account_code: string;
  currency_code: string;
  imprest_limit: string;
  current_gl_balance_base: string;
}

interface PettyCashVoucherRow {
  id: string;
  fund_code: string;
  voucher_number: string;
  voucher_type: "ESTABLISH" | "EXPENSE" | "REPLENISH";
  voucher_date: string;
  payee_or_source: string;
  tax_code: string | null;
  subtotal_amount: string;
  tax_amount: string;
  total_amount: string;
  currency_code: string;
  description: string;
}

interface TaxCodeRateRow {
  id: string;
  rate_percent: string;
  effective_from: string;
  effective_to: string | null;
}

interface TaxCodeRow {
  id: string;
  code: string;
  name_en: string;
  name_ar: string;
  tax_type: "VAT" | "WHT";
  is_exempt: boolean;
  is_zero_rated: boolean;
  rates: TaxCodeRateRow[];
}

interface VatReturnSummary {
  period_start: string;
  period_end: string;
  base_currency_code: string;
  taxable_sales_base: string;
  taxable_purchases_base: string;
  output_vat_gross_base: string;
  output_vat_returns_base: string;
  output_vat_net_base: string;
  input_vat_bills_base: string;
  input_vat_petty_cash_base: string;
  input_vat_net_base: string;
  net_vat_payable_base: string;
  gl_reconciled: boolean;
}

interface WhtSummary {
  period_start: string;
  period_end: string;
  base_currency_code: string;
  wht_withheld_subledger_base: string;
  wht_payable_gl_base: string;
  gl_reconciled: boolean;
  certificates: Array<{
    payment_id: string;
    payment_number: string;
    payment_date: string;
    vendor_code: string;
    vendor_name: string;
    wht_code: string;
    wht_rate_percent: string;
    wht_amount: string;
    base_wht_amount: string;
    net_cash_amount: string;
    currency_code: string;
  }>;
}

interface PeriodRow {
  id: string;
  starts_on: string;
  ends_on: string;
  status: string;
  period_code: string | null;
}

interface PeriodChecklist {
  period_id: string;
  status: string;
  period_code: string | null;
  unposted_journals: number;
  unreconciled_bank_sessions: number;
  open_draft_bills: number;
  fx_revaluation_recorded: boolean;
  ready_to_close: boolean;
}

interface FiscalYearRow {
  id: string;
  year_code: string;
  name_en: string;
  name_ar: string;
  starts_on: string;
  ends_on: string;
  retained_earnings_account_code: string;
  status: string;
  closed_at: string | null;
}

interface TrialBalanceServerRow {
  code: string;
  name_en: string;
  name_ar: string;
  category: string;
  base_debit: string;
  base_credit: string;
  base_balance: string;
}

export const TreasuryTaxAndClosingTabs: React.FC<{ activeTab: Phase3TreasuryTabId }> = ({
  activeTab,
}) => {
  const { lang, activeStore, canCurrentRole, showToast } = useSpmp();
  const isLocked = !canCurrentRole("manage_treasury_accounting");
  const storeSlug = activeStore.slug;
  const baseCurrency = activeStore.defaultCurrency as Currency;

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;

  const [busy, setBusy] = useState(false);

  // Banking, PDC & Petty Cash state
  const [treasuryAccounts, setTreasuryAccounts] = useState<TreasuryAccountRow[]>([]);
  const [recons, setRecons] = useState<BankReconSession[]>([]);
  const [selectedRecon, setSelectedRecon] = useState<BankReconSession | null>(null);
  const [reconAccount, setReconAccount] = useState("111215");
  const [reconRef, setReconRef] = useState(`STMT-${today.slice(0, 7)}`);
  const [reconStart, setReconStart] = useState(monthStart);
  const [reconEnd, setReconEnd] = useState(today);
  const [reconOpenBal, setReconOpenBal] = useState("0");
  const [reconCloseBal, setReconCloseBal] = useState("0");
  const [reconCsv, setReconCsv] = useState(
    `${today},BANK-FEE-01,Monthly bank service fee,-1500.00`
  );

  const [cheques, setCheques] = useState<ChequeRow[]>([]);
  const [chqNumber, setChqNumber] = useState("");
  const [chqDirection, setChqDirection] = useState<"INBOUND" | "OUTBOUND">("INBOUND");
  const [chqCounterparty, setChqCounterparty] = useState("");
  const [chqBankCode, setChqBankCode] = useState("111215");
  const [chqDrawerBank, setChqDrawerBank] = useState("CAC Bank");
  const [chqIssueDate, setChqIssueDate] = useState(today);
  const [chqMaturityDate, setChqMaturityDate] = useState(today);
  const [chqAmount, setChqAmount] = useState("10000");

  const [funds, setFunds] = useState<PettyCashFundRow[]>([]);
  const [vouchers, setVouchers] = useState<PettyCashVoucherRow[]>([]);
  const [newFundCode, setNewFundCode] = useState("PC-MAIN");
  const [newFundName, setNewFundName] = useState("Main Branch Petty Cash");
  const [newFundCustodian, setNewFundCustodian] = useState("Branch Cashier");
  const [newFundLimit, setNewFundLimit] = useState("50000");

  const [vFundId, setVFundId] = useState("");
  const [vType, setVType] = useState<"ESTABLISH" | "EXPENSE" | "REPLENISH">("EXPENSE");
  const [vDate, setVDate] = useState(today);
  const [vPayee, setVPayee] = useState("Office Supplies");
  const [vAmount, setVAmount] = useState("5000");
  const [vTaxCode, setVTaxCode] = useState("");
  const [vDesc, setVDesc] = useState("Petty cash operational voucher");

  // Tax VAT & WHT state
  const [taxCodes, setTaxCodes] = useState<TaxCodeRow[]>([]);
  const [defaultSalesTax, setDefaultSalesTax] = useState("");
  const [defaultPurchaseTax, setDefaultPurchaseTax] = useState("");
  const [newTaxCode, setNewTaxCode] = useState("");
  const [newTaxNameEn, setNewTaxNameEn] = useState("");
  const [newTaxType, setNewTaxType] = useState<"VAT" | "WHT">("VAT");
  const [newTaxRate, setNewTaxRate] = useState("5");
  const [newTaxEffFrom, setNewTaxEffFrom] = useState(today);
  const [rateTargetCode, setRateTargetCode] = useState("VAT5");
  const [rateNewPercent, setRateNewPercent] = useState("5");
  const [rateNewDate, setRateNewDate] = useState(today);

  const [taxStart, setTaxStart] = useState(monthStart);
  const [taxEnd, setTaxEnd] = useState(today);
  const [vatReturn, setVatReturn] = useState<VatReturnSummary | null>(null);
  const [whtSummary, setWhtSummary] = useState<WhtSummary | null>(null);

  // Fiscal Periods & Year-End Close state
  const [periods, setPeriods] = useState<PeriodRow[]>([]);
  const [periodStart, setPeriodStart] = useState(monthStart);
  const [periodEnd, setPeriodEnd] = useState(today);
  const [checklist, setChecklist] = useState<PeriodChecklist | null>(null);
  const [reopenReason, setReopenReason] = useState("Audit adjustment review");

  const [fiscalYears, setFiscalYears] = useState<FiscalYearRow[]>([]);
  const [fyCode, setFyCode] = useState(`FY${today.slice(0, 4)}`);
  const [fyName, setFyName] = useState(`Fiscal Year ${today.slice(0, 4)}`);
  const [fyStart, setFyStart] = useState(`${today.slice(0, 4)}-01-01`);
  const [fyEnd, setFyEnd] = useState(`${today.slice(0, 4)}-12-31`);
  const [fyAutoPeriods, setFyAutoPeriods] = useState(true);

  const [tbAsOf, setTbAsOf] = useState(today);
  const [tbPostClose, setTbPostClose] = useState(true);
  const [tbRows, setTbRows] = useState<TrialBalanceServerRow[]>([]);

  const loadBankingData = useCallback(async () => {
    try {
      const [acctRes, reconRes, chqRes, fundRes, voucherRes] = await Promise.all([
        requestLiveJson<{ accounts?: TreasuryAccountRow[] }>(
          "/api/v1/treasury/accounts",
          "GET",
          undefined,
          storeSlug
        ),
        requestLiveJson<BankReconSession[]>(
          "/api/v1/treasury/reconciliations",
          "GET",
          undefined,
          storeSlug
        ),
        requestLiveJson<ChequeRow[]>("/api/v1/treasury/cheques", "GET", undefined, storeSlug),
        requestLiveJson<PettyCashFundRow[]>(
          "/api/v1/treasury/petty-cash/funds",
          "GET",
          undefined,
          storeSlug
        ),
        requestLiveJson<PettyCashVoucherRow[]>(
          "/api/v1/treasury/petty-cash/vouchers",
          "GET",
          undefined,
          storeSlug
        ),
      ]);
      setTreasuryAccounts(Array.isArray(acctRes?.accounts) ? acctRes.accounts : []);
      setRecons(Array.isArray(reconRes) ? reconRes : []);
      setCheques(Array.isArray(chqRes) ? chqRes : []);
      const fundList = Array.isArray(fundRes) ? fundRes : [];
      setFunds(fundList);
      if (fundList.length > 0 && !vFundId) setVFundId(fundList[0].id);
      setVouchers(Array.isArray(voucherRes) ? voucherRes : []);
    } catch {
      // Errors surface via spmp-api-error / actions
    }
  }, [storeSlug, vFundId]);

  const loadTaxData = useCallback(async () => {
    try {
      const [codesRes, settingsRes, vatRes, whtRes] = await Promise.all([
        requestLiveJson<TaxCodeRow[]>("/api/v1/tax/codes", "GET", undefined, storeSlug),
        requestLiveJson<Record<string, unknown>>(
          "/api/v1/accounting/settings",
          "GET",
          undefined,
          storeSlug
        ),
        requestLiveJson<VatReturnSummary>(
          `/api/v1/tax/vat-return?period_start=${encodeURIComponent(taxStart)}&period_end=${encodeURIComponent(taxEnd)}`,
          "GET",
          undefined,
          storeSlug
        ),
        requestLiveJson<WhtSummary>(
          `/api/v1/tax/wht-summary?period_start=${encodeURIComponent(taxStart)}&period_end=${encodeURIComponent(taxEnd)}`,
          "GET",
          undefined,
          storeSlug
        ),
      ]);
      setTaxCodes(Array.isArray(codesRes) ? codesRes : []);
      setDefaultSalesTax(String(settingsRes?.default_sales_tax_code || ""));
      setDefaultPurchaseTax(String(settingsRes?.default_purchase_tax_code || ""));
      setVatReturn(vatRes || null);
      setWhtSummary(whtRes || null);
    } catch {
      // Handled gracefully
    }
  }, [storeSlug, taxStart, taxEnd]);

  const loadFiscalData = useCallback(async () => {
    try {
      const [perRes, fyRes, tbRes] = await Promise.all([
        requestLiveJson<PeriodRow[]>("/api/v1/accounting/periods", "GET", undefined, storeSlug),
        requestLiveJson<FiscalYearRow[]>("/api/v1/fiscal-years", "GET", undefined, storeSlug),
        requestLiveJson<{ accounts?: TrialBalanceServerRow[] }>(
          `/api/v1/accounting/trial-balance?as_of=${encodeURIComponent(tbAsOf)}&post_close=${tbPostClose ? "true" : "false"}`,
          "GET",
          undefined,
          storeSlug
        ),
      ]);
      setPeriods(Array.isArray(perRes) ? perRes : []);
      setFiscalYears(Array.isArray(fyRes) ? fyRes : []);
      setTbRows(Array.isArray(tbRes?.accounts) ? tbRes.accounts : []);
    } catch {
      // Handled gracefully
    }
  }, [storeSlug, tbAsOf, tbPostClose]);

  useEffect(() => {
    if (activeTab === "banking_pdc_petty") void loadBankingData();
    if (activeTab === "tax_vat_wht") void loadTaxData();
    if (activeTab === "fiscal_closing") void loadFiscalData();
  }, [activeTab, loadBankingData, loadTaxData, loadFiscalData]);

  const runAction = async (fn: () => Promise<void>, okAr: string, okEn: string) => {
    if (isLocked) return;
    setBusy(true);
    try {
      await fn();
      showToast(okAr, okEn);
    } catch (err) {
      showToast(
        "تعذر تنفيذ العملية",
        err instanceof Error ? err.message : "Operation failed"
      );
    } finally {
      setBusy(false);
    }
  };

  if (activeTab === "banking_pdc_petty") {
    return (
      <div className="space-y-6 text-xs">
        {/* Live Treasury Accounts */}
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "أرصدة الصناديق والبنوك والمحافظ (محمية ضد السحب على المكشوف)", "Live Cash, Bank & Mobile Wallet Balances (Overdraft-Protected)")}
              </h2>
              <p className="text-slate-500">
                {tr(lang, "تُحسب مباشرة من دفتر الأستاذ في PostgreSQL", "Computed live from posted PostgreSQL GL lines")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadBankingData()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{tr(lang, "تحديث", "Refresh")}</span>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {treasuryAccounts.map((acct) => (
              <div
                key={acct.id}
                className="p-3.5 rounded-lg border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] space-y-1"
              >
                <div className="flex items-center justify-between font-mono text-[11px] text-slate-500">
                  <span>{acct.code}</span>
                  {acct.overdraft_protected && (
                    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                      <ShieldCheck className="w-3 h-3" />
                      {tr(lang, "محمي", "Guarded")}
                    </span>
                  )}
                </div>
                <p className="font-semibold text-slate-900 dark:text-emerald-50">
                  {tr(lang, acct.name_ar, acct.name_en)}
                </p>
                <p className="font-mono font-bold text-sm tabular-nums text-emerald-700 dark:text-emerald-300">
                  {formatMoney(Number(acct.balance_base), baseCurrency)}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* Bank & Wallet Statement Reconciliation */}
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
            {tr(lang, "تسوية كشوف الحساب البنكية والمحافظ", "Bank & Mobile Wallet Statement Reconciliation")}
          </h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runAction(
                async () => {
                  const res = await requestLiveJson<BankReconSession>(
                    "/api/v1/treasury/reconciliations/import",
                    "POST",
                    {
                      account_code: reconAccount,
                      statement_ref: reconRef,
                      period_start: reconStart,
                      period_end: reconEnd,
                      opening_balance: Number(reconOpenBal) || 0,
                      closing_balance: Number(reconCloseBal) || 0,
                      csv_text: reconCsv,
                    },
                    storeSlug
                  );
                  setSelectedRecon(res);
                  await loadBankingData();
                },
                "تم استيراد كشف البنك والمطابقة التلقائية",
                "Bank statement imported and auto-matched"
              );
            }}
            className="grid grid-cols-1 md:grid-cols-6 gap-3 p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]"
          >
            <select
              value={reconAccount}
              onChange={(e) => setReconAccount(e.target.value)}
              disabled={isLocked}
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            >
              <option value="111215">111215 Bank</option>
              <option value="111211">111211 Kuraimi</option>
              <option value="111212">111212 Jawali</option>
              <option value="111213">111213 OneCash</option>
              <option value="111214">111214 Jeeb</option>
            </select>
            <input
              type="text"
              value={reconRef}
              onChange={(e) => setReconRef(e.target.value)}
              disabled={isLocked}
              placeholder="STMT-2026-12"
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            />
            <input
              type="date"
              dir="ltr"
              value={reconStart}
              onChange={(e) => setReconStart(e.target.value)}
              disabled={isLocked}
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            />
            <input
              type="date"
              dir="ltr"
              value={reconEnd}
              onChange={(e) => setReconEnd(e.target.value)}
              disabled={isLocked}
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            />
            <input
              type="number"
              step="0.01"
              value={reconOpenBal}
              onChange={(e) => setReconOpenBal(e.target.value)}
              disabled={isLocked}
              placeholder="Opening"
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            />
            <input
              type="number"
              step="0.01"
              value={reconCloseBal}
              onChange={(e) => setReconCloseBal(e.target.value)}
              disabled={isLocked}
              placeholder="Closing"
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            />
            <textarea
              rows={2}
              value={reconCsv}
              onChange={(e) => setReconCsv(e.target.value)}
              disabled={isLocked}
              placeholder="YYYY-MM-DD,EXT_REF,Description,SignedAmount"
              className="md:col-span-5 px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono text-[11px]"
            />
            <button
              type="submit"
              disabled={isLocked || busy}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
            >
              {tr(lang, "استيراد ومطابقة", "Import & Match")}
            </button>
          </form>

          {recons.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-2 px-3 text-start">Ref</th>
                    <th className="py-2 px-3 text-start">Account</th>
                    <th className="py-2 px-3 text-end">Closing</th>
                    <th className="py-2 px-3 text-end">GL Book</th>
                    <th className="py-2 px-3 text-end">Unmatched</th>
                    <th className="py-2 px-3 text-center">Status</th>
                    <th className="py-2 px-3 text-end">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  {recons.map((s) => (
                    <tr key={s.id}>
                      <td className="py-2 px-3 font-mono font-semibold">{s.statement_ref}</td>
                      <td className="py-2 px-3 font-mono">{s.account_code}</td>
                      <td className="py-2 px-3 text-end font-mono">{s.closing_balance}</td>
                      <td className="py-2 px-3 text-end font-mono">{s.gl_book_balance_base}</td>
                      <td className="py-2 px-3 text-end font-mono">{s.unmatched_count}</td>
                      <td className="py-2 px-3 text-center">{s.status}</td>
                      <td className="py-2 px-3 text-end space-x-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const detail = await requestLiveJson<BankReconSession>(
                              `/api/v1/treasury/reconciliations/${s.id}`,
                              "GET",
                              undefined,
                              storeSlug
                            );
                            setSelectedRecon(detail);
                          }}
                          className="px-2.5 py-1 rounded border border-slate-300 dark:border-[#214237]"
                        >
                          {tr(lang, "تفاصيل", "Inspect")}
                        </button>
                        {s.status !== "RECONCILED" && (
                          <button
                            type="button"
                            disabled={isLocked || busy || s.unmatched_count > 0}
                            onClick={() =>
                              void runAction(
                                async () => {
                                  const fin = await requestLiveJson<BankReconSession>(
                                    `/api/v1/treasury/reconciliations/${s.id}/finalize`,
                                    "POST",
                                    {},
                                    storeSlug
                                  );
                                  setSelectedRecon(fin);
                                  await loadBankingData();
                                },
                                "تم اعتماد التسوية البنكية",
                                "Bank reconciliation finalized"
                              )
                            }
                            className="px-2.5 py-1 rounded bg-emerald-600 disabled:opacity-45 text-white font-semibold"
                          >
                            {tr(lang, "اعتماد التسوية", "Finalize")}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {selectedRecon?.lines && selectedRecon.lines.length > 0 && (
            <div className="p-3 rounded-lg border border-slate-200 dark:border-[#1c382f] space-y-2">
              <p className="font-bold">
                {selectedRecon.statement_ref} — {tr(lang, "بنود الكشف", "Statement Lines")}
              </p>
              {selectedRecon.lines.map((ln) => (
                <div
                  key={ln.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-1.5 px-2.5 rounded bg-slate-50 dark:bg-[#0e221c] font-mono text-[11px]"
                >
                  <span>
                    {ln.txn_date} · {ln.description} · {ln.amount}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-slate-200 dark:bg-[#16332a]">
                      {ln.match_status}
                    </span>
                    {ln.match_status === "UNMATCHED" && (
                      <button
                        type="button"
                        disabled={isLocked || busy}
                        onClick={() =>
                          void runAction(
                            async () => {
                              const upd = await requestLiveJson<BankReconSession>(
                                `/api/v1/treasury/reconciliations/${selectedRecon.id}/lines/${ln.id}/match`,
                                "POST",
                                {
                                  action: "post_adjustment",
                                  offset_account_code: Number(ln.amount) < 0 ? "611115" : "421114",
                                  description: ln.description,
                                },
                                storeSlug
                              );
                              setSelectedRecon(upd);
                              await loadBankingData();
                            },
                            "تم ترحيل قيد التسوية البنكية",
                            "Posted bank adjustment entry"
                          )
                        }
                        className="px-2 py-0.5 rounded bg-amber-600 text-white disabled:opacity-45"
                      >
                        {Number(ln.amount) < 0 ? "Post Fee (611115)" : "Post Interest (421114)"}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Post-Dated Cheques (PDC) Register */}
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
            {tr(lang, "سجل الشيكات والشيكات المؤجلة (PDC Register)", "Cheque & Post-Dated Cheque (PDC) Register")}
          </h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runAction(
                async () => {
                  await requestLiveJson(
                    "/api/v1/treasury/cheques",
                    "POST",
                    {
                      cheque_number: chqNumber,
                      direction: chqDirection,
                      counterparty_type: chqDirection === "INBOUND" ? "client" : "vendor",
                      counterparty_ref: chqCounterparty,
                      bank_account_code: chqBankCode,
                      drawer_bank_name: chqDrawerBank,
                      issue_date: chqIssueDate,
                      maturity_date: chqMaturityDate,
                      amount: Number(chqAmount),
                    },
                    storeSlug
                  );
                  setChqNumber("");
                  await loadBankingData();
                },
                "تم تسجيل الشيك وترحيل قيد الاستلام",
                "Cheque registered in ledger"
              );
            }}
            className="grid grid-cols-1 md:grid-cols-4 gap-3 p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]"
          >
            <input
              type="text"
              required
              disabled={isLocked}
              value={chqNumber}
              onChange={(e) => setChqNumber(e.target.value)}
              placeholder="CHQ-1001"
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            />
            <select
              value={chqDirection}
              disabled={isLocked}
              onChange={(e) => setChqDirection(e.target.value as "INBOUND" | "OUTBOUND")}
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
            >
              <option value="INBOUND">{tr(lang, "وارد من عميل (111312)", "Inbound Customer PDC")}</option>
              <option value="OUTBOUND">{tr(lang, "صادر لمورد (214114)", "Outbound Vendor PDC")}</option>
            </select>
            <input
              type="text"
              required
              disabled={isLocked}
              value={chqCounterparty}
              onChange={(e) => setChqCounterparty(e.target.value)}
              placeholder={chqDirection === "INBOUND" ? "Client code / ID" : "Vendor code / ID"}
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
            />
            <input
              type="text"
              required
              disabled={isLocked}
              value={chqDrawerBank}
              onChange={(e) => setChqDrawerBank(e.target.value)}
              placeholder="Drawer Bank"
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
            />
            <input
              type="date"
              dir="ltr"
              disabled={isLocked}
              value={chqIssueDate}
              onChange={(e) => setChqIssueDate(e.target.value)}
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            />
            <input
              type="date"
              dir="ltr"
              disabled={isLocked}
              value={chqMaturityDate}
              onChange={(e) => setChqMaturityDate(e.target.value)}
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            />
            <input
              type="number"
              step="0.01"
              min="1"
              disabled={isLocked}
              value={chqAmount}
              onChange={(e) => setChqAmount(e.target.value)}
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
            />
            <button
              type="submit"
              disabled={isLocked || busy}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
            >
              {tr(lang, "تسجيل الشيك", "Register Cheque")}
            </button>
          </form>

          {cheques.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-2 px-3 text-start">#</th>
                    <th className="py-2 px-3 text-start">Direction</th>
                    <th className="py-2 px-3 text-start">Partner</th>
                    <th className="py-2 px-3 text-start">Maturity</th>
                    <th className="py-2 px-3 text-end">Amount</th>
                    <th className="py-2 px-3 text-center">Status</th>
                    <th className="py-2 px-3 text-end">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  {cheques.map((c) => (
                    <tr key={c.id}>
                      <td className="py-2 px-3 font-mono font-semibold">{c.cheque_number}</td>
                      <td className="py-2 px-3">{c.direction}</td>
                      <td className="py-2 px-3">{c.counterparty_ref}</td>
                      <td className="py-2 px-3 font-mono">{c.maturity_date}</td>
                      <td className="py-2 px-3 text-end font-mono">
                        {formatMoney(Number(c.amount), c.currency_code as Currency)}
                      </td>
                      <td className="py-2 px-3 text-center">{c.status}</td>
                      <td className="py-2 px-3 text-end space-x-2">
                        {c.status === "REGISTERED" && (
                          <>
                            <button
                              type="button"
                              disabled={isLocked || busy}
                              onClick={() =>
                                void runAction(
                                  async () => {
                                    await requestLiveJson(
                                      `/api/v1/treasury/cheques/${c.id}/clear`,
                                      "POST",
                                      { cleared_date: today },
                                      storeSlug
                                    );
                                    await loadBankingData();
                                  },
                                  "تم تحصيل الشيك في الحساب البنكي",
                                  "Cheque cleared"
                                )
                              }
                              className="px-2.5 py-1 rounded bg-emerald-600 text-white disabled:opacity-45"
                            >
                              {tr(lang, "تحصيل/صرف", "Clear")}
                            </button>
                            <button
                              type="button"
                              disabled={isLocked || busy}
                              onClick={() =>
                                void runAction(
                                  async () => {
                                    await requestLiveJson(
                                      `/api/v1/treasury/cheques/${c.id}/bounce`,
                                      "POST",
                                      { bounced_date: today, reason: "Returned unpaid by clearing bank" },
                                      storeSlug
                                    );
                                    await loadBankingData();
                                  },
                                  "تم إثبات ارتداد الشيك وعكس الذمة",
                                  "Cheque bounced & balance reinstated"
                                )
                              }
                              className="px-2.5 py-1 rounded bg-rose-600 text-white disabled:opacity-45"
                            >
                              {tr(lang, "ارتداد", "Bounce")}
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Petty Cash Imprest Funds & Vouchers */}
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
            {tr(lang, "العهد النقدية المستديمة وسندات الصرف (Petty Cash Imprest)", "Petty Cash Imprest Funds & Vouchers")}
          </h3>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(
                  async () => {
                    await requestLiveJson(
                      "/api/v1/treasury/petty-cash/funds",
                      "POST",
                      {
                        fund_code: newFundCode,
                        name_en: newFundName,
                        name_ar: newFundName,
                        custodian_name: newFundCustodian,
                        imprest_limit: Number(newFundLimit),
                        account_code: "111112",
                      },
                      storeSlug
                    );
                    await loadBankingData();
                  },
                  "تم إنشاء صندوق العهدة النقدية",
                  "Petty cash fund created"
                );
              }}
              className="grid grid-cols-2 gap-2 p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]"
            >
              <input
                type="text"
                required
                disabled={isLocked}
                value={newFundCode}
                onChange={(e) => setNewFundCode(e.target.value)}
                placeholder="PC-MAIN"
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <input
                type="text"
                required
                disabled={isLocked}
                value={newFundCustodian}
                onChange={(e) => setNewFundCustodian(e.target.value)}
                placeholder="Custodian"
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
              <input
                type="text"
                required
                disabled={isLocked}
                value={newFundName}
                onChange={(e) => setNewFundName(e.target.value)}
                placeholder="Fund Name"
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
              <input
                type="number"
                min="1"
                disabled={isLocked}
                value={newFundLimit}
                onChange={(e) => setNewFundLimit(e.target.value)}
                placeholder="Imprest Limit"
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <button
                type="submit"
                disabled={isLocked || busy}
                className="col-span-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
              >
                <Plus className="w-3.5 h-3.5 inline me-1" />
                {tr(lang, "إنشاء صندوق عهدة", "Create Petty Cash Fund")}
              </button>
            </form>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!vFundId) return;
                void runAction(
                  async () => {
                    await requestLiveJson(
                      "/api/v1/treasury/petty-cash/vouchers",
                      "POST",
                      {
                        fund_id: vFundId,
                        voucher_type: vType,
                        voucher_date: vDate,
                        payee_or_source: vPayee,
                        subtotal_amount: Number(vAmount),
                        expense_account_code: vType === "EXPENSE" ? "611111" : undefined,
                        funding_account_code: vType !== "EXPENSE" ? "111111" : undefined,
                        tax_code: vTaxCode || undefined,
                        description: vDesc,
                      },
                      storeSlug
                    );
                    await loadBankingData();
                  },
                  "تم ترحيل سند العهدة النقدية",
                  "Petty cash voucher posted"
                );
              }}
              className="grid grid-cols-2 gap-2 p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]"
            >
              <select
                value={vFundId}
                disabled={isLocked}
                onChange={(e) => setVFundId(e.target.value)}
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              >
                {funds.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.fund_code} ({f.current_gl_balance_base}/{f.imprest_limit})
                  </option>
                ))}
              </select>
              <select
                value={vType}
                disabled={isLocked}
                onChange={(e) =>
                  setVType(e.target.value as "ESTABLISH" | "EXPENSE" | "REPLENISH")
                }
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              >
                <option value="ESTABLISH">ESTABLISH</option>
                <option value="EXPENSE">EXPENSE</option>
                <option value="REPLENISH">REPLENISH</option>
              </select>
              <input
                type="date"
                dir="ltr"
                disabled={isLocked}
                value={vDate}
                onChange={(e) => setVDate(e.target.value)}
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <input
                type="number"
                step="0.01"
                min="1"
                disabled={isLocked}
                value={vAmount}
                onChange={(e) => setVAmount(e.target.value)}
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <input
                type="text"
                disabled={isLocked}
                value={vPayee}
                onChange={(e) => setVPayee(e.target.value)}
                placeholder="Payee / Source"
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
              <input
                type="text"
                disabled={isLocked}
                value={vTaxCode}
                onChange={(e) => setVTaxCode(e.target.value)}
                placeholder="Tax code (optional e.g. VAT5)"
                className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <button
                type="submit"
                disabled={isLocked || busy || !vFundId}
                className="col-span-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
              >
                {tr(lang, "ترحيل سند العهدة", "Post Petty Cash Voucher")}
              </button>
            </form>
          </div>
          {vouchers.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-2 px-3 text-start">Voucher</th>
                    <th className="py-2 px-3 text-start">Type</th>
                    <th className="py-2 px-3 text-start">Date</th>
                    <th className="py-2 px-3 text-start">Payee</th>
                    <th className="py-2 px-3 text-end">Subtotal</th>
                    <th className="py-2 px-3 text-end">VAT</th>
                    <th className="py-2 px-3 text-end">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  {vouchers.map((v) => (
                    <tr key={v.id}>
                      <td className="py-2 px-3 font-mono font-semibold">{v.voucher_number}</td>
                      <td className="py-2 px-3">{v.voucher_type}</td>
                      <td className="py-2 px-3 font-mono">{v.voucher_date}</td>
                      <td className="py-2 px-3">{v.payee_or_source}</td>
                      <td className="py-2 px-3 text-end font-mono">{v.subtotal_amount}</td>
                      <td className="py-2 px-3 text-end font-mono">{v.tax_amount}</td>
                      <td className="py-2 px-3 text-end font-mono font-bold">{v.total_amount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  if (activeTab === "tax_vat_wht") {
    return (
      <div className="space-y-6 text-xs">
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "إعدادات ضريبة القيمة المضافة (VAT) وضريبة الاستقطاع (WHT)", "Tax Engine — Effective-Dated VAT & Withholding Tax (WHT)")}
              </h2>
              <p className="text-slate-500">
                {tr(lang, "ترحيل ضريبة المخرجات (215111) والمدخلات القابلة للاسترداد (115111) والاستقطاع (215112)", "Posts Output VAT (215111), Recoverable Input VAT (115111), and WHT Payable (215112)")}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={defaultSalesTax}
                disabled={isLocked}
                onChange={(e) => setDefaultSalesTax(e.target.value)}
                placeholder="Default Sales Tax (e.g. VAT5)"
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono"
              />
              <input
                type="text"
                value={defaultPurchaseTax}
                disabled={isLocked}
                onChange={(e) => setDefaultPurchaseTax(e.target.value)}
                placeholder="Default Purchase Tax"
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono"
              />
              <button
                type="button"
                disabled={isLocked || busy}
                onClick={() =>
                  void runAction(
                    async () => {
                      await requestLiveJson(
                        "/api/v1/accounting/settings",
                        "PUT",
                        {
                          default_sales_tax_code: defaultSalesTax || null,
                          default_purchase_tax_code: defaultPurchaseTax || null,
                        },
                        storeSlug
                      );
                      await loadTaxData();
                    },
                    "تم حفظ الرموز الضريبية الافتراضية",
                    "Saved default tenant tax codes"
                  )
                }
                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold disabled:opacity-45"
              >
                {tr(lang, "حفظ الافتراضي", "Save Defaults")}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(
                  async () => {
                    await requestLiveJson(
                      "/api/v1/tax/codes",
                      "POST",
                      {
                        code: newTaxCode,
                        name_en: newTaxNameEn,
                        name_ar: newTaxNameEn,
                        tax_type: newTaxType,
                        rate_percent: Number(newTaxRate),
                        effective_from: newTaxEffFrom,
                      },
                      storeSlug
                    );
                    setNewTaxCode("");
                    setNewTaxNameEn("");
                    await loadTaxData();
                  },
                  "تم إضافة رمز الضريبة بنجاح",
                  "Created tax code"
                );
              }}
              className="grid grid-cols-2 gap-2 p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]"
            >
              <input
                type="text"
                required
                disabled={isLocked}
                value={newTaxCode}
                onChange={(e) => setNewTaxCode(e.target.value)}
                placeholder="Code (e.g. VAT15)"
                className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <select
                value={newTaxType}
                disabled={isLocked}
                onChange={(e) => setNewTaxType(e.target.value as "VAT" | "WHT")}
                className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              >
                <option value="VAT">VAT</option>
                <option value="WHT">WHT</option>
              </select>
              <input
                type="text"
                required
                disabled={isLocked}
                value={newTaxNameEn}
                onChange={(e) => setNewTaxNameEn(e.target.value)}
                placeholder="Tax Name"
                className="col-span-2 px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
              <input
                type="number"
                step="0.01"
                disabled={isLocked}
                value={newTaxRate}
                onChange={(e) => setNewTaxRate(e.target.value)}
                placeholder="Rate %"
                className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <input
                type="date"
                dir="ltr"
                disabled={isLocked}
                value={newTaxEffFrom}
                onChange={(e) => setNewTaxEffFrom(e.target.value)}
                className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <button
                type="submit"
                disabled={isLocked || busy}
                className="col-span-2 px-3 py-1.5 rounded bg-emerald-600 text-white font-semibold disabled:opacity-45"
              >
                {tr(lang, "إضافة رمز ضريبي", "Create Tax Code")}
              </button>
            </form>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(
                  async () => {
                    await requestLiveJson(
                      `/api/v1/tax/codes/${encodeURIComponent(rateTargetCode)}/rates`,
                      "POST",
                      {
                        rate_percent: Number(rateNewPercent),
                        effective_from: rateNewDate,
                      },
                      storeSlug
                    );
                    await loadTaxData();
                  },
                  "تم إضافة نسبة فعالة بتاريخ محدد",
                  "Added effective-dated tax rate"
                );
              }}
              className="grid grid-cols-2 gap-2 p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]"
            >
              <select
                value={rateTargetCode}
                disabled={isLocked}
                onChange={(e) => setRateTargetCode(e.target.value)}
                className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              >
                {taxCodes.map((c) => (
                  <option key={c.id} value={c.code}>
                    {c.code} ({c.tax_type})
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                disabled={isLocked}
                value={rateNewPercent}
                onChange={(e) => setRateNewPercent(e.target.value)}
                placeholder="New Rate %"
                className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <input
                type="date"
                dir="ltr"
                disabled={isLocked}
                value={rateNewDate}
                onChange={(e) => setRateNewDate(e.target.value)}
                className="col-span-2 px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
              />
              <button
                type="submit"
                disabled={isLocked || busy}
                className="col-span-2 px-3 py-1.5 rounded bg-emerald-600 text-white font-semibold disabled:opacity-45"
              >
                {tr(lang, "تحديث نسبة ضريبية بتاريخ فعال", "Schedule Effective-Dated Rate")}
              </button>
            </form>
          </div>

          <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                <tr>
                  <th className="py-2 px-3 text-start">Code</th>
                  <th className="py-2 px-3 text-start">Type</th>
                  <th className="py-2 px-3 text-start">Title</th>
                  <th className="py-2 px-3 text-start">Rates Schedule</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                {taxCodes.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 px-3 font-mono font-bold">{c.code}</td>
                    <td className="py-2 px-3">{c.tax_type}</td>
                    <td className="py-2 px-3">{tr(lang, c.name_ar, c.name_en)}</td>
                    <td className="py-2 px-3 font-mono">
                      {c.rates
                        .map((r) => `${r.rate_percent}% (from ${r.effective_from})`)
                        .join(" · ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* VAT Return & WHT Reports */}
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
              {tr(lang, "إقرار ضريبة القيمة المضافة وملخص الاستقطاع (مطابق للأستاذ العام)", "VAT Return & WHT Summary (GL Reconciled)")}
            </h3>
            <div className="flex items-center gap-2 font-mono">
              <input
                type="date"
                dir="ltr"
                value={taxStart}
                onChange={(e) => setTaxStart(e.target.value)}
                className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
              />
              <input
                type="date"
                dir="ltr"
                value={taxEnd}
                onChange={(e) => setTaxEnd(e.target.value)}
                className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
              />
              <button
                type="button"
                onClick={() => void loadTaxData()}
                className="px-3 py-1.5 rounded bg-emerald-600 text-white font-semibold"
              >
                {tr(lang, "تحديث التقرير", "Run Report")}
              </button>
            </div>
          </div>

          {vatReturn && (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="p-3 rounded-lg border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
                <span className="text-slate-500">{tr(lang, "ضريبة المخرجات (215111)", "Net Output VAT (215111)")}</span>
                <p className="font-mono font-bold text-sm mt-1">
                  {formatMoney(Number(vatReturn.output_vat_net_base), baseCurrency)}
                </p>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
                <span className="text-slate-500">{tr(lang, "ضريبة المدخلات (115111)", "Net Input VAT (115111)")}</span>
                <p className="font-mono font-bold text-sm mt-1">
                  {formatMoney(Number(vatReturn.input_vat_net_base), baseCurrency)}
                </p>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
                <span className="text-slate-500">{tr(lang, "صافي الضريبة المستحقة", "Net VAT Payable")}</span>
                <p className="font-mono font-bold text-sm mt-1 text-emerald-700 dark:text-emerald-300">
                  {formatMoney(Number(vatReturn.net_vat_payable_base), baseCurrency)}
                </p>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] flex items-center gap-2">
                {vatReturn.gl_reconciled ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                )}
                <span className="font-semibold">
                  {vatReturn.gl_reconciled
                    ? tr(lang, "متطابق مع الأستاذ العام", "GL Reconciled")
                    : tr(lang, "يوجد فرق مع الأستاذ", "GL Variance")}
                </span>
              </div>
            </div>
          )}

          {whtSummary && (
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] space-y-2">
              <div className="flex items-center justify-between font-semibold">
                <span>
                  {tr(lang, "ضريبة الاستقطاع (215112 WHT Payable)", "WHT Payable (215112)")}:{" "}
                  <span className="font-mono">
                    {formatMoney(Number(whtSummary.wht_payable_gl_base), baseCurrency)}
                  </span>
                </span>
                <span>
                  {whtSummary.gl_reconciled ? "GL Reconciled" : "Mismatch"} ·{" "}
                  {whtSummary.certificates.length} {tr(lang, "شهادة", "Certificates")}
                </span>
              </div>
            </div>
          )}
        </section>
      </div>
    );
  }

  // activeTab === "fiscal_closing"
  return (
    <div className="space-y-6 text-xs">
      {/* Fiscal Years & Automated Year-End Close */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
        <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
          {tr(lang, "السنوات المالية والإقفال السنوي الآلي إلى الأرباح المبقاة (321100)", "Fiscal Years & Automated Year-End P&L Close (321100 Retained Earnings)")}
        </h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runAction(
              async () => {
                await requestLiveJson(
                  "/api/v1/fiscal-years",
                  "POST",
                  {
                    year_code: fyCode,
                    name_en: fyName,
                    name_ar: fyName,
                    starts_on: fyStart,
                    ends_on: fyEnd,
                    retained_earnings_account_code: "321100",
                    auto_create_monthly_periods: fyAutoPeriods,
                  },
                  storeSlug
                );
                await loadFiscalData();
              },
              "تم إنشاء السنة المالية والفترات الشهرية",
              "Created fiscal year"
            );
          }}
          className="grid grid-cols-1 md:grid-cols-6 gap-3 p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]"
        >
          <input
            type="text"
            required
            disabled={isLocked}
            value={fyCode}
            onChange={(e) => setFyCode(e.target.value)}
            placeholder="FY2026"
            className="px-2.5 py-2 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
          />
          <input
            type="text"
            required
            disabled={isLocked}
            value={fyName}
            onChange={(e) => setFyName(e.target.value)}
            placeholder="Fiscal Year 2026"
            className="px-2.5 py-2 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
          />
          <input
            type="date"
            dir="ltr"
            disabled={isLocked}
            value={fyStart}
            onChange={(e) => setFyStart(e.target.value)}
            className="px-2.5 py-2 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
          />
          <input
            type="date"
            dir="ltr"
            disabled={isLocked}
            value={fyEnd}
            onChange={(e) => setFyEnd(e.target.value)}
            className="px-2.5 py-2 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
          />
          <label className="inline-flex items-center gap-2 px-2">
            <input
              type="checkbox"
              checked={fyAutoPeriods}
              disabled={isLocked}
              onChange={(e) => setFyAutoPeriods(e.target.checked)}
            />
            <span>{tr(lang, "إنشاء 12 فترة", "Auto 12 months")}</span>
          </label>
          <button
            type="submit"
            disabled={isLocked || busy}
            className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-semibold disabled:opacity-45"
          >
            {tr(lang, "إنشاء سنة مالية", "Create Fiscal Year")}
          </button>
        </form>

        {fiscalYears.length > 0 && (
          <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                <tr>
                  <th className="py-2 px-3 text-start">Code</th>
                  <th className="py-2 px-3 text-start">Range</th>
                  <th className="py-2 px-3 text-start">Retained Earnings</th>
                  <th className="py-2 px-3 text-center">Status</th>
                  <th className="py-2 px-3 text-end">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                {fiscalYears.map((fy) => (
                  <tr key={fy.id}>
                    <td className="py-2 px-3 font-mono font-bold">{fy.year_code}</td>
                    <td className="py-2 px-3 font-mono">
                      {fy.starts_on} → {fy.ends_on}
                    </td>
                    <td className="py-2 px-3 font-mono">{fy.retained_earnings_account_code}</td>
                    <td className="py-2 px-3 text-center">{fy.status}</td>
                    <td className="py-2 px-3 text-end">
                      {fy.status !== "closed" && (
                        <button
                          type="button"
                          disabled={isLocked || busy}
                          onClick={() =>
                            void runAction(
                              async () => {
                                await requestLiveJson(
                                  `/api/v1/fiscal-years/${fy.id}/year-end-close`,
                                  "POST",
                                  { close_date: fy.ends_on },
                                  storeSlug
                                );
                                await loadFiscalData();
                              },
                              "تم إقفال السنة المالية وترحيل صافي الربح للأرباح المبقاة 321100",
                              "Year-end P&L closed into 321100 Retained Earnings"
                            )
                          }
                          className="px-3 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold disabled:opacity-45"
                        >
                          <Lock className="w-3 h-3 inline me-1" />
                          {tr(lang, "تنفيذ الإقفال السنوي", "Execute Year-End Close")}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Accounting Periods & Month-End Checklist */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
            {tr(lang, "الفترات المحاسبية وقائمة التحقق الشهرية", "Accounting Periods & Month-End Pre-Close Checklist")}
          </h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runAction(
                async () => {
                  await requestLiveJson(
                    "/api/v1/accounting/periods",
                    "POST",
                    { starts_on: periodStart, ends_on: periodEnd },
                    storeSlug
                  );
                  await loadFiscalData();
                },
                "تم فتح الفترة المحاسبية",
                "Created accounting period"
              );
            }}
            className="flex items-center gap-2 font-mono"
          >
            <input
              type="date"
              dir="ltr"
              disabled={isLocked}
              value={periodStart}
              onChange={(e) => setPeriodStart(e.target.value)}
              className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
            />
            <input
              type="date"
              dir="ltr"
              disabled={isLocked}
              value={periodEnd}
              onChange={(e) => setPeriodEnd(e.target.value)}
              className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
            />
            <button
              type="submit"
              disabled={isLocked || busy}
              className="px-3 py-1.5 rounded bg-emerald-600 text-white font-semibold disabled:opacity-45"
            >
              {tr(lang, "فتح فترة", "Add Period")}
            </button>
          </form>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-slate-500">{tr(lang, "سبب إعادة الفتح:", "Reopen reason:")}</span>
          <input
            type="text"
            value={reopenReason}
            onChange={(e) => setReopenReason(e.target.value)}
            className="flex-1 max-w-md px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
          />
        </div>

        {periods.length > 0 && (
          <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                <tr>
                  <th className="py-2 px-3 text-start">Code</th>
                  <th className="py-2 px-3 text-start">Dates</th>
                  <th className="py-2 px-3 text-center">Status</th>
                  <th className="py-2 px-3 text-end">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                {periods.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2 px-3 font-mono font-semibold">{p.period_code || "—"}</td>
                    <td className="py-2 px-3 font-mono">
                      {p.starts_on} → {p.ends_on}
                    </td>
                    <td className="py-2 px-3 text-center">{p.status}</td>
                    <td className="py-2 px-3 text-end space-x-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const chk = await requestLiveJson<PeriodChecklist>(
                            `/api/v1/accounting/periods/${p.id}/close-checklist`,
                            "GET",
                            undefined,
                            storeSlug
                          );
                          setChecklist(chk);
                        }}
                        className="px-2.5 py-1 rounded border border-slate-300 dark:border-[#214237]"
                      >
                        <FileCheck2 className="w-3 h-3 inline me-1" />
                        {tr(lang, "قائمة الفحص", "Checklist")}
                      </button>
                      {p.status === "open" && (
                        <button
                          type="button"
                          disabled={isLocked || busy}
                          onClick={() =>
                            void runAction(
                              async () => {
                                await requestLiveJson(
                                  `/api/v1/accounting/periods/${p.id}/close`,
                                  "POST",
                                  { ignore_unposted_drafts: false },
                                  storeSlug
                                );
                                await loadFiscalData();
                              },
                              "تم إقفال الفترة المحاسبية نهائياً",
                              "Accounting period closed"
                            )
                          }
                          className="px-2.5 py-1 rounded bg-rose-600 text-white disabled:opacity-45"
                        >
                          {tr(lang, "إقفال", "Close")}
                        </button>
                      )}
                      {p.status !== "open" && (
                        <button
                          type="button"
                          disabled={isLocked || busy}
                          onClick={() =>
                            void runAction(
                              async () => {
                                await requestLiveJson(
                                  `/api/v1/accounting/periods/${p.id}/reopen`,
                                  "POST",
                                  { reopen_reason: reopenReason },
                                  storeSlug
                                );
                                await loadFiscalData();
                              },
                              "تم إعادة فتح الفترة المحاسبية",
                              "Period reopened"
                            )
                          }
                          className="px-2.5 py-1 rounded bg-amber-600 text-white disabled:opacity-45"
                        >
                          <Unlock className="w-3 h-3 inline me-1" />
                          {tr(lang, "إعادة فتح", "Reopen")}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {checklist && (
          <div className="p-4 rounded-xl border border-emerald-300 dark:border-emerald-700/50 bg-emerald-50/50 dark:bg-emerald-950/20 grid grid-cols-2 md:grid-cols-5 gap-3 font-mono">
            <div>Unposted Drafts: {checklist.unposted_journals}</div>
            <div>Unreconciled Banks: {checklist.unreconciled_bank_sessions}</div>
            <div>Open Draft Bills: {checklist.open_draft_bills}</div>
            <div>FX Reval Recorded: {checklist.fx_revaluation_recorded ? "YES" : "NO"}</div>
            <div className="font-bold">
              Ready: {checklist.ready_to_close ? "READY" : "BLOCKERS"}
            </div>
          </div>
        )}
      </section>

      {/* Pre-Close vs Post-Close Trial Balance */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50 inline-flex items-center gap-2">
            <Scale className="w-4 h-4 text-emerald-600" />
            <span>
              {tr(lang, "ميزان المراجعة قبل وبعد الإقفال السنوي (من الخادم)", "Server Pre-Close vs Post-Close Trial Balance")}
            </span>
          </h3>
          <div className="flex items-center gap-2">
            <input
              type="date"
              dir="ltr"
              value={tbAsOf}
              onChange={(e) => setTbAsOf(e.target.value)}
              className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono"
            />
            <button
              type="button"
              onClick={() => setTbPostClose(false)}
              className={`px-3 py-1.5 rounded font-semibold ${!tbPostClose ? "bg-emerald-600 text-white" : "border border-slate-300 dark:border-[#214237]"}`}
            >
              {tr(lang, "قبل الإقفال", "Pre-Close")}
            </button>
            <button
              type="button"
              onClick={() => setTbPostClose(true)}
              className={`px-3 py-1.5 rounded font-semibold ${tbPostClose ? "bg-emerald-600 text-white" : "border border-slate-300 dark:border-[#214237]"}`}
            >
              {tr(lang, "بعد الإقفال", "Post-Close")}
            </button>
          </div>
        </div>
        <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl max-h-72 overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] sticky top-0">
              <tr>
                <th className="py-2 px-3 text-start">Code</th>
                <th className="py-2 px-3 text-start">Account</th>
                <th className="py-2 px-3 text-end">Base Debit</th>
                <th className="py-2 px-3 text-end">Base Credit</th>
                <th className="py-2 px-3 text-end">Net</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
              {tbRows
                .filter(
                  (r) =>
                    Number(r.base_debit) !== 0 ||
                    Number(r.base_credit) !== 0 ||
                    r.code === "321100"
                )
                .map((r) => (
                  <tr key={r.code}>
                    <td className="py-1.5 px-3 font-mono font-semibold">{r.code}</td>
                    <td className="py-1.5 px-3">{tr(lang, r.name_ar, r.name_en)}</td>
                    <td className="py-1.5 px-3 text-end font-mono">{r.base_debit}</td>
                    <td className="py-1.5 px-3 text-end font-mono">{r.base_credit}</td>
                    <td className="py-1.5 px-3 text-end font-mono font-semibold">{r.base_balance}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
