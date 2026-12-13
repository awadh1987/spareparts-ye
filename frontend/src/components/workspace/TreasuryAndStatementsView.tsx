import React, { useMemo, useState } from "react";
import {
  ArrowLeftRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Lock,
  MessageCircle,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Send,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { BrandedPrintModal } from "../BrandedPrintModal.tsx";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { Currency, OrderRecord, PaymentMethod, PaymentProofRecord } from "../../types/spmp.ts";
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
import { TreasuryTaxAndClosingTabs } from "./TreasuryTaxAndClosingTabs.tsx";

type TreasurySubTab =
  | "statements"
  | "settlements"
  | "journals"
  | "banking_pdc_petty"
  | "tax_vat_wht"
  | "fiscal_closing";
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
    currentUser,
    canCurrentRole,
    reviewPaymentProof,
    transferBetweenTreasury,
    createManualJournal,
    submitManualJournal,
    approveManualJournal,
    rejectManualJournal,
    reverseManualJournal,
    showToast,
  } = useSpmp();

  const canAccounting = canCurrentRole("manage_treasury_accounting");

  const [subTab, setSubTab] = useState<TreasurySubTab>("statements");
  const [reportKind, setReportKind] = useState<FinancialReportKind>("trial_balance");
  const [lastRefreshed, setLastRefreshed] = useState<string>(() =>
    formatDateTimeDdMmYyyy()
  );

  // Manual Journal Entry Studio state
  const [journalStatusFilter, setJournalStatusFilter] = useState<
    "all" | "posted" | "pending_approval" | "draft" | "rejected"
  >("all");
  const [manualFormOpen, setManualFormOpen] = useState<boolean>(false);
  const [mjDate, setMjDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [mjCurrency, setMjCurrency] = useState<Currency>(activeStore.defaultCurrency);
  const [mjDescription, setMjDescription] = useState<string>("");
  const [mjCounterpartyType, setMjCounterpartyType] = useState<"" | "client" | "vendor">("");
  const [mjCounterpartyRef, setMjCounterpartyRef] = useState<string>("");
  const [mjLines, setMjLines] = useState<
    Array<{ accountCode: string; debit: string; credit: string; description: string }>
  >([
    { accountCode: "111111", debit: "", credit: "", description: "" },
    { accountCode: "411111", debit: "", credit: "", description: "" },
  ]);
  const [mjError, setMjError] = useState<string>("");
  const [mjBusy, setMjBusy] = useState<boolean>(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [rejectReasonById, setRejectReasonById] = useState<Record<string, string>>({});
  const [reverseOpenId, setReverseOpenId] = useState<string | null>(null);
  const [reverseDate, setReverseDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [reverseReason, setReverseReason] = useState<string>("");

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

  const allStoreJournals = useMemo(
    () => state.journals.filter((j) => j.storeSlug === activeStore.slug),
    [state.journals, activeStore.slug]
  );

  const storeJournals = useMemo(
    () => allStoreJournals.filter((j) => j.status === "posted"),
    [allStoreJournals]
  );

  const storeCoaNodes = useMemo(
    () =>
      (state.coa6Nodes || [])
        .filter((n) => n.storeSlug === activeStore.slug)
        .sort((a, b) => a.code.localeCompare(b.code)),
    [state.coa6Nodes, activeStore.slug]
  );

  const filteredJournals = useMemo(
    () =>
      journalStatusFilter === "all"
        ? allStoreJournals
        : allStoreJournals.filter((j) => j.status === journalStatusFilter),
    [allStoreJournals, journalStatusFilter]
  );

  const selectableAccountOptions = useMemo(() => {
    if (storeCoaNodes.length > 0) {
      return storeCoaNodes.map((n) => ({
        id: n.id,
        code: n.code,
        nameAr: n.nameAr,
        nameEn: n.nameEn,
        isPostable: n.isPostable,
        isControlAccount: Boolean(n.isControlAccount),
        disabled: !n.isPostable || Boolean(n.isControlAccount),
      }));
    }
    return STANDARD_CHART_OF_ACCOUNTS.map((meta) => ({
      id: undefined,
      code: meta.code,
      nameAr: meta.nameAr,
      nameEn: meta.nameEn,
      isPostable: true,
      isControlAccount: Boolean(meta.isControlAccount),
      disabled: Boolean(meta.isControlAccount),
    }));
  }, [storeCoaNodes]);

  const mjTotals = useMemo(() => {
    const dr = mjLines.reduce((s, ln) => s + (Number(ln.debit) || 0), 0);
    const cr = mjLines.reduce((s, ln) => s + (Number(ln.credit) || 0), 0);
    const roundedDr = Math.round(dr * 100) / 100;
    const roundedCr = Math.round(cr * 100) / 100;
    return {
      debit: roundedDr,
      credit: roundedCr,
      isBalanced: roundedDr > 0 && Math.abs(roundedDr - roundedCr) < 0.005,
    };
  }, [mjLines]);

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
    for (const node of storeCoaNodes) {
      if (!node.isPostable) continue;
      if (!map.has(node.code)) {
        map.set(node.code, {
          code: node.code,
          nameAr: node.nameAr,
          nameEn: node.nameEn,
          debit: 0,
          credit: 0,
        });
      }
    }

    for (const jrn of storeJournals) {
      for (const line of jrn.lines) {
        const lineDr = line.baseDebit ?? line.debit;
        const lineCr = line.baseCredit ?? line.credit;
        const existing = map.get(line.accountCode);
        if (existing) {
          existing.debit = Math.round((existing.debit + lineDr) * 100) / 100;
          existing.credit = Math.round((existing.credit + lineCr) * 100) / 100;
        } else {
          map.set(line.accountCode, {
            code: line.accountCode,
            nameAr: line.accountNameAr,
            nameEn: line.accountNameEn,
            debit: lineDr,
            credit: lineCr,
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
    const targetPrefix = partnerScope === "client" ? "1121" : "2111";
    const legacyTarget = partnerScope === "client" ? "1120" : "2110";
    const matching = storeJournals
      .filter((j) => j.partnerType === partnerScope && j.partnerName === activePartnerName)
      .slice()
      .reverse();

    let running = 0;
    return matching.map((jrn) => {
      const relevantLines = jrn.lines.filter(
        (l) => l.accountCode.startsWith(targetPrefix) || l.accountCode === legacyTarget
      );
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
        `"Sales Revenue (411111)",${incomeStatementData.revenue},${currency}`,
        `"Cost of Goods Sold (511111)",-${incomeStatementData.cogs},${currency}`,
        `"Gross Profit",${incomeStatementData.grossProfit},${currency}`,
        `"Operating & Variance Expenses (611111)",-${incomeStatementData.expenses},${currency}`,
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
            {tr(lang, "دفتر اليومية المزدوجة", "Double-Entry Journal")} ({allStoreJournals.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("banking_pdc_petty")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
              subTab === "banking_pdc_petty"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "التسوية البنكية والشيكات والعهد", "Bank Recon, PDC & Petty Cash")}
          </button>
          <button
            type="button"
            onClick={() => setSubTab("tax_vat_wht")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
              subTab === "tax_vat_wht"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "ضريبة القيمة المضافة والاستقطاع", "VAT & WHT Returns")}
          </button>
          <button
            type="button"
            onClick={() => setSubTab("fiscal_closing")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
              subTab === "fiscal_closing"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "الفترات المالية والإقفال السنوي", "Fiscal Periods & Year-End Close")}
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
                        "411111 — إيرادات مبيعات قطع الغيار والمولدات",
                        "411111 — Spare Parts & Genset Sales Revenue"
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
                        "511111 — يُخصم: تكلفة البضاعة المباعة والمنصرفة (COGS)",
                        "511111 — Less: Cost of Goods Sold (COGS)"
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
                        "611111 — يُخصم: مصروفات التشغيل وتسويات فروقات المخزون",
                        "611111 — Less: Operating & Stock Variance Expenses"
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
                    {tr(lang, "كشف حساب عميل (AR 112100)", "Client Statement (AR 112100)")}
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
                    {tr(lang, "كشف حساب مورد (AP 211100)", "Vendor Statement (AP 211100)")}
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
                "اعتماد السند يغذي حساب الخزينة/المحفظة المختارة (111111–111215) ويخفض ذمم العميل (212000 / 112100).",
                "Approving a buyer proof debits the matching Treasury Wallet (111111–111215) and credits Customer Deposits/AR."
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

      {/* SUB-TAB 3: BALANCED DOUBLE-ENTRY JOURNAL LEDGER & MAKER-CHECKER STUDIO */}
      {subTab === "journals" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "دفتر قيود اليومية المزدوجة والرقابة المزدوجة (Maker-Checker GL)",
                  "Balanced Double-Entry Journal & Maker-Checker Workflow"
                )}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {tr(
                  lang,
                  "يُمنع الترحيل المباشر لحسابات المراقبة (112100/211100/114100/212000/213000) ولا يجوز لمقدّم القيد اعتماده (SoD).",
                  "Direct manual posting to control accounts is locked; Maker-Checker SoD prevents self-approval."
                )}
              </p>
            </div>
            <button
              type="button"
              disabled={!canAccounting}
              onClick={() => {
                setMjError("");
                setManualFormOpen((prev) => !prev);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold"
            >
              {!canAccounting ? <Lock className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{tr(lang, "+ قيد يومية يدوي جديد", "+ New Manual Journal")}</span>
            </button>
          </div>

          {manualFormOpen && canAccounting && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/50 bg-emerald-50/40 dark:bg-[#0e221c] p-5 space-y-4 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sm text-slate-900 dark:text-emerald-50">
                  {tr(lang, "إنشاء قيد يومية يدوي متوازن (COA-6)", "Create Balanced Manual Journal Entry (COA-6)")}
                </h3>
                <button
                  type="button"
                  onClick={() => setManualFormOpen(false)}
                  className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {mjError && (
                <div className="p-3 rounded-lg border border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 font-semibold">
                  {mjError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold mb-1">{tr(lang, "تاريخ القيد *", "Entry Date *")}</label>
                  <input
                    type="date"
                    value={mjDate}
                    onChange={(e) => setMjDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">{tr(lang, "العملة *", "Currency *")}</label>
                  <select
                    value={mjCurrency}
                    onChange={(e) => setMjCurrency(e.target.value as Currency)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
                  >
                    <option value="YER">YER</option>
                    <option value="USD">USD</option>
                    <option value="SAR">SAR</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">{tr(lang, "نوع الطرف (اختياري)", "Counterparty Type")}</label>
                  <select
                    value={mjCounterpartyType}
                    onChange={(e) => setMjCounterpartyType(e.target.value as "" | "client" | "vendor")}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                  >
                    <option value="">{tr(lang, "— بدون طرف —", "— None —")}</option>
                    <option value="client">{tr(lang, "عميل (Client)", "Client")}</option>
                    <option value="vendor">{tr(lang, "مورد (Vendor)", "Vendor")}</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">{tr(lang, "مرجع الطرف", "Counterparty Ref")}</label>
                  <input
                    type="text"
                    disabled={!mjCounterpartyType}
                    value={mjCounterpartyRef}
                    onChange={(e) => setMjCounterpartyRef(e.target.value)}
                    placeholder={tr(lang, "معرف العميل أو المورد...", "Client or vendor ref...")}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] disabled:opacity-50"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold mb-1">{tr(lang, "بيان القيد *", "Journal Description *")}</label>
                <input
                  type="text"
                  value={mjDescription}
                  onChange={(e) => setMjDescription(e.target.value)}
                  placeholder={tr(lang, "مثال: إثبات مصروفات إيجار وتشغيل الفرع...", "e.g., Branch rent & utilities accrual...")}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{tr(lang, "سطور القيد المزدوج", "Double-Entry Lines")}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setMjLines((prev) => [
                        ...prev,
                        { accountCode: "611111", debit: "", credit: "", description: "" },
                      ])
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-semibold"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{tr(lang, "إضافة سطر", "Add Line")}</span>
                  </button>
                </div>

                {mjLines.map((ln, idx) => (
                  <div key={idx} className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
                    <div className="md:col-span-5">
                      <select
                        value={ln.accountCode}
                        onChange={(e) =>
                          setMjLines((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, accountCode: e.target.value } : row))
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
                      >
                        {selectableAccountOptions.map((opt) => (
                          <option key={opt.code} value={opt.code} disabled={opt.disabled}>
                            {opt.code} — {tr(lang, opt.nameAr, opt.nameEn)}
                            {opt.isControlAccount
                              ? ` [${tr(lang, "مراقبة مقفل", "CONTROL LOCKED")}]`
                              : !opt.isPostable
                                ? ` [${tr(lang, "تجميعي", "HEADER")}]`
                                : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="DR"
                        value={ln.debit}
                        onChange={(e) =>
                          setMjLines((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? { ...row, debit: e.target.value, credit: e.target.value ? "" : row.credit }
                                : row
                            )
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono text-end"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="CR"
                        value={ln.credit}
                        onChange={(e) =>
                          setMjLines((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? { ...row, credit: e.target.value, debit: e.target.value ? "" : row.debit }
                                : row
                            )
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono text-end"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <input
                        type="text"
                        placeholder={tr(lang, "شرح السطر", "Line note")}
                        value={ln.description}
                        onChange={(e) =>
                          setMjLines((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, description: e.target.value } : row))
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                      />
                    </div>
                    <div className="md:col-span-1 flex justify-end">
                      <button
                        type="button"
                        disabled={mjLines.length <= 2}
                        onClick={() => setMjLines((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-2 rounded-lg border border-slate-300 dark:border-[#214237] disabled:opacity-40 text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-emerald-200 dark:border-[#214237]">
                <div className="font-mono font-bold space-x-3 rtl:space-x-reverse">
                  <span>Σ DR: {formatMoney(mjTotals.debit, mjCurrency)}</span>
                  <span>Σ CR: {formatMoney(mjTotals.credit, mjCurrency)}</span>
                  <span className={mjTotals.isBalanced ? "text-emerald-700 dark:text-emerald-400" : "text-rose-600"}>
                    {mjTotals.isBalanced
                      ? tr(lang, "متوازن (Σ DR = Σ CR)", "Balanced")
                      : tr(lang, "غير متوازن", "Unbalanced")}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(["draft", "submit"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      disabled={mjBusy || !mjTotals.isBalanced || !mjDescription.trim()}
                      onClick={async () => {
                        setMjError("");
                        setMjBusy(true);
                        try {
                          await createManualJournal({
                            storeSlug: activeStore.slug,
                            entryDate: mjDate,
                            currency: mjCurrency,
                            description: mjDescription,
                            counterpartyType: mjCounterpartyType || undefined,
                            counterpartyRef: mjCounterpartyType ? mjCounterpartyRef : undefined,
                            mode,
                            lines: mjLines.map((ln) => ({
                              accountId: selectableAccountOptions.find((o) => o.code === ln.accountCode)?.id,
                              accountCode: ln.accountCode,
                              debit: Number(ln.debit) || 0,
                              credit: Number(ln.credit) || 0,
                              description: ln.description,
                            })),
                          });
                          setManualFormOpen(false);
                          setMjDescription("");
                          setMjCounterpartyRef("");
                          setMjLines([
                            { accountCode: "111111", debit: "", credit: "", description: "" },
                            { accountCode: "411111", debit: "", credit: "", description: "" },
                          ]);
                          setLastRefreshed(formatDateTimeDdMmYyyy());
                        } catch (err) {
                          setMjError(err instanceof Error ? err.message : "Failed to save journal entry");
                        } finally {
                          setMjBusy(false);
                        }
                      }}
                      className={
                        mode === "draft"
                          ? "px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-semibold disabled:opacity-45"
                          : "inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-45"
                      }
                    >
                      {mode === "submit" && <Send className="w-3.5 h-3.5" />}
                      <span>
                        {mode === "draft"
                          ? tr(lang, "حفظ كمسودة", "Save Draft")
                          : tr(lang, "تقديم للاعتماد", "Submit for Approval")}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Status Filter Strip */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(
              [
                ["all", "الكل", "All"],
                ["posted", "مرحّل", "Posted"],
                ["pending_approval", "بانتظار الاعتماد", "Pending Approval"],
                ["draft", "مسودة", "Draft"],
                ["rejected", "مرفوض", "Rejected"],
              ] as const
            ).map(([statusKey, arLabel, enLabel]) => (
              <button
                key={statusKey}
                type="button"
                onClick={() => setJournalStatusFilter(statusKey)}
                className={`px-3 py-1.5 rounded-lg font-semibold ${
                  journalStatusFilter === statusKey
                    ? "bg-emerald-600 text-white"
                    : "bg-slate-100 dark:bg-[#0e221c] text-slate-600 dark:text-slate-300"
                }`}
              >
                {tr(lang, arLabel, enLabel)} (
                {statusKey === "all"
                  ? allStoreJournals.length
                  : allStoreJournals.filter((j) => j.status === statusKey).length}
                )
              </button>
            ))}
          </div>

          <div className="space-y-4">
            {filteredJournals.map((jrn) => {
              const totalDebit = jrn.lines.reduce((s, l) => s + l.debit, 0);
              const totalCredit = jrn.lines.reduce((s, l) => s + l.credit, 0);
              const isBalanced = totalDebit > 0 && Math.abs(totalDebit - totalCredit) < 0.01;
              const isSameMaker =
                Boolean(currentUser?.actorId) &&
                Boolean(jrn.submittedBy) &&
                currentUser?.actorId === jrn.submittedBy;
              const busy = actionBusyId === jrn.id;

              return (
                <div
                  key={jrn.id}
                  className="rounded-xl border border-slate-200 dark:border-[#1c382f] overflow-hidden text-xs"
                >
                  <div className="px-4 py-3 bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                        {jrn.entryNumber}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          jrn.status === "posted"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : jrn.status === "pending_approval"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                              : jrn.status === "rejected"
                                ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                                : "bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200"
                        }`}
                      >
                        {jrn.status}
                      </span>
                      <span className="font-semibold">
                        {tr(lang, jrn.descriptionAr, jrn.descriptionEn)}
                      </span>
                    </div>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {formatDateDdMmYyyy(jrn.date)} · Ref: {jrn.reference}
                    </span>
                  </div>

                  {/* Maker-Checker Governance Action Strip */}
                  {(jrn.submittedBy || jrn.approvedBy || jrn.rejectionReason || canAccounting) && (
                    <div className="px-4 py-2 bg-slate-50/50 dark:bg-[#0c1d17] border-b border-slate-200 dark:border-[#1c382f] flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300 font-mono">
                        {jrn.createdBy && <span>Maker: {jrn.createdBy}</span>}
                        {jrn.submittedBy && <span>Submitted: {jrn.submittedBy}</span>}
                        {jrn.approvedBy && <span>Checker: {jrn.approvedBy}</span>}
                        {jrn.rejectionReason && (
                          <span className="text-rose-600 dark:text-rose-400">
                            Rejected: {jrn.rejectionReason}
                          </span>
                        )}
                      </div>

                      {canAccounting && (
                        <div className="flex flex-wrap items-center gap-2">
                          {jrn.status === "draft" && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={async () => {
                                setActionBusyId(jrn.id);
                                try {
                                  await submitManualJournal(activeStore.slug, jrn.id);
                                } finally {
                                  setActionBusyId(null);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-semibold disabled:opacity-45"
                            >
                              <Send className="w-3 h-3" />
                              <span>{tr(lang, "تقديم للاعتماد", "Submit")}</span>
                            </button>
                          )}

                          {jrn.status === "pending_approval" && (
                            <>
                              <button
                                type="button"
                                disabled={busy || isSameMaker}
                                title={
                                  isSameMaker
                                    ? tr(lang, "فصل المهام: لا يمكن لمقدّم القيد اعتماده", "SoD: Submitter cannot self-approve")
                                    : undefined
                                }
                                onClick={async () => {
                                  setActionBusyId(jrn.id);
                                  try {
                                    await approveManualJournal(activeStore.slug, jrn.id);
                                    setLastRefreshed(formatDateTimeDdMmYyyy());
                                  } finally {
                                    setActionBusyId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-45 disabled:cursor-not-allowed"
                              >
                                {isSameMaker ? <Lock className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                                <span>{tr(lang, "اعتماد وترحيل", "Approve & Post")}</span>
                              </button>
                              <input
                                type="text"
                                value={rejectReasonById[jrn.id] || ""}
                                onChange={(e) =>
                                  setRejectReasonById((prev) => ({ ...prev, [jrn.id]: e.target.value }))
                                }
                                placeholder={tr(lang, "سبب الرفض...", "Rejection reason...")}
                                className="px-2 py-1 rounded-md border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                              />
                              <button
                                type="button"
                                disabled={busy || !(rejectReasonById[jrn.id] || "").trim()}
                                onClick={async () => {
                                  setActionBusyId(jrn.id);
                                  try {
                                    await rejectManualJournal(
                                      activeStore.slug,
                                      jrn.id,
                                      rejectReasonById[jrn.id] || ""
                                    );
                                  } finally {
                                    setActionBusyId(null);
                                  }
                                }}
                                className="px-2.5 py-1 rounded-md border border-rose-300 text-rose-600 dark:text-rose-400 font-semibold disabled:opacity-45"
                              >
                                {tr(lang, "رفض", "Reject")}
                              </button>
                            </>
                          )}

                          {jrn.status === "posted" && !jrn.isReversed && !jrn.reversesEntryId && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setReverseOpenId((cur) => (cur === jrn.id ? null : jrn.id));
                                setReverseDate(new Date().toISOString().slice(0, 10));
                                setReverseReason("");
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 dark:border-[#214237] hover:border-rose-500 text-rose-600 dark:text-rose-400 font-semibold"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>{tr(lang, "عكس القيد", "Reverse Entry")}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {reverseOpenId === jrn.id && (
                    <div className="px-4 py-3 bg-rose-50/50 dark:bg-rose-950/20 border-b border-rose-200 dark:border-rose-900/40 flex flex-wrap items-center gap-2 text-xs">
                      <input
                        type="date"
                        value={reverseDate}
                        onChange={(e) => setReverseDate(e.target.value)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
                      />
                      <input
                        type="text"
                        value={reverseReason}
                        onChange={(e) => setReverseReason(e.target.value)}
                        placeholder={tr(lang, "سبب العكس (اختياري)...", "Reversal note (optional)...")}
                        className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setActionBusyId(jrn.id);
                          try {
                            await reverseManualJournal(
                              activeStore.slug,
                              jrn.id,
                              reverseDate,
                              reverseReason || undefined
                            );
                            setReverseOpenId(null);
                            setLastRefreshed(formatDateTimeDdMmYyyy());
                          } finally {
                            setActionBusyId(null);
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold"
                      >
                        {tr(lang, "تأكيد العكس", "Confirm Reversal")}
                      </button>
                    </div>
                  )}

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

      {(subTab === "banking_pdc_petty" ||
        subTab === "tax_vat_wht" ||
        subTab === "fiscal_closing") && <TreasuryTaxAndClosingTabs activeTab={subTab} />}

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
