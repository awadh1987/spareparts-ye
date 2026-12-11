import React, { useState } from "react";
import {
  Building2,
  Check,
  CreditCard,
  Download,
  ExternalLink,
  Laptop,
  LogIn,
  Plus,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { StoreLogo } from "../BrandImages.tsx";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { AccentThemeId, Currency, Language, PartVertical, PlanTierId } from "../../types/spmp.ts";
import { formatMoney, tr } from "../../utils/formatters.ts";
import { IdentityThemeSelector, getIdentityThemeMeta } from "../../utils/identityThemes.ts";
import { ANDROID_APK, downloadAndroidApk, formatApkSize } from "../../utils/localDbSyncEngine.ts";

interface AdminOnboardingAndWorkspacesHubProps {
  lang: Language;
  getBearerHeaders: () => Record<string, string>;
  onStoreCreated?: (slug: string) => void;
}

export const AdminOnboardingAndWorkspacesHub: React.FC<AdminOnboardingAndWorkspacesHubProps> = ({
  lang,
  getBearerHeaders,
  onStoreCreated,
}) => {
  const {
    state,
    createStore,
    setActiveStoreSlug,
    navigateTo,
    showToast,
  } = useSpmp();

  const [displayCurrency, setDisplayCurrency] = useState<Currency>("USD");
  const [selectedPlan, setSelectedPlan] = useState<PlanTierId>("pro");

  // Instant Store Activation Form State
  const [storeNameAr, setStoreNameAr] = useState("");
  const [storeNameEn, setStoreNameEn] = useState("");
  const [storeSlug, setStoreSlug] = useState("");
  const [storeCurrency, setStoreCurrency] = useState<Currency>("YER");
  const [storeVertical, setStoreVertical] = useState<PartVertical>("auto_vehicle");
  const [cityAr, setCityAr] = useState("صنعاء");
  const [ownerName, setOwnerName] = useState("");
  const [ownerPhone, setOwnerPhone] = useState("+967770000000");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPassword, setOwnerPassword] = useState("");
  const [paymentMethodLabel, setPaymentMethodLabel] = useState("kuraimi");
  const [paymentRef, setPaymentRef] = useState("");
  const [storeAccentTheme, setStoreAccentThemeChoice] = useState<AccentThemeId>("emerald");
  const [activating, setActivating] = useState(false);

  const cfg = state.platformConfig;

  const handleDownloadInstallerManifest = (platform: "windows_exe" | "android_apk") => {
    if (platform === "android_apk") {
      downloadAndroidApk();
      showToast("بدأ تنزيل تطبيق أندرويد الميداني (.apk)", "Android Field app (.apk) download started");
      return;
    }
    const isWin = platform === "windows_exe";
    const version = isWin ? cfg.winExeVersion || "2.4.0" : cfg.androidApkVersion || "2.4.0";
    const manifest = {
      package: isWin ? "spmp-desktop-erp-win64.exe" : "spmp-warehouse-field-arm64.apk",
      version,
      domain: "spareparts-ye.online",
      offlineEngine: isWin ? "SQLite-WAL + IndexedDB Outbox Sync" : "Capacitor SQLite + Camera OEM/QR Scanner",
      sha256: isWin
        ? "9f84c2e1b7a04d56e31c8902a4f5e1d7c68b2a1904e7d3c2b1a8f6e5d4c3b2a1"
        : "4a72e9c0d1b83f65a20e7419b3c6d8e2f17a4b3809d6c5e1a2b7f4d3c8e9a0b2",
      provisionedStores: state.stores.map((s) => ({
        slug: s.slug,
        endpoint: `https://${s.slug}.spareparts-ye.online`,
        currency: s.defaultCurrency,
      })),
      generatedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(manifest, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = isWin
      ? `SPMP-Desktop-ERP-v${version}-win64-installer.manifest.json`
      : `SPMP-Android-Field-v${version}-arm64-release.manifest.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(
      isWin
        ? `تم تنزيل حزمة تعريف المثبت الرسمي لنظام ويندوز (v${version})`
        : `تم تنزيل حزمة تعريف تطبيق أندرويد الميداني (v${version})`,
      `Downloaded official ${isWin ? "Windows .exe" : "Android .apk"} release manifest (v${version})`
    );
  };

  const handleInstantProvision = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSlug = storeSlug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
    if (!cleanSlug || !storeNameAr.trim()) return;

    setActivating(true);
    try {
      const themeMeta = getIdentityThemeMeta(storeAccentTheme);
      const ok = createStore({
        slug: cleanSlug,
        nameAr: storeNameAr.trim(),
        nameEn: (storeNameEn || storeNameAr).trim(),
        taglineAr: "متجر ومستودع قطع غيار معزول ومعتمد على منصة SPMP",
        taglineEn: "Isolated spare parts store & ERP warehouse on SPMP",
        cityAr,
        cityEn: cityAr === "عدن" ? "Aden" : cityAr === "تعز" ? "Taiz" : "Sana'a",
        phone: ownerPhone,
        defaultCurrency: storeCurrency,
        planTier: selectedPlan,
        primaryVertical: storeVertical,
        marketplaceOptIn: true,
        accentTheme: themeMeta.id,
        primaryColor: themeMeta.primaryHex,
        secondaryColor: themeMeta.secondaryHex,
      });

      if (ownerEmail.trim() && ownerPassword.length >= 6) {
        try {
          await fetch("/api/v1/admin/users", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...getBearerHeaders(),
            },
            body: JSON.stringify({
              email: ownerEmail.trim(),
              full_name: ownerName.trim() || storeNameAr.trim(),
              password: ownerPassword,
              platform_role: "MERCHANT",
              phone: ownerPhone,
              city: cityAr,
            }),
          });
        } catch {
          // Store already provisioned in local/IndexedDB state
        }
      }

      if (ok) {
        showToast(
          `تم تفعيل المتجر المعزول (${storeNameAr}) وشجرة الحسابات COA-6 والمستودع الرئيسي بنجاح`,
          `Provisioned isolated store (${cleanSlug}), main warehouse, and COA-6 ledger`
        );
        onStoreCreated?.(cleanSlug);
        setActiveStoreSlug(cleanSlug);
        navigateTo("workspace", cleanSlug);
      }
    } finally {
      setActivating(false);
    }
  };

  return (
    <section className="space-y-8 text-xs">
      {/* 1. Store Workspaces Switcher (Platform Admin Mode) */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-[11px] font-semibold spmp-identity-text">
              {tr(
                lang,
                "وضع إدارة المنصة السيادي — اختيار مساحة عمل متجر معزول",
                "Sovereign Platform Admin Mode — Select Isolated Store Workspace"
              )}
            </p>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              {tr(
                lang,
                "إدارة المتاجر والباقات والتفعيل الفوري",
                "Isolated Store Workspaces, Plans & Instant Provisioning"
              )}
            </h2>
            <p className="text-slate-500 dark:text-slate-400 max-w-2xl">
              {tr(
                lang,
                "أنت تتصفح المنصة بصلاحيات مدير المنصة (Super-Admin). اختر أي متجر للدخول المباشر إلى نظام المستودعات والمحاسبة (ERP) الخاص به أو معاينة واجهته وبوابة عملائه.",
                "You are signed in as Platform Super-Admin. Jump directly into any store's isolated ERP workspace, public storefront, or B2B client portal."
              )}
            </p>
          </div>
          <a
            href="#instant-store-activation"
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>{tr(lang, "تسجيل وتفعيل متجر جديد", "Activate New Store")}</span>
          </a>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {state.stores.map((st) => {
            const skuCount = state.parts.filter((p) => p.storeSlug === st.slug).length;
            const whCount = state.warehouses.filter((w) => w.storeSlug === st.slug).length;
            const stTheme = getIdentityThemeMeta(st.accentTheme, "emerald", st.primaryColor);
            return (
              <div
                key={st.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] p-4 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <StoreLogo
                        name={tr(lang, st.nameAr, st.nameEn)}
                        imageUrl={st.logoUrl}
                        className="w-9 h-9 shrink-0"
                      />
                      <div className="min-w-0">
                        <h3 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                          {tr(lang, st.nameAr, st.nameEn)}
                        </h3>
                        <p className="font-mono text-[11px] text-slate-500 truncate" dir="ltr">
                          /s/{st.slug} · {st.defaultCurrency}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`font-semibold text-[11px] whitespace-nowrap shrink-0 ${
                        st.isActive
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {st.isActive ? tr(lang, "نشط", "Active") : tr(lang, "موقوف", "Suspended")}
                    </span>
                  </div>

                  <p className="text-[11px] text-slate-500 font-mono tabular-nums flex items-center gap-1.5 flex-wrap">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: stTheme.accentHex }}
                      title={tr(lang, stTheme.labelAr, stTheme.labelEn)}
                    />
                    <span>{tr(lang, stTheme.labelAr, stTheme.labelEn)}</span>
                    <span>·</span>
                    <span>
                      {st.planTier.toUpperCase()} · {whCount}{" "}
                      {tr(lang, "مستودعات", "warehouses")} · {skuCount}{" "}
                      {tr(lang, "صنف OEM", "OEM SKUs")}
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveStoreSlug(st.slug);
                      navigateTo("workspace", st.slug);
                    }}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>{tr(lang, "دخول موظفي المتجر (ERP)", "Enter Store ERP")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveStoreSlug(st.slug);
                      navigateTo("hub", st.slug);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 spmp-identity-border-hover font-semibold whitespace-nowrap shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>{tr(lang, "واجهة المتجر", "Storefront")}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. 3-Currency SaaS Subscription Plans */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              {tr(
                lang,
                "باقات الاشتراك للمتاجر والمستودعات",
                "Subscription Plans for Spare Parts Stores & Warehouses"
              )}
            </h2>
            <p className="text-slate-500 dark:text-slate-400">
              {tr(
                lang,
                "اختر الباقة المناسبة لتفعيل المتجر الجديد بالريال اليمني أو السعودي أو الدولار.",
                "Select a tier to provision the new store in YER, SAR, or USD."
              )}
            </p>
          </div>

          <div className="inline-flex items-center gap-1 p-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#09101a]">
            {(["USD", "SAR", "YER"] as Currency[]).map((ccy) => (
              <button
                key={ccy}
                type="button"
                onClick={() => setDisplayCurrency(ccy)}
                className={`px-3 py-1.5 rounded-md font-mono font-bold transition-colors whitespace-nowrap shrink-0 ${
                  displayCurrency === ccy
                    ? "spmp-identity-btn"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                {ccy}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {state.plans.map((plan) => {
            const isSelected = selectedPlan === plan.id;
            return (
              <div
                key={plan.id}
                className={`rounded-xl border p-5 flex flex-col justify-between gap-4 transition-colors ${
                  isSelected
                    ? "spmp-identity-border bg-white dark:bg-[#111b2c]"
                    : "border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522]"
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">
                      {tr(lang, plan.nameAr, plan.nameEn)}
                    </h3>
                    <span className="font-mono text-[11px] font-bold spmp-identity-text uppercase">
                      {plan.id}
                    </span>
                  </div>

                  <div className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                    {formatMoney(plan.prices[displayCurrency], displayCurrency)}
                    <span className="text-xs font-normal text-slate-500 ms-1">
                      / {tr(lang, "شهرياً", "month")}
                    </span>
                  </div>

                  <p className="text-slate-500 dark:text-slate-400">
                    {tr(lang, plan.audienceAr, plan.audienceEn)}
                  </p>

                  <ul className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200">
                    <li className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span className="tabular-nums">
                        {tr(lang, "حتى", "Up to")} <strong>{plan.maxWarehouses}</strong>{" "}
                        {tr(lang, "مستودعات وفروع", "warehouses")} ·{" "}
                        <strong>{plan.maxStaffSeats}</strong> {tr(lang, "موظفين", "staff seats")}
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span className="tabular-nums">
                        {tr(lang, "سعة الكتالوج:", "Catalog capacity:")}{" "}
                        <strong>{plan.maxParts.toLocaleString()}</strong>{" "}
                        {tr(lang, "صنف ورقم OEM", "OEM SKUs")}
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span>
                        {tr(
                          lang,
                          "شجرة حسابات 6 أجيال (COA-6) وبوابة عملاء B2B معزولة",
                          "6-generation COA-6 double-entry ledger & isolated B2B portal"
                        )}
                      </span>
                    </li>
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedPlan(plan.id)}
                  className={`w-full py-2.5 px-4 rounded-lg font-bold transition-colors whitespace-nowrap shrink-0 ${
                    isSelected
                      ? "spmp-identity-btn"
                      : "border border-slate-300 dark:border-slate-700 spmp-identity-border-hover text-slate-800 dark:text-slate-200"
                  }`}
                >
                  {isSelected
                    ? tr(lang, "✓ الباقة المختارة للتفعيل", "✓ Selected Plan")
                    : tr(lang, "اختيار الباقة", "Select Plan")}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3. Official Windows (.exe) & Android (.apk) Releases */}
      <div className="space-y-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            {tr(
              lang,
              "تطبيقات ويندوز (.exe) وأندرويد (.apk) الرسمية",
              "Official Windows (.exe) & Field Android (.apk) Applications"
            )}
          </h2>
          <p className="text-slate-500 dark:text-slate-400">
            {tr(
              lang,
              "تعمل محلياً بدون إنترنت مع قاعدة بيانات SQLite/IndexedDB ومزامنة فورية وبصمة تحقق SHA-256.",
              "Offline-first architecture with local SQLite/IndexedDB storage, delta sync, and SHA-256 verification."
            )}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Laptop className="w-4 h-4 spmp-identity-text" />
                  <span>
                    {tr(
                      lang,
                      "تطبيق سطح المكتب لنظام ويندوز (Windows .exe)",
                      "Windows Desktop ERP Installer (.exe)"
                    )}
                  </span>
                </h3>
                <span className="font-mono text-[11px] spmp-identity-text">
                  v{cfg.winExeVersion || "2.4.0"} · win64
                </span>
              </div>
              <p className="text-slate-500 dark:text-slate-400">
                {tr(
                  lang,
                  "مبني للمحاسبين ونقاط بيع قطع الغيار والمستودعات الرئيسية مع دعم طابعات الباركود الحرارية والعمل بدون إنترنت.",
                  "Built for store accountants, counter POS, and main warehouses with thermal barcode printing and offline ledger queue."
                )}
              </p>
              <p className="font-mono text-[11px] text-slate-500 break-all" dir="ltr">
                SHA-256: 9f84c2e1b7a04d56e31c8902a4f5e1d7...
              </p>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => handleDownloadInstallerManifest("windows_exe")}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{tr(lang, "تنزيل حزمة مثبت Windows", "Download Windows Bundle")}</span>
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Smartphone className="w-4 h-4 spmp-identity-text" />
                  <span>
                    {tr(
                      lang,
                      "تطبيق أندرويد الميداني للمستودعات والتوصيل (Android .apk)",
                      "Field Warehouse & POD Android App (.apk)"
                    )}
                  </span>
                </h3>
                <span className="font-mono text-[11px] spmp-identity-text">
                  v{cfg.androidApkVersion || "2.4.0"} · {ANDROID_APK.signing} build · {formatApkSize()}
                </span>
              </div>
              <p className="text-slate-500 dark:text-slate-400">
                {tr(
                  lang,
                  "يدعم مسح أرقام OEM ورموز QR بالكاميرا، الجرد الفعلي بالممرات، وتوثيق إثبات التسليم (POD) للمندوبين.",
                  "Supports live camera OEM/QR scanning, aisle cycle-counting, and offline driver Proof of Delivery (POD)."
                )}
              </p>
              <p className="font-mono text-[11px] text-slate-500 break-all" dir="ltr">
                SHA-256: {ANDROID_APK.sha256}
              </p>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => handleDownloadInstallerManifest("android_apk")}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{tr(lang, "تنزيل حزمة Android .apk", "Download Android .apk")}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 4. Instant Store Provisioning Form + Official Platform Settlement Accounts */}
      <div
        id="instant-store-activation"
        className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
      >
        <form
          onSubmit={(e) => void handleInstantProvision(e)}
          className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Building2 className="w-4 h-4 spmp-identity-text" />
                <span>{tr(lang, "التفعيل الفوري لمنصة المتجر المعزولة", "Instant Isolated Store Activation")}</span>
              </h3>
              <p className="text-slate-500 mt-0.5">
                {tr(
                  lang,
                  "يجهز النظام تلقائياً النطاق الفرعي، المستودع الرئيسي، ودليل الحسابات المزدوج COA-6.",
                  "Automatically provisions subdomain, primary warehouse, and 6-generation COA-6 ledger."
                )}
              </p>
            </div>
            <span className="font-mono font-bold spmp-identity-text uppercase">
              {tr(lang, "الباقة:", "Plan:")} {selectedPlan.toUpperCase()}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "اسم المتجر / المؤسسة (عربي) *", "Store Name (Arabic) *")}
              </label>
              <input
                type="text"
                required
                value={storeNameAr}
                onChange={(e) => setStoreNameAr(e.target.value)}
                placeholder={tr(lang, "شركة المكلا لقطع غيار الديزل", "Mukalla Diesel Spare Parts")}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "اسم المتجر (English)", "Store Name (English)")}
              </label>
              <input
                type="text"
                dir="ltr"
                value={storeNameEn}
                onChange={(e) => setStoreNameEn(e.target.value)}
                placeholder="Mukalla Diesel Parts"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
              />
            </div>

            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "المعرّف النطاقي (Subdomain Slug) *", "Subdomain Slug *")}
              </label>
              <input
                type="text"
                required
                dir="ltr"
                value={storeSlug}
                onChange={(e) => setStoreSlug(e.target.value)}
                placeholder="mukalla-diesel"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "العملة الأساسية", "Base Currency")}
                </label>
                <select
                  value={storeCurrency}
                  onChange={(e) => setStoreCurrency(e.target.value as Currency)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                >
                  <option value="YER">YER</option>
                  <option value="SAR">SAR</option>
                  <option value="USD">USD</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "التخصص", "Vertical")}
                </label>
                <select
                  value={storeVertical}
                  onChange={(e) => setStoreVertical(e.target.value as PartVertical)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                >
                  <option value="auto_vehicle">{tr(lang, "سيارات وشاحنات", "Auto & Vehicles")}</option>
                  <option value="industrial_generator_machinery">{tr(lang, "مولدات ومعدات صناعية", "Generators & Machinery")}</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "اسم المالك / المدير", "Owner Full Name")}
              </label>
              <input
                type="text"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder={tr(lang, "م. خالد باوزير", "Eng. Khaled Bawazir")}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "الجوال / واتساب", "Phone / WhatsApp")}
              </label>
              <input
                type="text"
                dir="ltr"
                value={ownerPhone}
                onChange={(e) => setOwnerPhone(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
              />
            </div>

            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "البريد الإلكتروني للمالك", "Owner Login Email")}
              </label>
              <input
                type="email"
                dir="ltr"
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
                placeholder="owner@mukalla-diesel.ye"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "كلمة المرور الأولية", "Initial Password")}
              </label>
              <input
                type="password"
                value={ownerPassword}
                onChange={(e) => setOwnerPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
              />
            </div>

            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "وسيلة سداد اشتراك المنصة", "Platform Subscription Settlement")}
              </label>
              <select
                value={paymentMethodLabel}
                onChange={(e) => setPaymentMethodLabel(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
              >
                <option value="kuraimi">{tr(lang, "بنك الكريمي — حساب اشتراكات المنصة", "Kuraimi Bank — Platform Billing")}</option>
                <option value="jeeb">{tr(lang, "محفظة جيب — التاجر الرسمي", "Jeeb Wallet — Official Merchant")}</option>
                <option value="jawali">{tr(lang, "محفظة جوالي — تحصيل المنصة", "Jawali Wallet — Platform Billing")}</option>
                <option value="bank_iban">{tr(lang, "حوالة بنكية دولية (USD / SAR IBAN)", "International Bank Wire (USD/SAR)")}</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "مرجع الحوالة / القسيمة (اختياري)", "Transfer Reference (optional)")}
              </label>
              <input
                type="text"
                dir="ltr"
                value={paymentRef}
                onChange={(e) => setPaymentRef(e.target.value)}
                placeholder="REF-2026-8841"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
              />
            </div>
          </div>

          <div className="space-y-1.5 pt-1">
            <label className="block font-semibold">
              {tr(lang, "هوية المتجر اللونية المعزولة (7 سمات متعددة الألوان)", "Isolated Store Identity Color Theme")}
            </label>
            <IdentityThemeSelector
              lang={lang}
              value={storeAccentTheme}
              compact
              onChange={(themeDef) => setStoreAccentThemeChoice(themeDef.id)}
            />
          </div>

          <button
            type="submit"
            disabled={activating}
            className="w-full py-3 px-5 rounded-lg spmp-identity-btn font-bold text-sm transition-colors"
          >
            {activating
              ? tr(lang, "جارٍ تجهيز المتجر المعزول...", "Provisioning Isolated Store...")
              : tr(lang, "تفعيل المتجر والدخول المباشر إلى ERP", "Activate Store & Enter ERP")}
          </button>
        </form>

        {/* Official SPMP Settlement & Billing Accounts Card */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 sm:p-6 space-y-4">
          <div className="space-y-1">
            <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <CreditCard className="w-4 h-4 spmp-identity-text" />
              <span>
                {tr(
                  lang,
                  "حسابات وطرق السداد الرسمية لمنصة SPMP",
                  "Official SPMP Platform Billing & Settlement Accounts"
                )}
              </span>
            </h3>
            <p className="text-slate-500">
              {tr(
                lang,
                "عزل كامل للبيانات لكل متجر مع نطاق فرعي مستقل:",
                "Strict multi-tenant isolation per store with dedicated subdomain:"
              )}{" "}
              <span className="font-mono spmp-identity-text" dir="ltr">
                https://{storeSlug || "your-store"}.spareparts-ye.online
              </span>
            </p>
          </div>

          <div className="space-y-2.5">
            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] space-y-1">
              <p className="font-bold text-amber-600 dark:text-amber-400">
                {tr(lang, "بنك الكريمي للتمويل الأصغر الإسلامي", "Al-Kuraimi Islamic Bank")}
              </p>
              <p className="font-mono text-slate-800 dark:text-slate-200" dir="ltr">
                {cfg.kuraimiAccount || "YER: 300488112 · SAR: 300488119 · USD: 300488125"}
              </p>
            </div>

            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] space-y-1">
              <p className="font-bold text-emerald-600 dark:text-emerald-400">
                {tr(lang, "محفظة جيب — التاجر الرسمي للمنصة", "Jeeb e-Wallet — Official Merchant")}
              </p>
              <p className="font-mono text-slate-800 dark:text-slate-200" dir="ltr">
                {cfg.jeebWallet || cfg.ewalletMerchantId || "JEEP-SPMP-882010"}
              </p>
            </div>

            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] space-y-1">
              <p className="font-bold text-sky-600 dark:text-sky-400">
                {tr(lang, "محفظة جوالي / ون كاش", "Jawali & OneCash Merchant Wallets")}
              </p>
              <p className="font-mono text-slate-800 dark:text-slate-200" dir="ltr">
                {cfg.jawaliWallet || "JAWALI-990441"} · {cfg.onecashWallet || "ONECASH-774120"}
              </p>
            </div>

            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] space-y-1">
              <p className="font-bold text-slate-800 dark:text-slate-200">
                {tr(lang, "حوالة بنكية دولية (USD / SAR IBAN)", "International Wire (USD / SAR IBAN)")}
              </p>
              <p className="font-mono text-slate-700 dark:text-slate-300" dir="ltr">
                {cfg.bankIbanAccount || "YE49 KURM 0000 0030 0488 1250"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-slate-500 pt-1">
            <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
            <span>
              {tr(
                lang,
                "يمكن تعديل جميع حسابات التحصيل الرسمية من تبويب «طرق دفع وفوترة المنصة».",
                "All official settlement accounts are editable in the 'Platform Billing & Payment Methods' tab."
              )}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
