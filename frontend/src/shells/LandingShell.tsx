import React, { useMemo, useRef, useState } from "react";
import {
  Eye,
  EyeOff,
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  KeyRound,
  Lock,
  Menu,
  MessageCircle,
  Monitor,
  Moon,
  Phone,
  QrCode,
  Search,
  ShieldCheck,
  Smartphone,
  Store,
  Sun,
  UserCheck,
  Wallet,
  X,
} from "lucide-react";
import { StoreLogo } from "../components/BrandImages.tsx";
import { SpmpGoogleMapsHub } from "../components/SpmpGoogleMapsHub.tsx";
import { HeaderStandaloneAndThemeControls } from "../components/UniversalOperationsKit.tsx";
import { WorldBrandDropdown } from "../components/WorldBrandDropdown.tsx";
import { useSpmp, type InstantProvisionResult } from "../context/SpmpContext.tsx";
import { isDemoDataEnabled } from "../data/mockSpmpData.ts";
import type { Currency, PaymentMethod, PlanTierId } from "../types/spmp.ts";
import { formatMoney, tr } from "../utils/formatters.ts";
import {
  ANDROID_APK,
  WINDOWS_EXE,
  downloadAndroidApk,
  downloadNativePackageBundle,
  downloadWindowsExe,
  formatApkSize,
  formatWindowsExeSize,
} from "../utils/localDbSyncEngine.ts";
import {
  QrMatrixSvg,
  verifyDocumentInState,
  type QrVerifiedDocumentResult,
} from "../utils/qrVerify.tsx";
import { resolvePlatformLogo, resolveStoreLogo } from "../utils/storeBranding.tsx";
import {
  buildPlatformWhatsAppUrl,
  buildStorePublicOrigin,
  buildWhatsAppHref,
} from "../utils/whatsappShare.ts";

export const LandingShell: React.FC = () => {
  const {
    state,
    lang,
    setLang,
    theme,
    setTheme,
    navigateTo,
    setActiveStoreSlug,
    instantProvisionStore,
    setOfflineArchModalOpen,
    showToast,
  } = useSpmp();

  const cfg = state.platformConfig;
  const provFormRef = useRef<HTMLDivElement | null>(null);

  const [planCurrency, setPlanCurrency] = useState<Currency>("USD");
  const [billingCycleUi, setBillingCycleUi] = useState<"monthly" | "yearly">("yearly");
  const [selectedPlanTier, setSelectedPlanTier] = useState<PlanTierId>("pro");

  // Public QR / Voucher & Invoice Verification state
  const [verifyInput, setVerifyInput] = useState("");
  const [verifiedDoc, setVerifiedDoc] = useState<QrVerifiedDocumentResult | null>(null);
  const [verifyNotFound, setVerifyNotFound] = useState(false);

  // Quick OEM & World Brand/Factory cross-store search state
  const [oemLookup, setOemLookup] = useState("");
  const [landingBrandFilter, setLandingBrandFilter] = useState("all");

  // Active merchant portals filter
  const [storeSearch, setStoreSearch] = useState("");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const scrollToLandingSection = (sectionId: string, focusFirstInput = false) => {
    const el = document.getElementById(sectionId);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    if (focusFirstInput) {
      window.setTimeout(() => {
        const firstInput = el.querySelector<HTMLInputElement>("input");
        firstInput?.focus({ preventScroll: true });
      }, 350);
    }
  };

  const [copiedSummary, setCopiedSummary] = useState(false);
  const [copiedCreds, setCopiedCreds] = useState(false);

  // Instant Provisioning Form state
  const [provBrandAr, setProvBrandAr] = useState("");
  const [provSlug, setProvSlug] = useState("");
  const [provOwnerName, setProvOwnerName] = useState("");
  const [provPhone, setProvPhone] = useState("");
  const [provEmail, setProvEmail] = useState("");
  const [provUsername, setProvUsername] = useState("");
  const [provConfirmPassword, setProvConfirmPassword] = useState("");
  const [provShowPassword, setProvShowPassword] = useState(false);
  const [provCustomPassword, setProvCustomPassword] = useState("");
  const [provPaymentChannel, setProvPaymentChannel] = useState<"bank_transfer" | "ewallet">(
    "bank_transfer"
  );
  const [provWalletMethod, setProvWalletMethod] = useState<PaymentMethod>("kuraimi");
  const [provTransferRef, setProvTransferRef] = useState("");
  const [provSubmitting, setProvSubmitting] = useState(false);
  const [provError, setProvError] = useState("");
  const [activatedStore, setActivatedStore] = useState<InstantProvisionResult | null>(null);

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
  const totalPartnersCount = state.workshopClients.length + state.vendors.length;

  const totalInventoryYerApprox = useMemo(() => {
    let total = 0;
    for (const b of state.stockBuckets) {
      const part = state.parts.find((p) => p.id === b.partId);
      if (!part) continue;
      const cost = part.unitCost ?? 0;
      const fxToYer = part.currency === "USD" ? 535 : part.currency === "SAR" ? 142 : 1;
      total += b.onHand * cost * fxToYer;
    }
    return Math.round(total);
  }, [state.stockBuckets, state.parts]);

  const plansList = useMemo(() => state.plans || [], [state.plans]);

  const activePlanDef = useMemo(
    () => plansList.find((p) => p.id === selectedPlanTier) || plansList[0],
    [plansList, selectedPlanTier]
  );

  const getPlanPrice = (planId: PlanTierId, cur: Currency, cycle: "monthly" | "yearly") => {
    const found = plansList.find((p) => p.id === planId);
    const monthly = found?.prices?.[cur] ?? 0;
    return cycle === "yearly" ? Math.round(monthly * 10) : monthly;
  };

  const computedAmount = useMemo(
    () => getPlanPrice(selectedPlanTier, planCurrency, billingCycleUi),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedPlanTier, planCurrency, billingCycleUi, plansList]
  );

  const previewSlug = useMemo(() => {
    const raw = provSlug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return raw || "your-store";
  }, [provSlug]);

  const ArrowIcon = lang === "ar" ? ArrowLeft : ArrowRight;

  const runQrVerification = (queryOverride?: string) => {
    const q = (queryOverride ?? verifyInput).trim();
    if (!q) return;
    if (queryOverride) setVerifyInput(queryOverride);
    const localHit = verifyDocumentInState(q, state);
    if (localHit) {
      setVerifiedDoc(localHit);
      setVerifyNotFound(false);
      return;
    }
    setVerifiedDoc(null);
    setVerifyNotFound(true);
  };

  const handleOemSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = oemLookup.trim();
    try {
      if (cleaned) {
        sessionStorage.setItem("spmp_initial_search", cleaned);
      } else {
        sessionStorage.removeItem("spmp_initial_search");
      }
      if (landingBrandFilter && landingBrandFilter !== "all") {
        sessionStorage.setItem("spmp_initial_brand", landingBrandFilter);
      } else {
        sessionStorage.removeItem("spmp_initial_brand");
      }
    } catch {
      // ignore
    }
    navigateTo("marketplace");
  };

  const handleCopySettlement = async () => {
    const text = [
      `SPMP Yemen (spareparts-ye.online)`,
      `Plan: ${selectedPlanTier.toUpperCase()} (${billingCycleUi === "yearly" ? "365d" : "30d"})`,
      `Required Amount: ${formatMoney(computedAmount, planCurrency)}`,
      `Kuraimi Corporate Account: ${cfg.kuraimiAccount} (YER/SAR/USD)`,
      `Jawali / OneCash / Jeeb Merchant ID: ${cfg.ewalletMerchantId}`,
    ].join(" | ");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSummary(true);
      window.setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleCopyCredentials = async () => {
    if (!activatedStore) return;
    const text = [
      `Store Hub: ${activatedStore.subdomainUrl}`,
      `Admin Email: ${activatedStore.adminEmail}`,
      `Username: ${activatedStore.adminUsername}`,
      `License: ${activatedStore.licenseSignature}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCreds(true);
      window.setTimeout(() => setCopiedCreds(false), 2200);
    } catch {
      // ignore
    }
  };

  const handleInstantProvisionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setProvError("");
    if (provCustomPassword !== provConfirmPassword) {
      setProvError(tr(lang, "كلمتا المرور غير متطابقتين", "Passwords do not match"));
      return;
    }
    setProvSubmitting(true);
    try {
      const effectiveMethod: PaymentMethod =
        provPaymentChannel === "bank_transfer" ? "bank_transfer" : provWalletMethod;
      const result = await instantProvisionStore({
        brandNameAr: provBrandAr,
        brandNameEn: provSlug.trim() || undefined,
        slug: provSlug.trim() || undefined,
        ownerName: provOwnerName,
        phone: provPhone,
        email: provEmail,
        username: provUsername.trim(),
        planTier: selectedPlanTier,
        billingCycle: billingCycleUi,
        currency: planCurrency,
        amount: computedAmount,
        passwordMode: "custom",
        customPassword: provCustomPassword,
        paymentChannel: provPaymentChannel,
        paymentMethod: effectiveMethod,
        transferReference: provTransferRef,
      });
      if (!result.ok) {
        setProvError(
          tr(
            lang,
            result.errorAr || "تعذر تفعيل المتجر — تحقق من البيانات",
            result.errorEn || "Unable to activate store"
          )
        );
        return;
      }
      setActivatedStore(result);
      setProvCustomPassword("");
      setProvConfirmPassword("");
      setProvShowPassword(false);
    } finally {
      setProvSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#080e1a] text-slate-900 dark:text-slate-100">
      {/* Optional Live Announcement Strip from Super-Admin Landing Studio */}
      {cfg.announcementEnabled && (cfg.announcementAr || cfg.announcementEn) && (
        <div className="bg-emerald-700 text-white px-6 py-2 text-xs font-semibold text-center">
          {tr(lang, cfg.announcementAr, cfg.announcementEn)}
        </div>
      )}

      {/* Clean Platform Header */}
      <header className="border-b border-slate-200 dark:border-slate-800/90 bg-white/95 dark:bg-[#0b1324]/95 backdrop-blur">
        <div className="max-w-[1360px] mx-auto flex items-center justify-between gap-3 px-4 sm:px-6 py-3">
          {/* Platform Brand Identity */}
          <a
            href="#/"
            onClick={(e) => {
              e.preventDefault();
              navigateTo("landing");
            }}
            className="flex items-center gap-2.5 sm:gap-3 min-w-0 text-start"
          >
            <StoreLogo
              name={tr(lang, cfg.platformBrandAr, cfg.platformBrandEn)}
              imageUrl={resolvePlatformLogo(cfg)}
              className="w-9 h-9 sm:w-10 sm:h-10 shrink-0"
            />
            <span className="min-w-0">
              <span className="block text-sm sm:text-base font-bold tracking-tight text-slate-900 dark:text-white truncate">
                {tr(lang, cfg.platformBrandAr, cfg.platformBrandEn)}
              </span>
              <span className="hidden sm:block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {tr(lang, cfg.platformSubtitleAr, cfg.platformSubtitleEn)}
              </span>
            </span>
          </a>

          {/* Desktop Platform Utility & Entry Controls */}
          <div className="hidden md:flex flex-wrap items-center gap-2 shrink-0 text-xs">
            <HeaderStandaloneAndThemeControls />

            <button
              type="button"
              onClick={() => navigateTo("marketplace")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111a2e] hover:border-emerald-500 text-slate-700 dark:text-slate-200 font-medium transition-colors whitespace-nowrap shrink-0"
            >
              <Store className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{tr(lang, "سوق قطع الغيار", "Parts Marketplace")}</span>
            </button>

            <button
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111a2e] hover:border-emerald-500 text-slate-700 dark:text-slate-200 font-medium transition-colors whitespace-nowrap shrink-0"
            >
              {theme === "dark" ? (
                <Sun className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-slate-600" />
              )}
            </button>

            <button
              type="button"
              onClick={() => scrollToLandingSection("active-portals")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-600/45 bg-emerald-500/10 hover:border-emerald-500 text-emerald-800 dark:text-emerald-300 font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>{tr(lang, "بوابة العملاء", "Client Portals")}</span>
            </button>

            <button
              type="button"
              onClick={() => setLang(lang === "ar" ? "en" : "ar")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111a2e] hover:border-emerald-500 text-slate-700 dark:text-slate-200 font-medium transition-colors whitespace-nowrap shrink-0"
            >
              <Globe className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300" />
              <span>{lang === "ar" ? "English" : "العربية"}</span>
            </button>

            <button
              type="button"
              onClick={() => scrollToLandingSection("store-registration-form", true)}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition-colors whitespace-nowrap shrink-0"
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>{tr(lang, "سجّل متجرك", "Register Your Store")}</span>
            </button>
          </div>

          {/* Mobile Compact Actions + Menu Drawer Button */}
          <div className="flex md:hidden items-center gap-1.5 shrink-0 text-xs">
            <button
              type="button"
              onClick={() => navigateTo("marketplace")}
              className="min-h-[44px] inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold whitespace-nowrap"
            >
              <Store className="w-3.5 h-3.5" />
              <span>{tr(lang, "السوق", "Market")}</span>
            </button>
            <button
              type="button"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              aria-expanded={mobileNavOpen}
              aria-label={tr(lang, "قائمة المنصة", "Platform menu")}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111a2e] text-slate-700 dark:text-slate-200"
            >
              {mobileNavOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Collapsible Navigation Sheet */}
        {mobileNavOpen && (
          <div className="md:hidden border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1324] px-4 py-3 space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  scrollToLandingSection("active-portals");
                }}
                className="min-h-[44px] px-3 py-2 rounded-lg border border-emerald-600/45 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>{tr(lang, "بوابات المتاجر", "Store Portals")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  scrollToLandingSection("store-registration-form", true);
                }}
                className="min-h-[44px] px-3 py-2 rounded-lg bg-emerald-600 text-white font-bold inline-flex items-center justify-center gap-1.5"
              >
                <Building2 className="w-3.5 h-3.5" />
                <span>{tr(lang, "سجّل متجرك", "Register Store")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  navigateTo("global_login");
                }}
                className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111a2e] font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <KeyRound className="w-3.5 h-3.5 text-emerald-500" />
                <span>{tr(lang, "الدخول الموحد", "Sign In")}</span>
              </button>
              <a
                href={buildPlatformWhatsAppUrl({
                  lang,
                  brandAr: cfg.platformBrandAr,
                  brandEn: cfg.platformBrandEn,
                  targetPhone: cfg.supportWhatsapp || cfg.supportPhone,
                })}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-3 py-2 rounded-lg border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 font-bold inline-flex items-center justify-center gap-1.5"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>{tr(lang, "واتساب المنصة", "WhatsApp")}</span>
              </a>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <HeaderStandaloneAndThemeControls />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                  className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111a2e] inline-flex items-center gap-1"
                >
                  {theme === "dark" ? (
                    <Sun className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Moon className="w-3.5 h-3.5 text-slate-600" />
                  )}
                  <span>{theme === "dark" ? tr(lang, "فاتح", "Light") : tr(lang, "داكن", "Dark")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLang(lang === "ar" ? "en" : "ar")}
                  className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111a2e] inline-flex items-center gap-1 font-semibold"
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>{lang === "ar" ? "English" : "العربية"}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      <main className="max-w-[1360px] mx-auto px-4 sm:px-6 py-7 sm:py-10 space-y-10 sm:space-y-12">
        {/* Hero Split: Main Value Proposition + Public QR Voucher & Invoice Verification */}
        <section id="qr-verification" className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <div
            className={`${
              cfg.showQrVerifier ? "lg:col-span-7" : "lg:col-span-12"
            } flex flex-col justify-center space-y-4`}
          >
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              {tr(lang, cfg.heroEyebrowAr, cfg.heroEyebrowEn)}
            </p>

            <h1
              className="text-3xl sm:text-4xl lg:text-[2.65rem] font-bold tracking-tight text-slate-900 dark:text-white leading-[1.2]"
              style={{ textWrap: "balance" }}
            >
              {tr(lang, cfg.heroTitleAr, cfg.heroTitleEn)}
            </h1>

            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
              {tr(lang, cfg.heroDescriptionAr, cfg.heroDescriptionEn)}
            </p>

            {cfg.showOemQuickSearch && (
              <form
                onSubmit={handleOemSearch}
                className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1 max-w-2xl"
              >
                <input
                  type="text"
                  value={oemLookup}
                  onChange={(e) => setOemLookup(e.target.value)}
                  placeholder={tr(
                    lang,
                    "ابحث برقم القطعة OEM أو البديل أو قدرة المولد kVA...",
                    "Search OEM number, cross-reference, or generator kVA..."
                  )}
                  className="sm:col-span-5 px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111c30] text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
                <div className="sm:col-span-4">
                  <WorldBrandDropdown
                    lang={lang}
                    value={landingBrandFilter}
                    onChange={setLandingBrandFilter}
                    partsForCounts={state.parts.filter((p) => p.isPublished)}
                    allLabelAr="كل الشركات والمصانع (+135)"
                    allLabelEn="All World Brands (135+)"
                    compact
                  />
                </div>
                <button
                  type="submit"
                  className="sm:col-span-3 spmp-identity-btn inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>{tr(lang, "بحث في السوق", "Search Market")}</span>
                </button>
              </form>
            )}
          </div>

          {cfg.showQrVerifier && (
            <div className="lg:col-span-5 spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white">
                      {tr(
                        lang,
                        "التحقق العام من السندات والفواتير",
                        "Public Voucher & Invoice Verification"
                      )}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "تحقق فوري من صحة الفواتير وعروض الأسعار وسندات القبض الصادرة برمز QR",
                        "Instant authenticity check for QR-stamped invoices, quotes, and payment receipts"
                      )}
                    </p>
                  </div>
                  <span className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400 shrink-0">
                    <QrCode className="w-5 h-5" />
                  </span>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    runQrVerification();
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={verifyInput}
                    onChange={(e) => {
                      setVerifyInput(e.target.value);
                      setVerifyNotFound(false);
                    }}
                    placeholder={tr(
                      lang,
                      "أدخل رقم السند أو الفاتورة أو رمز QR...",
                      "Enter voucher/invoice number or QR code..."
                    )}
                    className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{tr(lang, "تحقق", "Verify")}</span>
                  </button>
                </form>

                {import.meta.env.DEV && isDemoDataEnabled() && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>{tr(lang, "نماذج فورية:", "Try sample:")}</span>
                    {["ORD-SAN-1041", "RFQ-2026-702", "PAY-ORD-501"].map((sample) => (
                      <button
                        key={sample}
                        type="button"
                        onClick={() => runQrVerification(sample)}
                        className="font-mono text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0"
                      >
                        {sample}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {verifiedDoc && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-bold">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        {tr(lang, verifiedDoc.docTypeLabelAr, verifiedDoc.docTypeLabelEn)}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-slate-600 dark:text-slate-300 truncate">
                      {verifiedDoc.verifyCode}
                    </p>
                    <p className="text-slate-700 dark:text-slate-200">
                      {tr(lang, verifiedDoc.storeNameAr, verifiedDoc.storeNameEn)} ·{" "}
                      <span className="font-mono font-bold tabular-nums">
                        {formatMoney(verifiedDoc.amount, verifiedDoc.currency)}
                      </span>
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr(lang, verifiedDoc.statusAr, verifiedDoc.statusEn)} ·{" "}
                      <span className="font-mono tabular-nums">{verifiedDoc.issuedAt}</span>
                    </p>
                    <button
                      type="button"
                      onClick={() => navigateTo("hub", verifiedDoc.storeSlug)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline pt-0.5 whitespace-nowrap shrink-0"
                    >
                      <span>
                        {tr(lang, "فتح بوابة المتجر المُصدِر", "Open Issuing Store Hub")}
                      </span>
                      <ArrowIcon className="w-3 h-3" />
                    </button>
                  </div>
                  <QrMatrixSvg value={verifiedDoc.verifyCode} size={68} />
                </div>
              )}

              {verifyNotFound && (
                <p className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-rose-600 dark:text-rose-400 font-medium">
                  {tr(
                    lang,
                    "لم يتم العثور على مستند مطابق لهذا الرمز — تأكد من رقم الفاتورة أو السند.",
                    "No matching verified document found for this code."
                  )}
                </p>
              )}
            </div>
          )}
        </section>

        {/* Active Store Portals Directory */}
        {cfg.showActivePortals && (
          <section id="active-portals" className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                  {tr(
                    lang,
                    "بوابات المنشآت والمتاجر النشطة (تسجيل الدخول)",
                    "Active Store Workspaces & Client Portals"
                  )}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {tr(
                    lang,
                    `${activeStores.length} منشأة نشطة · اختر منشأتك للدخول المباشر إلى مساحة العمل المعزولة وبوابة العملاء الخاصة بها`,
                    `${activeStores.length} active stores · Select a store to open its isolated workspace hub and workshop client portal`
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <input
                  type="text"
                  value={storeSearch}
                  onChange={(e) => setStoreSearch(e.target.value)}
                  placeholder={tr(
                    lang,
                    "ابحث باسم المنشأة أو النطاق الفرعي...",
                    "Search store name or subdomain..."
                  )}
                  className="w-full sm:w-72 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => navigateTo("global_login")}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] hover:border-emerald-500 text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>{tr(lang, "الدخول الموحد", "Standard Sign-In")}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredPortals.map((st) => (
                <div
                  key={st.id}
                  className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex flex-col justify-between gap-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                        {tr(lang, st.nameAr, st.nameEn)}
                      </h3>
                      <p
                        className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate"
                        dir="ltr"
                      >
                        https://{st.slug}.spareparts-ye.online
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 pt-0.5">
                        {tr(lang, st.cityAr, st.cityEn)} · {st.defaultCurrency} ·{" "}
                        {st.planTier.toUpperCase()}
                      </p>
                    </div>
                    <StoreLogo
                      name={tr(lang, st.nameAr, st.nameEn)}
                      imageUrl={resolveStoreLogo(st)}
                      className="w-10 h-10 shrink-0"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-800/90">
                    <div className="flex items-center gap-2.5 text-xs text-slate-500 dark:text-slate-400">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveStoreSlug(st.slug);
                          navigateTo("portal", st.slug);
                        }}
                        className="hover:text-emerald-600 dark:hover:text-emerald-400 font-medium whitespace-nowrap shrink-0"
                      >
                        {tr(lang, "بوابة العملاء", "Client Portal")}
                      </button>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveStoreSlug(st.slug);
                          navigateTo("store_login", st.slug);
                        }}
                        className="hover:text-emerald-600 dark:hover:text-emerald-400 font-medium whitespace-nowrap shrink-0"
                      >
                        {tr(lang, "نظام ERP", "ERP Login")}
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <a
                        href={buildWhatsAppHref(
                          st.whatsapp || st.phone,
                          lang === "ar"
                            ? `${st.nameAr}\n${st.taglineAr}\n${buildStorePublicOrigin(st.slug, "hub")}`
                            : `${st.nameEn}\n${st.taglineEn}\n${buildStorePublicOrigin(st.slug, "hub")}`
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={tr(lang, "مشاركة رابط المتجر عبر واتساب", "Share store link on WhatsApp")}
                        className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors shrink-0"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveStoreSlug(st.slug);
                          navigateTo("hub", st.slug);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                      >
                        <Lock className="w-3 h-3" />
                        <span>{tr(lang, "دخول", "Enter")}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Interactive Google Maps Store Hubs, Warehouses & Delivery Route Planner */}
        <SpmpGoogleMapsHub scope="platform" compact />

        {/* Instant Subscription & Store Activation */}
        {cfg.showInstantProvisioning && (
          <section id="instant-activation" className="space-y-6 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                  {tr(
                    lang,
                    "اشترك وفعّل منشأتك التجارية فوراً",
                    "Subscribe & Activate Your Spare Parts Store Immediately"
                  )}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {tr(
                    lang,
                    "اختر الباقة والعملة وطريقة الدفع، ويصدر ترخيصك الموقّع ومساحة العمل المعزولة فور التفعيل.",
                    "Choose your plan, currency, and settlement method to provision your isolated store subdomain and signed license immediately."
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] p-1 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setBillingCycleUi("monthly")}
                    className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      billingCycleUi === "monthly"
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 dark:text-slate-300"
                    }`}
                  >
                    {tr(lang, "شهري (30 يوماً)", "Monthly (30d)")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBillingCycleUi("yearly")}
                    className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      billingCycleUi === "yearly"
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 dark:text-slate-300"
                    }`}
                  >
                    {tr(lang, "سنوي (365 يوماً)", "Annual (365d)")}
                  </button>
                </div>

                <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] p-1 text-xs font-mono font-semibold">
                  {(["USD", "SAR", "YER"] as Currency[]).map((cur) => (
                    <button
                      key={cur}
                      type="button"
                      onClick={() => setPlanCurrency(cur)}
                      className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        planCurrency === cur
                          ? "bg-emerald-600 text-white"
                          : "text-slate-600 dark:text-slate-300"
                      }`}
                    >
                      {cur}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 3 Concrete Plan Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {plansList.map((plan) => {
                const isSelected = selectedPlanTier === plan.id;
                const priceVal = getPlanPrice(plan.id, planCurrency, billingCycleUi);
                const durationDays = billingCycleUi === "yearly" ? 365 : 30;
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
                    className={`spmp-card cursor-pointer rounded-xl border p-6 flex flex-col justify-between gap-5 transition-colors ${
                      isSelected
                        ? "spmp-cycle-always border-emerald-500 bg-emerald-50/40 dark:bg-[#102329]"
                        : "border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e]"
                    }`}
                  >
                    <div className="space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                          {tr(lang, plan.nameAr, plan.nameEn)}
                        </h3>
                        <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                          {plan.id === "pro"
                            ? tr(lang, "الأكثر طلباً", "Most Popular")
                            : isSelected
                              ? tr(lang, "محددة", "Selected")
                              : ""}
                        </span>
                      </div>

                      <div className="font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {formatMoney(priceVal, planCurrency)}{" "}
                        <span className="text-xs font-sans font-normal text-slate-500 dark:text-slate-400">
                          /{" "}
                          {billingCycleUi === "yearly"
                            ? tr(lang, "سنة", "year")
                            : tr(lang, "شهر", "month")}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 py-3 border-y border-slate-200 dark:border-slate-800 text-center">
                        <div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {tr(lang, "مستخدمون", "Users")}
                          </p>
                          <p className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                            {plan.maxStaffSeats}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {tr(lang, "فروع/مستودعات", "Warehouses")}
                          </p>
                          <p className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                            {plan.maxWarehouses}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {tr(lang, "مدة (يوم)", "Days")}
                          </p>
                          <p className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                            {durationDays}
                          </p>
                        </div>
                      </div>

                      <ul className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
                        <li className="flex items-center gap-2">
                          <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          <span>
                            {tr(
                              lang,
                              `حتى ${plan.maxParts.toLocaleString()} صنف متعدد الوحدات (حبة / طقم / كرتون)`,
                              `Up to ${plan.maxParts.toLocaleString()} multi-unit SKUs (Piece / Set / Box)`
                            )}
                          </span>
                        </li>
                        <li className="flex items-center gap-2">
                          <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          <span>
                            {tr(
                              lang,
                              "بوابة عملاء مستقلة وطلبات وكشوف حساب بـ 3 عملات",
                              "Isolated workshop client portal & 3-currency statements"
                            )}
                          </span>
                        </li>
                        <li className="flex items-center gap-2">
                          <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          <span>
                            {tr(
                              lang,
                              "شجرة حسابات من 6 أجيال وتوثيق QR وتصدير PDF / Excel",
                              "6-tier Chart of Accounts, QR verification & PDF/Excel exports"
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
                      }}
                      className={`w-full py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        isSelected
                          ? "bg-emerald-600 text-white"
                          : "border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                      }`}
                    >
                      {isSelected
                        ? tr(lang, "الباقة المختارة للتفعيل", "Selected for Activation")
                        : tr(lang, "اختيار الباقة", "Choose Plan")}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* 2-Column Split: Official Settlement Accounts + Instant Provisioning Form */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-5 spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {tr(lang, "حسابات التسوية الرسمية", "Official Settlement Accounts")}
                  </h3>
                  <button
                    type="button"
                    onClick={() => void handleCopySettlement()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>
                      {copiedSummary ? tr(lang, "تم النسخ", "Copied") : tr(lang, "نسخ", "Copy")}
                    </span>
                  </button>
                </div>

                <div className="flex items-center justify-between py-3 border-y border-slate-200 dark:border-slate-800 text-xs">
                  <span className="text-slate-500 dark:text-slate-400">
                    {tr(lang, "المبلغ المطلوب", "Required Amount")}
                  </span>
                  <span className="font-mono text-base font-bold text-slate-900 dark:text-white tabular-nums">
                    {formatMoney(computedAmount, planCurrency)}
                  </span>
                </div>

                <div className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
                  <div className="flex items-center justify-between">
                    <span>
                      {tr(lang, "بنك الكريمي (YER / SAR / USD):", "Kuraimi Bank (Multi-CCY):")}
                    </span>
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                      {cfg.kuraimiAccount}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>
                      {tr(lang, "محفظة جوالي / ون كاش / جيب:", "Jawali / OneCash / Jeeb:")}
                    </span>
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                      {cfg.ewalletMerchantId}
                    </span>
                  </div>
                </div>

                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed pt-1">
                  {tr(
                    lang,
                    "أدخل بيانات منشأتك في نموذج التفعيل الفوري المقابل (أو احفظها كمسودة / صدّرها إلى PDF وExcel)، وسيتم إنشاء النطاق الفرعي وحساب المدير والمستودع الرئيسي وشجرة الحسابات فوراً.",
                    "Complete the Instant Activation form (or save as draft / export to PDF & Excel) to immediately provision your subdomain, admin credentials, main warehouse, and 6-tier COA."
                  )}
                </p>
              </div>

              <div
                id="store-registration-form"
                ref={provFormRef}
                className="lg:col-span-7 spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 space-y-5 scroll-mt-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {tr(lang, "التفعيل الفوري للمتجر", "Instant Store Provisioning")}
                  </h3>
                  <span className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                    {activePlanDef ? tr(lang, activePlanDef.nameAr, activePlanDef.nameEn) : ""}
                  </span>
                </div>
                <div
                  data-testid="trial-30d-banner"
                  className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-900 dark:text-emerald-200 space-y-1"
                >
                  <p className="font-bold">
                    {tr(lang, "فترة تجريبية مجانية لمدة شهر واحد (30 يوماً)", "1-Month (30-Day) Free Trial Included")}
                  </p>
                  <p className="text-[11px] opacity-90">
                    {tr(
                      lang,
                      "يبدأ المتجر فوراً بفترة تجريبية 30 يوماً، وفي حال عدم السداد بعد انتهائها يتم تعليق المتجر مؤقتاً (SUSPENDED) حتى اعتماد الدفع.",
                      "Starts on a 30-day free trial; if unpaid after 30 days, the store is suspended (SUSPENDED) until payment is approved."
                    )}
                  </p>
                </div>

                {activatedStore ? (
                  <div className="space-y-4 text-xs">
                    <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-bold text-sm">
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                          <span>
                            {tr(
                              lang,
                              "تم تفعيل مساحة العمل وإصدار الترخيص بنجاح!",
                              "Store Workspace Activated & License Issued!"
                            )}
                          </span>
                        </div>
                        <p className="text-slate-500 dark:text-slate-400">
                          {tr(
                            lang,
                            "انسخ بيانات دخول المدير أدناه أو انتقل مباشرة إلى بوابة متجرك المعزولة.",
                            "Save your admin credentials below or jump straight into your isolated store hub."
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyCredentials()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold whitespace-nowrap shrink-0"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>
                          {copiedCreds
                            ? tr(lang, "تم نسخ البيانات", "Copied")
                            : tr(lang, "نسخ بيانات الدخول", "Copy Credentials")}
                        </span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 py-2">
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">
                          {tr(lang, "رابط المتجر المعزول:", "Isolated Store Subdomain:")}
                        </span>
                        <span
                          className="font-mono font-bold text-emerald-600 dark:text-emerald-400"
                          dir="ltr"
                        >
                          {activatedStore.subdomainUrl}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">
                          {tr(lang, "توقيع الترخيص (Ed25519):", "License Signature:")}
                        </span>
                        <span
                          className="font-mono font-semibold text-slate-800 dark:text-slate-200"
                          dir="ltr"
                        >
                          {activatedStore.licenseSignature}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">
                          {tr(lang, "اسم المستخدم:", "Username:")}
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white" dir="ltr">
                          {activatedStore.adminUsername}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">
                          {tr(lang, "البريد الإلكتروني:", "Email:")}
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white" dir="ltr">
                          {activatedStore.adminEmail}
                        </span>
                      </div>
                      <div className="sm:col-span-2 text-slate-500 dark:text-slate-400">
                        {tr(
                          lang,
                          "سجّل الدخول بكلمة المرور التي اخترتها أثناء التسجيل.",
                          "Sign in with the password you chose during registration."
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => {
                          if (activatedStore.slug) {
                            setActiveStoreSlug(activatedStore.slug);
                            navigateTo("hub", activatedStore.slug);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>
                          {tr(lang, "الدخول إلى بوابة المتجر المفعّل", "Open Activated Store Hub")}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (activatedStore.slug) {
                            setActiveStoreSlug(activatedStore.slug);
                            navigateTo("store_login", activatedStore.slug);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold whitespace-nowrap shrink-0"
                      >
                        <KeyRound className="w-3.5 h-3.5 text-emerald-500" />
                        <span>{tr(lang, "تسجيل الدخول الآن", "Sign in now")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setActivatedStore(null);
                          setProvBrandAr("");
                          setProvSlug("");
                          setProvTransferRef("");
                        }}
                        className="px-3 py-2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 whitespace-nowrap shrink-0"
                      >
                        {tr(lang, "تفعيل متجر آخر", "Activate Another Store")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleInstantProvisionSubmit} className="space-y-4 text-xs">
                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "اسم المنشأة التجارية / المتجر", "Commercial Store Name")}
                      </label>
                      <input
                        type="text"
                        name="commercial_store_name"
                        required
                        value={provBrandAr}
                        onChange={(e) => setProvBrandAr(e.target.value)}
                        placeholder={tr(
                          lang,
                          "مثال: وكالة النصيري لقطع الغيار والمولدات",
                          "e.g. Al-Nusairi Auto & Generator Parts"
                        )}
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "عنوان مساحة العمل (اختياري)", "Workspace Subdomain (Optional)")}
                      </label>
                      <input
                        type="text"
                        name="workspace_slug"
                        value={provSlug}
                        onChange={(e) => setProvSlug(e.target.value)}
                        placeholder="my-spareparts-store"
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                      <p
                        className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono"
                        dir="ltr"
                      >
                        {tr(lang, "معاينة:", "Preview:")} {previewSlug}.spareparts-ye.online
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                          {tr(lang, "اسم المالك / المدير", "Owner / Manager Name")}
                        </label>
                        <input
                          type="text"
                          name="owner_name"
                          required
                          value={provOwnerName}
                          onChange={(e) => setProvOwnerName(e.target.value)}
                          placeholder={tr(lang, "م. أحمد الحميري", "Eng. Ahmed Al-Humairi")}
                          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                          {tr(lang, "الجوال / واتساب", "Mobile / WhatsApp")}
                        </label>
                        <input
                          type="text"
                          name="owner_phone"
                          required
                          value={provPhone}
                          onChange={(e) => setProvPhone(e.target.value)}
                          placeholder="+967 77..."
                          dir="ltr"
                          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "البريد الإلكتروني لمدير المتجر", "Admin Email Address")}
                      </label>
                      <input
                        type="email"
                        name="admin_email"
                        required
                        value={provEmail}
                        onChange={(e) => setProvEmail(e.target.value)}
                        placeholder="owner@company.ye"
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "اسم المستخدم", "Username")}
                      </label>
                      <input
                        type="text"
                        name="admin_username"
                        required
                        minLength={3}
                        maxLength={32}
                        pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,31}"
                        autoComplete="username"
                        value={provUsername}
                        onChange={(e) => setProvUsername(e.target.value)}
                        placeholder={tr(lang, "مثال: ahmed.parts", "e.g. ahmed.parts")}
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="block font-semibold text-slate-700 dark:text-slate-200">
                          {tr(lang, "كلمة المرور", "Password")}
                        </label>
                        <button
                          type="button"
                          onClick={() => setProvShowPassword((v) => !v)}
                          className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                        >
                          {provShowPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          <span>{provShowPassword ? tr(lang, "إخفاء", "Hide") : tr(lang, "إظهار", "Show")}</span>
                        </button>
                      </div>
                      <input
                        type={provShowPassword ? "text" : "password"}
                        name="admin_password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={provCustomPassword}
                        onChange={(e) => setProvCustomPassword(e.target.value)}
                        placeholder={tr(lang, "8 أحرف على الأقل مع حروف وأرقام", "8+ characters with letters and digits")}
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                      <input
                        type={provShowPassword ? "text" : "password"}
                        name="admin_password_confirm"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={provConfirmPassword}
                        onChange={(e) => setProvConfirmPassword(e.target.value)}
                        placeholder={tr(lang, "تأكيد كلمة المرور", "Confirm password")}
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>

                    <div className="space-y-2">
                      <span className="block font-semibold text-slate-700 dark:text-slate-200">
                        {tr(lang, "طريقة الدفع", "Payment Method")}
                      </span>
                      <div className="grid grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => setProvPaymentChannel("bank_transfer")}
                          className={`flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg border font-semibold whitespace-nowrap ${
                            provPaymentChannel === "bank_transfer"
                              ? "border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300"
                              : "border-slate-300 dark:border-slate-700"
                          }`}
                        >
                          <Building2 className="w-3.5 h-3.5" />
                          <span>{tr(lang, "تحويل بنكي", "Bank Transfer")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setProvPaymentChannel("ewallet")}
                          className={`flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg border font-semibold whitespace-nowrap ${
                            provPaymentChannel === "ewallet"
                              ? "border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300"
                              : "border-slate-300 dark:border-slate-700"
                          }`}
                        >
                          <Wallet className="w-3.5 h-3.5" />
                          <span>{tr(lang, "محفظة إلكترونية", "E-Wallet")}</span>
                        </button>
                      </div>
                      {provPaymentChannel === "ewallet" && (
                        <select
                          name="ewallet_provider"
                          value={provWalletMethod}
                          onChange={(e) => setProvWalletMethod(e.target.value as PaymentMethod)}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324]"
                        >
                          <option value="kuraimi">
                            {tr(lang, "ام فلوس / الكريمي", "Kuraimi M-Floos")}
                          </option>
                          <option value="jawali">
                            {tr(lang, "محفظة جوالي (Jawali)", "Jawali Wallet")}
                          </option>
                          <option value="onecash">
                            {tr(lang, "محفظة ون كاش (OneCash)", "OneCash Wallet")}
                          </option>
                          <option value="jeeb">
                            {tr(lang, "محفظة جيب (Jeeb)", "Jeeb Wallet")}
                          </option>
                        </select>
                      )}
                    </div>

                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(
                          lang,
                          "رقم مرجع التحويل (إن وُجد)",
                          "Transfer Reference (If available)"
                        )}
                      </label>
                      <input
                        type="text"
                        name="transfer_reference"
                        value={provTransferRef}
                        onChange={(e) => setProvTransferRef(e.target.value)}
                        placeholder="KUR-884120"
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>

                    {provError && (
                      <p role="alert" className="text-rose-600 dark:text-rose-400 font-semibold">
                        {provError}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <div className="text-xs">
                        <span className="text-slate-500 dark:text-slate-400">
                          {tr(lang, "الإجمالي:", "Total:")}{" "}
                        </span>
                        <span className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                          {formatMoney(computedAmount, planCurrency)}
                        </span>
                      </div>

                      <button
                        type="submit"
                        disabled={provSubmitting}
                        className="px-6 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0"
                      >
                        {provSubmitting
                          ? tr(lang, "جاري التفعيل...", "Activating...")
                          : tr(lang, "متابعة وتفعيل", "Continue & Activate")}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </section>
        )}

        {/* 4-Card Live Platform Financial & Inventory Strip */}
        {cfg.showLiveKpis && (
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-start justify-between">
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {tr(lang, "المستودعات والأصناف التجارية", "Warehouses & Active SKUs")}
                </p>
                <p className="font-mono text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-1.5">
                  {totalPartsCount + totalWarehousesCount}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                  {tr(
                    lang,
                    `${totalWarehousesCount} مستودع/فرع · ${totalPartsCount} صنف نشط`,
                    `${totalWarehousesCount} warehouses · ${totalPartsCount} active SKUs`
                  )}
                </p>
              </div>
              <Store className="w-4 h-4 text-emerald-500 shrink-0" />
            </div>

            <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-start justify-between">
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {tr(lang, "إجمالي الأصول المخزنية المسجلة", "Registered Inventory Assets")}
                </p>
                <p className="font-mono text-xl font-bold text-indigo-600 dark:text-indigo-400 tabular-nums mt-1.5">
                  {formatMoney(totalInventoryYerApprox, "YER")}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  {tr(lang, "مطابقة لميزانية مخزنية متزنة", "Reconciled 4-bucket stock valuation")}
                </p>
              </div>
              <Building2 className="w-4 h-4 text-indigo-500 shrink-0" />
            </div>

            <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-start justify-between">
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {tr(lang, "الموردون والورش المعتمدة", "Vendors & Workshop Clients")}
                </p>
                <p className="font-mono text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1.5">
                  {totalPartnersCount}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  {tr(
                    lang,
                    "حسابات تفصيلية من الجيل السادس",
                    "Generation-6 customer & vendor sub-ledgers"
                  )}
                </p>
              </div>
              <UserCheck className="w-4 h-4 text-amber-500 shrink-0" />
            </div>

            <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-start justify-between">
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {tr(lang, "توازن دفتر الأستاذ العام", "General Ledger Equilibrium")}
                </p>
                <p className="font-mono text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-1.5">
                  Σ DR = Σ CR
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                  {state.journals.length}{" "}
                  {tr(lang, "سند قيد مزدوج مرحّل", "posted balanced GL entries")}
                </p>
              </div>
              <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
            </div>
          </section>
        )}

        {/* About the Platform & Direct Contact */}
        <section className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 md:p-7">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
            <div className="lg:col-span-7 space-y-2">
              <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                {tr(lang, "عن المؤسسة والمنهج المالي", "About the Platform & Financial Methodology")}
              </p>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                {tr(lang, cfg.platformBrandAr, cfg.platformBrandEn)}
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {tr(
                  lang,
                  "تمكين وكالات ومتاجر قطع الغيار والمولدات والمعدات الثقيلة من إدارة الفروع والمستودعات وطلبات الورش والموردين بشفافية مالية متوازنة وعمل أوفلاين متكامل.",
                  "Enabling spare parts agencies, generator suppliers, and fleet distributors to manage branches, warehouses, workshop orders, and vendor settlements online or offline."
                )}
              </p>
            </div>

            <div className="lg:col-span-5 space-y-2.5">
              <a
                href={`tel:${cfg.supportPhone.replace(/\s+/g, "")}`}
                className="w-full flex items-center justify-between px-4 py-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] hover:border-emerald-500 transition-colors text-xs font-mono font-bold text-slate-800 dark:text-slate-100"
                dir="ltr"
              >
                <span>{cfg.supportPhone}</span>
                <Phone className="w-4 h-4 text-emerald-500" />
              </a>
              <a
                href={buildPlatformWhatsAppUrl({
                  lang,
                  brandAr: cfg.platformBrandAr,
                  brandEn: cfg.platformBrandEn,
                  targetPhone: cfg.supportWhatsapp || cfg.supportPhone,
                })}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full flex items-center justify-between px-4 py-3 rounded-lg border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/50 transition-colors text-xs font-bold text-emerald-800 dark:text-emerald-300"
              >
                <span>{tr(lang, "التواصل المباشر ومشاركة المنصة عبر واتساب", "Direct WhatsApp Support & Platform Link")}</span>
                <MessageCircle className="w-4 h-4 text-emerald-500" />
              </a>
            </div>
          </div>
        </section>

        {/* Official Standalone Desktop (.exe) & Android (.apk) Applications */}
        {cfg.showOfficialApps && (
          <section id="official-apps" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                {tr(
                  lang,
                  "التطبيقات الرسمية والتشغيل المستقل بدون إنترنت",
                  "Official Standalone Desktop, Android & Offline Sync Apps"
                )}{" "}
                <span className="font-mono text-xs font-normal text-slate-500">
                  {cfg.winExeVersion}
                </span>
              </h2>
              <button
                type="button"
                onClick={() => setOfflineArchModalOpen(true)}
                className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
              >
                {tr(
                  lang,
                  "فتح مركز قاعدة البيانات المحلية والمزامنة (IndexedDB / SQLite)",
                  "Open Local DB, Offline Sync & Architecture Console"
                )}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <span className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400 shrink-0">
                    <Monitor className="w-5 h-5" />
                  </span>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      {tr(lang, "تطبيق ويندوز (Desktop / LAN .exe)", "Windows Desktop / LAN (.exe)")}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "نسخة مكتبية وشبكية مع SQLite WAL للعمل بدون إنترنت ومزامنة LAN.",
                        "Tauri + SQLite WAL desktop & local LAN package for parts counters and warehouses."
                      )}
                    </p>
                    <p className="text-[11px] font-mono text-slate-500 mt-1">
                      {cfg.winExeVersion} · {WINDOWS_EXE.filename} · {formatWindowsExeSize()}
                    </p>
                    <p className="text-[10px] font-mono text-slate-500 mt-0.5 break-all" dir="ltr">
                      SHA-256: {WINDOWS_EXE.sha256}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    downloadWindowsExe();
                    showToast(
                      "بدأ تنزيل تطبيق ويندوز المكتبي (.exe)",
                      "Windows Desktop installer (.exe) download started"
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{tr(lang, "تنزيل الحزمة", "Download")}</span>
                </button>
              </div>

              <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <span className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400 shrink-0">
                    <Smartphone className="w-5 h-5" />
                  </span>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      {tr(lang, "تطبيق أندرويد الميداني (.apk)", "Android Field App (.apk)")}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "للعمل الميداني ومندوبي التوصيل (POD) والورش مع تخزين محلي ومزامنة تلقائية.",
                        "Capacitor / TWA Android bundle with offline outbox queue for POD & workshops."
                      )}
                    </p>
                    <p className="text-[11px] font-mono text-slate-500 mt-1">
                      {cfg.androidApkVersion} · {ANDROID_APK.filename} · {formatApkSize()}
                    </p>
                    <p className="text-[10px] font-mono text-slate-500 mt-0.5 break-all" dir="ltr">
                      SHA-256: {ANDROID_APK.sha256}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    downloadAndroidApk();
                    showToast(
                      "بدأ تنزيل تطبيق أندرويد الميداني (.apk)",
                      "Android Field app (.apk) download started"
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{tr(lang, "تنزيل الحزمة", "Download")}</span>
                </button>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1324] mt-10">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 py-5 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span>
            {tr(lang, cfg.platformBrandAr, cfg.platformBrandEn)} — spareparts-ye.online
          </span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => navigateTo("marketplace")}
              className="hover:text-emerald-600 dark:hover:text-emerald-400 whitespace-nowrap"
            >
              {tr(lang, "سوق قطع الغيار الموحد", "Spare Parts Marketplace")}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
