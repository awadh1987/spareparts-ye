import React, { useEffect, useMemo, useState } from "react";
import { useCallback } from "react";
import {
  CreditCard,
  FileQuestion,
  MessageSquare,
  PackageSearch,
  Paperclip,
  Send,
  ShoppingBag,
  Store,
  Truck,
} from "lucide-react";
import { CartDrawer } from "../components/CartDrawerAndOrderCheck.tsx";
import { StoreLogo } from "../components/BrandImages.tsx";
import { PartSchematicSvg } from "../components/PartSchematicSvg.tsx";
import { useSpmp } from "../context/SpmpContext.tsx";
import { StoreBrandBanner, useStoreBranding } from "../utils/storeBranding.tsx";
import type { Currency, PaymentMethod, SchematicKind } from "../types/spmp.ts";
import {
  formatDateDdMmYyyy,
  formatMoney,
  labelCondition,
  labelOrderStatus,
  labelPaymentMethod,
  labelTripStatus,
  normalizePartCode,
  tr,
} from "../utils/formatters.ts";

type PortalTabId = "quick_order" | "rfq" | "orders_messages" | "payment_proof";

export const StoreClientPortalShell: React.FC = () => {
  const portalWorkflows = useClientPortalWorkflows();
  const {
    state,
    lang,
    activeStore,
    navigateTo,
    cart,
    setCartDrawerOpen,
    addToCart,
    getPartStockTotals,
    submitRfq,
    sendOrderMessage,
    submitPaymentProof,
  } = useSpmp();

  const [activeTab, setActiveTab] = useState<PortalTabId>("quick_order");
  const storeBranding = useStoreBranding(activeStore?.slug || "sanaa-auto-parts");
  const storeLogoUrl = storeBranding.logoUrl || activeStore.logoUrl;
  const [storeSubdomainHost, setStoreSubdomainHost] = useState("");

  useEffect(() => {
    let active = true;
    const slug = activeStore?.slug || "sanaa-auto-parts";
    void fetch(`/api/v1/stores/${encodeURIComponent(slug)}/profile`)
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as { subdomain_host?: unknown };
      })
      .then((profile) => {
        if (active && typeof profile?.subdomain_host === "string") {
          setStoreSubdomainHost(profile.subdomain_host);
        }
      })
      .catch(() => {
        if (active) setStoreSubdomainHost("");
      });
    return () => { active = false; };
  }, [activeStore?.slug]);

  const storeSlug = activeStore?.slug || "sanaa-auto-parts";
  const storeHost = (storeSubdomainHost || `${storeSlug}.spareparts-ye.online`)
    .replace(/^https?:\/\//i, "")
    .split(/[/?#]/, 1)[0];
  const storeFrontUrl = `https://${storeHost}/`;
  const clientPortalUrl = `https://${storeHost}/portal/${encodeURIComponent(storeSlug)}`;

  // Tab 1: Quick Order state
  const [quickSearch, setQuickSearch] = useState("");
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({});

  // Tab 2: RFQ form state
  const [rfqCustomer, setRfqCustomer] = useState("ورشة النخبة الهندسية (Al-Nukhba Workshop)");
  const [rfqPhone, setRfqPhone] = useState("+967 771 450 900");
  const [rfqPartName, setRfqPartName] = useState("");
  const [rfqSkuOem, setRfqSkuOem] = useState("");
  const [rfqKva, setRfqKva] = useState("");
  const [rfqVinNotes, setRfqVinNotes] = useState("");
  const [rfqQty, setRfqQty] = useState<number>(1);

  // Tab 3: Orders & Live Messages state
  const storeOrders = useMemo(
    () => state.orders.filter((o) => o.storeSlug === activeStore.slug),
    [state.orders, activeStore.slug]
  );
  const [selectedOrderId, setSelectedOrderId] = useState<string>("");
  const activeOrder = useMemo(
    () => storeOrders.find((o) => o.id === selectedOrderId) || storeOrders[0] || null,
    [storeOrders, selectedOrderId]
  );
  const [chatMessage, setChatMessage] = useState("");
  const [attachDiagram, setAttachDiagram] = useState<boolean>(false);
  const [diagramKind, setDiagramKind] = useState<SchematicKind>("diesel_injector");

  // Tab 4: Payment Proof state
  const [payOrderNum, setPayOrderNum] = useState<string>("");
  const [payerName, setPayerName] = useState("ورشة النخبة الهندسية");
  const [payMethod, setPayMethod] = useState<PaymentMethod>("kuraimi");
  const [payAmount, setPayAmount] = useState<string>("");
  const [payCurrency, setPayCurrency] = useState<Currency>(activeStore.defaultCurrency);
  const [payRef, setPayRef] = useState("");
  const [payNotes, setPayNotes] = useState("");

  const storeParts = useMemo(() => {
    const raw = quickSearch.trim().toLowerCase();
    const norm = normalizePartCode(quickSearch);
    return state.parts
      .filter((p) => p.storeSlug === activeStore.slug && p.isPublished)
      .filter((p) => {
        if (!raw) return true;
        const textHit =
          p.nameAr.toLowerCase().includes(raw) ||
          p.nameEn.toLowerCase().includes(raw) ||
          p.brand.toLowerCase().includes(raw) ||
          p.fitments.some(
            (f) =>
              f.make.toLowerCase().includes(raw) ||
              f.model.toLowerCase().includes(raw) ||
              (f.kvaRating && String(f.kvaRating).includes(raw))
          );
        const codeHit =
          norm.length > 0 &&
          (normalizePartCode(p.sku).includes(norm) ||
            normalizePartCode(p.oemNumber).includes(norm) ||
            p.interchangeNumbers.some((ic) => normalizePartCode(ic).includes(norm)));
        return textHit || codeHit;
      });
  }, [state.parts, activeStore.slug, quickSearch]);

  const storeRfqs = useMemo(
    () => state.rfqs.filter((r) => r.storeSlug === activeStore.slug),
    [state.rfqs, activeStore.slug]
  );

  const storeBuyerProofs = useMemo(
    () =>
      state.paymentProofs.filter(
        (p) => p.storeSlug === activeStore.slug && p.scope === "buyer_order"
      ),
    [state.paymentProofs, activeStore.slug]
  );

  const storeCartCount = useMemo(
    () =>
      cart
        .filter((c) => c.storeSlug === activeStore.slug)
        .reduce((acc, item) => acc + item.quantity, 0),
    [cart, activeStore.slug]
  );

  const handleRfqSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!rfqPartName.trim()) return;
    submitRfq({
      storeSlug: activeStore.slug,
      customerName: rfqCustomer,
      customerPhone: rfqPhone,
      partName: rfqPartName,
      skuOrOem: rfqSkuOem,
      generatorKva: rfqKva,
      vinOrNotes: rfqVinNotes,
      quantity: rfqQty,
    });
    setRfqPartName("");
    setRfqSkuOem("");
    setRfqKva("");
    setRfqVinNotes("");
    setRfqQty(1);
  };

  const handleSendBuyerMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder || !chatMessage.trim()) return;
    sendOrderMessage(
      activeOrder.id,
      "buyer",
      activeOrder.customerName,
      chatMessage,
      attachDiagram ? diagramKind : undefined,
      attachDiagram
        ? tr(lang, "مخطط مطابقة القطعة المرفق من العميل", "Buyer attached part schematic")
        : undefined
    );
    setChatMessage("");
    setAttachDiagram(false);
  };

  const handlePaymentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(payAmount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || !payRef.trim()) return;
    submitPaymentProof({
      scope: "buyer_order",
      storeSlug: activeStore.slug,
      orderNumber: payOrderNum || storeOrders[0]?.orderNumber,
      payerName,
      method: payMethod,
      amount: numericAmount,
      currency: payCurrency,
      transferReference: payRef,
      notes: payNotes,
    });
    setPayAmount("");
    setPayRef("");
    setPayNotes("");
  };

  const navItems: Array<{
    id: PortalTabId;
    labelAr: string;
    labelEn: string;
    count?: number;
    icon: React.ReactNode;
  }> = [
    {
      id: "quick_order",
      labelAr: "الكتالوج والطلب السريع",
      labelEn: "Catalog & Quick Order",
      count: storeParts.length,
      icon: <PackageSearch className="w-4 h-4" />,
    },
    {
      id: "rfq",
      labelAr: "طلب عرض سعر (RFQ)",
      labelEn: "Request a Quote (RFQ)",
      count: storeRfqs.length,
      icon: <FileQuestion className="w-4 h-4" />,
    },
    {
      id: "orders_messages",
      labelAr: "طلباتي والمحادثات المباشرة",
      labelEn: "My Orders & Live Messages",
      count: storeOrders.length,
      icon: <MessageSquare className="w-4 h-4" />,
    },
    {
      id: "payment_proof",
      labelAr: "إرسال إشعار سداد",
      labelEn: "Payment Proof Submission",
      count: storeBuyerProofs.length,
      icon: <CreditCard className="w-4 h-4" />,
    },
  ];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#071410] text-slate-900 dark:text-emerald-50 flex flex-col">
      {/* Strict 3-Zone Top Bar Contract for Store Client Portal */}
      <header
        className="border-b border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15]"
        style={storeBranding.primaryColor ? { borderTop: `3px solid ${storeBranding.primaryColor}` } : undefined}
      >
        <div className="max-w-[1400px] mx-auto flex items-center justify-between gap-8 px-6 py-4">
          {/* Zone 1: Single text element wordmark */}
          <a
            href={clientPortalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-emerald-50 whitespace-nowrap shrink-0"
          >
            <span className="inline-flex items-center gap-2.5">
              <StoreLogo name={tr(lang, activeStore.nameAr, activeStore.nameEn)} imageUrl={storeLogoUrl} className="w-9 h-9" />
              <span>{tr(
                lang,
                `بوابة عملاء المتجر — ${activeStore.nameAr}`,
                `Store Client Portal — ${activeStore.nameEn}`
              )}</span>
            </span>
          </a>

          {/* Zone 2: 4 single-line links */}
          <nav className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
            <button
              type="button"
              onClick={() => setActiveTab("quick_order")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {tr(lang, "الطلب السريع", "Quick Order")}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("rfq")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {tr(lang, "طلبات التسعير RFQ", "RFQ Desk")}
            </button>
            <a
              href={storeFrontUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {tr(lang, "واجهة المتجر العامة", "Public Storefront")}
            </a>
            <button
              type="button"
              onClick={() => navigateTo("marketplace")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {tr(lang, "سوق قطع الغيار", "All Stores Marketplace")}
            </button>
          </nav>

          {/* Zone 3: 1 Primary CTA */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setCartDrawerOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <ShoppingBag className="w-4 h-4" />
              <span>{tr(lang, "سلة المتجر", "Store Cart")}</span>
              <span className="font-mono tabular-nums">({storeCartCount})</span>
            </button>
          </div>
        </div>
      </header>

      {/* Portal Main Layout: Sidebar + Dedicated Buyer Content */}
      <div className="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 py-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Buyer Portal Sidebar */}
        <aside className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 space-y-4">
          <div className="pb-3 border-b border-slate-200 dark:border-[#1c382f] space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              <Store className="w-4 h-4 shrink-0" />
              <span>{tr(lang, "حساب عميل / ورشة معتمدة", "B2B Workshop & Buyer Portal")}</span>
            </div>
            <p className="text-sm font-bold text-slate-900 dark:text-emerald-50">
              {tr(lang, activeStore.nameAr, activeStore.nameEn)}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
              /portal/{activeStore.slug} · {activeStore.defaultCurrency}
            </p>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
                    active
                      ? "bg-emerald-600 text-white"
                      : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#112820]"
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5 truncate">
                    {item.icon}
                    <span className="truncate">{tr(lang, item.labelAr, item.labelEn)}</span>
                  </span>
                  {item.count !== undefined && (
                    <span
                      className={`font-mono tabular-nums text-[11px] ${
                        active ? "text-emerald-100" : "text-slate-400"
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="pt-3 border-t border-slate-200 dark:border-[#1c382f] text-xs text-slate-500 dark:text-slate-400 space-y-1">
            <p className="font-medium text-slate-700 dark:text-slate-300">
              {tr(lang, "تواصل مبيعات المتجر:", "Store Sales Desk:")}
            </p>
            <p className="font-mono" dir="ltr">{storeBranding.phone || activeStore.phone}</p>
            {storeBranding.whatsapp && (
              <a
                href={`https://wa.me/${storeBranding.whatsapp.replace(/[^0-9]/g, "")}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block font-mono text-emerald-700 dark:text-emerald-400 hover:underline"
                dir="ltr"
              >
                WhatsApp {storeBranding.whatsapp}
              </a>
            )}
            <p>{tr(lang, activeStore.cityAr, activeStore.cityEn)}</p>
            {(storeBranding.addressAr || storeBranding.addressEn) && (
              <p>{tr(lang, storeBranding.addressAr || storeBranding.addressEn || "", storeBranding.addressEn || storeBranding.addressAr || "")}</p>
            )}
            {storeBranding.workingHours && <p>{storeBranding.workingHours}</p>}
          </div>
        </aside>

        {/* Portal Active Tab Viewport */}
        <main className="lg:col-span-9 space-y-6">
          <StoreBrandBanner branding={storeBranding} lang={lang} />
          {/* 1. Catalog & Quick Order */}
          {activeTab === "quick_order" && (
            <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, "الكتالوج والطلب السريع للورش", "Store Catalog & B2B Quick Order")}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "ابحث برقم القطعة OEM أو البديل أو قدرة المولد kVA وأضف الكميات مباشرة إلى سلة طلب المتجر.",
                      "Filter by normalized SKU/OEM/interchange or generator kVA and add quantities straight to your store order."
                    )}
                  </p>
                </div>

                <input
                  type="text"
                  value={quickSearch}
                  onChange={(e) => setQuickSearch(e.target.value)}
                  placeholder={tr(
                    lang,
                    "بحث سريع: SKU أو OEM أو الموديل...",
                    "Quick filter: SKU, OEM, model, kVA..."
                  )}
                  className="w-full sm:w-72 px-3.5 py-2 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <section
                data-testid="spmp-client-portal-live-panel"
                dir="rtl"
                className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/20 p-4 sm:p-5 space-y-3 text-start"
              >
                <div>
                  <h2 className="text-sm font-bold text-emerald-900 dark:text-emerald-200">
                    {tr(lang, "الطلب السريع للورش وسير عمل البوابة", "B2B Quick-Order & Portal Workflows")}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    {tr(lang, "أدخل رقم القطعة والكمية في كل سطر لمعاينة الطلب السريع.", "Enter a SKU and quantity on each line to preview a quick order.")}
                  </p>
                </div>
                <label htmlFor="portalQuickOrderInput" className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {tr(lang, "أرقام القطع والكميات", "SKUs and quantities")}
                </label>
                <textarea
                  id="portalQuickOrderInput"
                  dir="ltr"
                  value={portalWorkflows.quickOrderRaw}
                  onChange={(e) => portalWorkflows.setQuickOrderRaw(e.target.value)}
                  placeholder={tr(lang, "SKU، الكمية (مثال: TOY-04465-0K350، 2)", "SKU, QTY (e.g. TOY-04465-0K350, 2)")}
                  rows={3}
                  className="w-full rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091813] p-3 text-xs font-mono text-start focus:outline-none focus:border-emerald-600"
                />
                <button
                  type="button"
                  onClick={() => void portalWorkflows.runQuickOrderPreview()}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-2 text-xs font-semibold text-white transition-colors"
                >
                  {tr(lang, "معاينة الطلب السريع", "Preview Quick Order")} ({portalWorkflows.parsedQuickLines.length} {tr(lang, "أسطر", "lines")})
                </button>
                {portalWorkflows.previewLines.length > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                    <table className="w-full text-xs border-collapse">
                      <thead className="bg-slate-100 dark:bg-[#10271f] text-slate-700 dark:text-slate-200">
                        <tr>
                          <th className="text-start p-2">SKU</th>
                          <th className="text-start p-2">{tr(lang, "الكمية", "Qty")}</th>
                          <th className="text-start p-2">{tr(lang, "الحالة", "Status")}</th>
                          <th className="text-start p-2">{tr(lang, "التوافق", "Fitment")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                        {portalWorkflows.previewLines.map((row, idx) => (
                          <tr key={`${row.rawSku}-${idx}`}>
                            <td className="p-2"><bdi dir="ltr">{row.rawSku}</bdi></td>
                            <td className="p-2 tabular-nums">{row.qty}</td>
                            <td className="p-2">{row.status}</td>
                            <td className="p-2">{row.fitmentClassification ?? "UNVERIFIED"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                <table className="w-full text-xs text-start">
                  <thead className="bg-slate-50 dark:bg-[#0e221c] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-[#1c382f]">
                    <tr>
                      <th className="py-3 px-4 text-start font-semibold">
                        {tr(lang, "القطعة والتوافق", "Part & Fitment")}
                      </th>
                      <th className="py-3 px-4 text-start font-semibold">SKU / OEM</th>
                      <th className="py-3 px-4 text-start font-semibold">
                        {tr(lang, "الدرجة", "Condition")}
                      </th>
                      <th className="py-3 px-4 text-end font-semibold">
                        {tr(lang, "المتاح", "Available")}
                      </th>
                      <th className="py-3 px-4 text-end font-semibold">
                        {tr(lang, "السعر", "Unit Price")}
                      </th>
                      <th className="py-3 px-4 text-end font-semibold">
                        {tr(lang, "طلب سريع", "Quick Add")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                    {storeParts.map((part) => {
                      const stock = getPartStockTotals(part.id);
                      const qty = qtyMap[part.id] ?? 1;
                      return (
                        <tr
                          key={part.id}
                          className="hover:bg-slate-50/80 dark:hover:bg-[#0e221c]/60 transition-colors"
                        >
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-3">
                              <PartSchematicSvg
                                kind={part.schematic}
                                customImageUrl={part.customImageUrl}
                                className="w-12 h-10 rounded-md border border-slate-200 dark:border-[#214237] shrink-0"
                              />
                              <div>
                                <p className="font-semibold text-slate-900 dark:text-emerald-50">
                                  {tr(lang, part.nameAr, part.nameEn)}
                                </p>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {part.brand}
                                  {part.fitments[0]
                                    ? ` · ${part.fitments[0].make} ${part.fitments[0].model}`
                                    : ""}
                                  {part.kvaMin ? ` · ${part.kvaMin}–${part.kvaMax} kVA` : ""}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-200">
                            <div>{part.sku}</div>
                            <div className="text-[11px] text-slate-500">OEM {part.oemNumber}</div>
                          </td>
                          <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                            {labelCondition(lang, part.condition)}
                          </td>
                          <td className="py-3 px-4 text-end font-mono font-semibold tabular-nums">
                            {stock.available}
                          </td>
                          <td className="py-3 px-4 text-end font-mono font-semibold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                            {formatMoney(part.unitPrice, part.currency)}
                          </td>
                          <td className="py-3 px-4 text-end">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <input
                                type="number"
                                min={1}
                                max={Math.max(1, stock.available)}
                                value={qty}
                                onChange={(e) =>
                                  setQtyMap((prev) => ({
                                    ...prev,
                                    [part.id]: Math.max(1, Number(e.target.value) || 1),
                                  }))
                                }
                                className="w-14 px-2 py-1.5 text-center font-mono text-xs rounded-md border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713] tabular-nums"
                              />
                              <button
                                type="button"
                                disabled={stock.available <= 0}
                                onClick={() => addToCart(part.id, qty)}
                                className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                              >
                                {tr(lang, "إضافة", "Add")}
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

          {/* 2. Request a Quote (RFQ) */}
          {activeTab === "rfq" && (
            <div className="space-y-6">
              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, "طلب عرض سعر وتوريد خاص (RFQ)", "Request a Quote (RFQ)")}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "أرسل تفاصيل القطعة غير المتوفرة في الكتالوج مع رقم OEM أو قدرة المولد (kVA) أو رقم الشاصي VIN ليقوم مهندس المبيعات بتسعيرها.",
                      "Submit part specifications, OEM/interchange number, generator kVA rating, and VIN notes directly to the store's sales desk."
                    )}
                  </p>
                </div>

                <form onSubmit={handleRfqSubmit} className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "اسم العميل / الورشة *", "Buyer / Workshop Name *")}
                    </label>
                    <input
                      type="text"
                      required
                      value={rfqCustomer}
                      onChange={(e) => setRfqCustomer(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "رقم التواصل / واتساب *", "Contact Phone / WhatsApp *")}
                    </label>
                    <input
                      type="text"
                      required
                      value={rfqPhone}
                      onChange={(e) => setRfqPhone(e.target.value)}
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "اسم القطعة المطلوبة *", "Requested Part Name *")}
                    </label>
                    <input
                      type="text"
                      required
                      value={rfqPartName}
                      onChange={(e) => setRfqPartName(e.target.value)}
                      placeholder={tr(
                        lang,
                        "مثال: طرمبة ماء مولد بيركنز أو رديتر شاص",
                        "e.g. Perkins 1104 Water Pump or Hilux Radiator"
                      )}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "رقم SKU / OEM أو الرقم البديل", "SKU / OEM / Interchange Number")}
                    </label>
                    <input
                      type="text"
                      value={rfqSkuOem}
                      onChange={(e) => setRfqSkuOem(e.target.value)}
                      placeholder="U5MW0206 / 16400-0L360"
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "قدرة المولد (kVA) — للمولدات الصناعية", "Generator Rating (kVA) — Optional")}
                    </label>
                    <input
                      type="text"
                      value={rfqKva}
                      onChange={(e) => setRfqKva(e.target.value)}
                      placeholder={tr(lang, "مثال: 150 kVA", "e.g. 150 kVA")}
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "الكمية المطلوبة *", "Quantity *")}
                    </label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={rfqQty}
                      onChange={(e) => setRfqQty(Math.max(1, Number(e.target.value) || 1))}
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "رقم الشاصي (VIN) / تفاصيل المحرك والملاحظات", "VIN / Engine Serial & Fitment Notes")}
                    </label>
                    <textarea
                      rows={3}
                      value={rfqVinNotes}
                      onChange={(e) => setRfqVinNotes(e.target.value)}
                      placeholder={tr(
                        lang,
                        "أدخل رقم الشاصي المكون من 17 خانة أو رقم لوحة بيانات المحرك وموعد التوريد المطلوب...",
                        "Enter 17-character VIN or engine build code and required delivery window..."
                      )}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>
                  <div className="sm:col-span-2 flex justify-end">
                    <button
                      type="submit"
                      className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors"
                    >
                      {tr(lang, "إرسال طلب عرض السعر للمتجر", "Submit RFQ to Store")}
                    </button>
                  </div>
                </form>
              </section>

              {/* Existing RFQs for this store */}
              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
                <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                  {tr(lang, "سجل طلبات التسعير وعروض المتجر", "Submitted RFQs & Store Quotes")}
                </h2>
                <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  {storeRfqs.length === 0 ? (
                    <p className="p-6 text-center text-xs text-slate-500">
                      {tr(lang, "لا توجد طلبات تسعير مسجلة لدى هذا المتجر بعد.", "No RFQs submitted for this store yet.")}
                    </p>
                  ) : (
                    storeRfqs.map((rfq) => (
                      <div key={rfq.id} className="p-4 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                            {rfq.rfqNumber} · {rfq.partName} (×{rfq.quantity})
                          </span>
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            {rfq.status === "open"
                              ? tr(lang, "قيد التسعير لدى المتجر", "Awaiting Store Quote")
                              : tr(lang, "تم إصدار عرض السعر", "Quoted by Store")}
                          </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-300 font-mono">
                          {rfq.skuOrOem ? `OEM/SKU: ${rfq.skuOrOem}` : ""}
                          {rfq.generatorKva ? ` · ${rfq.generatorKva}` : ""} · {rfq.createdAt}
                        </p>
                        {rfq.vinOrNotes && (
                          <p className="text-slate-500 dark:text-slate-400">{rfq.vinOrNotes}</p>
                        )}
                        {rfq.quotedPrice !== undefined && rfq.quotedCurrency && (
                          <div className="mt-2 p-3 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <span className="text-slate-600 dark:text-slate-300">
                                {tr(lang, "عرض سعر المتجر:", "Store Quoted Price:")}{" "}
                              </span>
                              <strong className="font-mono text-sm text-emerald-800 dark:text-emerald-300 tabular-nums">
                                {formatMoney(rfq.quotedPrice, rfq.quotedCurrency)}
                              </strong>
                              {rfq.sellerNote && (
                                <p className="text-slate-600 dark:text-slate-300 mt-0.5">
                                  {rfq.sellerNote}
                                </p>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          )}

          {/* 3. My Orders & Live Messages */}
          {activeTab === "orders_messages" && (
            <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
              <div>
                <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                  {tr(lang, "طلباتي والمحادثة الفنية المباشرة مع المتجر", "My Orders & Live Store Messaging")}
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {tr(
                    lang,
                    "تابع مرحلة حجز وتجهيز طلبك وتواصل مع قسم المبيعات والمطابقة الفنية مباشرة.",
                    "Track stock reservation stages and message the store's technical counter directly on each order."
                  )}
                </p>
              </div>

              {storeOrders.length === 0 ? (
                <div className="p-10 text-center border border-slate-200 dark:border-[#1c382f] rounded-xl text-xs text-slate-500">
                  {tr(
                    lang,
                    "لا توجد طلبات مسجلة في هذا المتجر حالياً. أضف قطعاً من تبويب الطلب السريع للبدء.",
                    "No orders recorded for this store yet. Place an order from Quick Order to start a thread."
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  {/* Orders list */}
                  <div className="lg:col-span-5 space-y-2.5">
                    {storeOrders.map((ord) => {
                      const isSelected = activeOrder?.id === ord.id;
                      return (
                        <button
                          key={ord.id}
                          type="button"
                          onClick={() => setSelectedOrderId(ord.id)}
                          className={`w-full text-start p-4 rounded-xl border transition-colors space-y-1.5 ${
                            isSelected
                              ? "border-emerald-600 bg-emerald-50/40 dark:bg-[#112a22]"
                              : "border-slate-200 dark:border-[#1c382f] hover:border-emerald-600/60"
                          }`}
                        >
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-mono font-bold text-slate-900 dark:text-emerald-50 tabular-nums">
                              {ord.orderNumber}
                            </span>
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              {labelOrderStatus(lang, ord.status)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                            {ord.items.map((i) => `${i.quantity}× ${i.sku}`).join(" · ")}
                          </p>
                          <div className="flex items-center justify-between text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                            <span>{formatDateDdMmYyyy(ord.createdAt)}</span>
                            <span className="font-bold text-slate-900 dark:text-white">
                              {formatMoney(ord.totalAmount, ord.currency)}
                            </span>
                          </div>
                          {ord.podStatus && (
                            <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 truncate">
                              POD: {labelTripStatus(lang, ord.podStatus)}
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Active Order Details, Live POD Sync & Thread */}
                  {activeOrder && (
                    <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0d1f1a] flex flex-col justify-between overflow-hidden">
                      <div className="p-4 border-b border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] space-y-2.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-bold text-sm text-slate-900 dark:text-emerald-50">
                            {activeOrder.orderNumber} — {activeOrder.customerName}
                          </span>
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            {labelOrderStatus(lang, activeOrder.status)}
                          </span>
                        </div>
                        <div className="space-y-1 text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                          {activeOrder.items.map((line) => (
                            <div key={line.partId} className="flex items-center justify-between">
                              <span>
                                {line.deliveredQuantity ?? line.pickedQuantity ?? line.quantity}×{" "}
                                {tr(lang, line.nameAr, line.nameEn)} ({line.sku})
                              </span>
                              <span>{formatMoney(line.lineTotal, activeOrder.currency)}</span>
                            </div>
                          ))}
                        </div>

                        {(activeOrder.podStatus || activeOrder.shortPickFlag) && (
                          <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/25 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-800 dark:text-emerald-300">
                                <Truck className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  {activeOrder.podStatus
                                    ? labelTripStatus(lang, activeOrder.podStatus)
                                    : tr(lang, "تحديث التحضير المخزني", "Warehouse Pick Update")}
                                </span>
                              </span>
                              {activeOrder.podUpdatedAt && (
                                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                                  {activeOrder.podUpdatedAt}
                                </span>
                              )}
                            </div>
                            {activeOrder.podNote && (
                              <p className="text-slate-700 dark:text-slate-200">
                                {activeOrder.podNote}
                              </p>
                            )}
                            {activeOrder.shortPickFlag && activeOrder.shortPickNote && (
                              <p className="text-amber-700 dark:text-amber-300 font-medium">
                                {tr(lang, "ملاحظة التحضير:", "Pick Variance:")}{" "}
                                {activeOrder.shortPickNote}
                              </p>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Messages Thread */}
                      <div className="p-4 space-y-3 max-h-80 overflow-y-auto">
                        {activeOrder.messages.map((msg) => {
                          const isBuyer = msg.senderRole === "buyer";
                          return (
                            <div
                              key={msg.id}
                              className={`p-3.5 rounded-xl border text-xs space-y-2 ${
                                isBuyer
                                  ? "bg-white dark:bg-[#112921] border-slate-200 dark:border-[#214237]"
                                  : "bg-emerald-50/80 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/50"
                              }`}
                            >
                              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                                <span className="font-semibold text-slate-800 dark:text-emerald-100">
                                  {msg.senderName} ·{" "}
                                  {isBuyer
                                    ? tr(lang, "العميل", "Buyer")
                                    : tr(lang, "فريق المتجر", "Store Team")}
                                </span>
                                <span className="font-mono tabular-nums">{msg.createdAt}</span>
                              </div>
                              <p className="text-slate-800 dark:text-slate-100 leading-relaxed">
                                {msg.body}
                              </p>
                              {msg.attachmentSchematic && (
                                <div className="pt-1 flex items-center gap-3">
                                  <PartSchematicSvg
                                    kind={msg.attachmentSchematic}
                                    className="w-24 h-16 rounded-lg border border-slate-200 dark:border-[#214237] shrink-0"
                                  />
                                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {msg.attachmentLabel ||
                                      tr(lang, "مرفق مخطط فني", "Technical schematic attachment")}
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Reply Composer */}
                      <form
                        onSubmit={handleSendBuyerMessage}
                        className="p-3.5 border-t border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] space-y-2.5"
                      >
                        {attachDiagram && (
                          <div className="flex items-center justify-between gap-2 text-xs bg-slate-50 dark:bg-[#0e221c] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#214237]">
                            <span>{tr(lang, "إرفاق مخطط قطعة للمطابقة:", "Attach schematic diagram:")}</span>
                            <select
                              value={diagramKind}
                              onChange={(e) => setDiagramKind(e.target.value as SchematicKind)}
                              className="px-2 py-1 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713] text-xs"
                            >
                              <option value="diesel_injector">Diesel Injector</option>
                              <option value="brake_disc">Brake Rotor / Pad</option>
                              <option value="avr_module">Generator AVR</option>
                              <option value="alternator">Alternator</option>
                              <option value="turbocharger">Turbocharger</option>
                            </select>
                          </div>
                        )}

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setAttachDiagram(!attachDiagram)}
                            title={tr(lang, "إرفاق رسم فني للقطعة", "Attach part schematic")}
                            className={`p-2 rounded-lg border transition-colors ${
                              attachDiagram
                                ? "border-emerald-600 text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40"
                                : "border-slate-300 dark:border-[#214237] text-slate-600 dark:text-slate-300"
                            }`}
                          >
                            <Paperclip className="w-4 h-4" />
                          </button>
                          <input
                            type="text"
                            value={chatMessage}
                            onChange={(e) => setChatMessage(e.target.value)}
                            placeholder={tr(
                              lang,
                              "اكتب رسالة للمتجر (تأكيد رقم الشاصي، موعد الاستلام...)",
                              "Write a message to store sales/warehouse counter..."
                            )}
                            className="flex-1 px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] focus:outline-none focus:border-emerald-600"
                          />
                          <button
                            type="submit"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>{tr(lang, "إرسال", "Send")}</span>
                          </button>
                        </div>
                      </form>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* 4. Payment Proof Submission */}
          {activeTab === "payment_proof" && (
            <div className="space-y-6">
              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, "إرسال إشعار سداد لطلبات المتجر", "Submit Payment Proof to Store")}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "يدعم التحويل عبر بنك الكريمي، محفظة جوالي، ون كاش، جيب، التحويل البنكي، أو السداد النقدي ليتم اعتماده وترحيله في حسابك.",
                      "Submit transfer references for Kuraimi, Jawali, OneCash, Jeeb, Bank Transfer, or Cash settlement."
                    )}
                  </p>
                </div>

                {/* Method Selector Buttons */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {(
                    [
                      "kuraimi",
                      "jawali",
                      "onecash",
                      "jeeb",
                      "bank_transfer",
                      "cash",
                    ] as PaymentMethod[]
                  ).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setPayMethod(m)}
                      className={`py-2.5 px-3 rounded-lg border text-xs font-semibold text-start transition-colors ${
                        payMethod === m
                          ? "border-emerald-600 bg-emerald-600 text-white"
                          : "border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-slate-700 dark:text-slate-200 hover:border-emerald-600"
                      }`}
                    >
                      {labelPaymentMethod(lang, m)}
                    </button>
                  ))}
                </div>

                <form onSubmit={handlePaymentSubmit} className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "الطلب المرتبط", "Linked Order")}
                    </label>
                    <select
                      value={payOrderNum || storeOrders[0]?.orderNumber || ""}
                      onChange={(e) => setPayOrderNum(e.target.value)}
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    >
                      {storeOrders.map((ord) => (
                        <option key={ord.id} value={ord.orderNumber}>
                          {ord.orderNumber} — {formatMoney(ord.totalAmount, ord.currency)}
                        </option>
                      ))}
                      {storeOrders.length === 0 && (
                        <option value="ADVANCE-ACCOUNT">
                          {tr(lang, "دفعة مقدمة على الحساب", "Account Advance Payment")}
                        </option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "اسم المودع / المحوّل *", "Payer / Account Holder Name *")}
                    </label>
                    <input
                      type="text"
                      required
                      value={payerName}
                      onChange={(e) => setPayerName(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "المبلغ المسدد *", "Amount Paid *")}
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        step="0.01"
                        min={1}
                        required
                        value={payAmount}
                        onChange={(e) => setPayAmount(e.target.value)}
                        placeholder="152000"
                        className="flex-1 px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                      />
                      <select
                        value={payCurrency}
                        onChange={(e) => setPayCurrency(e.target.value as Currency)}
                        className="w-24 px-2.5 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                      >
                        <option value="YER">YER</option>
                        <option value="USD">USD</option>
                        <option value="SAR">SAR</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "رقم إشعار الحوالة / العملية *", "Transfer / Voucher Reference *")}
                    </label>
                    <input
                      type="text"
                      required
                      value={payRef}
                      onChange={(e) => setPayRef(e.target.value)}
                      placeholder="KRM-99852041"
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {tr(lang, "ملاحظات إضافية للمحاسب", "Settlement Notes")}
                    </label>
                    <input
                      type="text"
                      value={payNotes}
                      onChange={(e) => setPayNotes(e.target.value)}
                      placeholder={tr(
                        lang,
                        "مثال: سداد كامل قيمة الفاتورة عبر تطبيق الكريمي جوال",
                        "e.g. Full invoice settlement via Kuraimi mobile banking"
                      )}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>

                  <div className="sm:col-span-2 flex justify-end">
                    <button
                      type="submit"
                      className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors"
                    >
                      {tr(lang, "إرسال إشعار السداد للمراجعة", "Submit Payment Proof")}
                    </button>
                  </div>
                </form>
              </section>

              {/* Buyer's submitted payment proofs for this store */}
              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
                <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                  {tr(lang, "سجل إشعارات السداد المرسلة للمتجر", "Submitted Payment Proofs History")}
                </h2>
                <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                      <tr>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "الكود / الطلب", "Ref / Order")}
                        </th>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "القناة", "Method")}
                        </th>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "رقم الحوالة", "Transfer Ref")}
                        </th>
                        <th className="py-2.5 px-3.5 text-end font-semibold">
                          {tr(lang, "المبلغ", "Amount")}
                        </th>
                        <th className="py-2.5 px-3.5 text-end font-semibold">
                          {tr(lang, "حالة المراجعة", "Verification")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                      {storeBuyerProofs.map((pp) => (
                        <tr key={pp.id}>
                          <td className="py-2.5 px-3.5 font-mono tabular-nums">
                            <div className="font-semibold text-slate-900 dark:text-emerald-50">
                              {pp.referenceCode}
                            </div>
                            <div className="text-[11px] text-slate-500">{pp.orderNumber || "—"}</div>
                          </td>
                          <td className="py-2.5 px-3.5">{labelPaymentMethod(lang, pp.method)}</td>
                          <td className="py-2.5 px-3.5 font-mono">{pp.transferReference}</td>
                          <td className="py-2.5 px-3.5 text-end font-mono font-semibold tabular-nums">
                            {formatMoney(pp.amount, pp.currency)}
                          </td>
                          <td className="py-2.5 px-3.5 text-end font-semibold">
                            {pp.status === "approved"
                              ? tr(lang, "معتمد ومرحّل", "Approved & Posted")
                              : pp.status === "rejected"
                              ? tr(lang, "مرفوض", "Rejected")
                              : tr(lang, "بانتظار مراجعة المحاسب", "Pending Review")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </main>
      </div>

      <CartDrawer storeSlugContext={activeStore.slug} />
    </div>
  );
};

export interface QuickOrderLineInput {
  rawSku: string;
  qty: number;
}

export function parseQuickOrderLines(rawText: string): QuickOrderLineInput[] {
  return rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [skuPart, qtyPart] = line.split(/[;,\t]+/).map((s) => s.trim());
      const parsedQty = Number.parseInt(qtyPart || "1", 10);
      return {
        rawSku: skuPart || "",
        qty: Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : 1,
      };
    })
    .filter((item) => item.rawSku.length > 0);
}

export interface QuickOrderPreviewLineResult {
  rawSku: string;
  qty: number;
  status: "RESOLVED" | "UNKNOWN_SKU" | "INSUFFICIENT_STOCK" | "MULTI_STORE_SPLIT";
  partId?: string;
  skuCanonical?: string;
  title?: string;
  storeId?: string;
  storeName?: string;
  unitPrice?: number;
  currencyCode?: string;
  tierApplied?: string;
  fitmentClassification?: "VERIFIED_FIT" | "CONDITIONAL_FIT" | "UNVERIFIED";
}

export async function previewQuickOrderBatch(
  rawText: string,
  vehicle: { make?: string; model?: string; year?: number; engine_spec?: string; chassis_code?: string } | null,
  token?: string | null,
): Promise<{ lines: QuickOrderPreviewLineResult[] }> {
  const parsed = parseQuickOrderLines(rawText);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch("/api/v1/quick-order/preview", {
    method: "POST",
    headers,
    body: JSON.stringify({
      lines: parsed.map((l) => ({
        sku: l.rawSku,
        qty: l.qty,
        ...(vehicle ?? {}),
      })),
    }),
  });
  if (!res.ok) {
    throw new Error(`Quick-order preview failed (${res.status})`);
  }
  return (await res.json()) as { lines: QuickOrderPreviewLineResult[] };
}

export async function fetchBuyerVehicles(token?: string | null) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch("/api/v1/me/vehicles", { headers });
  if (!res.ok) return [];
  return res.json();
}

export async function fetchBuyerOrders(cursor?: string | null, token?: string | null) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const params = new URLSearchParams({ buyer: "me", limit: "25" });
  if (cursor) params.set("cursor", cursor);
  const res = await fetch(`/api/v1/orders?${params.toString()}`, { headers });
  if (!res.ok) return { items: [], nextCursor: null };
  return res.json();
}

export async function createSubOrderRma(
  subOrderId: string,
  idempotencyKey: string,
  payload: Record<string, unknown>,
  token?: string | null,
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api/v1/sub-orders/${encodeURIComponent(subOrderId)}/rmas`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`RMA request failed (${res.status})`);
  }
  return res.json();
}


export function useClientPortalWorkflows(token?: string | null) {
  const [quickOrderRaw, setQuickOrderRaw] = useState("");
  const [previewLines, setPreviewLines] = useState<QuickOrderPreviewLineResult[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const runQuickOrderPreview = useCallback(
    async (
      vehicle?: { make?: string; model?: string; year?: number; engine_spec?: string; chassis_code?: string } | null,
    ) => {
      setPreviewing(true);
      setPreviewError(null);
      try {
        const res = await previewQuickOrderBatch(quickOrderRaw, vehicle ?? null, token);
        setPreviewLines(res.lines ?? []);
      } catch (err) {
        setPreviewError(err instanceof Error ? err.message : "Failed to preview quick order");
      } finally {
        setPreviewing(false);
      }
    },
    [quickOrderRaw, token],
  );

  return {
    quickOrderRaw,
    setQuickOrderRaw,
    parsedQuickLines: parseQuickOrderLines(quickOrderRaw),
    previewLines,
    previewing,
    previewError,
    runQuickOrderPreview,
    fetchBuyerVehicles,
    fetchBuyerOrders,
    createSubOrderRma,
  };
}
