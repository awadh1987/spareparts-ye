import React, { useMemo, useState } from "react";
import {
  ArrowUpRight,
  Building2,
  CheckCircle2,
  ClipboardList,
  FileSpreadsheet,
  Globe,
  KeyRound,
  Menu,
  MessageCircle,
  Moon,
  Package,
  Phone,
  PlusCircle,
  QrCode,
  Search,
  ShieldCheck,
  Store,
  Sun,
  UserCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { StoreLogo } from "../components/BrandImages.tsx";
import { SpmpGoogleMapsHub } from "../components/SpmpGoogleMapsHub.tsx";
import { HeaderStandaloneAndThemeControls } from "../components/UniversalOperationsKit.tsx";
import { useSpmp } from "../context/SpmpContext.tsx";
import { isDemoDataEnabled } from "../data/mockSpmpData.ts";
import { formatMoney, tr } from "../utils/formatters.ts";
import {
  QrMatrixSvg,
  verifyDocumentInState,
  type QrVerifiedDocumentResult,
} from "../utils/qrVerify.tsx";
import { resolveStoreLogo, StoreBrandBanner, useStoreBranding } from "../utils/storeBranding.tsx";
import { buildStorePublicOrigin, buildWhatsAppHref } from "../utils/whatsappShare.ts";

export const IsolatedStoreHubShell: React.FC = () => {
  const {
    state,
    lang,
    setLang,
    theme,
    setTheme,
    activeStore,
    navigateTo,
    loginWorkshopClientDemo,
    showToast,
  } = useSpmp();

  const [qrInput, setQrInput] = useState("");
  const [qrBusy, setQrBusy] = useState(false);
  const [qrResult, setQrResult] = useState<QrVerifiedDocumentResult | null>(null);
  const [qrNotFound, setQrNotFound] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const storeBranding = useStoreBranding(activeStore.slug);

  const storeParts = useMemo(
    () => state.parts.filter((p) => p.storeSlug === activeStore.slug),
    [state.parts, activeStore.slug]
  );
  const publishedParts = useMemo(
    () =>
      storeParts.filter((p) => {
        const inPortal =
          p.publishInClientPortal !== undefined
            ? p.publishInClientPortal
            : p.isPublished &&
              p.portalPublishStatus !== "hidden" &&
              p.portalPublishStatus !== "draft";
        const inStoreMkt =
          p.publishInStoreMarketplace !== undefined ? p.publishInStoreMarketplace : p.isPublished;
        return Boolean(inPortal || inStoreMkt);
      }),
    [storeParts]
  );
  const storeWarehouses = useMemo(
    () => state.warehouses.filter((w) => w.storeSlug === activeStore.slug && w.isActive),
    [state.warehouses, activeStore.slug]
  );
  const storeVendors = useMemo(
    () => state.vendors.filter((v) => v.storeSlug === activeStore.slug),
    [state.vendors, activeStore.slug]
  );
  const storeClients = useMemo(
    () => state.workshopClients.filter((c) => c.storeSlug === activeStore.slug),
    [state.workshopClients, activeStore.slug]
  );
  const storeOrders = useMemo(
    () => state.orders.filter((o) => o.storeSlug === activeStore.slug),
    [state.orders, activeStore.slug]
  );
  const storeJournals = useMemo(
    () => state.journals.filter((j) => j.storeSlug === activeStore.slug),
    [state.journals, activeStore.slug]
  );

  const inventoryValue = useMemo(() => {
    let sum = 0;
    for (const b of state.stockBuckets) {
      if (b.storeSlug !== activeStore.slug) continue;
      const part = storeParts.find((p) => p.id === b.partId);
      if (!part) continue;
      sum += b.onHand * (part.unitCost ?? 0);
    }
    return Math.round(sum);
  }, [state.stockBuckets, activeStore.slug, storeParts]);

  const ledgerStats = useMemo(() => {
    let dr = 0;
    let cr = 0;
    for (const j of storeJournals) {
      for (const l of j.lines) {
        dr += l.baseDebit ?? l.debit;
        cr += l.baseCredit ?? l.credit;
      }
    }
    return {
      totalDr: Math.round(dr * 100) / 100,
      totalCr: Math.round(cr * 100) / 100,
      balanced: Math.abs(dr - cr) < 0.01,
    };
  }, [storeJournals]);

  const sampleVerifyRefs = useMemo(() => {
    const refs: string[] = [];
    if (storeOrders[0]?.orderNumber) refs.push(storeOrders[0].orderNumber);
    const storeProof = state.paymentProofs.find((p) => p.storeSlug === activeStore.slug);
    if (storeProof?.referenceCode) refs.push(storeProof.referenceCode);
    if (storeJournals[0]?.entryNumber) refs.push(storeJournals[0].entryNumber);
    return refs.slice(0, 3);
  }, [storeOrders, state.paymentProofs, activeStore.slug, storeJournals]);

  const openPortalSection = (targetTab: string) => {
    try {
      sessionStorage.setItem("spmp_portal_tab", targetTab);
    } catch {
      // ignore storage errors
    }
    navigateTo("portal", activeStore.slug);
  };

  const handleQuickClientEnter = (clientId: string) => {
    if (import.meta.env.DEV && isDemoDataEnabled()) {
      const client = loginWorkshopClientDemo(activeStore.slug, clientId);
      if (client) {
        try {
          sessionStorage.setItem("spmp_portal_tab", "new_order");
        } catch {
          // ignore
        }
        navigateTo("portal", activeStore.slug);
        return;
      }
    }
    openPortalSection("new_order");
  };

  const handleVerifyDocument = async (rawCode?: string) => {
    const target = (rawCode ?? qrInput).trim();
    if (!target) return;
    if (rawCode) setQrInput(rawCode);

    if (activeStore.publicQrVerifyEnabled === false) {
      setQrResult(null);
      setQrNotFound(true);
      showToast(
        "خدمة التحقق العام معطّلة حالياً من إعدادات هذه المنشأة",
        "Public QR verification is currently disabled by store governance"
      );
      return;
    }

    setQrBusy(true);
    setQrNotFound(false);

    if (import.meta.env.DEV && isDemoDataEnabled()) {
      const localHit = verifyDocumentInState(target, state, activeStore.slug);
      if (localHit) {
        setQrResult(localHit);
        setQrBusy(false);
        return;
      }
    }

    try {
      const resp = await fetch(
        `/api/v1/public/verify/${encodeURIComponent(target)}?store_slug=${encodeURIComponent(
          activeStore.slug
        )}`
      );
      if (resp.ok) {
        const data = await resp.json();
        if (data?.verified) {
          setQrResult({
            verified: true,
            verifyCode: String(data.verify_code || target),
            docKind: "INV",
            docTypeLabelAr: String(data.doc_type_ar || "مستند رسمي صادر من المتجر"),
            docTypeLabelEn: String(data.doc_type_en || "Verified Store Document"),
            referenceNumber: String(data.reference_number || target),
            storeSlug: activeStore.slug,
            storeNameAr: activeStore.nameAr,
            storeNameEn: activeStore.nameEn,
            storeSubdomain: `https://${activeStore.slug}.spareparts-ye.online`,
            counterpartyName: String(data.counterparty_masked || "عميل معتمد"),
            amount: Number(data.amount || 0),
            currency: activeStore.defaultCurrency,
            statusAr: String(data.status_ar || "معتمد"),
            statusEn: String(data.status_en || "Verified"),
            issuedAt: String(data.issued_at || ""),
            glPosted: Boolean(data.gl_posted),
          });
          setQrBusy(false);
          return;
        }
      }
    } catch {
      // Fallback to not found state
    }

    setQrResult(null);
    setQrNotFound(true);
    setQrBusy(false);
  };

  const storeTitle = tr(
    lang,
    storeBranding.brandNameAr || activeStore.nameAr,
    storeBranding.brandNameEn || activeStore.nameEn
  );
  const storeLogoUrl = resolveStoreLogo(activeStore, storeBranding);
  const storePublicHubLink = buildStorePublicOrigin(activeStore.slug, "hub");
  const whatsappUrl = buildWhatsAppHref(
    storeBranding.whatsapp || activeStore.whatsapp || storeBranding.phone || activeStore.phone,
    tr(
      lang,
      `مرحباً ${storeBranding.brandNameAr || activeStore.nameAr}، أتواصل معكم عبر بوابتكم الرسمية:\n${storePublicHubLink}`,
      `Hello ${storeBranding.brandNameEn || activeStore.nameEn}, reaching out via your official store hub:\n${storePublicHubLink}`
    )
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#060f0c] text-slate-900 dark:text-slate-100">
      {/* Single Clean Isolated Store Header */}
      <header className="border-b border-slate-200 dark:border-[#183129] bg-white dark:bg-[#091713]">
        <div className="max-w-[1240px] mx-auto flex items-center justify-between gap-3 px-4 sm:px-6 py-3">
          {/* Store Brand Identity */}
          <button
            type="button"
            onClick={() => navigateTo("hub", activeStore.slug)}
            className="flex items-center gap-2.5 sm:gap-3 min-w-0 text-start"
          >
            <StoreLogo
              name={storeTitle}
              imageUrl={storeLogoUrl}
              className="w-9 h-9 sm:w-10 sm:h-10 shrink-0"
            />
            <span className="min-w-0">
              <span className="block text-sm sm:text-lg font-bold tracking-tight text-slate-900 dark:text-emerald-50 truncate">
                {storeTitle}
              </span>
              <span className="hidden sm:block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {tr(
                  lang,
                  "منظومة مالية ومحاسبية ومستودعية مؤسسية",
                  "Enterprise Spare Parts & Accounting System"
                )}
              </span>
            </span>
          </button>

          {/* Desktop Store-Scoped Utility, Store Marketplace, Client Portal & ERP Sign-In Controls */}
          <div className="hidden md:flex flex-wrap items-center gap-2 shrink-0 text-xs">
            <HeaderStandaloneAndThemeControls />
            <button
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-medium"
            >
              {theme === "dark" ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                  <span>{tr(lang, "فاتح", "Light")}</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-slate-600" />
                  <span>{tr(lang, "داكن", "Dark")}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => navigateTo("storefront", activeStore.slug)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-medium"
            >
              <Store className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{tr(lang, "سوق المتجر", "Store Marketplace")}</span>
            </button>

            <button
              type="button"
              onClick={() => navigateTo("portal", activeStore.slug)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-600/45 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:border-emerald-500 transition-colors whitespace-nowrap shrink-0 font-semibold"
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>{tr(lang, "بوابة العملاء", "Client Portal")}</span>
            </button>

            <button
              type="button"
              onClick={() => setLang(lang === "ar" ? "en" : "ar")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-medium"
            >
              <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{lang === "ar" ? "English" : "العربية"}</span>
            </button>

            <button
              type="button"
              onClick={() => navigateTo("store_login", activeStore.slug)}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition-colors whitespace-nowrap shrink-0"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{tr(lang, "دخول", "Sign In")}</span>
            </button>
          </div>

          {/* Mobile Compact Action Bar (`< md`) */}
          <div className="flex md:hidden items-center gap-1.5 shrink-0 text-xs">
            <button
              type="button"
              onClick={() => navigateTo("store_login", activeStore.slug)}
              className="min-h-[40px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold whitespace-nowrap"
            >
              {tr(lang, "دخول", "Sign In")}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label={tr(lang, "القائمة", "Menu")}
              className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17]"
            >
              {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Expandable Menu Sheet */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-slate-200 dark:border-[#183129] bg-white dark:bg-[#091713] px-4 py-3 space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  navigateTo("storefront", activeStore.slug);
                }}
                className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Store className="w-4 h-4 text-emerald-600" />
                <span>{tr(lang, "سوق المتجر", "Storefront")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  navigateTo("portal", activeStore.slug);
                }}
                className="min-h-[44px] px-3 py-2 rounded-xl border border-emerald-600/45 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 font-bold inline-flex items-center justify-center gap-1.5"
              >
                <UserCheck className="w-4 h-4" />
                <span>{tr(lang, "بوابة العملاء", "Client Portal")}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <HeaderStandaloneAndThemeControls />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] inline-flex items-center gap-1.5 font-semibold"
                >
                  {theme === "dark" ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
                  <span>{theme === "dark" ? tr(lang, "فاتح", "Light") : tr(lang, "داكن", "Dark")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLang(lang === "ar" ? "en" : "ar")}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] inline-flex items-center gap-1.5 font-semibold"
                >
                  <Globe className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{lang === "ar" ? "English" : "العربية"}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      <main className="max-w-[1240px] mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-8 sm:space-y-10">
        <StoreBrandBanner branding={storeBranding} lang={lang} />
        {/* Section 1: Hero Split + Store-Scoped Public QR Voucher & Invoice Verifier */}
        <section
          id="store-qr-verify"
          className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch"
        >
          {/* Store Hero Pitch */}
          <div className="lg:col-span-7 flex flex-col justify-center space-y-4">
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              {tr(
                lang,
                `${activeStore.nameAr} · تجارة قطع الغيار وإدارة المستودعات`,
                `${activeStore.nameEn} · Spare Parts & Warehouse ERP`
              )}
            </p>
            <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-tight [text-wrap:balance]">
              {tr(
                lang,
                "المنصة المتكاملة لتجارة قطع الغيار بالجملة والتجزئة وإدارة المستودعات وبوابات العملاء",
                "Integrated Wholesale & Retail Spare Parts, Multi-Warehouse & Workshop Client Portal"
              )}
            </h1>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
              {tr(
                lang,
                activeStore.portalWelcomeAr ||
                  "كتالوج أصناف متعدد الوحدات (حبة وطقم وكرتون)، مطابقة أرقام OEM والشاصي وقدرات المولدات (kVA)، بوابة عملاء وورش ذاتية لطلبات الشراء وكشوف الحساب، ومحاسبة قيد مزدوج لحظية.",
                activeStore.portalWelcomeEn ||
                  "Multi-unit spare parts catalog (Piece, Set, Box), OEM/VIN/kVA fitment matching, self-service workshop ordering & account statements, and real-time double-entry ledger."
              )}
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-mono tabular-nums">
                {publishedParts.length} {tr(lang, "صنف منشور", "Published SKUs")}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {storeWarehouses.length} {tr(lang, "مستودع نشط", "Active Warehouses")}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {tr(lang, "عملة التسعير المعتمدة:", "Base Currency:")}{" "}
                <strong className="font-mono text-slate-800 dark:text-slate-200">
                  {activeStore.defaultCurrency}
                </strong>
              </span>
            </div>
          </div>

          {/* Store-Scoped Public QR Voucher & Invoice Verifier */}
          <div className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {tr(lang, "التحقق العام من السندات والفواتير", "Public Voucher & Invoice Verification")}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      `تحقق فوري من السندات والفواتير الصادرة برمز QR من ${activeStore.nameAr}`,
                      `Instant QR verification for invoices & receipts issued by ${activeStore.nameEn}`
                    )}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-xl border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/50 flex items-center justify-center text-emerald-700 dark:text-emerald-400 shrink-0">
                  <QrCode className="w-5 h-5" />
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleVerifyDocument();
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  dir="ltr"
                  value={qrInput}
                  onChange={(e) => setQrInput(e.target.value)}
                  placeholder={tr(
                    lang,
                    "أدخل رقم السند أو الفاتورة...",
                    "Enter invoice, receipt, or QR code..."
                  )}
                  className="flex-1 min-w-0 px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] text-xs font-mono text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="submit"
                  disabled={qrBusy || !qrInput.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>{tr(lang, "تحقق", "Verify")}</span>
                </button>
              </form>

              {sampleVerifyRefs.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span>{tr(lang, "نماذج فورية:", "Quick check:")}</span>
                  {sampleVerifyRefs.map((ref) => (
                    <button
                      key={ref}
                      type="button"
                      onClick={() => void handleVerifyDocument(ref)}
                      className="font-mono text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0"
                    >
                      {ref}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {qrResult && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 flex items-start justify-between gap-3 text-xs">
                <div className="space-y-1 min-w-0">
                  <p className="font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{tr(lang, qrResult.docTypeLabelAr, qrResult.docTypeLabelEn)}</span>
                  </p>
                  <p className="font-mono text-[11px] text-slate-700 dark:text-slate-200 tabular-nums">
                    {qrResult.referenceNumber} · {formatMoney(qrResult.amount, qrResult.currency)}
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300">
                    {qrResult.counterpartyName} · {tr(lang, qrResult.statusAr, qrResult.statusEn)}
                  </p>
                  <p className="font-mono text-[10px] text-slate-500 truncate" dir="ltr">
                    {qrResult.verifyCode}
                  </p>
                </div>
                <QrMatrixSvg value={qrResult.verifyCode} size={64} />
              </div>
            )}

            {qrNotFound && (
              <p
                role="alert"
                className="rounded-lg border border-rose-300 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
              >
                {tr(
                  lang,
                  "لم يتم العثور على مستند مطابق صادر عن هذه المنشأة. تأكد من الرقم المرجعي أو رمز QR.",
                  "No matching document issued by this store was found. Check the reference or QR code."
                )}
              </p>
            )}
          </div>
        </section>

        {/* Section 2: Store Client Portal Self-Service Hub Card */}
        <section
          id="store-client-hub"
          className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 sm:p-8 space-y-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5 max-w-3xl">
              <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                {tr(
                  lang,
                  `بوابة العملاء والخدمات الإلكترونية · ${activeStore.nameAr}`,
                  `B2B Workshop & Client Self-Service Portal · ${activeStore.nameEn}`
                )}
              </p>
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                {tr(
                  lang,
                  `بوابة عملاء ${activeStore.nameAr} — الأسعار والطلبات وكشف الحساب`,
                  `${activeStore.nameEn} Client Portal — Prices, Orders & Account Statement`
                )}
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {tr(
                  lang,
                  "منصة متكاملة لعملاء وورش المنشأة لتسجيل الدخول أو إنشاء حساب عميل جديد واستعراض قائمة الأصناف والأسعار المنشورة (حبة، طقم، كرتون)، وتقديم طلبات الشراء بالجملة ومتابعتها، ومراجعة الفواتير وكشف الحساب التفصيلي.",
                  "Dedicated B2B portal for workshops and buyers to sign in or register, browse published multi-unit prices, submit bulk spare-parts orders, track reservations, and download running account statements."
                )}
              </p>
            </div>

            <span
              dir="ltr"
              className="font-mono text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] text-slate-700 dark:text-emerald-300 whitespace-nowrap shrink-0"
            >
              {activeStore.slug}
            </span>
          </div>

          {/* 6 Quick-Action Portal Buttons (2 rows x 3 cols matching UAS Reference Image 4) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => openPortalSection("login")}
              className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold transition-colors whitespace-nowrap"
            >
              <Users className="w-4 h-4 shrink-0" />
              <span>{tr(lang, "دخول بوابة العملاء", "Enter Client Portal")}</span>
            </button>

            <button
              type="button"
              onClick={() => openPortalSection("register")}
              className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] hover:border-emerald-500 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <UserPlus className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>{tr(lang, "تسجيل عميل / ورشة جديدة", "Register New Workshop")}</span>
            </button>

            <button
              type="button"
              onClick={() => openPortalSection("catalog")}
              className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] hover:border-emerald-500 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <Package className="w-4 h-4 text-amber-500 shrink-0" />
              <span>
                {tr(lang, "الكتالوج والأسعار (جملة ومجزأ)", "Catalog & Prices (Wholesale/Retail)")}
              </span>
            </button>

            <button
              type="button"
              onClick={() => openPortalSection("new_order")}
              className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] hover:border-emerald-500 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <PlusCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>{tr(lang, "+ تسجيل طلب توريد", "+ Submit Supply Order")}</span>
            </button>

            <button
              type="button"
              onClick={() => openPortalSection("orders")}
              className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] hover:border-emerald-500 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <ClipboardList className="w-4 h-4 text-sky-500 shrink-0" />
              <span>{tr(lang, "متابعة الطلبات والحجز", "Track Orders & Stock")}</span>
            </button>

            <button
              type="button"
              onClick={() => openPortalSection("statement")}
              className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] hover:border-emerald-500 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>{tr(lang, "الفواتير وكشف الحساب", "Invoices & Account Statement")}</span>
            </button>
          </div>

          {/* 1-Click Verified Workshop Client Access Cards */}
          <div className="pt-4 border-t border-slate-200 dark:border-[#193229] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {tr(
                    lang,
                    `بطاقات دخول عملاء ${activeStore.nameAr}`,
                    `Instant Workshop Client Cards — ${activeStore.nameEn}`
                  )}
                </span>
              </p>

              <button
                type="button"
                onClick={() => openPortalSection("catalog")}
                className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0"
              >
                {tr(lang, "فتح بوابة العملاء الكاملة", "Open Full Client Portal")}
              </button>
            </div>

            {storeClients.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {tr(
                  lang,
                  "لا توجد بطاقات عملاء مسجلة بعد؛ يمكنك تسجيل عميل جديد فوراً من الزر أعلاه.",
                  "No workshop accounts registered yet; click Register New Workshop above to create one."
                )}
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {storeClients.map((client) => (
                  <div
                    key={client.id}
                    className="rounded-xl border border-slate-200 dark:border-[#1f3c32] bg-slate-50 dark:bg-[#091511] p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-9 h-9 rounded-full bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 font-bold text-sm flex items-center justify-center shrink-0">
                        {(lang === "ar" ? client.nameAr : client.nameEn).trim().slice(0, 1)}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {tr(lang, client.nameAr, client.nameEn)}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {client.status === "active"
                            ? tr(lang, "حساب عميل مفعّل", "Active Client Account")
                            : tr(lang, "بانتظار التفعيل", "Pending Approval")}{" "}
                          · <span className="font-mono">{client.coaSubAccountCode}</span>
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleQuickClientEnter(client.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600/15 hover:bg-emerald-600 text-emerald-800 dark:text-emerald-300 hover:text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>{tr(lang, "دخول العميل", "Client Login")}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Section 3: 4-Card Store Financial & Inventory Metrics Strip */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>{tr(lang, "المستودعات والأصناف التجارية", "Warehouses & Commercial SKUs")}</span>
              <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <p className="text-2xl font-extrabold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {storeParts.length + storeWarehouses.length}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {storeWarehouses.length} {tr(lang, "مستودع/فرع", "warehouses")} ·{" "}
              {publishedParts.length} {tr(lang, "صنف نشط", "active SKUs")}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>{tr(lang, "إجمالي الأصول المخزنية المسجلة", "Registered Inventory Assets")}</span>
              <Package className="w-4 h-4 text-sky-500" />
            </div>
            <p className="text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
              {formatMoney(inventoryValue, activeStore.defaultCurrency)}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(lang, "مطابقة مع أرصدة المستودعات", "Reconciled 4-bucket stock valuation")}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>{tr(lang, "الموردون والعملاء", "Vendors & Workshop Clients")}</span>
              <Users className="w-4 h-4 text-amber-500" />
            </div>
            <p className="text-2xl font-extrabold font-mono tabular-nums text-amber-600 dark:text-amber-400">
              {storeVendors.length + storeClients.length}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {storeClients.length} {tr(lang, "عميل", "clients")} · {storeVendors.length}{" "}
              {tr(lang, "مورد (COA-6)", "vendors")}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>{tr(lang, "توازن دفتر الأستاذ", "General Ledger Balance")}</span>
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <p className="text-2xl font-extrabold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {ledgerStats.balanced ? "Σ DR = Σ CR" : "Δ CHECK"}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {storeJournals.length} {tr(lang, "قيد يومية مرحّل", "posted journal entries")}
            </p>
          </div>
        </section>

        {/* Section 3B: Store Warehouse Location & Workshop Delivery Route Calculator */}
        <SpmpGoogleMapsHub
          scope="store"
          compact
          storeCityQuery={tr(
            lang,
            `${activeStore.cityAr} قطع غيار وورش`,
            `${activeStore.cityEn} spare parts`
          )}
          titleAr={`موقع مستودعات ${activeStore.nameAr} وحساب مسارات التوصيل للورش`}
          titleEn={`${activeStore.nameEn} Warehouse Location & Workshop Delivery Routes`}
        />

        {/* Section 4: About Store & Direct WhatsApp / Phone Contact */}
        <section className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 sm:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              {tr(lang, "عن المنشأة والمنهج المالي", "About the Store & Financial Governance")}
            </p>
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">{storeTitle}</h3>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {tr(
                lang,
                `${activeStore.taglineAr} — تمكين الورش وتجار الجملة والتجزئة من طلب القطع الأصلية والبدائل المعتمدة ومتابعة الفواتير وكشوف الحساب بشفافية مالية كاملة.`,
                `${activeStore.taglineEn} — Empowering workshops and spare-parts buyers with OEM fitment verification, multi-warehouse stock reservation, and real-time account statements.`
              )}
            </p>
            {(activeStore.addressAr || activeStore.addressEn || activeStore.taxOrCrNumber) && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {tr(lang, activeStore.addressAr || activeStore.cityAr, activeStore.addressEn || activeStore.cityEn)}
                {activeStore.taxOrCrNumber ? ` · CR/TAX: ${activeStore.taxOrCrNumber}` : ""}
              </p>
            )}
          </div>

          <div className="w-full md:w-72 space-y-2.5 shrink-0">
            <a
              href={`tel:${activeStore.phone.replace(/\s+/g, "")}`}
              className="w-full flex items-center justify-between px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] text-xs font-mono font-semibold text-slate-800 dark:text-slate-100 hover:border-emerald-500 transition-colors"
            >
              <span dir="ltr">{activeStore.phone}</span>
              <Phone className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            </a>

            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-emerald-600/50 bg-emerald-600/10 hover:bg-emerald-600 text-emerald-800 dark:text-emerald-300 hover:text-white text-xs font-bold transition-colors whitespace-nowrap"
            >
              <MessageCircle className="w-4 h-4" />
              <span>{tr(lang, "التواصل المباشر عبر واتساب", "Direct WhatsApp Inquiry")}</span>
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 dark:border-[#142922] py-6 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
        <span>
          {tr(
            lang,
            `منصة قطع الغيار الموحدة (SPMP Enterprise ERP) — ${activeStore.nameAr}`,
            `Spare Parts Marketplace Platform (SPMP Enterprise ERP) — ${activeStore.nameEn}`
          )}
        </span>
      </footer>
    </div>
  );
};
