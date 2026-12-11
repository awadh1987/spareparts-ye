import React, { useMemo, useState } from "react";
import {
  Check,
  Folder,
  FolderOpen,
  Lock,
  MessageCircle,
  Plus,
  Printer,
  Search,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import type { BrandedPrintDocument } from "../BrandedPrintModal.tsx";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { OrderRecord } from "../../types/spmp.ts";
import {
  formatDateDdMmYyyy,
  formatMoney,
  labelOrderStatus,
  tr,
} from "../../utils/formatters.ts";
import { buildOrderWhatsAppUrl } from "../../utils/whatsappShare.ts";
import { RbacReadOnlyBanner } from "./RbacLockBadge.tsx";

interface CustomersAndPortalDeskViewProps {
  onPrintDocument: (doc: BrandedPrintDocument) => void;
}

export const CustomersAndPortalDeskView: React.FC<CustomersAndPortalDeskViewProps> = ({
  onPrintDocument,
}) => {
  const {
    state,
    lang,
    activeStore,
    canCurrentRole,
    registerWorkshopClient,
    updateWorkshopClient,
    computeClientStatement,
    transitionOrderStatus,
  } = useSpmp();

  const canSales = canCurrentRole("manage_sales_rfqs");
  const canAccounting = canCurrentRole("manage_treasury_accounting");

  const [activeTab, setActiveTab] = useState<"customers" | "portal_folders">("customers");
  const [folderViewMode, setFolderViewMode] = useState<"folders" | "flat">("folders");
  const [searchText, setSearchText] = useState("");
  const [openFolderKeys, setOpenFolderKeys] = useState<Record<string, boolean>>({});
  const [editingCreditId, setEditingCreditId] = useState<string | null>(null);
  const [creditDraft, setCreditDraft] = useState<string>("");

  // Add Workshop Client Modal State
  const [addClientOpen, setAddClientOpen] = useState(false);
  const [clientNameAr, setClientNameAr] = useState("");
  const [clientNameEn, setClientNameEn] = useState("");
  const [contactPerson, setContactPerson] = useState("");
  const [clientPhone, setClientPhone] = useState("+967 77");
  const [clientCity, setClientCity] = useState(activeStore.cityAr);
  const [clientTaxCr, setClientTaxCr] = useState("");
  const [clientPin, setClientPin] = useState("2468");
  const [clientCreditLimit, setClientCreditLimit] = useState("1500000");
  const [clientOpeningBal, setClientOpeningBal] = useState("0");

  const storeClients = useMemo(
    () => (state.workshopClients || []).filter((c) => c.storeSlug === activeStore.slug),
    [state.workshopClients, activeStore.slug]
  );

  const filteredClients = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return storeClients;
    return storeClients.filter(
      (c) =>
        c.nameAr.toLowerCase().includes(q) ||
        c.nameEn.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        c.coaSubAccountCode.includes(q) ||
        c.phone.toLowerCase().includes(q)
    );
  }, [storeClients, searchText]);

  const storeOrders = useMemo(
    () => state.orders.filter((o) => o.storeSlug === activeStore.slug),
    [state.orders, activeStore.slug]
  );

  // Group Orders by Customer -> YYYY-MM Month Folder
  const customerOrderFolders = useMemo(() => {
    const byCustomer = new Map<
      string,
      {
        customerName: string;
        customerPhone: string;
        months: Map<string, OrderRecord[]>;
        totalAmount: number;
        orderCount: number;
      }
    >();

    const extractMonthKey = (raw: string): string => {
      const iso = raw.match(/^(\d{4})-(\d{2})/);
      if (iso) return `${iso[1]}-${iso[2]}`;
      const slash = raw.match(/(\d{2})\s*\/\s*(\d{2})\s*\/\s*(\d{4})/);
      if (slash) return `${slash[3]}-${slash[2]}`;
      return "2026-12";
    };

    for (const ord of storeOrders) {
      const key = ord.customerName.trim() || "عميل عام";
      if (!byCustomer.has(key)) {
        byCustomer.set(key, {
          customerName: key,
          customerPhone: ord.customerPhone,
          months: new Map(),
          totalAmount: 0,
          orderCount: 0,
        });
      }
      const entry = byCustomer.get(key)!;
      entry.totalAmount += ord.totalAmount;
      entry.orderCount += 1;
      const monthKey = extractMonthKey(ord.createdAt);
      const list = entry.months.get(monthKey) || [];
      list.push(ord);
      entry.months.set(monthKey, list);
    }

    return Array.from(byCustomer.values());
  }, [storeOrders]);

  const pendingClientsCount = storeClients.filter((c) => c.status === "pending").length;
  const submittedOrdersCount = storeOrders.filter((o) => o.status === "submitted").length;

  const handleCreateClient = (e: React.FormEvent) => {
    e.preventDefault();
    if ((!canSales && !canAccounting) || !clientNameAr.trim() || !clientPhone.trim()) return;
    const created = registerWorkshopClient({
      storeSlug: activeStore.slug,
      nameAr: clientNameAr.trim(),
      nameEn: clientNameEn.trim() || clientNameAr.trim(),
      contactPerson: contactPerson.trim() || clientNameAr.trim(),
      phone: clientPhone.trim(),
      cityAr: clientCity.trim() || activeStore.cityAr,
      taxOrCrNumber: clientTaxCr.trim() || undefined,
      pinCode: clientPin.trim() || "1234",
      creditLimit: Math.max(0, Number(clientCreditLimit) || 0),
      openingBalance: Math.max(0, Number(clientOpeningBal) || 0),
      autoActivate: true,
    });
    if (created) {
      setAddClientOpen(false);
      setClientNameAr("");
      setClientNameEn("");
      setContactPerson("");
      setClientTaxCr("");
    }
  };

  const toggleFolder = (key: string) => {
    setOpenFolderKeys((prev) => ({
      ...prev,
      [key]: prev[key] === undefined ? false : !prev[key],
    }));
  };

  return (
    <div className="space-y-5">
      <RbacReadOnlyBanner
        permission="manage_sales_rfqs"
        secondaryPermission="manage_treasury_accounting"
      />

      {/* Top Segmented Desk Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4">
        <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] text-xs">
          <button
            type="button"
            onClick={() => setActiveTab("customers")}
            className={`px-3.5 py-2 rounded-md font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === "customers"
                ? "bg-emerald-600 text-white"
                : "text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>
              {tr(
                lang,
                "دليل العملاء والورش والذمم (1121xx)",
                "Workshop Customers & AR Sub-Ledgers"
              )}
            </span>
            <span className="font-mono tabular-nums">({storeClients.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("portal_folders")}
            className={`px-3.5 py-2 rounded-md font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === "portal_folders"
                ? "bg-emerald-600 text-white"
                : "text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            }`}
          >
            <Folder className="w-3.5 h-3.5" />
            <span>
              {tr(
                lang,
                "طلبات بوابة العملاء ومجلدات الشهور",
                "Inbound Portal Orders & Month Folders"
              )}
            </span>
            <span className="font-mono tabular-nums">({storeOrders.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span>
            {tr(lang, "طلبات تسجيل معلقة:", "Pending Registrations:")}{" "}
            <strong className="font-mono text-amber-600 dark:text-amber-400">
              {pendingClientsCount}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {tr(lang, "طلبات شراء بانتظار التأكيد:", "Orders Awaiting Confirm:")}{" "}
            <strong className="font-mono text-emerald-700 dark:text-emerald-400">
              {submittedOrdersCount}
            </strong>
          </span>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: UNIFIED WORKSHOP CUSTOMERS & AR SUB-LEDGERS (COA-6 1121xx)         */}
      {/* ========================================================================= */}
      {activeTab === "customers" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "دليل عملاء الورش وحسابات الذمم المدينة الفرعية (COA-6 1121xx)",
                  "Unified Workshop Customer Directory & COA-6 AR Sub-Ledgers"
                )}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {tr(
                  lang,
                  "كل ورشة أو عميل معتمد يرتبط تلقائياً بحساب ذمة مدينة من الجيل السادس مع سقف ائتماني وكشف حساب تفصيلي مختوم بـ QR.",
                  "Every verified workshop links to a dedicated Generation-6 AR sub-account with credit-limit control and QR-stamped statements."
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder={tr(lang, "بحث باسم الورشة أو الجوال أو 1121xx...", "Search customer, phone, or 1121xx...")}
                  className="ps-8 pe-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <button
                type="button"
                disabled={!canSales && !canAccounting}
                onClick={() => setAddClientOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                {!canSales && !canAccounting ? (
                  <Lock className="w-3.5 h-3.5" />
                ) : (
                  <UserPlus className="w-3.5 h-3.5" />
                )}
                <span>{tr(lang, "+ إضافة عميل / ورشة", "+ Add Workshop Client")}</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="py-3 px-3.5 text-start font-semibold whitespace-nowrap">
                    {tr(lang, "الرمز / حساب ج6", "Code / COA-6")}
                  </th>
                  <th className="py-3 px-3.5 text-start font-semibold">
                    {tr(lang, "العميل / الورشة ومسؤول التواصل", "Workshop / Contact")}
                  </th>
                  <th className="py-3 px-3.5 text-end font-semibold whitespace-nowrap">
                    {tr(lang, "الحد الائتماني", "Credit Limit")}
                  </th>
                  <th className="py-3 px-3.5 text-end font-semibold whitespace-nowrap">
                    {tr(lang, "الرصيد المستحق", "Balance Due")}
                  </th>
                  <th className="py-3 px-3 text-center font-semibold whitespace-nowrap">
                    {tr(lang, "الحالة", "Status")}
                  </th>
                  <th className="py-3 px-3.5 text-end font-semibold whitespace-nowrap">
                    {tr(lang, "كشف الحساب والإجراءات", "Statement & Actions")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                {filteredClients.map((client) => {
                  const statement = computeClientStatement(client.id);
                  const isEditingCredit = editingCreditId === client.id;

                  return (
                    <tr
                      key={client.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-[#0e221c]/60"
                    >
                      <td className="py-3 px-3.5 font-mono tabular-nums whitespace-nowrap">
                        <div className="font-bold text-slate-900 dark:text-emerald-50">
                          {client.code}
                        </div>
                        <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                          AR {client.coaSubAccountCode}
                        </div>
                      </td>

                      <td className="py-3 px-3.5">
                        <div className="font-bold text-slate-900 dark:text-emerald-50">
                          {tr(lang, client.nameAr, client.nameEn)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {client.contactPerson} · {client.cityAr} ·{" "}
                          <bdi dir="ltr" className="font-mono">
                            {client.phone}
                          </bdi>
                        </div>
                      </td>

                      <td className="py-3 px-3.5 text-end font-mono tabular-nums whitespace-nowrap">
                        {isEditingCredit ? (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="number"
                              min={0}
                              value={creditDraft}
                              onChange={(e) => setCreditDraft(e.target.value)}
                              className="w-28 px-2 py-1 rounded border border-emerald-600 bg-white dark:bg-[#081511] text-end"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                updateWorkshopClient(client.id, {
                                  creditLimit: Math.max(0, Number(creditDraft) || 0),
                                });
                                setEditingCreditId(null);
                              }}
                              className="p-1 rounded bg-emerald-600 text-white"
                              title={tr(lang, "حفظ", "Save")}
                            >
                              <Check className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={!canSales && !canAccounting}
                            onClick={() => {
                              setEditingCreditId(client.id);
                              setCreditDraft(String(client.creditLimit));
                            }}
                            title={tr(lang, "انقر لتعديل الحد الائتماني", "Click to edit credit limit")}
                            className="hover:underline decoration-dotted"
                          >
                            {formatMoney(client.creditLimit, client.currency)}
                          </button>
                        )}
                      </td>

                      <td className="py-3 px-3.5 text-end font-mono tabular-nums whitespace-nowrap font-bold">
                        <span
                          className={
                            statement.balanceDue > client.creditLimit && client.creditLimit > 0
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-slate-900 dark:text-emerald-100"
                          }
                        >
                          {formatMoney(statement.balanceDue, client.currency)}
                        </span>
                      </td>

                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <span
                          className={
                            client.status === "active"
                              ? "text-emerald-700 dark:text-emerald-400 font-semibold"
                              : client.status === "pending"
                                ? "text-amber-600 dark:text-amber-400 font-semibold"
                                : "text-rose-600 dark:text-rose-400 font-semibold"
                          }
                        >
                          {client.status === "active"
                            ? tr(lang, "معتمد نشط", "Active")
                            : client.status === "pending"
                              ? tr(lang, "بانتظار الاعتماد", "Pending")
                              : tr(lang, "موقوف", "Suspended")}
                        </span>
                      </td>

                      <td className="py-3 px-3.5 text-end whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {client.status !== "active" ? (
                            <button
                              type="button"
                              disabled={!canSales && !canAccounting}
                              onClick={() =>
                                updateWorkshopClient(client.id, { status: "active" })
                              }
                              className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
                            >
                              {tr(lang, "اعتماد الحساب", "Approve")}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={!canSales && !canAccounting}
                              onClick={() =>
                                updateWorkshopClient(client.id, { status: "suspended" })
                              }
                              className="px-2 py-1 rounded border border-slate-300 dark:border-[#214237] text-slate-600 dark:text-slate-300 hover:border-rose-500 disabled:opacity-45"
                            >
                              {tr(lang, "إيقاف مؤقت", "Suspend")}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              onPrintDocument({
                                kind: "statement",
                                client,
                                statement,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 font-semibold"
                          >
                            <Printer className="w-3 h-3" />
                            <span>{tr(lang, "كشف حساب QR", "QR Statement")}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: INBOUND PORTAL ORDERS DESK (CUSTOMER -> MONTH FOLDERS VS FLAT)     */}
      {/* ========================================================================= */}
      {activeTab === "portal_folders" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "مكتب طلبات بوابة العملاء وأرشيف المجلدات الشهرية",
                  "Inbound Client Portal Orders & Monthly Customer Folders"
                )}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {tr(
                  lang,
                  "تصفح طلبات الورش مجمّعة هرمياً حسب (العميل -> الشهر YYYY-MM) أو كقائمة مسطحة مع التأكيد الفوري وطباعة الفواتير المختومة بـ QR.",
                  "Browse workshop orders organized by Customer -> Month (YYYY-MM) folders or as a flat operational queue."
                )}
              </p>
            </div>

            <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] text-xs">
              <button
                type="button"
                onClick={() => setFolderViewMode("folders")}
                className={`px-3 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
                  folderViewMode === "folders"
                    ? "bg-emerald-600 text-white"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                {tr(lang, "مجلدات العملاء والشهور", "Customer & Month Folders")}
              </button>
              <button
                type="button"
                onClick={() => setFolderViewMode("flat")}
                className={`px-3 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
                  folderViewMode === "flat"
                    ? "bg-emerald-600 text-white"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                {tr(lang, "قائمة مسطحة", "Flat Queue")}
              </button>
            </div>
          </div>

          {folderViewMode === "folders" ? (
            <div className="space-y-3">
              {customerOrderFolders.map((custFolder) => {
                const isCustOpen = openFolderKeys[custFolder.customerName] ?? true;
                return (
                  <div
                    key={custFolder.customerName}
                    className="rounded-xl border border-slate-200 dark:border-[#1c382f] overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => toggleFolder(custFolder.customerName)}
                      className="w-full px-4 py-3 bg-slate-50 dark:bg-[#0e221c] flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-start"
                    >
                      <span className="inline-flex items-center gap-2 text-slate-900 dark:text-emerald-50">
                        {isCustOpen ? (
                          <FolderOpen className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <Folder className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        )}
                        <span>{custFolder.customerName}</span>
                        <span className="font-mono text-[11px] font-normal text-slate-500">
                          · {custFolder.orderCount} {tr(lang, "طلب", "orders")}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {formatMoney(custFolder.totalAmount, activeStore.defaultCurrency)}
                      </span>
                    </button>

                    {isCustOpen && (
                      <div className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                        {Array.from(custFolder.months.entries()).map(([monthKey, orders]) => (
                          <div key={monthKey} className="p-4 space-y-2.5 text-xs">
                            <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono">
                              <span>
                                {tr(lang, "مجلد الشهر:", "Month Folder:")} <strong>{monthKey}</strong>
                              </span>
                              <span>
                                {orders.length} {tr(lang, "مستند", "documents")}
                              </span>
                            </div>

                            <div className="divide-y divide-slate-100 dark:divide-[#162d25] border border-slate-200 dark:border-[#1c382f] rounded-lg">
                              {orders.map((ord) => (
                                <div
                                  key={ord.id}
                                  className="p-3 flex flex-wrap items-center justify-between gap-3"
                                >
                                  <div className="space-y-0.5">
                                    <p className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                                      {ord.orderNumber}{" "}
                                      <span className="font-normal text-slate-500">
                                        · {formatDateDdMmYyyy(ord.createdAt)} ·{" "}
                                        {labelOrderStatus(lang, ord.status)}
                                      </span>
                                    </p>
                                    <p className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                                      {ord.items
                                        .map(
                                          (i) =>
                                            `${i.quantity} ${i.unitLabel || "حبة"} × ${i.sku}`
                                        )
                                        .join(" · ")}
                                    </p>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white me-1">
                                      {formatMoney(ord.totalAmount, ord.currency)}
                                    </span>

                                    {ord.status === "submitted" && (
                                      <button
                                        type="button"
                                        disabled={!canSales}
                                        onClick={() => transitionOrderStatus(ord.id, "confirmed")}
                                        className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold whitespace-nowrap"
                                      >
                                        {tr(lang, "تأكيد وحجز", "Confirm")}
                                      </button>
                                    )}

                                    <button
                                      type="button"
                                      onClick={() => onPrintDocument({ kind: "order", order: ord })}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-[#214237] hover:border-emerald-600 whitespace-nowrap"
                                    >
                                      <Printer className="w-3 h-3" />
                                      <span>{tr(lang, "فاتورة QR", "QR Invoice")}</span>
                                    </button>

                                    <a
                                      href={buildOrderWhatsAppUrl({
                                        lang,
                                        store: activeStore,
                                        targetPhone: ord.customerPhone,
                                        order: ord,
                                      })}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 font-semibold whitespace-nowrap"
                                    >
                                      <MessageCircle className="w-3 h-3" />
                                      <span>{tr(lang, "واتساب", "WhatsApp")}</span>
                                    </a>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-3 px-3.5 text-start font-semibold">
                      {tr(lang, "رقم الطلب", "Order No.")}
                    </th>
                    <th className="py-3 px-3.5 text-start font-semibold">
                      {tr(lang, "العميل / الورشة", "Customer")}
                    </th>
                    <th className="py-3 px-3.5 text-start font-semibold">
                      {tr(lang, "الأصناف والوحدات", "Items & Packaging")}
                    </th>
                    <th className="py-3 px-3.5 text-end font-semibold">
                      {tr(lang, "الإجمالي", "Total")}
                    </th>
                    <th className="py-3 px-3.5 text-end font-semibold">
                      {tr(lang, "الإجراءات", "Actions")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  {storeOrders.map((ord) => (
                    <tr key={ord.id}>
                      <td className="py-2.5 px-3.5 font-mono font-bold">
                        {ord.orderNumber}
                        <div className="text-[11px] font-normal text-slate-500">
                          {formatDateDdMmYyyy(ord.createdAt)}
                        </div>
                      </td>
                      <td className="py-2.5 px-3.5">
                        <div className="font-semibold">{ord.customerName}</div>
                        <div className="text-[11px] text-slate-500">
                          {labelOrderStatus(lang, ord.status)}
                        </div>
                      </td>
                      <td className="py-2.5 px-3.5 font-mono text-[11px]">
                        {ord.items
                          .map((i) => `${i.quantity} ${i.unitLabel || "حبة"} × ${i.sku}`)
                          .join(" · ")}
                      </td>
                      <td className="py-2.5 px-3.5 text-end font-mono font-bold tabular-nums whitespace-nowrap">
                        {formatMoney(ord.totalAmount, ord.currency)}
                      </td>
                      <td className="py-2.5 px-3.5 text-end whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {ord.status === "submitted" && (
                            <button
                              type="button"
                              disabled={!canSales}
                              onClick={() => transitionOrderStatus(ord.id, "confirmed")}
                              className="px-2.5 py-1 rounded bg-emerald-600 text-white font-semibold disabled:opacity-45"
                            >
                              {tr(lang, "تأكيد", "Confirm")}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onPrintDocument({ kind: "order", order: ord })}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-[#214237]"
                          >
                            <Printer className="w-3 h-3" />
                            <span>{tr(lang, "طباعة QR", "Print QR")}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* + Add Workshop Client Modal */}
      {addClientOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-2">
                <Plus className="w-4 h-4 text-emerald-600" />
                <span>
                  {tr(
                    lang,
                    "فتح حساب عميل / ورشة جديد مع ذمة فرعية (COA-6 1121xx)",
                    "Create Workshop Client & COA-6 AR Sub-Ledger"
                  )}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setAddClientOpen(false)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateClient} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم الورشة / العميل (عربي) *", "Workshop Name (Arabic) *")}
                </label>
                <input
                  type="text"
                  required
                  value={clientNameAr}
                  onChange={(e) => setClientNameAr(e.target.value)}
                  placeholder="ورشة الصقر لصيانة الشاحنات"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الاسم (English)", "Workshop Name (English)")}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={clientNameEn}
                  onChange={(e) => setClientNameEn(e.target.value)}
                  placeholder="Al-Saqr Truck Service"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المسؤول / المهندس", "Contact Person")}
                </label>
                <input
                  type="text"
                  value={contactPerson}
                  onChange={(e) => setContactPerson(e.target.value)}
                  placeholder="م. خالد الجبري"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "رقم الجوال / واتساب *", "Phone / WhatsApp *")}
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={clientPhone}
                  onChange={(e) => setClientPhone(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المدينة", "City")}
                </label>
                <input
                  type="text"
                  value={clientCity}
                  onChange={(e) => setClientCity(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "رمز PIN لدخول البوابة *", "Portal Login PIN *")}
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={clientPin}
                  onChange={(e) => setClientPin(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الحد الائتماني المعتمد", "Credit Limit")} ({activeStore.defaultCurrency})
                </label>
                <input
                  type="number"
                  min={0}
                  value={clientCreditLimit}
                  onChange={(e) => setClientCreditLimit(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الرصيد الافتتاحي", "Opening Balance")} ({activeStore.defaultCurrency})
                </label>
                <input
                  type="number"
                  min={0}
                  value={clientOpeningBal}
                  onChange={(e) => setClientOpeningBal(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddClientOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "إنشاء العميل وربط الحساب الفرعي", "Create Client & Sub-Ledger")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
