import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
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
  LayoutDashboard,
  Loader2,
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
  Sparkles,
  Store,
  Sun,
  UserCheck,
  X,
} from "lucide-react";
import { StoreLogo } from "../components/BrandImages.tsx";
import { SpmpGoogleMapsHub } from "../components/SpmpGoogleMapsHub.tsx";
import { HeaderStandaloneAndThemeControls } from "../components/UniversalOperationsKit.tsx";
import { WorldBrandDropdown } from "../components/WorldBrandDropdown.tsx";
import { MotionModeToggle, SlideIn, Tilt3DCard, type SlideDirection } from "../components/SlideMotion.tsx";
import { useSpmp, type InstantProvisionResult } from "../context/SpmpContext.tsx";
import { isDemoDataEnabled } from "../data/mockSpmpData.ts";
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

  const [copiedCreds, setCopiedCreds] = useState(false);

  // 3-Step Store Launch Wizard state
  type AvailabilityStatus = {
    state: "idle" | "checking" | "available" | "unavailable";
    reason?: string | null;
  };

  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [provBrandAr, setProvBrandAr] = useState("");
  const [provBrandEn, setProvBrandEn] = useState("");
  const [provSlug, setProvSlug] = useState("");
  const [provSlugTouched, setProvSlugTouched] = useState(false);
  const [provCity, setProvCity] = useState("صنعاء");
  const [provPhone, setProvPhone] = useState("");
  const [provWhatsapp, setProvWhatsapp] = useState("");
  const [provWhatsappTouched, setProvWhatsappTouched] = useState(false);
  const [provMarketplaceOptIn, setProvMarketplaceOptIn] = useState(true);

  const [provRegMode, setProvRegMode] = useState<"trial_30d" | "paid_permanent">("trial_30d");
  const [provPlanTier, setProvPlanTier] = useState<"starter" | "pro" | "enterprise">("pro");
  const [provBillingCycle, setProvBillingCycle] = useState<"monthly" | "yearly">("monthly");
  const [provCurrency, setProvCurrency] = useState<"YER" | "SAR" | "USD">("YER");
  const [provPaymentMethod, setProvPaymentMethod] = useState<"kuraimi" | "bank_transfer" | "cash">("kuraimi");
  const [provPaymentReference, setProvPaymentReference] = useState("");

  const calcPermanentPlanFee = (
    tier: "starter" | "pro" | "enterprise",
    cycle: "monthly" | "yearly",
    currency: "YER" | "SAR" | "USD"
  ): number => {
    const table: Record<"starter" | "pro" | "enterprise", Record<"YER" | "SAR" | "USD", number>> = {
      starter: { USD: 19, SAR: 75, YER: 10000 },
      pro: { USD: 49, SAR: 185, YER: 25000 },
      enterprise: { USD: 129, SAR: 485, YER: 65000 },
    };
    const monthly = table[tier][currency];
    return cycle === "yearly" ? monthly * 10 : monthly;
  };

  const calculatedPermanentFee = useMemo(
    () => calcPermanentPlanFee(provPlanTier, provBillingCycle, provCurrency),
    [provPlanTier, provBillingCycle, provCurrency]
  );

  const [provOwnerName, setProvOwnerName] = useState("");
  const [provEmail, setProvEmail] = useState("");
  const [provUsername, setProvUsername] = useState("");
  const [provUsernameTouched, setProvUsernameTouched] = useState(false);
  const [provConfirmPassword, setProvConfirmPassword] = useState("");
  const [provShowPassword, setProvShowPassword] = useState(false);
  const [provCustomPassword, setProvCustomPassword] = useState("");
  const [provSubmitting, setProvSubmitting] = useState(false);
  const [provError, setProvError] = useState("");
  const [activatedStore, setActivatedStore] = useState<InstantProvisionResult | null>(null);
  const [slugAvail, setSlugAvail] = useState<AvailabilityStatus>({ state: "idle" });
  const [usernameAvail, setUsernameAvail] = useState<AvailabilityStatus>({ state: "idle" });

  const suggestSlugFromBrands = (enVal: string, arVal: string): string => {
    const arabicMap: Record<string, string> = {
      ا: "a", أ: "a", إ: "a", آ: "a", ب: "b", ت: "t", ث: "th", ج: "j", ح: "h", خ: "kh",
      د: "d", ذ: "dh", ر: "r", ز: "z", س: "s", ش: "sh", ص: "s", ض: "d", ط: "t", ظ: "z",
      ع: "a", غ: "gh", ف: "f", ق: "q", ك: "k", ل: "l", م: "m", ن: "n", ه: "h", و: "w",
      ي: "y", ى: "a", ة: "a", ؤ: "w", ئ: "y", ء: "",
    };
    const source = enVal.trim() || arVal.trim();
    if (!source) return "";
    let ascii = "";
    for (const ch of source.toLowerCase()) {
      if (/[a-z0-9]/.test(ch)) ascii += ch;
      else if (ch in arabicMap) ascii += arabicMap[ch];
      else if (/\s|-|_|\./.test(ch)) ascii += "-";
    }
    return ascii.replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  };

  const suggestUsernameFromContext = (emailVal: string, slugVal: string): string => {
    const local = emailVal.split("@")[0] || "";
    const cleaned = (local || slugVal)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "")
      .replace(/^[^a-z0-9]+/, "")
      .slice(0, 28);
    return cleaned.length >= 3 ? cleaned : "";
  };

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

  const previewSlug = useMemo(() => {
    const raw = provSlug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return raw || "your-store";
  }, [provSlug]);

  useEffect(() => {
    const candidate = provSlug.trim().toLowerCase();
    if (!candidate || wizardStep === 3) {
      setSlugAvail({ state: "idle" });
      return;
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{1,60}[a-z0-9])$/.test(candidate)) {
      setSlugAvail({ state: "unavailable", reason: "invalid_format" });
      return;
    }
    const ctrl = new AbortController();
    setSlugAvail({ state: "checking" });
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/v1/public/stores/check-availability?slug=${encodeURIComponent(candidate)}`,
          { signal: ctrl.signal }
        );
        if (!res.ok) {
          setSlugAvail({ state: "idle" });
          return;
        }
        const data = (await res.json()) as {
          slug_available?: boolean;
          slug_reason?: string | null;
        };
        setSlugAvail({
          state: data.slug_available ? "available" : "unavailable",
          reason: data.slug_reason,
        });
      } catch {
        if (!ctrl.signal.aborted) setSlugAvail({ state: "idle" });
      }
    }, 280);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [provSlug, wizardStep]);

  useEffect(() => {
    const candidate = provUsername.trim().toLowerCase();
    if (!candidate || wizardStep !== 2) {
      setUsernameAvail({ state: "idle" });
      return;
    }
    if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(candidate) || candidate.includes("..")) {
      setUsernameAvail({ state: "unavailable", reason: "invalid_format" });
      return;
    }
    const ctrl = new AbortController();
    setUsernameAvail({ state: "checking" });
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/v1/public/stores/check-availability?username=${encodeURIComponent(candidate)}`,
          { signal: ctrl.signal }
        );
        if (!res.ok) {
          setUsernameAvail({ state: "idle" });
          return;
        }
        const data = (await res.json()) as {
          username_available?: boolean;
          username_reason?: string | null;
        };
        setUsernameAvail({
          state: data.username_available ? "available" : "unavailable",
          reason: data.username_reason,
        });
      } catch {
        if (!ctrl.signal.aborted) setUsernameAvail({ state: "idle" });
      }
    }, 280);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [provUsername, wizardStep]);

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

  const handleCopyCredentials = async () => {
    if (!activatedStore) return;
    const slug = activatedStore.slug || "";
    const modeLabel =
      activatedStore.registrationMode === "paid_permanent"
        ? `PERMANENT (${(activatedStore.planTier || "pro").toUpperCase()} · ${(activatedStore.billingCycle || "monthly").toUpperCase()} · ${activatedStore.billingStatus || "active"})`
        : `30-DAY FREE TRIAL (${(activatedStore.planTier || "starter").toUpperCase()})`;
    const text = [
      `Store: ${activatedStore.storeNameAr || ""} / ${activatedStore.storeNameEn || slug}`,
      `Status: ${modeLabel}`,
      ...(activatedStore.trialEndsAt ? [`Trial Ends: ${activatedStore.trialEndsAt.slice(0, 10)}`] : []),
      ...(activatedStore.paymentReference ? [`Payment Reference: ${activatedStore.paymentReference}`] : []),
      `Control Panel: ${window.location.origin}${activatedStore.workspaceUrl || `/app/${slug}`}`,
      `Storefront: ${activatedStore.storefrontUrl || activatedStore.subdomainUrl || `https://${slug}.spareparts-ye.online`}`,
      `Client Portal: ${window.location.origin}${activatedStore.portalUrl || `/portal/${slug}`}`,
      `Username: ${activatedStore.adminUsername || ""}`,
      `Email: ${activatedStore.adminEmail || ""}`,
      `Password: Use the password chosen during registration (not stored in summary).`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCreds(true);
      showToast("تم نسخ ملخص المتجر وبيانات الدخول", "Store & login summary copied");
      window.setTimeout(() => setCopiedCreds(false), 2200);
    } catch {
      // ignore
    }
  };

  const handleWizardStep1Next = () => {
    setProvError("");
    if (!provBrandAr.trim() && !provBrandEn.trim()) {
      setProvError(tr(lang, "يرجى إدخال اسم المتجر بالعربية أو الإنجليزية", "Please enter the store name in Arabic or English"));
      return;
    }
    const cleanSlug = provSlug.trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{1,60}[a-z0-9])$/.test(cleanSlug)) {
      setProvError(tr(lang, "يرجى إدخال رابط فرعي صالح (أحرف إنجليزية وأرقام وشرطة، 3 أحرف فأكثر)", "Please enter a valid subdomain slug (3+ lowercase letters, digits, or hyphens)"));
      return;
    }
    if (slugAvail.state === "unavailable") {
      setProvError(
        slugAvail.reason === "reserved"
          ? tr(lang, "هذا العنوان محجوز للنظام — اختر عنواناً آخر", "This store address is reserved — choose another")
          : tr(lang, "عنوان المتجر مستخدم مسبقاً — اختر عنواناً آخر", "This store address is already taken — choose another")
      );
      return;
    }
    if (!provPhone.trim()) {
      setProvError(tr(lang, "يرجى إدخال رقم الجوال أو واتساب المتجر", "Please enter store phone or WhatsApp number"));
      return;
    }
    if (!provUsernameTouched && !provUsername.trim()) {
      const autoUser = suggestUsernameFromContext(provEmail, cleanSlug);
      if (autoUser) setProvUsername(autoUser);
    }
    setWizardStep(2);
  };

  const handleInstantProvisionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setProvError("");
    if (!provOwnerName.trim()) {
      setProvError(tr(lang, "يرجى إدخال اسم مالك المتجر", "Please enter the store owner name"));
      return;
    }
    if (!provEmail.trim() || !provEmail.includes("@")) {
      setProvError(tr(lang, "يرجى إدخال بريد إلكتروني صحيح", "Please enter a valid email address"));
      return;
    }
    if (usernameAvail.state === "unavailable") {
      setProvError(
        usernameAvail.reason === "invalid_format"
          ? tr(lang, "اسم المستخدم يجب أن يكون 3-32 حرفاً (a-z, 0-9, ., _, -)", "Username must be 3-32 chars (a-z, 0-9, ., _, -)")
          : tr(lang, "اسم المستخدم غير متاح — اختر اسماً آخر", "Username is unavailable — choose another")
      );
      return;
    }
    if (provCustomPassword.length < 8 || !/[A-Za-z]/.test(provCustomPassword) || !/\d/.test(provCustomPassword)) {
      setProvError(tr(lang, "كلمة المرور يجب ألا تقل عن 8 أحرف وتحتوي على حروف وأرقام", "Password must be 8+ characters with letters and digits"));
      return;
    }
    if (provCustomPassword !== provConfirmPassword) {
      setProvError(tr(lang, "كلمتا المرور غير متطابقتين", "Passwords do not match"));
      return;
    }
    setProvSubmitting(true);
    try {
      const isPaid = provRegMode === "paid_permanent";
      const result = await instantProvisionStore({
        brandNameAr: provBrandAr.trim() || provBrandEn.trim(),
        brandNameEn: provBrandEn.trim() || provBrandAr.trim() || provSlug.trim(),
        slug: provSlug.trim(),
        cityAr: provCity.trim() || "صنعاء",
        ownerName: provOwnerName.trim(),
        phone: provPhone.trim(),
        whatsapp: (provWhatsapp || provPhone).trim(),
        email: provEmail.trim(),
        username: provUsername.trim(),
        marketplaceOptIn: provMarketplaceOptIn,
        registrationMode: provRegMode,
        planTier: isPaid ? provPlanTier : "starter",
        billingCycle: isPaid ? provBillingCycle : "monthly",
        currency: isPaid ? provCurrency : "YER",
        paymentMethod: isPaid ? provPaymentMethod : "none",
        paymentReference: isPaid ? provPaymentReference.trim() || undefined : undefined,
        amount: isPaid ? calculatedPermanentFee : 0,
        customPassword: provCustomPassword,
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
      setWizardStep(3);
      setProvCustomPassword("");
      setProvConfirmPassword("");
      setProvShowPassword(false);
    } finally {
      setProvSubmitting(false);
    }
  };

  const resetLaunchWizard = () => {
    setActivatedStore(null);
    setWizardStep(1);
    setProvError("");
    setProvBrandAr("");
    setProvBrandEn("");
    setProvSlug("");
    setProvSlugTouched(false);
    setProvCity("صنعاء");
    setProvPhone("");
    setProvWhatsapp("");
    setProvWhatsappTouched(false);
    setProvMarketplaceOptIn(true);
    setProvRegMode("trial_30d");
    setProvPlanTier("pro");
    setProvBillingCycle("monthly");
    setProvCurrency("YER");
    setProvPaymentMethod("kuraimi");
    setProvPaymentReference("");
    setProvOwnerName("");
    setProvEmail("");
    setProvUsername("");
    setProvUsernameTouched(false);
    setProvCustomPassword("");
    setProvConfirmPassword("");
    setProvShowPassword(false);
    setSlugAvail({ state: "idle" });
    setUsernameAvail({ state: "idle" });
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-slate-50 dark:bg-[#080e1a] text-slate-900 dark:text-slate-100">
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

            <MotionModeToggle lang={lang} />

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
                <MotionModeToggle
                  lang={lang}
                  className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111a2e] inline-flex items-center gap-1 font-semibold whitespace-nowrap disabled:opacity-60"
                />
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
            <SlideIn direction="drop-bounce" immediate delayMs={40} durationMs={560}>
              <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                {tr(lang, cfg.heroEyebrowAr, cfg.heroEyebrowEn)}
              </p>
            </SlideIn>

            <SlideIn direction="curtain-up" immediate delayMs={110} durationMs={680}>
              <h1
                className="text-3xl sm:text-4xl lg:text-[2.65rem] font-bold tracking-tight text-slate-900 dark:text-white leading-[1.2]"
                style={{ textWrap: "balance" }}
              >
                {tr(lang, cfg.heroTitleAr, cfg.heroTitleEn)}
              </h1>
            </SlideIn>

            <SlideIn direction="blur-rise" immediate delayMs={190} durationMs={640}>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                {tr(lang, cfg.heroDescriptionAr, cfg.heroDescriptionEn)}
              </p>
            </SlideIn>

            {cfg.showOemQuickSearch && (
              <SlideIn direction="from-bottom" immediate delayMs={250} durationMs={580}>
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
              </SlideIn>
            )}
          </div>

          {cfg.showQrVerifier && (
            <SlideIn direction="perspective-rise" immediate delayMs={170} durationMs={720} className="lg:col-span-5 h-full">
              <Tilt3DCard maxTiltDeg={5} className="h-full">
                <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 flex flex-col justify-between gap-4 h-full">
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
              </Tilt3DCard>
            </SlideIn>
          )}
        </section>

        {/* Active Store Portals Directory */}
        {cfg.showActivePortals && (
          <section id="active-portals" className="space-y-4">
            <SlideIn direction="curtain-side">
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
            </SlideIn>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredPortals.map((st, idx) => {
                const portalDirs: SlideDirection[] = [
                  "from-bottom-left",
                  "zoom-in",
                  "from-bottom-right",
                  "flip-3d-y",
                  "swivel-3d",
                  "flip-3d-x",
                ];
                return (
                <SlideIn
                  key={st.id}
                  direction={portalDirs[idx % portalDirs.length]}
                  delayMs={Math.min(320, (idx % 6) * 55)}
                  className="h-full"
                >
                  <Tilt3DCard maxTiltDeg={4.5} className="h-full">
                    <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex flex-col justify-between gap-4 h-full">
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
                  </Tilt3DCard>
                </SlideIn>
                );
              })}
            </div>
          </section>
        )}

        {/* Interactive Google Maps Store Hubs, Warehouses & Delivery Route Planner */}
        <SlideIn direction="blur-rise" durationMs={660}>
          <SpmpGoogleMapsHub scope="platform" compact />
        </SlideIn>

        {/* Instant Free 3-Step Store Launch Wizard */}
        {cfg.showInstantProvisioning && (
          <section id="instant-activation" className="space-y-6 pt-2">
            <SlideIn direction="curtain-up">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>
                    {tr(
                      lang,
                      "تجربة مجانية 30 يوماً أو اشتراك دائم ودفع مباشر · تفعيل فوري",
                      "30-Day Free Trial or Permanent Direct Registration & Payment · Instant Launch"
                    )}
                  </span>
                </div>
                <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                  {tr(
                    lang,
                    "أطلق متجر قطع الغيار الخاص بك في 3 خطوات",
                    "Launch Your Spare Parts Store in 3 Fast Steps"
                  )}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {tr(
                    lang,
                    "اختر بين تجربة مجانية لمدة 30 يوماً بدون رسوم، أو التسجيل الدائم والدفع المباشر لباقتك، مع إنشاء النطاق الفرعي والمستودع وشجرة الحسابات وبوابة العملاء فوراً.",
                    "Choose a 30-day free trial with zero upfront fees or direct permanent registration & payment—instantly provisioning your subdomain, warehouse, 6-tier COA, and client portal."
                  )}
                </p>
              </div>
            </div>
            </SlideIn>

            <SlideIn direction="perspective-rise" delayMs={80} durationMs={680}>
            <div
              id="store-registration-form"
              ref={provFormRef}
              className="spmp-card rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 sm:p-7 space-y-6 scroll-mt-6"
            >
              {/* 3-Step Progress Stepper */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pb-5 border-b border-slate-200 dark:border-slate-800">
                {[
                  {
                    step: 1 as const,
                    titleAr: "١. هوية المتجر",
                    titleEn: "1. Store Identity",
                    subAr: "الاسم، الرابط الفرعي، المدينة والتواصل",
                    subEn: "Name, subdomain slug, city & contact",
                  },
                  {
                    step: 2 as const,
                    titleAr: "٢. حساب المالك",
                    titleEn: "2. Owner Account",
                    subAr: "بيانات المالك واسم المستخدم وكلمة المرور",
                    subEn: "Owner profile, username & password",
                  },
                  {
                    step: 3 as const,
                    titleAr: "٣. الإطلاق الفوري",
                    titleEn: "3. Instant Launch",
                    subAr: "دخول مباشر إلى لوحة التحكم والمتجر",
                    subEn: "Auto-signed in & ready to operate",
                  },
                ].map((item) => {
                  const isCurrent = wizardStep === item.step;
                  const isDone = wizardStep > item.step || (item.step === 3 && Boolean(activatedStore));
                  return (
                    <div
                      key={item.step}
                      className={`rounded-xl border px-3.5 py-2.5 flex items-center gap-3 transition-colors ${
                        isCurrent
                          ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/35"
                          : isDone
                            ? "border-emerald-500/40 bg-emerald-500/5"
                            : "border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#0b1324]/60 opacity-75"
                      }`}
                    >
                      <span
                        className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-bold shrink-0 ${
                          isDone || isCurrent
                            ? "bg-emerald-600 text-white"
                            : "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {isDone && !isCurrent ? <Check className="w-3.5 h-3.5" /> : item.step}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {tr(lang, item.titleAr, item.titleEn)}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {tr(lang, item.subAr, item.subEn)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* STEP 1: Store Identity & Registration Mode */}
              {wizardStep === 1 && !activatedStore && (
                <div className="space-y-4 text-xs" data-testid="wizard-step-1">
                  {/* Dual-Mode Selector: 30-Day Free Trial vs Permanent Direct Registration & Payment */}
                  <div className="space-y-2.5">
                    <label className="block font-bold text-slate-800 dark:text-slate-100">
                      {tr(lang, "اختر مسار التسجيل والتفعيل", "Choose Registration & Activation Mode")}
                    </label>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <button
                        type="button"
                        data-testid="reg-mode-trial-30d"
                        onClick={() => setProvRegMode("trial_30d")}
                        className={`text-start rounded-xl border p-4 transition-all ${
                          provRegMode === "trial_30d"
                            ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/35 ring-1 ring-emerald-500/40"
                            : "border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#0b1324]/60 hover:border-emerald-500/50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-sm text-slate-900 dark:text-white">
                            {tr(lang, "تجربة مجانية 30 يوماً", "30-Day Free Trial")}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono tabular-nums">
                            {tr(lang, "0 رسوم الآن", "0 Upfront")}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
                          {tr(
                            lang,
                            "انطلق فوراً لمدة 30 يوماً بكامل صلاحيات المخزون والحسابات وبوابة العملاء بدون دفع مسبق.",
                            "Launch immediately for 30 days with full inventory, accounting, and client portal features with zero upfront fee."
                          )}
                        </p>
                      </button>

                      <button
                        type="button"
                        data-testid="reg-mode-paid-permanent"
                        onClick={() => setProvRegMode("paid_permanent")}
                        className={`text-start rounded-xl border p-4 transition-all ${
                          provRegMode === "paid_permanent"
                            ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/35 ring-1 ring-emerald-500/40"
                            : "border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#0b1324]/60 hover:border-emerald-500/50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-sm text-slate-900 dark:text-white">
                            {tr(lang, "اشتراك دائم ودفع مباشر", "Permanent Registration & Direct Payment")}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                            {tr(lang, "دائم بدون انتهاء تجريبي", "Permanent")}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
                          {tr(
                            lang,
                            "اختر الباقة ودورة الفوترة والعملة وسجل وسيلة الدفع (كريمي / تحويل بنكي / نقدي) للانطلاق الدائم مباشرة.",
                            "Select your plan tier, billing cycle, currency, and payment method (Kuraimi / Bank Transfer / Cash) to launch permanently."
                          )}
                        </p>
                      </button>
                    </div>
                  </div>

                  {provRegMode === "paid_permanent" && (
                    <div
                      data-testid="paid-permanent-config"
                      className="rounded-xl border border-emerald-500/35 bg-emerald-50/40 dark:bg-[#0b1324]/80 p-4 space-y-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                        <div>
                          <p className="font-bold text-slate-900 dark:text-white">
                            {tr(lang, "إعدادات الباقة والدفع المباشر", "Plan & Direct Payment Configuration")}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {tr(
                              lang,
                              "الاشتراك السنوي يمنحك شهرين مجاناً (حساب 10 أشهر فقط).",
                              "Annual billing includes 2 months free (10x monthly rate)."
                            )}
                          </p>
                        </div>
                        <div className="rounded-lg border border-emerald-500/40 bg-white dark:bg-[#111a2e] px-3.5 py-2 text-end">
                          <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                            {tr(lang, "الرسوم المحسوبة", "Calculated Fee")}
                          </span>
                          <span
                            data-testid="calculated-plan-fee"
                            className="font-mono text-base font-bold text-emerald-600 dark:text-emerald-400 tabular-nums"
                          >
                            {formatMoney(calculatedPermanentFee, provCurrency)}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        {(
                          [
                            { id: "starter", ar: "الباقة الأساسية (Starter)", en: "Starter" },
                            { id: "pro", ar: "الباقة الاحترافية (Pro)", en: "Pro" },
                            { id: "enterprise", ar: "باقة المؤسسات (Enterprise)", en: "Enterprise" },
                          ] as const
                        ).map((tier) => (
                          <button
                            key={tier.id}
                            type="button"
                            data-testid={`plan-tier-${tier.id}`}
                            onClick={() => setProvPlanTier(tier.id)}
                            className={`rounded-lg border px-3 py-2.5 text-start transition-colors ${
                              provPlanTier === tier.id
                                ? "border-emerald-500 bg-emerald-600 text-white font-bold"
                                : "border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] text-slate-700 dark:text-slate-200 hover:border-emerald-500"
                            }`}
                          >
                            <span className="block">{tr(lang, tier.ar, tier.en)}</span>
                            <span className="block font-mono text-[11px] tabular-nums opacity-90 mt-0.5">
                              {formatMoney(calcPermanentPlanFee(tier.id, provBillingCycle, provCurrency), provCurrency)}
                            </span>
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <div>
                          <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                            {tr(lang, "دورة الفوترة", "Billing Cycle")}
                          </label>
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              data-testid="billing-cycle-monthly"
                              onClick={() => setProvBillingCycle("monthly")}
                              className={`px-2.5 py-2 rounded-lg border font-semibold ${
                                provBillingCycle === "monthly"
                                  ? "border-emerald-500 bg-emerald-600 text-white"
                                  : "border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e]"
                              }`}
                            >
                              {tr(lang, "شهري", "Monthly")}
                            </button>
                            <button
                              type="button"
                              data-testid="billing-cycle-yearly"
                              onClick={() => setProvBillingCycle("yearly")}
                              className={`px-2.5 py-2 rounded-lg border font-semibold ${
                                provBillingCycle === "yearly"
                                  ? "border-emerald-500 bg-emerald-600 text-white"
                                  : "border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e]"
                              }`}
                            >
                              {tr(lang, "سنوي", "Annual")}
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                            {tr(lang, "العملة الافتراضية", "Currency")}
                          </label>
                          <select
                            name="default_currency"
                            data-testid="reg-currency-select"
                            value={provCurrency}
                            onChange={(e) => setProvCurrency(e.target.value as "YER" | "SAR" | "USD")}
                            className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                          >
                            <option value="YER">YER — {tr(lang, "ريال يمني", "Yemeni Rial")}</option>
                            <option value="SAR">SAR — {tr(lang, "ريال سعودي", "Saudi Riyal")}</option>
                            <option value="USD">USD — {tr(lang, "دولار أمريكي", "US Dollar")}</option>
                          </select>
                        </div>

                        <div>
                          <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                            {tr(lang, "وسيلة الدفع", "Payment Method")}
                          </label>
                          <select
                            name="payment_method"
                            data-testid="reg-payment-method-select"
                            value={provPaymentMethod}
                            onChange={(e) =>
                              setProvPaymentMethod(e.target.value as "kuraimi" | "bank_transfer" | "cash")
                            }
                            className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                          >
                            <option value="kuraimi">{tr(lang, "بنك الكريمي (Kuraimi)", "Kuraimi")}</option>
                            <option value="bank_transfer">{tr(lang, "تحويل بنكي (Bank Transfer)", "Bank Transfer")}</option>
                            <option value="cash">{tr(lang, "نقدي مباشر (Cash)", "Cash")}</option>
                          </select>
                        </div>

                        <div>
                          <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                            {tr(lang, "رقم مرجع الحوالة (اختياري)", "Transfer Reference (Optional)")}
                          </label>
                          <input
                            type="text"
                            name="payment_reference"
                            data-testid="payment-reference-input"
                            value={provPaymentReference}
                            onChange={(e) => setProvPaymentReference(e.target.value)}
                            placeholder={tr(lang, "مثال: KRM-84210", "e.g. KRM-84210")}
                            dir="ltr"
                            className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "اسم المتجر (بالعربية)", "Store Name (Arabic)")}
                      </label>
                      <input
                        type="text"
                        name="commercial_store_name"
                        required
                        value={provBrandAr}
                        onChange={(e) => {
                          const nextAr = e.target.value;
                          setProvBrandAr(nextAr);
                          if (!provSlugTouched) {
                            const suggested = suggestSlugFromBrands(provBrandEn, nextAr);
                            if (suggested) setProvSlug(suggested);
                          }
                        }}
                        placeholder={tr(
                          lang,
                          "مثال: وكالة النصيري لقطع الغيار",
                          "e.g. وكالة النصيري لقطع الغيار"
                        )}
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "اسم المتجر (بالإنجليزية)", "Store Name (English)")}
                      </label>
                      <input
                        type="text"
                        name="commercial_store_name_en"
                        value={provBrandEn}
                        onChange={(e) => {
                          const nextEn = e.target.value;
                          setProvBrandEn(nextEn);
                          if (!provSlugTouched) {
                            const suggested = suggestSlugFromBrands(nextEn, provBrandAr);
                            if (suggested) setProvSlug(suggested);
                          }
                        }}
                        placeholder="e.g. Al-Nusairi Auto Parts"
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                      <label className="font-semibold text-slate-700 dark:text-slate-200">
                        {tr(lang, "رابط المتجر الفريد (Subdomain)", "Store Subdomain Address")}
                      </label>
                      <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400" dir="ltr">
                        {previewSlug}.spareparts-ye.online
                      </span>
                    </div>
                    <div className="relative">
                      <input
                        type="text"
                        name="workspace_slug"
                        required
                        value={provSlug}
                        onChange={(e) => {
                          setProvSlugTouched(true);
                          setProvSlug(
                            e.target.value
                              .toLowerCase()
                              .replace(/[^a-z0-9-]+/g, "-")
                          );
                        }}
                        placeholder="al-nusairi-parts"
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div className="mt-1.5 min-h-[18px] flex items-center gap-1.5 text-[11px]">
                      {slugAvail.state === "checking" && (
                        <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>{tr(lang, "جاري التحقق من التوفر...", "Checking availability...")}</span>
                        </span>
                      )}
                      {slugAvail.state === "available" && (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {tr(
                              lang,
                              `متاح فوراً: ${previewSlug}.spareparts-ye.online`,
                              `Available: ${previewSlug}.spareparts-ye.online`
                            )}
                          </span>
                        </span>
                      )}
                      {slugAvail.state === "unavailable" && (
                        <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-semibold">
                          <AlertCircle className="w-3.5 h-3.5" />
                          <span>
                            {slugAvail.reason === "invalid_format"
                              ? tr(lang, "استخدم 3 أحرف إنجليزية صغيرة أو أرقام أو (-) على الأقل", "Use 3+ lowercase letters, digits, or hyphens")
                              : slugAvail.reason === "reserved"
                                ? tr(lang, "هذا العنوان محجوز للنظام", "This address is reserved")
                                : tr(lang, "هذا العنوان محجوز مسبقاً — جرّب اسماً آخر", "Already taken — try another address")}
                          </span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "المدينة", "City")}
                      </label>
                      <input
                        type="text"
                        name="store_city"
                        list="yemen-cities-list"
                        value={provCity}
                        onChange={(e) => setProvCity(e.target.value)}
                        placeholder={tr(lang, "صنعاء", "Sana'a")}
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                      <datalist id="yemen-cities-list">
                        <option value="صنعاء" />
                        <option value="عدن" />
                        <option value="تعز" />
                        <option value="الحديدة" />
                        <option value="إب" />
                        <option value="المكلا" />
                        <option value="مأرب" />
                      </datalist>
                    </div>
                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "رقم الجوال", "Phone Number")}
                      </label>
                      <input
                        type="text"
                        name="owner_phone"
                        required
                        value={provPhone}
                        onChange={(e) => {
                          const val = e.target.value;
                          setProvPhone(val);
                          if (!provWhatsappTouched) setProvWhatsapp(val);
                        }}
                        placeholder="+967 77..."
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "واتساب الطلبات", "WhatsApp Number")}
                      </label>
                      <input
                        type="text"
                        name="owner_whatsapp"
                        value={provWhatsapp}
                        onChange={(e) => {
                          setProvWhatsappTouched(true);
                          setProvWhatsapp(e.target.value);
                        }}
                        placeholder="+967 77..."
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0b1324]/70 px-4 py-3 flex items-center justify-between gap-4">
                    <div>
                      <p className="font-bold text-slate-900 dark:text-white">
                        {tr(lang, "إظهار المتجر في السوق العام الموحد", "Show Store in Public Parts Marketplace")}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {tr(
                          lang,
                          "يتيح للعملاء والورش اكتشاف قطع الغيار المنشورة من متجرك عبر منصة السوق الموحدة.",
                          "Allows workshops and buyers to discover your published parts in the unified marketplace."
                        )}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={provMarketplaceOptIn}
                      onClick={() => setProvMarketplaceOptIn((v) => !v)}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                        provMarketplaceOptIn ? "bg-emerald-600" : "bg-slate-300 dark:bg-slate-700"
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                          provMarketplaceOptIn
                            ? lang === "ar"
                              ? "-translate-x-5"
                              : "translate-x-5"
                            : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>

                  {provError && (
                    <p role="alert" className="text-rose-600 dark:text-rose-400 font-semibold">
                      {provError}
                    </p>
                  )}

                  <div className="flex items-center justify-end pt-3 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={handleWizardStep1Next}
                      className="inline-flex items-center gap-2 px-6 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors whitespace-nowrap"
                    >
                      <span>{tr(lang, "التالي: حساب المالك", "Next: Owner Account")}</span>
                      <ArrowIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* STEP 2: Owner Account */}
              {wizardStep === 2 && !activatedStore && (
                <form onSubmit={handleInstantProvisionSubmit} className="space-y-4 text-xs" data-testid="wizard-step-2">
                  <div className="rounded-xl border border-emerald-500/35 bg-emerald-50/60 dark:bg-emerald-950/25 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      {provRegMode === "paid_permanent"
                        ? tr(
                            lang,
                            `المسار المختار: اشتراك دائم (${provPlanTier.toUpperCase()} · ${provBillingCycle === "yearly" ? "سنوي" : "شهري"})`,
                            `Selected Mode: Permanent Paid (${provPlanTier.toUpperCase()} · ${provBillingCycle === "yearly" ? "Annual" : "Monthly"})`
                          )
                        : tr(
                            lang,
                            "المسار المختار: تجربة مجانية لمدة 30 يوماً (0 رسوم الآن)",
                            "Selected Mode: 30-Day Free Trial (0 Upfront Fee)"
                          )}
                    </span>
                    <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                      {provRegMode === "paid_permanent"
                        ? formatMoney(calculatedPermanentFee, provCurrency)
                        : tr(lang, "مجاني 30 يوماً", "FREE 30 DAYS")}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                        {tr(lang, "اسم المالك / المدير", "Owner Full Name")}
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
                        {tr(lang, "البريد الإلكتروني للمالك", "Owner Email Address")}
                      </label>
                      <input
                        type="email"
                        name="admin_email"
                        required
                        value={provEmail}
                        onChange={(e) => {
                          const val = e.target.value;
                          setProvEmail(val);
                          if (!provUsernameTouched) {
                            const autoUser = suggestUsernameFromContext(val, provSlug);
                            if (autoUser) setProvUsername(autoUser);
                          }
                        }}
                        placeholder="owner@company.ye"
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-200">
                      {tr(lang, "اسم المستخدم للدخول", "Login Username")}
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
                      onChange={(e) => {
                        setProvUsernameTouched(true);
                        setProvUsername(e.target.value.toLowerCase());
                      }}
                      placeholder="ahmed.parts"
                      dir="ltr"
                      className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0b1324] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                    <div className="mt-1.5 min-h-[18px] flex items-center gap-1.5 text-[11px]">
                      {usernameAvail.state === "checking" && (
                        <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>{tr(lang, "جاري التحقق من اسم المستخدم...", "Checking username...")}</span>
                        </span>
                      )}
                      {usernameAvail.state === "available" && (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{tr(lang, "اسم المستخدم متاح", "Username is available")}</span>
                        </span>
                      )}
                      {usernameAvail.state === "unavailable" && (
                        <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-semibold">
                          <AlertCircle className="w-3.5 h-3.5" />
                          <span>
                            {usernameAvail.reason === "invalid_format"
                              ? tr(lang, "3-32 حرفاً (a-z, 0-9, ., _, -)", "3-32 chars (a-z, 0-9, ., _, -)")
                              : tr(lang, "اسم المستخدم مستخدم مسبقاً", "Username is already taken")}
                          </span>
                        </span>
                      )}
                    </div>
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
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                  </div>

                  {provError && (
                    <p role="alert" className="text-rose-600 dark:text-rose-400 font-semibold">
                      {provError}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setProvError("");
                        setWizardStep(1);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold text-slate-700 dark:text-slate-200 hover:border-emerald-500 transition-colors"
                    >
                      <span>{tr(lang, "السابق: هوية المتجر", "Back: Store Identity")}</span>
                    </button>

                    <button
                      type="submit"
                      disabled={provSubmitting}
                      className="inline-flex items-center gap-2 px-6 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0"
                    >
                      {provSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>
                        {provSubmitting
                          ? tr(lang, "جاري إنشاء وتفعيل المتجر...", "Launching Store...")
                          : provRegMode === "paid_permanent"
                            ? tr(lang, "تأكيد الدفع وإطلاق المتجر الدائم", "Confirm & Launch Permanent Store")
                            : tr(lang, "إطلاق التجربة المجانية 30 يوماً الآن", "Launch 30-Day Free Trial Now")}
                      </span>
                    </button>
                  </div>
                </form>
              )}

              {/* STEP 3: Instant Launch Summary */}
              {wizardStep === 3 && activatedStore && (
                <div className="space-y-5 text-xs" data-testid="wizard-step-3">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-bold text-sm">
                        <CheckCircle2 className="w-5 h-5 shrink-0" />
                        <span>
                          {activatedStore.registrationMode === "paid_permanent"
                            ? tr(
                                lang,
                                "تم تسجيل متجرك الدائم وتفعيله وتسجيل دخولك بنجاح!",
                                "Your Permanent Store is Live & Session Auto-Authenticated!"
                              )
                            : tr(
                                lang,
                                "تم تفعيل متجرك (تجربة مجانية 30 يوماً) وتسجيل دخولك بنجاح!",
                                "Your 30-Day Free Trial Store is Live & Auto-Authenticated!"
                              )}
                        </span>
                      </div>
                      <p className="text-slate-500 dark:text-slate-400">
                        {activatedStore.registrationMode === "paid_permanent"
                          ? tr(
                              lang,
                              "تم تفعيل مساحتك الدائمة وبوابة العملاء وشجرة الحسابات. انتقل مباشرة إلى لوحة التحكم أو افتح المتجر العام.",
                              "Your permanent workspace, client portal, and 6-tier COA are active immediately. Jump straight into your control panel or storefront."
                            )
                          : tr(
                              lang,
                              "متجرك جاهز للعمل فوراً خلال فترة التجربة المجانية (30 يوماً) بدون رسوم مسبقة. انتقل مباشرة إلى لوحة التحكم أو افتح المتجر العام.",
                              "Your store is active immediately on a 30-day free trial with no upfront fee. Jump straight into your control panel or storefront."
                            )}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyCredentials()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-emerald-500 font-semibold whitespace-nowrap shrink-0"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>
                        {copiedCreds
                          ? tr(lang, "تم نسخ الملخص", "Summary Copied")
                          : tr(lang, "نسخ ملخص المتجر والدخول", "Copy Store & Login Summary")}
                      </span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0b1324] p-3">
                      <span className="text-slate-500 dark:text-slate-400 block mb-1">
                        {tr(lang, "اسم المتجر:", "Store Name:")}
                      </span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {tr(
                          lang,
                          activatedStore.storeNameAr || activatedStore.slug || "",
                          activatedStore.storeNameEn || activatedStore.slug || ""
                        )}
                      </span>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0b1324] p-3">
                      <span className="text-slate-500 dark:text-slate-400 block mb-1">
                        {tr(lang, "المتجر العام (Storefront):", "Public Storefront:")}
                      </span>
                      <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 break-all" dir="ltr">
                        {activatedStore.storefrontUrl || activatedStore.subdomainUrl}
                      </span>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0b1324] p-3">
                      <span className="text-slate-500 dark:text-slate-400 block mb-1">
                        {tr(lang, "حالة المتجر والخطة:", "Status & Plan:")}
                      </span>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">
                        {activatedStore.registrationMode === "paid_permanent"
                          ? tr(
                              lang,
                              `دائم · ${(activatedStore.planTier || "pro").toUpperCase()} (${activatedStore.billingCycle === "yearly" ? "سنوي" : "شهري"}) · ${
                                activatedStore.billingStatus === "paid_pending_verification"
                                  ? "بانتظار مطابقة الحوالة"
                                  : "مدفوع ونشط"
                              }${activatedStore.paymentReference ? ` · مرجع: ${activatedStore.paymentReference}` : ""}`,
                              `PERMANENT · ${(activatedStore.planTier || "pro").toUpperCase()} (${activatedStore.billingCycle || "monthly"}) · ${
                                activatedStore.billingStatus === "paid_pending_verification"
                                  ? "Pending Verification"
                                  : "Paid & Active"
                              }${activatedStore.paymentReference ? ` · Ref: ${activatedStore.paymentReference}` : ""}`
                            )
                          : tr(
                              lang,
                              `تجربة مجانية 30 يوماً${activatedStore.trialEndsAt ? ` · تنتهي في ${activatedStore.trialEndsAt.slice(0, 10)}` : ""}`,
                              `30-Day Free Trial${activatedStore.trialEndsAt ? ` · Ends ${activatedStore.trialEndsAt.slice(0, 10)}` : ""}`
                            )}
                      </span>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0b1324] p-3">
                      <span className="text-slate-500 dark:text-slate-400 block mb-1">
                        {tr(lang, "اسم المستخدم:", "Username:")}
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white" dir="ltr">
                        {activatedStore.adminUsername}
                      </span>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0b1324] p-3">
                      <span className="text-slate-500 dark:text-slate-400 block mb-1">
                        {tr(lang, "البريد الإلكتروني:", "Email:")}
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white break-all" dir="ltr">
                        {activatedStore.adminEmail}
                      </span>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0b1324] p-3">
                      <span className="text-slate-500 dark:text-slate-400 block mb-1">
                        {tr(lang, "بوابة العملاء ولوحة التحكم:", "Portal & Workspace:")}
                      </span>
                      <span className="font-mono text-slate-700 dark:text-slate-200" dir="ltr">
                        {activatedStore.workspaceUrl} · {activatedStore.portalUrl}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        if (activatedStore.slug) {
                          setActiveStoreSlug(activatedStore.slug);
                          navigateTo("workspace", activatedStore.slug);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold whitespace-nowrap shrink-0"
                    >
                      <LayoutDashboard className="w-3.5 h-3.5" />
                      <span>
                        {tr(
                          lang,
                          `دخول لوحة تحكم المتجر (/app/${activatedStore.slug})`,
                          `Enter Store Control Panel (/app/${activatedStore.slug})`
                        )}
                      </span>
                    </button>

                    <a
                      href={
                        activatedStore.storefrontUrl ||
                        activatedStore.subdomainUrl ||
                        `https://${activatedStore.slug}.spareparts-ye.online`
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 font-semibold whitespace-nowrap shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>
                        {tr(lang, "فتح الواجهة العامة للمتجر", "Open Public Storefront")}
                      </span>
                    </a>

                    <button
                      type="button"
                      onClick={() => {
                        if (activatedStore.slug) {
                          setActiveStoreSlug(activatedStore.slug);
                          navigateTo("portal", activatedStore.slug);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold whitespace-nowrap shrink-0"
                    >
                      <UserCheck className="w-3.5 h-3.5 text-emerald-500" />
                      <span>
                        {tr(
                          lang,
                          `فتح بوابة العملاء (/portal/${activatedStore.slug})`,
                          `Open Client Portal (/portal/${activatedStore.slug})`
                        )}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={resetLaunchWizard}
                      className="px-3 py-2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 whitespace-nowrap shrink-0"
                    >
                      {tr(lang, "تسجيل متجر جديد آخر", "Register Another Store")}
                    </button>
                  </div>
                </div>
              )}
            </div>
            </SlideIn>
          </section>
        )}

        {/* 4-Card Live Platform Financial & Inventory Strip */}
        {cfg.showLiveKpis && (
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <SlideIn direction="from-top-left" delayMs={0} className="h-full">
              <Tilt3DCard maxTiltDeg={4} className="h-full">
                <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-start justify-between h-full">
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
              </Tilt3DCard>
            </SlideIn>

            <SlideIn direction="zoom-in" delayMs={80} className="h-full">
              <Tilt3DCard maxTiltDeg={4} className="h-full">
                <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-start justify-between h-full">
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
              </Tilt3DCard>
            </SlideIn>

            <SlideIn direction="zoom-out-settle" delayMs={160} className="h-full">
              <Tilt3DCard maxTiltDeg={4} className="h-full">
                <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-start justify-between h-full">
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
              </Tilt3DCard>
            </SlideIn>

            <SlideIn direction="from-top-right" delayMs={240} className="h-full">
              <Tilt3DCard maxTiltDeg={4} className="h-full">
                <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-start justify-between h-full">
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
              </Tilt3DCard>
            </SlideIn>
          </section>
        )}

        {/* About the Platform & Direct Contact */}
        <SlideIn direction="perspective-rise" durationMs={660}>
          <section className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 md:p-7">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
              <SlideIn direction="from-left" delayMs={60} className="lg:col-span-7 space-y-2">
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
              </SlideIn>

              <SlideIn direction="from-right" delayMs={140} className="lg:col-span-5 space-y-2.5">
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
              </SlideIn>
            </div>
          </section>
        </SlideIn>

        {/* Official Standalone Desktop (.exe) & Android (.apk) Applications */}
        {cfg.showOfficialApps && (
          <section id="official-apps" className="space-y-4">
            <SlideIn direction="curtain-side">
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
            </SlideIn>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <SlideIn direction="flip-3d-y" delayMs={0} className="h-full">
                <Tilt3DCard maxTiltDeg={4.5} className="h-full">
                  <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-center justify-between gap-4 h-full">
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
                </Tilt3DCard>
              </SlideIn>

              <SlideIn direction="flip-3d-x" delayMs={100} className="h-full">
                <Tilt3DCard maxTiltDeg={4.5} className="h-full">
                  <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 flex items-center justify-between gap-4 h-full">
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
                </Tilt3DCard>
              </SlideIn>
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
