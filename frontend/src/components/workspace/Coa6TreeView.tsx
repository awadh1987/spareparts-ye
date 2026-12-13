import React, { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FolderTree,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { GlAccountCategory } from "../../types/spmp.ts";
import { computeCoa6Rollup, type Coa6RolledNode } from "../../utils/coa6Engine.ts";
import { formatMoney, tr } from "../../utils/formatters.ts";
import { RbacReadOnlyBanner } from "./RbacLockBadge.tsx";

interface Coa6TreeViewProps {
  onDrilldownAccount?: (accountCode: string) => void;
}

export const Coa6TreeView: React.FC<Coa6TreeViewProps> = ({ onDrilldownAccount }) => {
  const {
    state,
    lang,
    activeStore,
    canCurrentRole,
    addCoa6Account,
  } = useSpmp();

  const canAccounting = canCurrentRole("manage_treasury_accounting");

  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | GlAccountCategory>("all");
  const [collapsedCodes, setCollapsedCodes] = useState<Record<string, boolean>>({});
  const [addModalOpen, setAddModalOpen] = useState(false);

  // Add Account Modal Form State
  const [parentCode, setParentCode] = useState<string>("112110");
  const [newCode, setNewCode] = useState<string>("112125");
  const [newNameAr, setNewNameAr] = useState<string>("");
  const [newNameEn, setNewNameEn] = useState<string>("");
  const [isPostable, setIsPostable] = useState<boolean>(true);

  const storeNodes = useMemo(
    () =>
      (state.coa6Nodes || [])
        .filter((n) => n.storeSlug === activeStore.slug)
        .sort((a, b) => a.code.localeCompare(b.code)),
    [state.coa6Nodes, activeStore.slug]
  );

  const storeJournals = useMemo(
    () => state.journals.filter((j) => j.storeSlug === activeStore.slug),
    [state.journals, activeStore.slug]
  );

  const storeClients = useMemo(
    () => (state.workshopClients || []).filter((c) => c.storeSlug === activeStore.slug),
    [state.workshopClients, activeStore.slug]
  );

  const storeVendors = useMemo(
    () => state.vendors.filter((v) => v.storeSlug === activeStore.slug),
    [state.vendors, activeStore.slug]
  );

  const rollup = useMemo(
    () => computeCoa6Rollup(storeNodes, storeJournals, storeClients, storeVendors),
    [storeNodes, storeJournals, storeClients, storeVendors]
  );

  const nodeByCode = useMemo(() => {
    const map = new Map<string, Coa6RolledNode>();
    for (const n of rollup.rolledNodes) {
      map.set(n.code, n);
    }
    return map;
  }, [rollup.rolledNodes]);

  const headerParentCandidates = useMemo(
    () => rollup.rolledNodes.filter((n) => (!n.isPostable || n.isControlAccount) && n.generation < 6),
    [rollup.rolledNodes]
  );

  const visibleNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rollup.rolledNodes.filter((node) => {
      if (categoryFilter !== "all" && node.category !== categoryFilter) {
        return false;
      }
      if (q) {
        return (
          node.code.toLowerCase().includes(q) ||
          node.nameAr.toLowerCase().includes(q) ||
          node.nameEn.toLowerCase().includes(q)
        );
      }
      // Check if any ancestor is collapsed
      let currParent = node.parentCode;
      while (currParent) {
        if (collapsedCodes[currParent]) return false;
        currParent = nodeByCode.get(currParent)?.parentCode || null;
      }
      return true;
    });
  }, [rollup.rolledNodes, categoryFilter, searchQuery, collapsedCodes, nodeByCode]);

  const toggleCollapse = (code: string) => {
    setCollapsedCodes((prev) => ({
      ...prev,
      [code]: !prev[code],
    }));
  };

  const expandAll = () => setCollapsedCodes({});

  const collapseToGen2 = () => {
    const next: Record<string, boolean> = {};
    for (const n of rollup.rolledNodes) {
      if (n.childrenCount > 0 && n.generation >= 2) {
        next[n.code] = true;
      }
    }
    setCollapsedCodes(next);
  };

  const handleParentChange = (nextParentCode: string) => {
    setParentCode(nextParentCode);
    const parent = nodeByCode.get(nextParentCode);
    if (!parent) return;
    const nextGen = Math.min(6, parent.generation + 1);
    setIsPostable(nextGen === 6);
    // Suggest next 6-digit code under this parent prefix
    const siblings = storeNodes.filter((n) => n.parentCode === nextParentCode);
    if (siblings.length > 0) {
      const maxCode = siblings.reduce(
        (acc, s) => Math.max(acc, Number(s.code) || 0),
        0
      );
      if (maxCode > 0) {
        setNewCode(String(maxCode + 1).padStart(6, "0"));
      }
    }
  };

  const handleAddAccountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAccounting || !newCode.trim() || !newNameAr.trim()) return;
    const parent = nodeByCode.get(parentCode) || null;
    const generation = (parent ? Math.min(6, parent.generation + 1) : 1) as
      | 1
      | 2
      | 3
      | 4
      | 5
      | 6;
    const category: GlAccountCategory = parent ? parent.category : "asset";
    const nature: "debit" | "credit" = parent ? parent.nature : "debit";

    const ok = await addCoa6Account({
      storeSlug: activeStore.slug,
      code: newCode.trim(),
      parentCode: parent ? parent.code : null,
      generation,
      nameAr: newNameAr.trim(),
      nameEn: newNameEn.trim() || newNameAr.trim(),
      category,
      nature,
      isPostable: generation === 6 ? true : isPostable,
    });

    if (ok) {
      setAddModalOpen(false);
      setNewNameAr("");
      setNewNameEn("");
    }
  };

  const labelCategory = (cat: GlAccountCategory) => {
    const map: Record<GlAccountCategory, { ar: string; en: string }> = {
      asset: { ar: "أصول", en: "Asset" },
      liability: { ar: "التزامات", en: "Liability" },
      equity: { ar: "ملكية", en: "Equity" },
      revenue: { ar: "إيرادات", en: "Revenue" },
      cogs: { ar: "تكلفة مبيعات", en: "COGS" },
      expense: { ar: "مصروفات", en: "Expense" },
    };
    return map[cat][lang];
  };

  const ExpandChevron = lang === "ar" ? ChevronLeft : ChevronRight;

  return (
    <div className="space-y-5">
      <RbacReadOnlyBanner permission="manage_treasury_accounting" />

      {/* Top COA-6 Equilibrium & Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(lang, "توازن شجرة الحسابات (6 أجيال)", "6-Tier COA Equilibrium")}
          </p>
          <p className="mt-1 font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400 tabular-nums flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>{rollup.isBalanced ? "Σ DR = Σ CR" : "UNBALANCED"}</span>
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {tr(
              lang,
              `${storeNodes.length} حساب مسجل (ج1 إلى ج6)`,
              `${storeNodes.length} accounts across Gen 1–6`
            )}
          </p>
        </div>

        <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(lang, "إجمالي المدين المرحّل (Σ DR)", "Total Rolled Debits (Σ DR)")}
          </p>
          <p className="mt-1 font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {formatMoney(rollup.totalLeafDebit, activeStore.defaultCurrency)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {tr(lang, "شامل الأرصدة الافتتاحية والقيود", "Includes opening balances & posted GL")}
          </p>
        </div>

        <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(lang, "إجمالي الدائن المرحّل (Σ CR)", "Total Rolled Credits (Σ CR)")}
          </p>
          <p className="mt-1 font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {formatMoney(rollup.totalLeafCredit, activeStore.defaultCurrency)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {tr(lang, "مطابقة القيد المزدوج اللحظية", "Real-time double-entry parity")}
          </p>
        </div>

        <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(lang, "دفاتر العملاء والموردين الفرعية (ج6)", "Customer & Vendor Sub-Ledgers (G6)")}
          </p>
          <p className="mt-1 font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {storeClients.length} / {storeVendors.length}
          </p>
          <p className="text-[11px] font-mono text-slate-500 mt-1">
            1121xxxx (AR) · 2111xxxx (AP)
          </p>
        </div>
      </div>

      {/* Main COA-6 Hierarchical Tree Card */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-0.5">
            <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-2">
              <FolderTree className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>
                {tr(
                  lang,
                  "شجرة الحسابات المؤسسية — 6 أجيال (COA-6 & Sub-Ledgers)",
                  "6-Generation Chart of Accounts & Partner Sub-Ledgers"
                )}
              </span>
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(
                lang,
                "الأجيال 1–5 حسابات تجميعية رئيسية، والجيل السادس (ج6) حسابات فرعية قابلة للترحيل للخزائن والمخزون والعملاء والموردين.",
                "Generations 1–5 aggregate rollups automatically; Generation 6 leaf accounts accept direct GL postings and workshop/vendor sub-ledgers."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={expandAll}
              className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold whitespace-nowrap shrink-0"
            >
              {tr(lang, "توسيع الكل", "Expand All")}
            </button>
            <button
              type="button"
              onClick={collapseToGen2}
              className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold whitespace-nowrap shrink-0"
            >
              {tr(lang, "طي الفروع", "Collapse Branches")}
            </button>
            <button
              type="button"
              disabled={!canAccounting}
              onClick={() => setAddModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              {!canAccounting ? <Lock className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{tr(lang, "+ حساب فرعي جديد", "+ New Sub-Account")}</span>
            </button>
          </div>
        </div>

        {/* Search & Category Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tr(
                lang,
                "بحث برقم الحساب (مثلاً 112111) أو اسم الحساب...",
                "Search 6-digit account code or name..."
              )}
              className="w-full ps-8 pe-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] text-xs">
            {(
              [
                ["all", "الكل (1–6)", "All"],
                ["asset", "100000 الأصول", "100000 Assets"],
                ["liability", "200000 الخصوم", "200000 Liab."],
                ["equity", "300000 الملكية", "300000 Equity"],
                ["revenue", "400000 الإيرادات", "400000 Rev."],
                ["cogs", "500000 التكلفة", "500000 COGS"],
                ["expense", "600000 المصروفات", "600000 Exp."],
              ] as const
            ).map(([key, ar, en]) => (
              <button
                key={key}
                type="button"
                onClick={() => setCategoryFilter(key)}
                className={`px-2.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  categoryFilter === key
                    ? "bg-emerald-600 text-white"
                    : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                {tr(lang, ar, en)}
              </button>
            ))}
          </div>
        </div>

        {/* COA-6 Tree Table */}
        <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] text-slate-600 dark:text-slate-300">
              <tr>
                <th className="py-3 px-3.5 text-start font-semibold whitespace-nowrap">
                  {tr(lang, "رمز الحساب", "Code")}
                </th>
                <th className="py-3 px-3.5 text-start font-semibold">
                  {tr(lang, "بيان الحساب والهيكل الهرمي", "Account Hierarchy & Name")}
                </th>
                <th className="py-3 px-3 text-center font-semibold whitespace-nowrap">
                  {tr(lang, "الجيل / النوع", "Gen / Mode")}
                </th>
                <th className="py-3 px-3.5 text-end font-semibold whitespace-nowrap">
                  {tr(lang, "إجمالي مدين (DR)", "Rolled Debit")}
                </th>
                <th className="py-3 px-3.5 text-end font-semibold whitespace-nowrap">
                  {tr(lang, "إجمالي دائن (CR)", "Rolled Credit")}
                </th>
                <th className="py-3 px-3.5 text-end font-semibold whitespace-nowrap">
                  {tr(lang, "صافي الرصيد", "Net Balance")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
              {visibleNodes.map((node) => {
                const isHeader = !node.isPostable;
                const isCollapsed = Boolean(collapsedCodes[node.code]);
                const indentClass =
                  node.generation === 1
                    ? "ps-0"
                    : node.generation === 2
                      ? "ps-3"
                      : node.generation === 3
                        ? "ps-6"
                        : node.generation === 4
                          ? "ps-9"
                          : node.generation === 5
                            ? "ps-12"
                            : "ps-16";

                return (
                  <tr
                    key={node.id}
                    onClick={() => {
                      if (onDrilldownAccount) {
                        onDrilldownAccount(node.code);
                      }
                    }}
                    title={
                      onDrilldownAccount
                        ? tr(lang, "اضغط لفتح دفتر الأستاذ التفصيلي لهذا الحساب", "Click to open Account Ledger Drill-Down")
                        : undefined
                    }
                    className={`${onDrilldownAccount ? "cursor-pointer " : ""}${
                      node.generation === 1
                        ? "bg-slate-100/80 dark:bg-[#0f261f] font-bold hover:bg-emerald-50/40"
                        : isHeader
                          ? "bg-slate-50/50 dark:bg-[#0c1e18]/70 font-semibold hover:bg-emerald-50/40"
                          : "hover:bg-emerald-50/50 dark:hover:bg-[#0e221c]/60"
                    }`}
                  >
                    <td className="py-2.5 px-3.5 font-mono tabular-nums whitespace-nowrap text-slate-900 dark:text-emerald-100">
                      <bdi dir="ltr" className={onDrilldownAccount ? "text-emerald-700 dark:text-emerald-400 underline decoration-dotted" : ""}>
                        {node.code}
                      </bdi>
                    </td>
                    <td className="py-2.5 px-3.5">
                      <div className={`flex items-center gap-1.5 ${indentClass}`}>
                        {node.childrenCount > 0 ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleCollapse(node.code);
                            }}
                            aria-label={tr(lang, "طي أو توسيع", "Toggle children")}
                            className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-[#19382e] text-slate-500 shrink-0"
                          >
                            {isCollapsed ? (
                              <ExpandChevron className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        ) : (
                          <span className="w-4 shrink-0 text-center text-slate-400 font-mono">
                            └
                          </span>
                        )}
                        <span
                          className={
                            isHeader
                              ? "text-slate-900 dark:text-emerald-50"
                              : "text-slate-700 dark:text-slate-200"
                          }
                        >
                          {tr(lang, node.nameAr, node.nameEn)}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-center whitespace-nowrap text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-mono">
                        {tr(lang, `ج${node.generation}`, `G${node.generation}`)}
                      </span>
                      {" · "}
                      <span>{labelCategory(node.category)}</span>
                      {" · "}
                      <span
                        className={
                          node.isControlAccount
                            ? "text-amber-700 dark:text-amber-400 font-semibold"
                            : node.isPostable
                              ? "text-emerald-700 dark:text-emerald-400 font-semibold"
                              : "text-slate-500"
                        }
                      >
                        {node.isControlAccount
                          ? tr(lang, "مراقبة (آلي فقط)", "Control (Auto Only)")
                          : node.isPostable
                            ? tr(lang, "فرعي يرحّل", "Postable")
                            : tr(lang, "تجميعي", "Header")}
                      </span>
                    </td>
                    <td className="py-2.5 px-3.5 text-end font-mono tabular-nums whitespace-nowrap">
                      {node.rolledDebit > 0
                        ? formatMoney(node.rolledDebit, activeStore.defaultCurrency)
                        : "—"}
                    </td>
                    <td className="py-2.5 px-3.5 text-end font-mono tabular-nums whitespace-nowrap">
                      {node.rolledCredit > 0
                        ? formatMoney(node.rolledCredit, activeStore.defaultCurrency)
                        : "—"}
                    </td>
                    <td className="py-2.5 px-3.5 text-end font-mono tabular-nums whitespace-nowrap font-semibold text-slate-900 dark:text-emerald-50">
                      {formatMoney(node.netBalance, activeStore.defaultCurrency)}{" "}
                      <span className="text-[10px] text-slate-400 uppercase">
                        {node.nature === "debit" ? "DR" : "CR"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* + New COA-6 Sub-Account Modal */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "إضافة حساب جديد في شجرة الحسابات (COA-6)",
                  "Add Account to 6-Tier Chart of Accounts"
                )}
              </h3>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAddAccountSubmit} className="space-y-3">
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الحساب الأب (الأجيال 1 إلى 5) *", "Parent Header Account (Gen 1–5) *")}
                </label>
                <select
                  value={parentCode}
                  onChange={(e) => handleParentChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  {headerParentCandidates.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.code} — {tr(lang, p.nameAr, p.nameEn)} (G{p.generation})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "رمز الحساب المكوّن من 6 أرقام *", "6-Digit Account Code *")}
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  maxLength={8}
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value.replace(/[^0-9]/g, ""))}
                  placeholder="112125"
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم الحساب (عربي) *", "Account Name (Arabic) *")}
                </label>
                <input
                  type="text"
                  required
                  value={newNameAr}
                  onChange={(e) => setNewNameAr(e.target.value)}
                  placeholder="ذمة العميل: ورشة النخبة الهندسية"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم الحساب (English)", "Account Name (English)")}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={newNameEn}
                  onChange={(e) => setNewNameEn(e.target.value)}
                  placeholder="Customer AR: Al-Nukhba Engineering Workshop"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "إضافة واعتماد الحساب", "Create Account")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
