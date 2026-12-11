import React, { useMemo, useState } from "react";
import { StoreLogo } from "../components/BrandImages.tsx";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  MessageCircle,
  Monitor,
  Moon,
  Phone,
  Search,
  ShieldCheck,
  Smartphone,
  Store,
  Sun,
  UserCheck,
} from "lucide-react";
import { useSpmp } from "../context/SpmpContext.tsx";
import type { Currency, PlanTierId } from "../types/spmp.ts";
import { formatMoney, tr } from "../utils/formatters.ts";

export const LandingShell: React.FC = () => {
  const {
    state,
    lang,
    setLang,
    theme,
    setTheme,
    navigateTo,
    setActiveStoreSlug,
  } = useSpmp();

  const [planCurrency, setPlanCurrency] = useState<Currency>("YER");
  const [billingCycleUi, setBillingCycleUi] = useState<"monthly" | "annual">("monthly");
  const [selectedPlanTier, setSelectedPlanTier] = useState<PlanTierId>("pro");

  // Quick lookup widget (OEM / SKU / invoice / reference)
  const [lookupQuery, setLookupQuery] = useState("");

  // Active merchant portals filter
  const [storeSearch, setStoreSearch] = useState("");

  // Copy settlement summary state
  const [copiedSummary, setCopiedSummary] = useState(false);

  // Public merchant registration request state
  const [regSlug, setRegSlug] = useState("");
  const [regName, setRegName] = useState("");
  const [regBrandAr, setRegBrandAr] = useState("");
  const [regBrandEn, setRegBrandEn] = useState("");
  const [regContactName, setRegContactName] = useState("");
  const [regContactEmail, setRegContactEmail] = useState("");
  const [regCity, setRegCity] = useState("صنعاء");
  const [regPhone, setRegPhone] = useState("");
  const [regWhatsapp, setRegWhatsapp] = useState("");
  const [regPaymentMethod, setRegPaymentMethod] = useState("kuraimi");
  const [regTransferRef, setRegTransferRef] = useState("");
  const [regMarketplaceOptIn, setRegMarketplaceOptIn] = useState(true);
  const [regNotes, setRegNotes] = useState("");
  const [regWebsiteTrap, setRegWebsiteTrap] = useState("");
  const [regSubmitting, setRegSubmitting] = useState(false);
  const [regError, setRegError] = useState("");
  const [regResult, setRegResult] = useState<{
    id: string;
    slug: string;
    status: string;
  } | null>(null);

  const activeStores = useMemo(
    () => state.stores.filter((s) => s.isActive),
    [state.stores]
  );

  const filteredPortals = useMemo(() => {
    const q = storeSearch.trim().toLowerCase();
    if (!q) return activeStores;
    return activeStores.filter(
      (st) =>
        st.slug.toLowerCase().includes(q) ||
        st.nameAr.toLowerCase().includes(q) ||
        st.nameEn.toLowerCase().includes(q) ||
        st.cityAr.toLowerCase().includes(q) ||
        st.cityEn.toLowerCase().includes(q)
    );
  }, [activeStores, storeSearch]);

  const totalPartsCount = state.parts.filter((p) => p.isPublished).length;
  const totalWarehousesCount = state.warehouses.length;
  const totalOrdersCount = state.orders?.length ?? 0;

  const plansList = useMemo(
    () => Object.values(state.plans || {}),
    [state.plans]
  );

  const activePlanDef = useMemo(
    () => plansList.find((p) => p.id === selectedPlanTier) || plansList[0],
    [plansList, selectedPlanTier]
  );

  const computedAmount = useMemo(() => {
    if (!activePlanDef) return 0;
    const base = activePlanDef.prices?.[planCurrency] ?? 0;
    return billingCycleUi === "annual" ? Math.round(base * 10) : base;
  }, [activePlanDef, planCurrency, billingCycleUi]);

  const ArrowIcon = lang === "ar" ? ArrowLeft : ArrowRight;

  const handleLookupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = lookupQuery.trim();
    if (cleaned) {
      try {
        sessionStorage.setItem("spmp_initial_search", cleaned);
      } catch {
        // ignore storage errors
      }
    }
    navigateTo("marketplace");
  };

  const handleCopySettlement = async () => {
    const textToCopy = [
      `Platform: SPMP Yemen (spareparts-ye.online)`,
      `Store Slug: ${regSlug.trim().toLowerCase() || "pending-slug"}`,
      `Plan: ${selectedPlanTier} (${billingCycleUi})`,
      `Amount: ${formatMoney(computedAmount, planCurrency)}`,
      `Method: ${regPaymentMethod}`,
      regTransferRef.trim() ? `Ref: ${regTransferRef.trim()}` : "",
    ]
      .filter(Boolean)
      .join(" | ");

    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleMerchantRegistrationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError("");
    setRegResult(null);
    setRegSubmitting(true);

    const combinedNotes = [
      regTransferRef.trim() ? `Transfer Ref: ${regTransferRef.trim()}` : "",
      regNotes.trim(),
    ]
      .filter(Boolean)
      .join(" | ");

    try {
      const response = await fetch("/api/v1/public/merchant-registrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: regSlug.trim().toLowerCase(),
          name: regName.trim(),
          brand_name_ar: regBrandAr.trim() || null,
          brand_name_en: regBrandEn.trim() || null,
          contact_name: regContactName.trim(),
          contact_email: regContactEmail.trim() || null,
          city: regCity.trim() || "صنعاء",
          phone: regPhone.trim() || null,
          whatsapp: regWhatsapp.trim() || null,
          default_currency: planCurrency,
          plan_tier: selectedPlanTier,
          billing_cycle: billingCycleUi === "annual" ? "yearly" : "monthly",
          payment_method: regPaymentMethod,
          marketplace_opt_in: regMarketplaceOptIn,
          notes: combinedNotes || null,
          website: regWebsiteTrap,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setRegError(
          typeof data?.detail === "string"
            ? data.detail
            : tr(
                lang,
                "تعذر إرسال طلب تسجيل المتجر.",
                "Failed to submit merchant registration."
              )
        );
        return;
      }
      setRegResult({
        id: String(data.id),
        slug: String(data.slug),
        status: String(data.status),
      });
      setRegSlug("");
      setRegName("");
      setRegBrandAr("");
      setRegBrandEn("");
      setRegContactName("");
      setRegContactEmail("");
      setRegPhone("");
      setRegWhatsapp("");
      setRegTransferRef("");
      setRegNotes("");
    } catch {
      setRegError(
        tr(
          lang,
          "حدث خطأ في الاتصال بالخادم.",
          "Network error while submitting request."
        )
      );
    } finally {
      setRegSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#071410] text-slate-900 dark:text-emerald-50">
      {/* 1. Top Navigation Bar with spareparts-ye Logo & Theme/Language Controls */}
      <header className="sticky top-0 z-20 border-b border-slate-200 dark:border-[#18332a] bg-white/95 dark:bg-[#0a1a15]/95 backdrop-blur">
        <div className="max-w-[1360px] mx-auto flex flex-wrap items-center justify-between gap-4 px-6 py-3.5">
          <div className="flex items-center gap-3">
            <a
              href="#/"
              onClick={(e) => {
                e.preventDefault();
                navigateTo("landing");
              }}
              className="inline-flex items-center gap-3"
            >
              <img
                src="/logo.svg"
                alt="spareparts-ye.online"
                className="w-9 h-9 rounded-xl object-contain bg-emerald-50 dark:bg-emerald-950/60 p-1 border border-emerald-200/80 dark:border-emerald-800/60"
              />
              <div>
                <span className="text-base font-bold tracking-tight text-slate-900 dark:text-emerald-50 block">
                  {tr(
                    lang,
                    "منصة قطع الغيار والمستودعات الموحدة (SPMP)",
                    "SPMP — Unified Spare Parts & Warehouse Platform"
                  )}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  spareparts-ye.online ·{" "}
                  {tr(
                    lang,
                    "سوق التوافق الهندسي وبوابات التجار والمستودعات",
                    "Fitment Marketplace, Merchant Portals & Warehouse ERP"
                  )}
                </span>
              </div>
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            <button
              type="button"
              onClick={() => navigateTo("marketplace")}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
            >
              {tr(lang, "سوق قطع الغيار", "Marketplace")}
            </button>
            <button
              type="button"
              onClick={() => navigateTo("portal")}
              className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 transition-colors"
            >
              {tr(lang, "بوابة العملاء", "Client Portal")}
            </button>
            <button
              type="button"
              onClick={() => navigateTo("workspace")}
              className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] hover:border-emerald-600 transition-colors"
            >
              {tr(lang, "دخول التجار (/app)", "Merchant Login (/app)")}
            </button>

            {/* Theme Switcher */}
            <button
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              aria-label={tr(lang, "تبديل المظهر", "Toggle theme")}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 transition-colors"
            >
              {theme === "dark" ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                  <span>{tr(lang, "نهاري", "Light")}</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-emerald-700" />
                  <span>{tr(lang, "ليلي", "Dark")}</span>
                </>
              )}
            </button>

            {/* Language Switcher */}
            <button
              type="button"
              onClick={() => setLang(lang === "ar" ? "en" : "ar")}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 transition-colors"
            >
              <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{lang === "ar" ? "EN" : "العربية"}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1360px] mx-auto px-6 py-8 space-y-10">
        {/* 2. Hero + Quick OEM / Order Lookup Card */}
        <section className="rounded-2xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-6 md:p-8 shadow-sm">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-7 space-y-3">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                <span>
                  {tr(
                    lang,
                    "البنية السحابية لقطع الغيار والمولدات والمعدات في اليمن",
                    "Cloud Infrastructure for Auto Parts, Generators & Heavy Equipment"
                  )}
                </span>
              </div>
              <h1 className="text-2xl sm:text-3xl lg:text-[2.15rem] font-bold tracking-tight text-slate-900 dark:text-emerald-50 leading-[1.22]">
                {tr(
                  lang,
                  "المنصة المتكاملة لمتاجر قطع الغيار وإدارة المستودعات وبوابات العملاء",
                  "Integrated Spare Parts Marketplace, Warehouse ERP & Client Portals"
                )}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                {tr(
                  lang,
                  "كتالوج أصناف متعدد المتاجر (جملة وتجزئة)، إدارة الفروع والمستودعات بأرصدة الأربعة، بوابة عملاء مستقلة لكل متجر لطلبات الشراء وكشوف الحساب، وصفحة رئيسية لكل متجر بمعرّفه الخاص.",
                  "Multi-store parts catalog (wholesale & retail), 4-bucket warehouse inventory, per-store client portals for orders & statements, and dedicated <slug> store home pages."
                )}
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href="#merchant-registration"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors"
                >
                  <span>
                    {tr(lang, "سجّل متجرك الآن", "Register Your Store")}
                  </span>
                  <ArrowIcon className="w-3.5 h-3.5" />
                </a>
                <a
                  href="#active-portals"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors"
                >
                  <Store className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    {tr(lang, "استعراض بوابات المتاجر", "Browse Active Stores")}
                  </span>
                </a>
              </div>
            </div>

            {/* Quick Part / OEM / Reference Lookup Box */}
            <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0d211b] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300">
                  {tr(
                    lang,
                    "البحث السريع عن رقم قطعة OEM أو بديل أو قدرة kVA",
                    "Quick OEM Part, Cross-Reference & kVA Lookup"
                  )}
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  OEM / SKU
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {tr(
                  lang,
                  "ابحث مباشرة برقم القطعة بدون شرطات (مثل 0446560320) أو باسم القطعة للانتقال إلى السوق الموحد.",
                  "Search by normalized part number (e.g. 0446560320), OEM code, or part title in the marketplace."
                )}
              </p>
              <form onSubmit={handleLookupSubmit} className="flex items-center gap-2">
                <input
                  type="text"
                  value={lookupQuery}
                  onChange={(e) => setLookupQuery(e.target.value)}
                  placeholder={tr(
                    lang,
                    "أدخل رقم القطعة OEM أو اسم الصنف...",
                    "Enter OEM part number or SKU..."
                  )}
                  className="flex-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091813] text-xs"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 dark:bg-emerald-500 text-white dark:text-slate-950 text-xs font-bold whitespace-nowrap"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>{tr(lang, "بحث", "Search")}</span>
                </button>
              </form>
            </div>
          </div>
        </section>

        {/* 3. Active Merchant / Store Portals ("بوابات المنشآت النشطة") */}
        <section
          id="active-portals"
          className="rounded-2xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-6 md:p-8 shadow-sm space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                  {tr(
                    lang,
                    "بوابات المنشآت النشطة (صفحة المتجر وبوابة العملاء)",
                    "Active Merchant Portals (Store Home & Client Portal)"
                  )}
                </h2>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300">
                  {activeStores.length} {tr(lang, "منشأة نشطة", "active")}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {tr(
                  lang,
                  "لكل متجر صفحته الخاصة بمعرّف (<slug>) وبوابة عملائه الخاصة لمتابعة الطلبات وكشوف الحساب.",
                  "Each store has its own <slug> storefront home page and dedicated client portal."
                )}
              </p>
            </div>

            <div className="w-full sm:w-72 relative">
              <input
                type="text"
                value={storeSearch}
                onChange={(e) => setStoreSearch(e.target.value)}
                placeholder={tr(
                  lang,
                  "ابحث باسم المتجر أو المعرّف أو المدينة...",
                  "Search store name, slug, or city..."
                )}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredPortals.map((st) => (
              <div
                key={st.id}
                className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0d211b] p-4 flex flex-col justify-between gap-4 hover:border-emerald-500/60 transition-colors"
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <StoreLogo name={tr(lang, st.nameAr, st.nameEn)} imageUrl={st.logoUrl} className="w-10 h-10" />
                      <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50 truncate">
                        {tr(lang, st.nameAr, st.nameEn)}
                      </h3>
                    </div>
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase bg-emerald-500/15 text-emerald-800 dark:text-emerald-300">
                      {st.planTier}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-1">
                    {tr(lang, st.taglineAr, st.taglineEn)}
                  </p>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                    <span className="font-mono" dir="ltr">
                      /{st.slug} · {st.slug}.spareparts-ye.online
                    </span>
                    <span>
                      {tr(lang, st.cityAr, st.cityEn)} · {st.defaultCurrency}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-200 dark:border-[#18332a]">
                  <a
                    href={`/portal/${encodeURIComponent(st.slug)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0a1a15] text-[11px] font-semibold hover:border-emerald-600 transition-colors"
                  >
                    <UserCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                    <span>{tr(lang, "بوابة العملاء", "Client Portal")}</span>
                  </a>

                  <div className="flex items-center gap-1.5">
                    <a
                      href={`/store/${encodeURIComponent(st.slug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-600/40 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-[11px] font-semibold hover:bg-emerald-100/70 transition-colors"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span className="font-mono">/{st.slug}</span>
                    </a>

                    <button
                      type="button"
                      onClick={() => {
                        setActiveStoreSlug(st.slug);
                        navigateTo("workspace", st.slug);
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold transition-colors"
                    >
                      <span>{tr(lang, "دخول", "Enter")}</span>
                      <ArrowIcon className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 4. Plans & Billing Selector ("اشترك وفعّل منشأتك التجارية فوراً") */}
        <section
          id="pricing-plans"
          className="rounded-2xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-6 md:p-8 shadow-sm space-y-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "اشترك وفعّل منشأتك التجارية فوراً",
                  "Choose Your Plan & Launch Your Store"
                )}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {tr(
                  lang,
                  "اختر الباقة ودورة الفوترة والعملة ثم أرسل طلب التسجيل ليتم تفعيل حسابك والمستودع الرئيسي.",
                  "Pick a plan tier, billing cycle, and currency, then submit your registration request below."
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {/* Billing Cycle Switcher */}
              <div className="inline-flex rounded-xl border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setBillingCycleUi("monthly")}
                  className={`px-3 py-1.5 rounded-lg transition-colors ${
                    billingCycleUi === "monthly"
                      ? "bg-emerald-600 text-white"
                      : "text-slate-600 dark:text-slate-300"
                  }`}
                >
                  {tr(lang, "شهري", "Monthly")}
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycleUi("annual")}
                  className={`px-3 py-1.5 rounded-lg transition-colors ${
                    billingCycleUi === "annual"
                      ? "bg-emerald-600 text-white"
                      : "text-slate-600 dark:text-slate-300"
                  }`}
                >
                  {tr(lang, "سنوي (10 أشهر)", "Annual (10x)")}
                </button>
              </div>

              {/* Currency Switcher */}
              <div className="inline-flex rounded-xl border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] p-1 text-xs font-mono font-semibold">
                {(["YER", "SAR", "USD"] as Currency[]).map((cur) => (
                  <button
                    key={cur}
                    type="button"
                    onClick={() => setPlanCurrency(cur)}
                    className={`px-3 py-1.5 rounded-lg transition-colors ${
                      planCurrency === cur
                        ? "bg-slate-900 dark:bg-emerald-500 text-white dark:text-slate-950"
                        : "text-slate-600 dark:text-slate-300"
                    }`}
                  >
                    {cur}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {plansList.map((plan) => {
              const isSelected = selectedPlanTier === plan.id;
              const rawPrice = plan.prices?.[planCurrency] ?? 0;
              const displayPrice =
                billingCycleUi === "annual" ? Math.round(rawPrice * 10) : rawPrice;
              return (
                <div
                  key={plan.id}
                  onClick={() => setSelectedPlanTier(plan.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedPlanTier(plan.id);
                    }
                  }}
                  className={`cursor-pointer rounded-2xl border p-5 flex flex-col justify-between gap-4 transition-all ${
                    isSelected
                      ? "border-emerald-600 ring-2 ring-emerald-500/30 bg-emerald-50/40 dark:bg-emerald-950/20"
                      : "border-slate-200 dark:border-[#1c382f] bg-slate-50/60 dark:bg-[#0d211b] hover:border-emerald-500/50"
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                        {tr(lang, plan.nameAr, plan.nameEn)}
                      </h3>
                      <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-[#153128] text-slate-700 dark:text-emerald-200">
                        {isSelected
                          ? tr(lang, "محددة", "Selected")
                          : plan.id.toUpperCase()}
                      </span>
                    </div>

                    <div className="font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {formatMoney(displayPrice, planCurrency)}{" "}
                      <span className="text-xs font-sans font-normal text-slate-500 dark:text-slate-400">
                        /{" "}
                        {billingCycleUi === "annual"
                          ? tr(lang, "سنة", "year")
                          : tr(lang, "شهر", "month")}
                      </span>
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      {tr(lang, plan.audienceAr, plan.audienceEn)}
                    </p>

                    <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-200 pt-2 border-t border-slate-200 dark:border-[#18332a]">
                      <li className="flex items-center gap-2">
                        <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>
                          {plan.maxParts}{" "}
                          {tr(lang, "صنف مفهرس كحد أقصى", "indexed parts max")}
                        </span>
                      </li>
                      <li className="flex items-center gap-2">
                        <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>
                          {plan.maxWarehouses}{" "}
                          {tr(lang, "مستودعات", "warehouses")} · {plan.maxStaffSeats}{" "}
                          {tr(lang, "مقاعد موظفين", "staff seats")}
                        </span>
                      </li>
                      <li className="flex items-center gap-2">
                        <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>
                          {tr(
                            lang,
                            "قيود محاسبية متوازنة وحوكمة اعتمادات",
                            "Double-entry ledger & governance approvals"
                          )}
                        </span>
                      </li>
                    </ul>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedPlanTier(plan.id);
                      document
                        .getElementById("merchant-registration")
                        ?.scrollIntoView({ behavior: "smooth" });
                    }}
                    className={`w-full py-2 rounded-xl text-xs font-bold transition-colors ${
                      isSelected
                        ? "bg-emerald-600 text-white"
                        : "bg-slate-900 dark:bg-[#153128] text-white hover:bg-emerald-700"
                    }`}
                  >
                    {tr(lang, "اختيار هذه الباقة", "Select Plan")}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* 5. Two-Column Settlement Summary + Public Merchant Registration Form */}
        <section
          id="merchant-registration"
          className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
        >
          {/* Left Column: Official Settlement & Activation Summary */}
          <div className="lg:col-span-4 rounded-2xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "ملخص التسوية والتفعيل",
                  "Settlement & Activation Summary"
                )}
              </h2>
              <button
                type="button"
                onClick={() => void handleCopySettlement()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#214237] text-[11px] font-semibold"
              >
                <Copy className="w-3 h-3" />
                <span>
                  {copiedSummary
                    ? tr(lang, "تم النسخ", "Copied")
                    : tr(lang, "نسخ", "Copy")}
                </span>
              </button>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-[#0d211b] border border-slate-200 dark:border-[#1c382f] p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">
                  {tr(lang, "الباقة المختارة:", "Selected Plan:")}
                </span>
                <span className="font-mono font-bold uppercase text-emerald-700 dark:text-emerald-400">
                  {selectedPlanTier} ({billingCycleUi})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">
                  {tr(lang, "المبلغ التقديري:", "Estimated Amount:")}
                </span>
                <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                  {formatMoney(computedAmount, planCurrency)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">
                  {tr(lang, "رابط المتجر الخاص:", "Store Route Preview:")}
                </span>
                <span className="font-mono text-slate-800 dark:text-slate-200" dir="ltr">
                  /{regSlug.trim().toLowerCase() || "your-store"}
                </span>
              </div>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {tr(
                lang,
                "بعد إرسال الطلب، يظهر فوراً في قائمة المراجعة ليتم اعتماد المتجر وتوليد هويته التجارية والمستودع الرئيسي WH-MAIN وصفحته وبوابة عملائه.",
                "Once submitted, your request enters the review queue to provision your tenant record, store branding, WH-MAIN warehouse, store page, and client portal."
              )}
            </p>
          </div>

          {/* Right Column: Merchant Registration Request Form */}
          <div className="lg:col-span-8 rounded-2xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-6 md:p-7 shadow-sm space-y-5">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "طلب تسجيل وتفعيل منشأة تجارية جديدة",
                  "New Merchant Registration Request"
                )}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {tr(
                  lang,
                  "أدخل بيانات متجرك ومسؤول الحساب لإرسال طلب الاعتماد.",
                  "Fill in your business and contact details to submit a merchant registration request."
                )}
              </p>
            </div>

            <form
              onSubmit={handleMerchantRegistrationSubmit}
              className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs"
            >
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={regWebsiteTrap}
                onChange={(e) => setRegWebsiteTrap(e.target.value)}
                className="hidden"
                aria-hidden="true"
              />

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم المتجر / المنشأة*", "Business / Store Name*")}
                </label>
                <input
                  type="text"
                  required
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder={tr(
                    lang,
                    "مؤسسة تعز لقطع الغيار",
                    "Taiz Spare Parts Trading"
                  )}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "معرّف المتجر (Slug)*", "Store Slug*")}
                </label>
                <input
                  type="text"
                  required
                  value={regSlug}
                  onChange={(e) => setRegSlug(e.target.value)}
                  placeholder="taiz-spare-parts"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] font-mono"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم المالك / المسؤول*", "Contact / Owner Name*")}
                </label>
                <input
                  type="text"
                  required
                  value={regContactName}
                  onChange={(e) => setRegContactName(e.target.value)}
                  placeholder={tr(lang, "محمد الشرعبي", "Mohammed Al-Sharabi")}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الجوال / واتساب", "Phone / WhatsApp")}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={regPhone}
                    onChange={(e) => setRegPhone(e.target.value)}
                    placeholder="+967 ..."
                    className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                  <input
                    type="text"
                    value={regWhatsapp}
                    onChange={(e) => setRegWhatsapp(e.target.value)}
                    placeholder={tr(lang, "واتساب", "WhatsApp")}
                    className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "البريد الإلكتروني", "Email Address")}
                </label>
                <input
                  type="email"
                  value={regContactEmail}
                  onChange={(e) => setRegContactEmail(e.target.value)}
                  placeholder="store@example.com"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المدينة", "City")}
                </label>
                <input
                  type="text"
                  value={regCity}
                  onChange={(e) => setRegCity(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الاسم التجاري بالعربية", "Arabic Brand Name")}
                </label>
                <input
                  type="text"
                  value={regBrandAr}
                  onChange={(e) => setRegBrandAr(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الاسم التجاري بالإنجليزية", "English Brand Name")}
                </label>
                <input
                  type="text"
                  value={regBrandEn}
                  onChange={(e) => setRegBrandEn(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "طريقة الدفع", "Payment Method")}
                </label>
                <select
                  value={regPaymentMethod}
                  onChange={(e) => setRegPaymentMethod(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  <option value="kuraimi">
                    {tr(lang, "تحويل بنكي / الكريمي", "Kuraimi / Bank Transfer")}
                  </option>
                  <option value="bank_transfer">
                    {tr(lang, "تحويل بنكي", "Bank Transfer")}
                  </option>
                  <option value="cash">
                    {tr(lang, "نقداً / محفظة", "Cash / Wallet")}
                  </option>
                </select>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "رقم مرجع التحويل (اختياري)", "Transfer Reference (Optional)")}
                </label>
                <input
                  type="text"
                  value={regTransferRef}
                  onChange={(e) => setRegTransferRef(e.target.value)}
                  placeholder="REF-12345"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] font-mono"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1">
                  {tr(lang, "ملاحظات إضافية", "Notes")}
                </label>
                <input
                  type="text"
                  value={regNotes}
                  onChange={(e) => setRegNotes(e.target.value)}
                  placeholder={tr(
                    lang,
                    "تخصص القطع (سيارات، مولدات، معدات ثقيلة) أو تفاصيل إضافية...",
                    "Parts specialty (auto, diesel generators, heavy machinery) or extra notes..."
                  )}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-4 pt-1">
                <label className="inline-flex items-center gap-2 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={regMarketplaceOptIn}
                    onChange={(e) => setRegMarketplaceOptIn(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>
                    {tr(
                      lang,
                      "إدراج المتجر في سوق قطع الغيار العام بعد الاعتماد",
                      "Include store in public marketplace upon approval"
                    )}
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={regSubmitting}
                  className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold transition-colors"
                >
                  {regSubmitting
                    ? tr(lang, "جاري الإرسال...", "Submitting...")
                    : tr(
                        lang,
                        `متابعة وإرسال الطلب (${formatMoney(computedAmount, planCurrency)})`,
                        `Submit Registration (${formatMoney(computedAmount, planCurrency)})`
                      )}
                </button>
              </div>

              {regError && (
                <p
                  role="alert"
                  className="sm:col-span-2 text-xs text-rose-600 dark:text-rose-400 font-semibold"
                >
                  {regError}
                </p>
              )}

              {regResult && (
                <div className="sm:col-span-2 rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40 p-3.5 text-xs text-emerald-800 dark:text-emerald-200 font-semibold">
                  {tr(
                    lang,
                    `تم إرسال طلب تسجيل المتجر (${regResult.slug}) بنجاح — الحالة: ${regResult.status} · رقم الطلب: ${regResult.id}`,
                    `Registration submitted for (${regResult.slug}) — Status: ${regResult.status} · Request ID: ${regResult.id}`
                  )}
                </div>
              )}
            </form>
          </div>
        </section>

        {/* 6. Live Platform KPI Strip */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-4 flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                {tr(lang, "توازن دفتر الأستاذ", "General Ledger Balance")}
              </p>
              <p className="font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1.5">
                Σ DR = Σ CR
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {tr(lang, "مطابقة قيود المحاسبة والأرصدة", "Balanced entries & stock buckets")}
              </p>
            </div>
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-4 flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                {tr(lang, "الطلبات والعملاء", "Orders & Accounts")}
              </p>
              <p className="font-mono text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1.5">
                {totalOrdersCount}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {tr(lang, "طلبات وبوابات عملاء معتمدة", "Recorded buyer orders & portals")}
              </p>
            </div>
            <Building2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-4 flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                {tr(lang, "المتاجر والعملات النشطة", "Active Stores & Currencies")}
              </p>
              <p className="font-mono text-2xl font-bold text-indigo-700 dark:text-indigo-400 tabular-nums mt-1.5">
                {activeStores.length} · YER/SAR/USD
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {tr(lang, "منشآت نشطة متعددة العملات", "Multi-currency active merchants")}
              </p>
            </div>
            <Store className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-4 flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                {tr(lang, "المستودعات والأصناف التجارية", "Warehouses & Catalog SKUs")}
              </p>
              <p className="font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1.5">
                {totalPartsCount}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {tr(
                  lang,
                  `${totalWarehousesCount} مستودع · ${totalPartsCount} صنف نشط`,
                  `${totalWarehousesCount} warehouses · ${totalPartsCount} active SKUs`
                )}
              </p>
            </div>
            <Store className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
        </section>

        {/* 7. About the Platform & Financial Methodology */}
        <section className="rounded-2xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-6 md:p-8 shadow-sm">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
            <div className="lg:col-span-5 space-y-2.5">
              <a
                href="tel:+9677736735733"
                className="w-full flex items-center justify-between px-4 py-3 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0d211b] hover:border-emerald-500/60 transition-colors text-xs font-mono font-bold text-slate-800 dark:text-emerald-100"
                dir="ltr"
              >
                <span>+967 773 673 5733</span>
                <Phone className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              </a>
              <a
                href="https://wa.me/9677736735733"
                target="_blank"
                rel="noreferrer"
                className="w-full flex items-center justify-between px-4 py-3 rounded-xl border border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/50 transition-colors text-xs font-bold text-emerald-800 dark:text-emerald-300"
              >
                <span>
                  {tr(
                    lang,
                    "التواصل المباشر مع المنصة",
                    "Direct Contact with Platform Team"
                  )}
                </span>
                <MessageCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              </a>
            </div>

            <div className="lg:col-span-7 space-y-2 lg:text-end">
              <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400">
                {tr(
                  lang,
                  "عن المنصة والمنهج المالي",
                  "About the Platform & Financial Methodology"
                )}
              </p>
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "منصة قطع الغيار والمستودعات الموحدة (SPMP)",
                  "Unified Spare Parts & Warehouse Platform (SPMP)"
                )}
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {tr(
                  lang,
                  "تمكين متاجر قطع الغيار والمولدات والمعدات من إدارة الفروع والمستودعات وطلبات العملاء والموردين بشفافية مالية متوازنة وتقارير فورية.",
                  "Enabling spare parts merchants, distributors, and workshops to manage branches, multi-bucket warehouses, buyer orders, and supplier settlements with transparent accounting."
                )}
              </p>
            </div>
          </div>
        </section>

        {/* 8. Official Applications ("التطبيقات الرسمية") */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "التطبيقات الرسمية", "Official Applications")}
              </h2>
              <span className="text-xs font-mono text-slate-400">1.1.0v</span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-5 flex items-center justify-between gap-4 shadow-sm">
              <div className="flex items-center gap-3.5">
                <span className="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 text-emerald-700 dark:text-emerald-400 shrink-0">
                  <Smartphone className="w-5 h-5" />
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, "تطبيق أندرويد (.apk)", "Android App (.apk)")}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                    {tr(
                      lang,
                      "للعمل الميداني ومتابعة الطلبات والمخزون من الجوال.",
                      "For field sales, stock checks, and order tracking on mobile."
                    )}
                  </p>
                  <p className="text-[11px] font-mono text-slate-400 mt-1">
                    5.75 MB · SPMP-Mobile-Release-spareparts-ye.apk
                  </p>
                </div>
              </div>
              <a
                href="#/downloads/spmp-android.apk"
                onClick={(e) => {
                  e.preventDefault();
                  navigateTo("marketplace");
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap shrink-0 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{tr(lang, "تنزيل", "Download")}</span>
              </a>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-5 flex items-center justify-between gap-4 shadow-sm">
              <div className="flex items-center gap-3.5">
                <span className="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 text-emerald-700 dark:text-emerald-400 shrink-0">
                  <Monitor className="w-5 h-5" />
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, "تطبيق ويندوز (.exe)", "Windows App (.exe)")}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                    {tr(
                      lang,
                      "نسخة مكتبية للمكاتب والمخازن ونقاط البيع والاعتماد.",
                      "Desktop client for counter sales, warehouses, and approvals."
                    )}
                  </p>
                  <p className="text-[11px] font-mono text-slate-400 mt-1">
                    5.90 MB · SPMP-Setup-Win64.exe
                  </p>
                </div>
              </div>
              <a
                href="#/downloads/spmp-windows.exe"
                onClick={(e) => {
                  e.preventDefault();
                  navigateTo("workspace");
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap shrink-0 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{tr(lang, "تنزيل", "Download")}</span>
              </a>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 dark:border-[#18332a] bg-slate-100/70 dark:bg-[#081612] mt-10">
        <div className="max-w-[1360px] mx-auto px-6 py-5 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
          <div className="inline-flex items-center justify-center gap-2">
            <img src="/logo.svg" alt="spareparts-ye" className="w-4 h-4 object-contain" />
            <span>
              {tr(
                lang,
                "منصة قطع الغيار والمستودعات الموحدة (SPMP) — spareparts-ye.online",
                "Unified Spare Parts & Warehouse Platform (SPMP) — spareparts-ye.online"
              )}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-4 text-[11px]">
            <button
              type="button"
              onClick={() => navigateTo("marketplace")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400"
            >
              {tr(lang, "سوق قطع الغيار", "Marketplace")}
            </button>
            <button
              type="button"
              onClick={() => navigateTo("portal")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400"
            >
              {tr(lang, "بوابة العملاء", "Client Portal")}
            </button>
            <button
              type="button"
              onClick={() => navigateTo("workspace")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400"
            >
              {tr(lang, "مساحة العمل", "Workspace")}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
