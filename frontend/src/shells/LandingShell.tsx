import React, { useState } from "react";
import { ArrowLeft, ArrowRight, Building2, Check, Compass, ShieldCheck, Store } from "lucide-react";
import { useSpmp } from "../context/SpmpContext.tsx";
import type { Currency } from "../types/spmp.ts";
import { formatMoney, labelVertical, tr } from "../utils/formatters.ts";

export const LandingShell: React.FC = () => {
  const { state, lang, navigateTo } = useSpmp();
  const [planCurrency, setPlanCurrency] = useState<Currency>("YER");

  const activeStores = state.stores.filter((s) => s.isActive);
  const totalPartsCount = state.parts.filter((p) => p.isPublished).length;
  const totalWarehousesCount = state.warehouses.length;

  const ArrowIcon = lang === "ar" ? ArrowLeft : ArrowRight;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#071410] text-slate-900 dark:text-emerald-50">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="border-b border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15]">
        <div className="max-w-[1360px] mx-auto flex items-center justify-between gap-8 px-6 py-4">
          {/* Zone 1: Single text element brand wordmark */}
          <a
            href="#/"
            onClick={(e) => {
              e.preventDefault();
              navigateTo("landing");
            }}
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-emerald-50 whitespace-nowrap shrink-0"
          >
            {tr(lang, "منصة قطع الغيار — SPMP", "SPMP — Spare Parts Platform")}
          </a>

          {/* Zone 2: 4 concise single-line navigation links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a
              href="#/marketplace"
              onClick={(e) => {
                e.preventDefault();
                navigateTo("marketplace");
              }}
              className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {tr(lang, "سوق قطع الغيار", "Marketplace")}
            </a>
            <a
              href="#capabilities"
              className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {tr(lang, "النظام والحوكمة", "ERP & Governance")}
            </a>
            <a
              href="#stores-directory"
              className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {tr(lang, "دليل المتاجر", "Stores Directory")}
            </a>
            <a
              href="#pricing-plans"
              className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {tr(lang, "باقات المتاجر", "SaaS Plans")}
            </a>
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => navigateTo("workspace")}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {tr(lang, "مساحة عمل المتجر", "Store Workspace")}
            </button>
          </div>
        </div>
      </header>

      {/* Hero + Prominent "Marketplace for Spare Parts - Yemen Platform" Card */}
      <section className="border-b border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#091813]">
        <div className="max-w-[1360px] mx-auto px-6 py-14 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            {/* Left / Primary Proposition */}
            <div className="lg:col-span-7 flex flex-col justify-between space-y-8">
              <div className="space-y-5">
                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400 tracking-wide">
                  {tr(
                    lang,
                    "منصة سحابية متكاملة لمتاجر قطع غيار السيارات والمولدات والآلات الصناعية",
                    "Multi-Store SaaS & B2B Commerce Infrastructure for Automotive & Power Generation"
                  )}
                </p>
                <h1 className="text-3xl sm:text-4xl lg:text-[2.75rem] font-bold tracking-tight text-slate-900 dark:text-emerald-50 leading-[1.18] max-w-2xl">
                  {tr(
                    lang,
                    "منصة قطع الغيار — SPMP لإدارة المتاجر والمستودعات وسوق التوافق الهندسي",
                    "SPMP: Spare Parts Marketplace Platform & Multi-Warehouse Store ERP"
                  )}
                </h1>
                <p className="text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                  {tr(
                    lang,
                    "افصل بين تجربة المشتري في السوق وبوابة عملاء المتجر، وبين عمليات المستودعات ذات الأرصدة الأربعة والقيود المحاسبية المتوازنة وحوكمة الاعتمادات داخل مساحة عمل كل متجر.",
                    "Unify normalized OEM/interchange search and generator kVA fitment discovery with dedicated B2B Store Client Portals, 4-bucket warehouse stock control, and double-entry accounting."
                  )}
                </p>
              </div>

              {/* Entry Buttons for Store Workspace & Platform Admin */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => navigateTo("workspace")}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors whitespace-nowrap"
                >
                  <Building2 className="w-4 h-4" />
                  <span>{tr(lang, "دخول مساحة عمل المتجر (/app)", "Open Store Workspace (/app)")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo("admin")}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-lg border border-slate-300 dark:border-[#23473b] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-slate-800 dark:text-emerald-50 text-sm font-semibold transition-colors whitespace-nowrap"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>{tr(lang, "إدارة المنصة (/admin)", "Platform Admin (/admin)")}</span>
                </button>
              </div>
            </div>

            {/* Right / Prominent Featured Card: "Marketplace for Spare Parts - Yemen Platform" */}
            <div className="lg:col-span-5 flex">
              <div className="w-full rounded-2xl border border-emerald-600/35 dark:border-emerald-500/35 bg-slate-50 dark:bg-[#0d211b] p-7 flex flex-col justify-between space-y-6">
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                    <span>{tr(lang, "السوق الموحد المستقل", "Standalone Multi-Store Catalog")}</span>
                    <span className="font-mono tabular-nums">/marketplace</span>
                  </div>

                  <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                    Marketplace for Spare Parts - Yemen Platform
                  </h2>
                  <p className="text-sm font-semibold text-emerald-800 dark:text-emerald-300">
                    {tr(
                      lang,
                      "سوق قطع الغيار — منصة اليمن للسيارات والمولدات والمعدات الثقيلة",
                      "سوق قطع الغيار — منصة اليمن (Automotive, Diesel Generators & Heavy Trucks)"
                    )}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {tr(
                      lang,
                      "ابحث فوراً بأرقام الوكالة OEM والبدائل المتقاطعة بدون شرطات أو مسافات، أو حسب الموديل وقدرة المولد (kVA)، وانتقل مباشرة إلى واجهة أي متجر أو بوابة عملائه.",
                      "Search across verified Yemeni spare parts stores by normalized SKU, OEM & interchange codes, vehicle make/model/year, or generator kVA rating."
                    )}
                  </p>
                </div>

                {/* Unboxed quantitative summary */}
                <div className="py-3 border-y border-slate-200 dark:border-[#1c382f] flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                  <div>
                    <span className="font-mono font-bold text-base text-slate-900 dark:text-white tabular-nums">
                      {activeStores.length}
                    </span>{" "}
                    <span>{tr(lang, "متاجر نشطة", "Active Stores")}</span>
                  </div>
                  <span aria-hidden="true">·</span>
                  <div>
                    <span className="font-mono font-bold text-base text-slate-900 dark:text-white tabular-nums">
                      {totalPartsCount}
                    </span>{" "}
                    <span>{tr(lang, "صنف مفهرس OEM", "Indexed OEM SKUs")}</span>
                  </div>
                  <span aria-hidden="true">·</span>
                  <div>
                    <span className="font-mono font-bold text-base text-slate-900 dark:text-white tabular-nums">
                      YER / USD / SAR
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => navigateTo("marketplace")}
                  className="w-full py-3.5 px-5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-500 dark:hover:bg-emerald-400 text-white dark:text-slate-950 font-bold text-sm inline-flex items-center justify-between transition-colors"
                >
                  <span>
                    {tr(
                      lang,
                      "فتح سوق قطع الغيار المستقل الآن",
                      "Launch Standalone Spare Parts Marketplace"
                    )}
                  </span>
                  <ArrowIcon className="w-4 h-4 shrink-0" />
                </button>
              </div>
            </div>
          </div>

          {/* Full-width 4-metric operational strip below hero split */}
          <div className="mt-12 pt-8 border-t border-slate-200 dark:border-[#18332a] grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <p className="font-mono text-2xl font-bold text-slate-900 dark:text-emerald-400 tabular-nums">
                4 Buckets
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                {tr(
                  lang,
                  "فعلي · محجوز · مجهز · متاح للبيع في كل مستودع",
                  "On-Hand · Reserved · Staged · Available per warehouse"
                )}
              </p>
            </div>
            <div>
              <p className="font-mono text-2xl font-bold text-slate-900 dark:text-emerald-400 tabular-nums">
                OEM & kVA
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                {tr(
                  lang,
                  "تطبيع تلقائي لأرقام القطع والبدائل وقدرات المولدات",
                  "Normalized SKU/interchange search & generator kVA fitment"
                )}
              </p>
            </div>
            <div>
              <p className="font-mono text-2xl font-bold text-slate-900 dark:text-emerald-400 tabular-nums">
                {totalWarehousesCount} {tr(lang, "مستودعات", "Warehouses")}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                {tr(
                  lang,
                  "تحويلات مخزنية وتسويات خاضعة لاعتمادات الحوكمة",
                  "Inter-warehouse stock transfers & governed adjustments"
                )}
              </p>
            </div>
            <div>
              <p className="font-mono text-2xl font-bold text-slate-900 dark:text-emerald-400 tabular-nums">
                6 {tr(lang, "قنوات سداد", "Local Rails")}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                {tr(
                  lang,
                  "الكريمي · جوالي · ون كاش · جيب · تحويل بنكي · نقداً",
                  "Kuraimi · Jawali · OneCash · Jeeb · Bank Transfer · Cash"
                )}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ERP & Governance Highlights (Asymmetric Bento Grid, Human Editorial Numbering) */}
      <section id="capabilities" className="max-w-[1360px] mx-auto px-6 py-16 space-y-8">
        <div className="max-w-2xl space-y-2">
          <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-emerald-50">
            {tr(
              lang,
              "بنية تشغيلية تفصل السوق العام عن نظام ERP الداخلي لكل متجر",
              "Purpose-Built Architecture Separating Public Discovery from Store ERP"
            )}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {tr(
              lang,
              "كل سطح في SPMP مصمم لدور محدد دون خلط أزرار المستودعات أو القيود المحاسبية بواجهة التسوق.",
              "Each SPMP surface is tailored to a single role—eliminating internal accounting or stock clutter from buyer storefronts."
            )}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 p-7 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] space-y-3">
            <h3 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "01. محرك توافق القطع وأرقام OEM وقدرات المولدات (kVA)",
                "01. Normalized OEM Cross-Reference & Generator kVA Fitment Engine"
              )}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {tr(
                lang,
                "يتجاهل البحث الذكي الشرطات والمسافات والنقاط في أرقام القطع (مثل البحث عن 0446560320 للوصول إلى 04465-60320 أو بدائله)، مع فلاتر مخصصة للشركة والموديل وسنة الصنع ونطاق قدرة المولدات الصناعية بالـ kVA.",
                "Buyers and counter engineers search seamlessly whether they type 0446560320 or 04465-60320, cross-matching OEM numbers, aftermarket equivalents, vehicle year ranges, and diesel generator kVA ratings."
              )}
            </p>
            <p className="text-xs font-mono text-emerald-700 dark:text-emerald-400 pt-1">
              04465-60320 · P55-3004 · Perkins 1104C-44TAG2 (100 kVA) · Stamford SX460
            </p>
          </div>

          <div className="p-7 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] space-y-3">
            <h3 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "02. بوابة عملاء مستقلة لكل متجر",
                "02. Dedicated Store Client Portal"
              )}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {tr(
                lang,
                "تمكّن الورش والمقاولين من الطلب السريع، وإرسال طلبات عروض الأسعار (RFQ) برقم الشاصي VIN، ومحادثة المتجر مباشرة، ورفع إشعارات السداد المحلية.",
                "Workshops and fleet buyers get a dedicated per-store portal (/portal/{slug}) for quick ordering, VIN/kVA RFQs, live order messaging, and local wallet payment proofs."
              )}
            </p>
          </div>

          <div className="p-7 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] space-y-3">
            <h3 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "03. رقابة المخزون بالأرصدة الأربعة",
                "03. Four-Bucket Warehouse Control"
              )}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {tr(
                lang,
                "تتبع دقيق للرصيد الفعلي (On-Hand) والمحجوز للطلبات المؤكدة (Reserved) والمجهز للصرف (Staged) والمتاح الفعلي للبيع (Available) عبر فروع المتجر.",
                "Prevent overselling across branches by separating On-Hand, Reserved, Staged, and Available stock buckets with a full movement ledger."
              )}
            </p>
          </div>

          <div className="lg:col-span-2 p-7 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] space-y-3">
            <h3 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "04. قيود يومية مزدوجة متوازنة وحوكمة اعتمادات (Maker-Checker)",
                "04. Balanced Double-Entry Accounting & Maker-Checker Governance"
              )}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {tr(
                lang,
                "عند اعتماد سداد العميل أو تأكيد الفاتورة يتم توليد قيد محاسبي متوازن (المدين = الدائن)، بينما تخضع تسويات المخزون وتجاوزات الأسعار وسقوف الائتمان لدورة مسودة ثم اعتماد موثقة في سجل التدقيق.",
                "Approved customer payment proofs automatically post balanced debit/credit journal entries, while stock write-offs and price overrides pass through maker-checker approvals and an immutable audit trail."
              )}
            </p>
          </div>
        </div>
      </section>

      {/* Sample Stores Quick Directory */}
      <section
        id="stores-directory"
        className="border-y border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#091813]"
      >
        <div className="max-w-[1360px] mx-auto px-6 py-16 space-y-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-1.5">
              <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-emerald-50">
                {tr(lang, "المتاجر النموذجية على منصة SPMP", "Verified Sample Stores on SPMP")}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {tr(
                  lang,
                  "تصفح واجهة المتجر العامة أو انتقل مباشرة إلى بوابة عملاء كل متجر.",
                  "Inspect each store's public storefront or jump straight into its B2B Store Client Portal."
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigateTo("marketplace")}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap"
            >
              <Compass className="w-4 h-4" />
              <span>{tr(lang, "فتح السوق الموحد لجميع المتاجر", "Browse All Stores in Marketplace")}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {activeStores.map((st) => {
              const storePartCount = state.parts.filter((p) => p.storeSlug === st.slug).length;
              return (
                <div
                  key={st.id}
                  className="p-6 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0c1e18] flex flex-col justify-between space-y-5"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                      <span>{tr(lang, st.cityAr, st.cityEn)}</span>
                      <span className="font-mono">{st.defaultCurrency}</span>
                    </div>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, st.nameAr, st.nameEn)}
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      {tr(lang, st.taglineAr, st.taglineEn)}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
                      {labelVertical(lang, st.primaryVertical)} ·{" "}
                      <span className="font-mono tabular-nums">
                        {storePartCount} {tr(lang, "أصناف", "SKUs")}
                      </span>
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => navigateTo("storefront", st.slug)}
                      className="py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                    >
                      {tr(lang, "واجهة المتجر", "Storefront")}
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateTo("portal", st.slug)}
                      className="py-2 px-3 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#112820] hover:border-emerald-600 text-slate-800 dark:text-emerald-50 text-xs font-semibold transition-colors whitespace-nowrap"
                    >
                      {tr(lang, "بوابة العملاء", "Client Portal")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* SaaS Pricing Plans (YER / USD / SAR) */}
      <section id="pricing-plans" className="max-w-[1360px] mx-auto px-6 py-16 space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-emerald-50">
              {tr(lang, "باقات اشتراك المتاجر على منصة SPMP", "SaaS Store Subscription Plans")}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {tr(
                lang,
                "سقوف واضحة للأصناف والمستودعات ومقاعد الموظفين مع دعم التسعير بالريال اليمني والدولار والريال السعودي.",
                "Transparent catalog, warehouse, and staff seat quotas priced in YER, USD, and SAR."
              )}
            </p>
          </div>

          {/* Interactive Currency Selector */}
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/80 dark:bg-[#0e221c] border border-slate-300/70 dark:border-[#1c382f]">
            {(["YER", "USD", "SAR"] as Currency[]).map((curr) => (
              <button
                key={curr}
                type="button"
                onClick={() => setPlanCurrency(curr)}
                className={`px-3.5 py-1.5 rounded-md text-xs font-mono font-semibold transition-colors whitespace-nowrap ${
                  planCurrency === curr
                    ? "bg-white dark:bg-emerald-600 text-slate-900 dark:text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                {curr}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {state.plans.map((plan) => {
            const isHighlighted = plan.id === "pro";
            return (
              <div
                key={plan.id}
                className={`p-7 rounded-xl border flex flex-col justify-between space-y-6 ${
                  isHighlighted
                    ? "border-emerald-600 dark:border-emerald-500 bg-white dark:bg-[#0d221c]"
                    : "border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]"
                }`}
              >
                <div className="space-y-4">
                  <div className="space-y-1">
                    <h3 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, plan.nameAr, plan.nameEn)}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {tr(lang, plan.audienceAr, plan.audienceEn)}
                    </p>
                  </div>

                  <div className="pt-1">
                    <span className="font-mono text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tabular-nums">
                      {formatMoney(plan.prices[planCurrency], planCurrency)}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400 ms-1.5">
                      / {tr(lang, "شهرياً", "month")}
                    </span>
                  </div>

                  <ul className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-[#1c382f] text-xs text-slate-700 dark:text-slate-200">
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>
                        {tr(lang, "حتى", "Up to")}{" "}
                        <strong className="font-mono tabular-nums">
                          {plan.maxParts.toLocaleString("en-US")}
                        </strong>{" "}
                        {tr(lang, "صنف وقطعة غيار", "catalog SKUs")}
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>
                        <strong className="font-mono tabular-nums">{plan.maxWarehouses}</strong>{" "}
                        {tr(lang, "مستودعات بأرصدة أربعة", "warehouses (4-bucket stock)")}
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>
                        <strong className="font-mono tabular-nums">{plan.maxStaffSeats}</strong>{" "}
                        {tr(lang, "مقاعد موظفين بصلاحيات", "staff workspace seats")}
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>
                        {plan.marketplaceIncluded
                          ? tr(lang, "الظهور في سوق SPMP وبوابة العملاء", "Public Marketplace + Store Client Portal")
                          : tr(lang, "واجهة متجر مستقلة فقط", "Standalone Storefront")}
                      </span>
                    </li>
                    {plan.doubleEntryIncluded && (
                      <li className="flex items-center gap-2">
                        <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span>
                          {tr(lang, "دفتر يومية مزدوج القيد وفواتير قابلة للطباعة", "Balanced double-entry ledger & printable invoices")}
                        </span>
                      </li>
                    )}
                    {plan.governanceIncluded && (
                      <li className="flex items-center gap-2">
                        <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span>
                          {tr(lang, "حوكمة الاعتمادات وسجل تدقيق كامل", "Maker-checker governance & immutable audit log")}
                        </span>
                      </li>
                    )}
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={() => navigateTo("workspace")}
                  className={`w-full py-2.5 px-4 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    isHighlighted
                      ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                      : "border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#112820] hover:border-emerald-600 text-slate-900 dark:text-emerald-50"
                  }`}
                >
                  {tr(lang, "معاينة الباقة في مساحة عمل المتجر", "Inspect Plan in Store Workspace")}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Quiet Clean Footer (No telemetry tickers or status indicators) */}
      <footer className="border-t border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15]">
        <div className="max-w-[1360px] mx-auto px-6 py-8 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <Store className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span className="font-semibold text-slate-800 dark:text-emerald-50">
              {tr(lang, "منصة قطع الغيار — SPMP", "SPMP — Spare Parts Marketplace Platform")}
            </span>
            <span aria-hidden="true">·</span>
            <span>{tr(lang, "صنعاء · عدن · حضرموت", "Sana'a · Aden · Hadramout")}</span>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            <button
              type="button"
              onClick={() => navigateTo("marketplace")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors"
            >
              {tr(lang, "سوق قطع الغيار", "Standalone Marketplace")}
            </button>
            <button
              type="button"
              onClick={() => navigateTo("portal")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors"
            >
              {tr(lang, "بوابة عملاء المتجر", "Store Client Portal")}
            </button>
            <button
              type="button"
              onClick={() => navigateTo("workspace")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors"
            >
              {tr(lang, "مساحة عمل المتجر", "Store Workspace")}
            </button>
            <button
              type="button"
              onClick={() => navigateTo("admin")}
              className="hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors"
            >
              {tr(lang, "إدارة المنصة", "Platform Admin")}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
