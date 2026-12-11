import React, { useMemo, useState } from "react";
import {
  ArrowLeftRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Lock,
  MessageCircle,
  Printer,
  RefreshCw,
  Wallet,
  X,
} from "lucide-react";
import { BrandedPrintModal } from "../BrandedPrintModal.tsx";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { OrderRecord, PaymentMethod, PaymentProofRecord } from "../../types/spmp.ts";
import {
  STANDARD_CHART_OF_ACCOUNTS,
  classifyGlAccount,
  formatDateDdMmYyyy,
  formatDateTimeDdMmYyyy,
  formatMoney,
  labelPaymentMethod,
  tr,
} from "../../utils/formatters.ts";
import { useStoreBranding } from "../../utils/storeBranding.tsx";
import { buildReceiptWhatsAppUrl } from "../../utils/whatsappShare.ts";
import { UniversalFormOpsBar } from "../UniversalOperationsKit.tsx";
import { RbacReadOnlyBanner } from "./RbacLockBadge.tsx";

type TreasurySubTab = "statements" | "settlements" | "journals";
type FinancialReportKind =
  | "trial_balance"
  | "income_statement"
  | "balance_sheet"
  | "partner_statement";

interface TreasuryProps {
  onOpenPrintableInvoice: (order: OrderRecord) => void;
}

export const TreasuryAndStatementsView: React.FC<TreasuryProps> = ({
  onOpenPrintableInvoice,
}) => {
  const {
    state,
    lang,
    activeStore,
    canCurrentRole,
    reviewPaymentProof,
    transferBetweenTreasury,
    showToast,
  } = useSpmp();

  const canAccounting = canCurrentRole("manage_treasury_accounting");

  const [subTab, setSubTab] = useState<TreasurySubTab>("statements");
  const [reportKind, setReportKind] = useState<FinancialReportKind>("trial_balance");
  const [lastRefreshed, setLastRefreshed] = useState<string>(() =>
    formatDateTimeDdMmYyyy()
  );

  // Treasury Internal Transfer state
  const [transferOpen, setTransferOpen] = useState<boolean>(false);
  const [fromMethod, setFromMethod] = useState<PaymentMethod>("kuraimi");
  const [toMethod, setToMethod] = useState<PaymentMethod>("cash");
  const [transferAmount, setTransferAmount] = useState<string>("50000");
  const [transferRef, setTransferRef] = useState<string>("");

  // Partner Statement state
  const [partnerScope, setPartnerScope] = useState<"client" | "vendor">("client");
  const [selectedPartner, setSelectedPartner] = useState<string>("");

  // Buyer Proof Audit Note state
  const [proofNotesMap, setProofNotesMap] = useState<Record<string, string>>({});

  // CSV Preview & Print Report Modal state
  const [csvPreviewOpen, setCsvPreviewOpen] = useState<boolean>(false);
  const [printReportOpen, setPrintReportOpen] = useState<boolean>(false);
  const [printableProof, setPrintableProof] = useState<PaymentProofRecord | null>(null);
  const storeBranding = useStoreBranding(activeStore.slug);

  const currency = activeStore.defaultCurrency;

  const storeJournals = useMemo(
    () =>
      state.journals.filter(
        (j) => j.storeSlug === activeStore.slug && j.status === "posted"
      ),
    [state.journals, activeStore.slug]
  );

  const storeOrders = useMemo(
    () => state.orders.filter((o) => o.storeSlug === activeStore.slug),
    [state.orders, activeStore.slug]
  );

  const storeVendors = useMemo(
    () => state.vendors.filter((v) => v.storeSlug === activeStore.slug),
    [state.vendors, activeStore.slug]
  );

  const storeBuyerProofs = useMemo(
    () =>
      state.paymentProofs.filter(
        (p) => p.storeSlug === activeStore.slug && p.scope === "buyer_order"
      ),
    [state.paymentProofs, activeStore.slug]
  );

  // Aggregate GL account totals live from posted Double-Entry Journals
  const glTotalsByCode = useMemo(() => {
    const map = new Map<
      string,
      {
        code: string;
        nameAr: string;
        nameEn: string;
        debit: number;
        credit: number;
      }
    >();

    for (const meta of STANDARD_CHART_OF_ACCOUNTS) {
      map.set(meta.code, {
        code: meta.code,
        nameAr: meta.nameAr,
        nameEn: meta.nameEn,
        debit: 0,
        credit: 0,
      });
    }

    for (const jrn of storeJournals) {
      for (const line of jrn.lines) {
        const existing = map.get(line.accountCode);
        if (existing) {
          existing.debit = Math.round((existing.debit + line.debit) * 100) / 100;
          existing.credit = Math.round((existing.credit + line.credit) * 100) / 100;
        } else {
          map.set(line.accountCode, {
            code: line.accountCode,
            nameAr: line.accountNameAr,
            nameEn: line.accountNameEn,
            debit: line.debit,
            credit: line.credit,
          });
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
  }, [storeJournals]);

  // 6 Treasury Cashboxes & Wallets (1110..1115)
  const treasuryWallets = useMemo(() => {
    return STANDARD_CHART_OF_ACCOUNTS.filter((a) => Boolean(a.paymentMethod)).map(
      (meta) => {
        const row = glTotalsByCode.find((r) => r.code === meta.code);
        const balance = row ? Math.round((row.debit - row.credit) * 100) / 100 : 0;
        return {
          ...meta,
          balance,
        };
      }
    );
  }, [glTotalsByCode]);

  const totalTreasuryLiquidity = useMemo(
    () => treasuryWallets.reduce((sum, w) => sum + w.balance, 0),
    [treasuryWallets]
  );

  // 1. Live Trial Balance
  const trialBalanceData = useMemo(() => {
    const rows = glTotalsByCode
      .filter((r) => r.debit > 0 || r.credit > 0)
      .map((r) => {
        const net = Math.round((r.debit - r.credit) * 100) / 100;
        return {
          ...r,
          endingDebit: net > 0 ? net : 0,
          endingCredit: net < 0 ? Math.abs(net) : 0,
        };
      });

    const sumTurnoverDebit = rows.reduce((s, r) => s + r.debit, 0);
    const sumTurnoverCredit = rows.reduce((s, r) => s + r.credit, 0);
    const sumEndingDebit = rows.reduce((s, r) => s + r.endingDebit, 0);
    const sumEndingCredit = rows.reduce((s, r) => s + r.endingCredit, 0);

    return {
      rows,
      sumTurnoverDebit,
      sumTurnoverCredit,
      sumEndingDebit,
      sumEndingCredit,
      isBalanced: Math.abs(sumEndingDebit - sumEndingCredit) < 0.01,
    };
  }, [glTotalsByCode]);

  // 2. Live Income Statement (P&L)
  const incomeStatementData = useMemo(() => {
    let revenue = 0;
    let cogs = 0;
    let expenses = 0;

    for (const row of glTotalsByCode) {
      const meta = classifyGlAccount(row.code);
      if (meta.category === "revenue") {
        revenue += row.credit - row.debit;
      } else if (meta.category === "cogs") {
        cogs += row.debit - row.credit;
      } else if (meta.category === "expense") {
        expenses += row.debit - row.credit;
      }
    }

    const grossProfit = Math.round((revenue - cogs) * 100) / 100;
    const netIncome = Math.round((grossProfit - expenses) * 100) / 100;

    return {
      revenue: Math.round(revenue * 100) / 100,
      cogs: Math.round(cogs * 100) / 100,
      grossProfit,
      expenses: Math.round(expenses * 100) / 100,
      netIncome,
    };
  }, [glTotalsByCode]);

  // 3. Live Balance Sheet
  const balanceSheetData = useMemo(() => {
    const assets: Array<{ code: string; nameAr: string; nameEn: string; amount: number }> = [];
    const liabilities: Array<{
      code: string;
      nameAr: string;
      nameEn: string;
      amount: number;
    }> = [];
    const equity: Array<{ code: string; nameAr: string; nameEn: string; amount: number }> = [];

    for (const row of glTotalsByCode) {
      const meta = classifyGlAccount(row.code);
      if (meta.category === "asset") {
        const amt = Math.round((row.debit - row.credit) * 100) / 100;
        if (Math.abs(amt) > 0.001) {
          assets.push({ code: row.code, nameAr: row.nameAr, nameEn: row.nameEn, amount: amt });
        }
      } else if (meta.category === "liability") {
        const amt = Math.round((row.credit - row.debit) * 100) / 100;
        if (Math.abs(amt) > 0.001) {
          liabilities.push({
            code: row.code,
            nameAr: row.nameAr,
            nameEn: row.nameEn,
            amount: amt,
          });
        }
      } else if (meta.category === "equity") {
        const amt = Math.round((row.credit - row.debit) * 100) / 100;
        if (Math.abs(amt) > 0.001) {
          equity.push({ code: row.code, nameAr: row.nameAr, nameEn: row.nameEn, amount: amt });
        }
      }
    }

    const totalAssets = Math.round(assets.reduce((s, a) => s + a.amount, 0) * 100) / 100;
    const totalLiabilities =
      Math.round(liabilities.reduce((s, l) => s + l.amount, 0) * 100) / 100;
    const openingEquity = Math.round(equity.reduce((s, e) => s + e.amount, 0) * 100) / 100;
    const totalLiabAndEquity =
      Math.round((totalLiabilities + openingEquity + incomeStatementData.netIncome) * 100) /
      100;

    return {
      assets,
      liabilities,
      equity,
      totalAssets,
      totalLiabilities,
      openingEquity,
      netIncome: incomeStatementData.netIncome,
      totalLiabAndEquity,
      isBalanced: Math.abs(totalAssets - totalLiabAndEquity) < 0.01,
    };
  }, [glTotalsByCode, incomeStatementData.netIncome]);

  // 4. Client / Vendor Partner Options & Chronological Ledger
  const partnerOptions = useMemo(() => {
    const names = new Set<string>();
    if (partnerScope === "client") {
      for (const ord of storeOrders) names.add(ord.customerName);
      for (const j of storeJournals) {
        if (j.partnerType === "client" && j.partnerName) names.add(j.partnerName);
      }
    } else {
      for (const v of storeVendors) names.add(v.nameAr);
      for (const j of storeJournals) {
        if (j.partnerType === "vendor" && j.partnerName) names.add(j.partnerName);
      }
    }
    return Array.from(names);
  }, [partnerScope, storeOrders, storeVendors, storeJournals]);

  const activePartnerName =
    selectedPartner && partnerOptions.includes(selectedPartner)
      ? selectedPartner
      : partnerOptions[0] || "";

  const partnerStatementLines = useMemo(() => {
    if (!activePartnerName) return [];
    const targetAcct = partnerScope === "client" ? "1120" : "2110";
    const matching = storeJournals
      .filter((j) => j.partnerType === partnerScope && j.partnerName === activePartnerName)
      .slice()
      .reverse();

    let running = 0;
    return matching.map((jrn) => {
      const relevantLines = jrn.lines.filter((l) => l.accountCode === targetAcct);
      const debit = relevantLines.reduce((s, l) => s + l.debit, 0);
      const credit = relevantLines.reduce((s, l) => s + l.credit, 0);
      if (partnerScope === "client") {
        running = Math.round((running + debit - credit) * 100) / 100;
      } else {
        running = Math.round((running + credit - debit) * 100) / 100;
      }
      return {
        id: jrn.id,
        entryNumber: jrn.entryNumber,
        date: formatDateDdMmYyyy(jrn.date),
        reference: jrn.reference,
        description: tr(lang, jrn.descriptionAr, jrn.descriptionEn),
        debit,
        credit,
        runningBalance: running,
      };
    });
  }, [activePartnerName, partnerScope, storeJournals, lang]);

  // Build CSV string for current active report
  const currentReportCsv = useMemo(() => {
    if (reportKind === "trial_balance") {
      const header = "Account Code,Account Name,Total Debit,Total Credit,Ending Debit,Ending Credit,Currency";
      const lines = trialBalanceData.rows.map(
        (r) =>
          `${r.code},"${tr(lang, r.nameAr, r.nameEn)}",${r.debit},${r.credit},${r.endingDebit},${r.endingCredit},${currency}`
      );
      lines.push(
        `TOTAL,"Trial Balance Totals",${trialBalanceData.sumTurnoverDebit},${trialBalanceData.sumTurnoverCredit},${trialBalanceData.sumEndingDebit},${trialBalanceData.sumEndingCredit},${currency}`
      );
      return [header, ...lines].join("\n");
    }

    if (reportKind === "income_statement") {
      return [
        "Line Item,Amount,Currency",
        `"Sales Revenue (4110)",${incomeStatementData.revenue},${currency}`,
        `"Cost of Goods Sold (5110)",-${incomeStatementData.cogs},${currency}`,
        `"Gross Profit",${incomeStatementData.grossProfit},${currency}`,
        `"Operating & Variance Expenses (5210)",-${incomeStatementData.expenses},${currency}`,
        `"Net Operating Profit",${incomeStatementData.netIncome},${currency}`,
      ].join("\n");
    }

    if (reportKind === "balance_sheet") {
      const rows = ["Section,Account Code,Account Title,Amount,Currency"];
      for (const a of balanceSheetData.assets) {
        rows.push(`Asset,${a.code},"${tr(lang, a.nameAr, a.nameEn)}",${a.amount},${currency}`);
      }
      for (const l of balanceSheetData.liabilities) {
        rows.push(
          `Liability,${l.code},"${tr(lang, l.nameAr, l.nameEn)}",${l.amount},${currency}`
        );
      }
      for (const e of balanceSheetData.equity) {
        rows.push(`Equity,${e.code},"${tr(lang, e.nameAr, e.nameEn)}",${e.amount},${currency}`);
      }
      rows.push(`Equity,NET-INC,"Current Period Net Profit",${balanceSheetData.netIncome},${currency}`);
      return rows.join("\n");
    }

    // partner_statement
    const header = "Date (dd/mm/yyyy),Entry,Reference,Description,Debit,Credit,Running Balance,Currency";
    const lines = partnerStatementLines.map(
      (ln) =>
        `"${ln.date}",${ln.entryNumber},"${ln.reference}","${ln.description}",${ln.debit},${ln.credit},${ln.runningBalance},${currency}`
    );
    return [header, ...lines].join("\n");
  }, [
    reportKind,
    trialBalanceData,
    incomeStatementData,
    balanceSheetData,
    partnerStatementLines,
    currency,
    lang,
  ]);

  const handleDownloadCsv = () => {
    const blob = new Blob(["\uFEFF" + currentReportCsv], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `spmp-${activeStore.slug}-${reportKind}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast("تم تنزيل ملف التقرير بصيغة CSV", "Downloaded financial statement CSV");
  };

  const handleRefreshTimestamp = () => {
    setLastRefreshed(formatDateTimeDdMmYyyy());
    showToast(
      "تم تحديث أرصدة الخزائن والقوائم المالية من القيود المرحلة",
      "Refreshed Treasury & Financial Statements from posted journals"
    );
  };

  const handleTreasuryTransferSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAccounting) return;
    const amt = Number(transferAmount);
    if (!Number.isFinite(amt) || amt <= 0 || fromMethod === toMethod) return;
    transferBetweenTreasury({
      storeSlug: activeStore.slug,
      fromMethod,
      toMethod,
      amount: amt,
      reference: transferRef,
    });
    setTransferOpen(false);
    setTransferRef("");
    setLastRefreshed(formatDateTimeDdMmYyyy());
  };

  const reportTitleLabel = () => {
    switch (reportKind) {
      case "trial_balance":
        return tr(lang, "ميزان المراجعة بالمجاميع والأرصدة", "Trial Balance");
      case "income_statement":
        return tr(lang, "قائمة الدخل والأرباح والخسائر (P&L)", "Income Statement (P&L)");
      case "balance_sheet":
        return tr(lang, "قائمة المركز المالي (الميزانية العمومية)", "Balance Sheet");
      case "partner_statement":
        return tr(
          lang,
          `كشف حساب ${partnerScope === "client" ? "عميل" : "مورد"} — ${activePartnerName}`,
          `${partnerScope === "client" ? "Client" : "Vendor"} Account Statement — ${activePartnerName}`
        );
    }
  };

  return (
    <div className="space-y-6">
      <RbacReadOnlyBanner permission="manage_treasury_accounting" />

      {/* 6 TREASURY CASHBOXES & DIGITAL WALLETS STRIP */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "الخزائن والمحافظ الإلكترونية والقوائم المالية الحية",
                "Treasury Cashboxes, Wallets & Live Financial Statements"
              )}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "إجمالي السيولة المتاحة عبر 6 قنوات خزينة ومحافظ محتسبة مباشرة من قيود اليومية المزدوجة:",
                "Total Store Liquidity across 6 cashbox & mobile wallet accounts calculated live from posted journals:"
              )}{" "}
              <strong className="font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                {formatMoney(totalTreasuryLiquidity, currency)}
              </strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canAccounting}
              onClick={() => setTransferOpen(!transferOpen)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold transition-colors whitespace-nowrap"
            >
              {!canAccounting ? (
                <Lock className="w-3.5 h-3.5" />
              ) : (
                <ArrowLeftRight className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              )}
              <span>{tr(lang, "تحويل سيولة بين الخزائن", "Internal Treasury Transfer")}</span>
            </button>

            {storeOrders[0] && (
              <button
                type="button"
                onClick={() => onOpenPrintableInvoice(storeOrders[0])}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 text-xs font-semibold whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{tr(lang, "فاتورة مبيعات قابلة للطباعة", "Printable Sales Invoice")}</span>
              </button>
            )}
          </div>
        </div>

        {/* 6 Wallets Grid */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {treasuryWallets.map((w) => (
            <div
              key={w.code}
              className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] space-y-1.5"
            >
              <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono">
                <span>GL {w.code}</span>
                <Wallet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <p className="text-xs font-semibold text-slate-800 dark:text-emerald-100 truncate">
                {w.paymentMethod ? labelPaymentMethod(lang, w.paymentMethod) : tr(lang, w.nameAr, w.nameEn)}
              </p>
              <p className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                {formatMoney(w.balance, currency)}
              </p>
            </div>
          ))}
        </div>

        {/* Optional Collapsible Internal Transfer Form */}
        {transferOpen && canAccounting && (
          <form
            onSubmit={handleTreasuryTransferSubmit}
            className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-800/50 bg-emerald-50/40 dark:bg-[#0e241d] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end text-xs"
          >
            <div className="sm:col-span-2 lg:col-span-5">
              <UniversalFormOpsBar
                compact
                enableDraftsAndApprovals
                scope="store"
                storeSlug={activeStore.slug}
                module="treasury_gl"
                formKey={`treasury_transfer_${activeStore.slug}`}
                titleAr="سند تحويل داخلي بين الخزائن والمحافظ وترحيل قيد يومية (GL)"
                titleEn="Internal Treasury Transfer Voucher & Double-Entry GL Posting"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "من حساب الخزينة / المحفظة", "From Account")}
              </label>
              <select
                value={fromMethod}
                onChange={(e) => setFromMethod(e.target.value as PaymentMethod)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              >
                {(
                  ["cash", "kuraimi", "jawali", "onecash", "jeeb", "bank_transfer"] as PaymentMethod[]
                ).map((m) => (
                  <option key={m} value={m}>
                    {labelPaymentMethod(lang, m)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "إلى حساب الخزينة / المحفظة", "To Account")}
              </label>
              <select
                value={toMethod}
                onChange={(e) => setToMethod(e.target.value as PaymentMethod)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              >
                {(
                  ["cash", "kuraimi", "jawali", "onecash", "jeeb", "bank_transfer"] as PaymentMethod[]
                ).map((m) => (
                  <option key={m} value={m}>
                    {labelPaymentMethod(lang, m)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, `المبلغ (${currency})`, `Amount (${currency})`)}
              </label>
              <input
                type="number"
                min={1}
                step="0.01"
                required
                value={transferAmount}
                onChange={(e) => setTransferAmount(e.target.value)}
                className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "مرجع سند التحويل", "Voucher Ref")}
              </label>
              <input
                type="text"
                value={transferRef}
                onChange={(e) => setTransferRef(e.target.value)}
                placeholder="TRS-2026-108"
                className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
            </div>
            <button
              type="submit"
              disabled={fromMethod === toMethod}
              className="py-2 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
            >
              {tr(lang, "ترحيل التحويل", "Post Transfer")}
            </button>
          </form>
        )}

        {/* Section Sub-Tabs */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] w-fit text-xs">
          <button
            type="button"
            onClick={() => setSubTab("statements")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
              subTab === "statements"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "القوائم المالية وكشوف الحساب", "Financial & Partner Statements")}
          </button>
          <button
            type="button"
            onClick={() => setSubTab("settlements")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
              subTab === "settlements"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "إشعارات سداد العملاء", "Buyer Payment Proofs")} (
            {storeBuyerProofs.filter((p) => p.status === "pending").length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("journals")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
              subTab === "journals"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "دفتر اليومية المزدوجة", "Double-Entry Journal")} ({storeJournals.length})
          </button>
        </div>
      </section>

      {/* SUB-TAB 1: LIVE FINANCIAL STATEMENTS & PARTNER STATEMENTS */}
      {subTab === "statements" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
          {/* Toolbar: Report Selector + dd/mm/yyyy Refresh Timestamp + Print & CSV */}
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1c382f]">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  {
                    id: "trial_balance",
                    ar: "ميزان المراجعة",
                    en: "Trial Balance",
                  },
                  {
                    id: "income_statement",
                    ar: "قائمة الدخل (P&L)",
                    en: "Income Statement",
                  },
                  {
                    id: "balance_sheet",
                    ar: "الميزانية العمومية",
                    en: "Balance Sheet",
                  },
                  {
                    id: "partner_statement",
                    ar: "كشف حساب عميل / مورد",
                    en: "Client / Vendor Statement",
                  },
                ] as Array<{ id: FinancialReportKind; ar: string; en: string }>
              ).map((rep) => (
                <button
                  key={rep.id}
                  type="button"
                  onClick={() => setReportKind(rep.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    reportKind === rep.id
                      ? "bg-emerald-600 text-white"
                      : "bg-slate-100 dark:bg-[#0e221c] text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-[#153128]"
                  }`}
                >
                  {tr(lang, rep.ar, rep.en)}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono text-slate-500 tabular-nums">
                {tr(lang, "آخر تحديث:", "Refreshed:")} {lastRefreshed}
              </span>
              <button
                type="button"
                onClick={handleRefreshTimestamp}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-medium whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{tr(lang, "تحديث", "Refresh")}</span>
              </button>
              <button
                type="button"
                onClick={() => setCsvPreviewOpen(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{tr(lang, "معاينة / تصدير CSV", "CSV Preview")}</span>
              </button>
              <button
                type="button"
                onClick={() => setPrintReportOpen(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white font-semibold whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{tr(lang, "طباعة الكشف", "Print Report")}</span>
              </button>
            </div>
          </div>

          {/* Report Metadata Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <div>
              <strong className="text-sm text-slate-900 dark:text-emerald-50">
                {reportTitleLabel()}
              </strong>
              <span className="mx-2">·</span>
              <span>{tr(lang, activeStore.nameAr, activeStore.nameEn)}</span>
            </div>
            <span className="font-mono tabular-nums">
              {tr(lang, "تاريخ التقرير:", "Statement Date:")}{" "}
              {formatDateDdMmYyyy(new Date().toISOString().slice(0, 10))} · {currency}
            </span>
          </div>

          {/* REPORT A: TRIAL BALANCE */}
          {reportKind === "trial_balance" && (
            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-3 px-4 text-start font-semibold">
                      {tr(lang, "كود الحساب", "GL Code")}
                    </th>
                    <th className="py-3 px-4 text-start font-semibold">
                      {tr(lang, "اسم الحساب", "Account Name")}
                    </th>
                    <th className="py-3 px-4 text-end font-semibold">
                      {tr(lang, "مجموع المدين", "Total Debit")}
                    </th>
                    <th className="py-3 px-4 text-end font-semibold">
                      {tr(lang, "مجموع الدائن", "Total Credit")}
                    </th>
                    <th className="py-3 px-4 text-end font-semibold">
                      {tr(lang, "رصيد مدين", "Ending Debit")}
                    </th>
                    <th className="py-3 px-4 text-end font-semibold">
                      {tr(lang, "رصيد دائن", "Ending Credit")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  {trialBalanceData.rows.map((r) => (
                    <tr key={r.code}>
                      <td className="py-2.5 px-4 font-mono font-semibold">{r.code}</td>
                      <td className="py-2.5 px-4">{tr(lang, r.nameAr, r.nameEn)}</td>
                      <td className="py-2.5 px-4 text-end font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {formatMoney(r.debit, currency)}
                      </td>
                      <td className="py-2.5 px-4 text-end font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {formatMoney(r.credit, currency)}
                      </td>
                      <td className="py-2.5 px-4 text-end font-mono font-semibold tabular-nums">
                        {r.endingDebit > 0 ? formatMoney(r.endingDebit, currency) : "—"}
                      </td>
                      <td className="py-2.5 px-4 text-end font-mono font-semibold tabular-nums">
                        {r.endingCredit > 0 ? formatMoney(r.endingCredit, currency) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-50 dark:bg-[#0e221c] border-t border-slate-300 dark:border-[#214237] font-mono font-bold tabular-nums">
                  <tr>
                    <td colSpan={2} className="py-3 px-4 text-emerald-700 dark:text-emerald-400">
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4" />
                        <span>
                          {trialBalanceData.isBalanced
                            ? tr(
                                lang,
                                "ميزان المراجعة متطابق (المدين = الدائن)",
                                "Trial Balance Verified (Debits = Credits)"
                              )
                            : tr(lang, "فرق توازن", "Variance Detected")}
                        </span>
                      </span>
                    </td>
                    <td className="py-3 px-4 text-end">
                      {formatMoney(trialBalanceData.sumTurnoverDebit, currency)}
                    </td>
                    <td className="py-3 px-4 text-end">
                      {formatMoney(trialBalanceData.sumTurnoverCredit, currency)}
                    </td>
                    <td className="py-3 px-4 text-end text-emerald-700 dark:text-emerald-400">
                      {formatMoney(trialBalanceData.sumEndingDebit, currency)}
                    </td>
                    <td className="py-3 px-4 text-end text-emerald-700 dark:text-emerald-400">
                      {formatMoney(trialBalanceData.sumEndingCredit, currency)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {/* REPORT B: INCOME STATEMENT (P&L) */}
          {reportKind === "income_statement" && (
            <div className="border border-slate-200 dark:border-[#1c382f] rounded-xl overflow-x-auto text-xs">
              <table className="w-full min-w-[420px]">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-3 px-4 text-start font-semibold">
                      {tr(lang, "البند المالي", "Income Statement Line")}
                    </th>
                    <th className="py-3 px-4 text-end font-semibold">
                      {tr(lang, `المبلغ (${currency})`, `Amount (${currency})`)}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  <tr>
                    <td className="py-3 px-4 font-semibold">
                      {tr(
                        lang,
                        "4110 — إيرادات مبيعات قطع الغيار والمولدات",
                        "4110 — Spare Parts & Genset Sales Revenue"
                      )}
                    </td>
                    <td className="py-3 px-4 text-end font-mono font-semibold tabular-nums">
                      {formatMoney(incomeStatementData.revenue, currency)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                      {tr(
                        lang,
                        "5110 — يُخصم: تكلفة البضاعة المباعة والمنصرفة (COGS)",
                        "5110 — Less: Cost of Goods Sold (COGS)"
                      )}
                    </td>
                    <td className="py-3 px-4 text-end font-mono tabular-nums text-rose-600 dark:text-rose-400">
                      ({formatMoney(incomeStatementData.cogs, currency)})
                    </td>
                  </tr>
                  <tr className="bg-slate-50/70 dark:bg-[#0e221c]/60 font-bold">
                    <td className="py-3 px-4">
                      {tr(lang, "مجمل الربح التشغيلي (Gross Profit)", "Gross Operating Profit")}
                    </td>
                    <td className="py-3 px-4 text-end font-mono tabular-nums">
                      {formatMoney(incomeStatementData.grossProfit, currency)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                      {tr(
                        lang,
                        "5210 — يُخصم: مصروفات التشغيل وتسويات فروقات المخزون",
                        "5210 — Less: Operating & Stock Variance Expenses"
                      )}
                    </td>
                    <td className="py-3 px-4 text-end font-mono tabular-nums text-rose-600 dark:text-rose-400">
                      ({formatMoney(incomeStatementData.expenses, currency)})
                    </td>
                  </tr>
                </tbody>
                <tfoot className="bg-emerald-50/60 dark:bg-emerald-950/30 border-t border-slate-300 dark:border-[#214237] font-bold text-sm">
                  <tr>
                    <td className="py-3.5 px-4 text-emerald-800 dark:text-emerald-300">
                      {tr(lang, "صافي ربح الفترة (Net Profit)", "Net Profit for the Period")}
                    </td>
                    <td className="py-3.5 px-4 text-end font-mono text-emerald-800 dark:text-emerald-300 tabular-nums">
                      {formatMoney(incomeStatementData.netIncome, currency)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {/* REPORT C: BALANCE SHEET */}
          {reportKind === "balance_sheet" && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
              {/* Assets Side */}
              <div className="border border-slate-200 dark:border-[#1c382f] rounded-xl overflow-hidden flex flex-col justify-between">
                <div className="overflow-x-auto">
                  <div className="px-4 py-3 bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] font-bold">
                    {tr(lang, "الأصول المتداولة والمخزون (Assets)", "Assets")}
                  </div>
                  <table className="w-full">
                    <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                      {balanceSheetData.assets.map((a) => (
                        <tr key={a.code}>
                          <td className="py-2.5 px-4">
                            <span className="font-mono text-slate-500 me-2">{a.code}</span>
                            <span>{tr(lang, a.nameAr, a.nameEn)}</span>
                          </td>
                          <td className="py-2.5 px-4 text-end font-mono font-semibold tabular-nums">
                            {formatMoney(a.amount, currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="px-4 py-3 bg-slate-50 dark:bg-[#0e221c] border-t border-slate-300 dark:border-[#214237] flex items-center justify-between font-mono font-bold text-sm tabular-nums">
                  <span>{tr(lang, "إجمالي الأصول", "Total Assets")}</span>
                  <span className="text-emerald-700 dark:text-emerald-400">
                    {formatMoney(balanceSheetData.totalAssets, currency)}
                  </span>
                </div>
              </div>

              {/* Liabilities & Equity Side */}
              <div className="border border-slate-200 dark:border-[#1c382f] rounded-xl overflow-hidden flex flex-col justify-between">
                <div className="overflow-x-auto">
                  <div className="px-4 py-3 bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] font-bold">
                    {tr(lang, "الالتزامات وحقوق الملكية (Liabilities & Equity)", "Liabilities & Store Equity")}
                  </div>
                  <table className="w-full">
                    <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                      {balanceSheetData.liabilities.map((l) => (
                        <tr key={l.code}>
                          <td className="py-2.5 px-4">
                            <span className="font-mono text-slate-500 me-2">{l.code}</span>
                            <span>{tr(lang, l.nameAr, l.nameEn)}</span>
                          </td>
                          <td className="py-2.5 px-4 text-end font-mono font-semibold tabular-nums">
                            {formatMoney(l.amount, currency)}
                          </td>
                        </tr>
                      ))}
                      {balanceSheetData.equity.map((e) => (
                        <tr key={e.code}>
                          <td className="py-2.5 px-4">
                            <span className="font-mono text-slate-500 me-2">{e.code}</span>
                            <span>{tr(lang, e.nameAr, e.nameEn)}</span>
                          </td>
                          <td className="py-2.5 px-4 text-end font-mono font-semibold tabular-nums">
                            {formatMoney(e.amount, currency)}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-emerald-50/40 dark:bg-emerald-950/20">
                        <td className="py-2.5 px-4 font-semibold">
                          {tr(lang, "صافي أرباح الفترة الجارية", "Current Period Net Profit")}
                        </td>
                        <td className="py-2.5 px-4 text-end font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {formatMoney(balanceSheetData.netIncome, currency)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div className="px-4 py-3 bg-slate-50 dark:bg-[#0e221c] border-t border-slate-300 dark:border-[#214237] flex items-center justify-between font-mono font-bold text-sm tabular-nums">
                  <span>
                    {tr(lang, "إجمالي الالتزامات وحقوق الملكية", "Total Liabilities & Equity")}
                  </span>
                  <span className="text-emerald-700 dark:text-emerald-400">
                    {formatMoney(balanceSheetData.totalLiabAndEquity, currency)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* REPORT D: CLIENT / VENDOR ACCOUNT STATEMENT */}
          {reportKind === "partner_statement" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f]">
                  <button
                    type="button"
                    onClick={() => {
                      setPartnerScope("client");
                      setSelectedPartner("");
                    }}
                    className={`px-3 py-1.5 rounded-md font-semibold ${
                      partnerScope === "client" ? "bg-emerald-600 text-white" : ""
                    }`}
                  >
                    {tr(lang, "كشف حساب عميل (AR 1120)", "Client Statement (AR 1120)")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPartnerScope("vendor");
                      setSelectedPartner("");
                    }}
                    className={`px-3 py-1.5 rounded-md font-semibold ${
                      partnerScope === "vendor" ? "bg-emerald-600 text-white" : ""
                    }`}
                  >
                    {tr(lang, "كشف حساب مورد (AP 2110)", "Vendor Statement (AP 2110)")}
                  </button>
                </div>

                <select
                  value={activePartnerName}
                  onChange={(e) => setSelectedPartner(e.target.value)}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] font-semibold min-w-60"
                >
                  {partnerOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                    <tr>
                      <th className="py-3 px-4 text-start font-semibold">
                        {tr(lang, "التاريخ (dd/mm/yyyy)", "Date (dd/mm/yyyy)")}
                      </th>
                      <th className="py-3 px-4 text-start font-semibold">
                        {tr(lang, "رقم القيد / المرجع", "Journal / Ref")}
                      </th>
                      <th className="py-3 px-4 text-start font-semibold">
                        {tr(lang, "البيان", "Description")}
                      </th>
                      <th className="py-3 px-4 text-end font-semibold">
                        {tr(lang, "مدين (Debit)", "Debit")}
                      </th>
                      <th className="py-3 px-4 text-end font-semibold">
                        {tr(lang, "دائن (Credit)", "Credit")}
                      </th>
                      <th className="py-3 px-4 text-end font-semibold">
                        {tr(lang, "الرصيد التراكمي", "Running Balance")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                    {partnerStatementLines.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-500">
                          {tr(
                            lang,
                            "لا توجد حركات محاسبية مرحلة لهذا الطرف حالياً.",
                            "No posted ledger transactions for this partner yet."
                          )}
                        </td>
                      </tr>
                    ) : (
                      partnerStatementLines.map((ln) => (
                        <tr key={ln.id}>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {ln.date}
                          </td>
                          <td className="py-2.5 px-4 font-mono">
                            <span className="font-semibold">{ln.entryNumber}</span>
                            <span className="text-slate-500 ms-1.5">({ln.reference})</span>
                          </td>
                          <td className="py-2.5 px-4">{ln.description}</td>
                          <td className="py-2.5 px-4 text-end font-mono tabular-nums">
                            {ln.debit > 0 ? formatMoney(ln.debit, currency) : "—"}
                          </td>
                          <td className="py-2.5 px-4 text-end font-mono tabular-nums">
                            {ln.credit > 0 ? formatMoney(ln.credit, currency) : "—"}
                          </td>
                          <td className="py-2.5 px-4 text-end font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                            {formatMoney(ln.runningBalance, currency)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      {/* SUB-TAB 2: CUSTOMER PAYMENT PROOF SETTLEMENTS */}
      {subTab === "settlements" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "مراجعة واعتماد إشعارات سداد العملاء (الكريمي، جوالي، ون كاش، جيب، بنكي، نقدي)",
                "Verify & Settle Buyer Payment Proofs into Treasury Wallets"
              )}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "اعتماد السند يغذي حساب الخزينة/المحفظة المختارة مباشرة ويخفض ذمم العميل (1120).",
                "Approving a buyer proof debits the matching Treasury Wallet (1110–1115) and credits Client AR (1120)."
              )}
            </p>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl">
            {storeBuyerProofs.map((pp) => (
              <div
                key={pp.id}
                className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs"
              >
                <div className="space-y-1">
                  <p className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                    {pp.referenceCode} · {labelPaymentMethod(lang, pp.method)} ·{" "}
                    <span className="text-emerald-700 dark:text-emerald-400">
                      {formatMoney(pp.amount, pp.currency)}
                    </span>
                  </p>
                  <p className="text-slate-600 dark:text-slate-300">
                    {pp.payerName} · {tr(lang, "الحوالة:", "Ref:")}{" "}
                    <span className="font-mono">{pp.transferReference}</span>
                    {pp.orderNumber ? ` · ${pp.orderNumber}` : ""} ·{" "}
                    <span className="font-mono">{formatDateDdMmYyyy(pp.createdAt)}</span>
                  </p>
                  {pp.notes && <p className="text-slate-500">{pp.notes}</p>}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {pp.status === "pending" ? (
                    <>
                      <input
                        type="text"
                        disabled={!canAccounting}
                        value={proofNotesMap[pp.id] || ""}
                        onChange={(e) =>
                          setProofNotesMap((prev) => ({ ...prev, [pp.id]: e.target.value }))
                        }
                        placeholder={tr(lang, "ملاحظة المراجعة...", "Audit note...")}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] disabled:opacity-50"
                      />
                      <button
                        type="button"
                        disabled={!canAccounting}
                        onClick={() =>
                          reviewPaymentProof(
                            pp.id,
                            "approved",
                            proofNotesMap[pp.id] || "طابق كشف المحفظة/البنك"
                          )
                        }
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold"
                      >
                        {!canAccounting && <Lock className="w-3 h-3" />}
                        <span>{tr(lang, "اعتماد وترحيل", "Approve & Post")}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canAccounting}
                        onClick={() =>
                          reviewPaymentProof(
                            pp.id,
                            "rejected",
                            proofNotesMap[pp.id] || "مرجع الحوالة غير مطابق"
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] disabled:opacity-45 disabled:cursor-not-allowed text-rose-600 dark:text-rose-400 font-semibold"
                      >
                        {tr(lang, "رفض", "Reject")}
                      </button>
                    </>
                  ) : (
                    <span className="font-semibold text-slate-600 dark:text-slate-300">
                      {pp.status === "approved"
                        ? tr(lang, "معتمد ومرحّل للخزينة", "Approved & Posted")
                        : tr(lang, "مرفوض", "Rejected")}
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => setPrintableProof(pp)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-slate-700 dark:text-slate-200 hover:border-emerald-600 font-semibold whitespace-nowrap"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>{tr(lang, "سند قبض", "Receipt")}</span>
                  </button>

                  <a
                    href={buildReceiptWhatsAppUrl({
                      lang,
                      store: activeStore,
                      targetPhone: null,
                      proof: pp,
                    })}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 font-semibold whitespace-nowrap"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>{tr(lang, "إرسال عبر واتساب", "Send via WhatsApp")}</span>
                  </a>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* SUB-TAB 3: BALANCED DOUBLE-ENTRY JOURNAL LEDGER */}
      {subTab === "journals" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
            {tr(
              lang,
              "دفتر قيود اليومية المزدوجة المتوازنة (Balanced Double-Entry Ledger)",
              "Balanced Double-Entry General Journal"
            )}
          </h2>

          <div className="space-y-4">
            {storeJournals.map((jrn) => {
              const totalDebit = jrn.lines.reduce((s, l) => s + l.debit, 0);
              const totalCredit = jrn.lines.reduce((s, l) => s + l.credit, 0);
              const isBalanced = Math.abs(totalDebit - totalCredit) < 0.01;
              return (
                <div
                  key={jrn.id}
                  className="rounded-xl border border-slate-200 dark:border-[#1c382f] overflow-hidden text-xs"
                >
                  <div className="px-4 py-3 bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                        {jrn.entryNumber}
                      </span>
                      <span className="text-slate-400 mx-2">·</span>
                      <span className="font-semibold">
                        {tr(lang, jrn.descriptionAr, jrn.descriptionEn)}
                      </span>
                    </div>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {formatDateDdMmYyyy(jrn.date)} · Ref: {jrn.reference}
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                  <table className="w-full min-w-[440px]">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-[#1c382f] text-slate-500">
                        <th className="py-2 px-4 text-start font-semibold">
                          {tr(lang, "كود الحساب", "Acct")}
                        </th>
                        <th className="py-2 px-4 text-start font-semibold">
                          {tr(lang, "اسم الحساب", "Account Title")}
                        </th>
                        <th className="py-2 px-4 text-end font-semibold">
                          {tr(lang, "مدين (Debit)", "Debit")}
                        </th>
                        <th className="py-2 px-4 text-end font-semibold">
                          {tr(lang, "دائن (Credit)", "Credit")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#162d26]">
                      {jrn.lines.map((line, idx) => (
                        <tr key={idx}>
                          <td className="py-2 px-4 font-mono">{line.accountCode}</td>
                          <td className="py-2 px-4">
                            {tr(lang, line.accountNameAr, line.accountNameEn)}
                          </td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums">
                            {line.debit > 0 ? formatMoney(line.debit, jrn.currency) : "—"}
                          </td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums">
                            {line.credit > 0 ? formatMoney(line.credit, jrn.currency) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-50/70 dark:bg-[#0e221c]/60 border-t border-slate-200 dark:border-[#1c382f] font-mono font-bold tabular-nums">
                      <tr>
                        <td colSpan={2} className="py-2 px-4 text-emerald-700 dark:text-emerald-400">
                          {isBalanced
                            ? tr(
                                lang,
                                "قيد متوازن (المدين = الدائن)",
                                "Balanced Entry (Debit = Credit)"
                              )
                            : tr(lang, "غير متوازن", "Unbalanced")}
                        </td>
                        <td className="py-2 px-4 text-end">
                          {formatMoney(totalDebit, jrn.currency)}
                        </td>
                        <td className="py-2 px-4 text-end">
                          {formatMoney(totalCredit, jrn.currency)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* MODAL 1: CSV Preview & Download */}
      {csvPreviewOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                  {tr(lang, "معاينة وتنزيل ملف CSV —", "CSV Export Preview —")}{" "}
                  {reportTitleLabel()}
                </h3>
                <p className="text-slate-500 font-mono mt-0.5">
                  spmp-{activeStore.slug}-{reportKind}.csv
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCsvPreviewOpen(false)}
                className="p-1 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <textarea
              readOnly
              rows={11}
              value={currentReportCsv}
              className="w-full p-3.5 font-mono text-[11px] rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#081511] text-slate-800 dark:text-emerald-100"
            />

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCsvPreviewOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
              >
                {tr(lang, "إغلاق", "Close")}
              </button>
              <button
                type="button"
                onClick={handleDownloadCsv}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
              >
                <Download className="w-4 h-4" />
                <span>{tr(lang, "تنزيل ملف CSV", "Download .CSV File")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: Clean Printable Financial Report Sheet */}
      {printReportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-xl bg-white text-slate-900 border border-slate-300 p-8 space-y-6 my-8 text-xs">
            <div className="no-print flex items-center justify-between pb-4 border-b border-slate-200">
              <span className="font-semibold text-slate-500">
                {tr(lang, "نسخة رسمية قابلة للطباعة", "Official Printable Financial Statement")}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{tr(lang, "طباعة التقرير", "Print Statement")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrintReportOpen(false)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h2 className="text-xl font-bold">
                  {tr(lang, activeStore.nameAr, activeStore.nameEn)}
                </h2>
                <p className="text-slate-600 mt-0.5">{reportTitleLabel()}</p>
              </div>
              <div className="text-end font-mono space-y-0.5">
                <p>
                  {tr(lang, "التاريخ:", "Date:")}{" "}
                  {formatDateDdMmYyyy(new Date().toISOString().slice(0, 10))}
                </p>
                <p>
                  {tr(lang, "التحديث:", "Refreshed:")} {lastRefreshed}
                </p>
                <p>
                  {tr(lang, "العملة:", "Currency:")} {currency}
                </p>
              </div>
            </div>

            <pre className="p-4 rounded-lg bg-slate-50 border border-slate-200 font-mono text-[11px] whitespace-pre-wrap overflow-x-auto">
              {currentReportCsv}
            </pre>
          </div>
        </div>
      )}

      <BrandedPrintModal
        lang={lang}
        store={activeStore}
        branding={storeBranding}
        document={printableProof ? { kind: "receipt", proof: printableProof } : null}
        whatsappHref={
          printableProof
            ? buildReceiptWhatsAppUrl({
                lang,
                store: activeStore,
                targetPhone: null,
                proof: printableProof,
              })
            : "https://wa.me/"
        }
        onClose={() => setPrintableProof(null)}
      />
    </div>
  );
};
