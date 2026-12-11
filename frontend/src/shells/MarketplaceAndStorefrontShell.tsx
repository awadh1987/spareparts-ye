import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  MapPin,
  Menu,
  MessageCircle,
  Moon,
  RotateCcw,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  Sun,
  X,
} from "lucide-react";
import { CartDrawer, OrderStatusLookupModal } from "../components/CartDrawerAndOrderCheck.tsx";
import { StoreLogo } from "../components/BrandImages.tsx";
import { PartSchematicSvg } from "../components/PartSchematicSvg.tsx";
import { SpmpGoogleMapsHub } from "../components/SpmpGoogleMapsHub.tsx";
import { HeaderStandaloneAndThemeControls } from "../components/UniversalOperationsKit.tsx";
import { WorldBrandDropdown } from "../components/WorldBrandDropdown.tsx";
import { partMatchesWorldBrand } from "../data/worldBrandsCatalog.ts";
import { useSpmp } from "../context/SpmpContext.tsx";
import {
  resolvePlatformLogo,
  resolveStoreLogo,
  StoreBrandBanner,
  useStoreBranding,
} from "../utils/storeBranding.tsx";
import {
  buildPartWhatsAppUrl,
  buildPlatformWhatsAppUrl,
  buildStorePublicOrigin,
  buildWhatsAppHref,
} from "../utils/whatsappShare.ts";
import {
  isPartInPlatformMarketplace,
  isPartInStoreMarketplace,
} from "../components/workspace/WarehouseInventoryControlView.tsx";
import type { ConditionGrade, PartRecord, PartVertical } from "../types/spmp.ts";
import {
  formatMoney,
  labelCondition,
  labelVertical,
  normalizePartCode,
  tr,
} from "../utils/formatters.ts";

export const MarketplaceAndStorefrontShell: React.FC = () => {
  const {
    state,
    lang,
    setLang,
    theme,
    setTheme,
    activeShell,
    activeStore,
    navigateTo,
    cart,
    setCartDrawerOpen,
    addToCart,
    getPartStockTotals,
  } = useSpmp();

  const isStorefront = activeShell === "storefront";
  const storeBranding = useStoreBranding(isStorefront ? activeStore.slug : null);
  const storeLogoUrl = resolveStoreLogo(activeStore, storeBranding);
  const platformLogoUrl = resolvePlatformLogo(state.platformConfig);
  const whatsappShareHref = isStorefront
    ? buildWhatsAppHref(
        storeBranding.whatsapp || activeStore.whatsapp || storeBranding.phone || activeStore.phone,
        lang === "ar"
          ? `${storeBranding.brandNameAr || activeStore.nameAr}\n${storeBranding.taglineAr || activeStore.taglineAr}\n${buildStorePublicOrigin(activeStore.slug, "store")}`
          : `${storeBranding.brandNameEn || activeStore.nameEn}\n${storeBranding.taglineEn || activeStore.taglineEn}\n${buildStorePublicOrigin(activeStore.slug, "store")}`
      )
    : buildPlatformWhatsAppUrl({
        lang,
        brandAr: state.platformConfig.platformBrandAr,
        brandEn: state.platformConfig.platformBrandEn,
        targetPhone: state.platformConfig.supportWhatsapp || state.platformConfig.supportPhone,
      });

  // Dual-Path Search & Fitment Filters (car-part.com & sparepartsportal.com style)
  const [searchQuery, setSearchQuery] = useState("");
  const [verticalFilter, setVerticalFilter] = useState<"all" | PartVertical>("all");
  const [conditionFilter, setConditionFilter] = useState<"all" | ConditionGrade>("all");
  const [makeFilter, setMakeFilter] = useState<string>("all");
  const [yearFilter, setYearFilter] = useState<string>("");
  const [kvaFilter, setKvaFilter] = useState<string>("");

  const [inspectedPart, setInspectedPart] = useState<PartRecord | null>(null);
  const [orderCheckOpen, setOrderCheckOpen] = useState<boolean>(false);
  const [showMapsLocator, setShowMapsLocator] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);

  const visibleStores = useMemo(
    () => state.stores.filter((s) => s.isActive && (isStorefront || s.marketplaceOptIn)),
    [state.stores, isStorefront]
  );

  const scopedParts = useMemo(() => {
    const activeStoreSlugs = new Set(visibleStores.map((s) => s.slug));
    return state.parts.filter((p) => {
      if (isStorefront) {
        return p.storeSlug === activeStore.slug && isPartInStoreMarketplace(p);
      }
      return activeStoreSlugs.has(p.storeSlug) && isPartInPlatformMarketplace(p);
    });
  }, [state.parts, visibleStores, isStorefront, activeStore.slug]);

  useEffect(() => {
    try {
      const initSearch = sessionStorage.getItem("spmp_initial_search");
      if (initSearch) {
        setSearchQuery(initSearch);
        sessionStorage.removeItem("spmp_initial_search");
      }
      const initBrand = sessionStorage.getItem("spmp_initial_brand");
      if (initBrand) {
        setMakeFilter(initBrand);
        sessionStorage.removeItem("spmp_initial_brand");
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const filteredParts = useMemo(() => {
    const rawTrim = searchQuery.trim().toLowerCase();
    const normCode = normalizePartCode(searchQuery);
    const parsedYear = yearFilter.trim() ? Number(yearFilter.trim()) : null;
    const parsedKva = kvaFilter.trim() ? Number(kvaFilter.trim()) : null;

    return scopedParts.filter((part) => {
      if (verticalFilter !== "all" && part.vertical !== verticalFilter) return false;
      if (conditionFilter !== "all" && part.condition !== conditionFilter) return false;

      if (makeFilter !== "all") {
        if (!partMatchesWorldBrand(part, makeFilter)) return false;
      }

      if (parsedYear && Number.isFinite(parsedYear)) {
        const matchesYear = part.fitments.some(
          (f) => parsedYear >= f.yearFrom && parsedYear <= f.yearTo
        );
        if (!matchesYear) return false;
      }

      if (parsedKva && Number.isFinite(parsedKva)) {
        const matchesRange =
          part.kvaMin !== undefined &&
          part.kvaMax !== undefined &&
          parsedKva >= part.kvaMin &&
          parsedKva <= part.kvaMax;
        const matchesFitmentKva = part.fitments.some(
          (f) => f.kvaRating !== undefined && Math.abs(f.kvaRating - parsedKva) <= 30
        );
        if (!matchesRange && !matchesFitmentKva) return false;
      }

      if (rawTrim) {
        const textMatch =
          part.nameAr.toLowerCase().includes(rawTrim) ||
          part.nameEn.toLowerCase().includes(rawTrim) ||
          part.brand.toLowerCase().includes(rawTrim) ||
          part.fitments.some(
            (f) =>
              f.make.toLowerCase().includes(rawTrim) ||
              f.model.toLowerCase().includes(rawTrim) ||
              f.specNote.toLowerCase().includes(rawTrim)
          );

        const codeMatch =
          normCode.length > 0 &&
          (normalizePartCode(part.sku).includes(normCode) ||
            normalizePartCode(part.oemNumber).includes(normCode) ||
            part.interchangeNumbers.some((ic) => normalizePartCode(ic).includes(normCode)));

        if (!textMatch && !codeMatch) return false;
      }

      return true;
    });
  }, [
    scopedParts,
    searchQuery,
    verticalFilter,
    conditionFilter,
    makeFilter,
    yearFilter,
    kvaFilter,
  ]);

  const relevantCartCount = useMemo(() => {
    return cart
      .filter((c) => (isStorefront ? c.storeSlug === activeStore.slug : true))
      .reduce((sum, item) => sum + item.quantity, 0);
  }, [cart, isStorefront, activeStore.slug]);

  const resetFilters = () => {
    setSearchQuery("");
    setVerticalFilter("all");
    setConditionFilter("all");
    setMakeFilter("all");
    setYearFilter("");
    setKvaFilter("");
  };

  const BackArrow = lang === "ar" ? ArrowRight : ArrowLeft;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#071410] text-slate-900 dark:text-emerald-50">
      {/* Responsive 3-Zone Top Bar */}
      <header
        className="border-b border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15]"
        style={isStorefront && storeBranding.primaryColor ? { borderTop: `3px solid ${storeBranding.primaryColor}` } : undefined}
      >
        <div className="max-w-[1380px] mx-auto flex items-center justify-between gap-3 md:gap-8 px-4 sm:px-6 py-3 sm:py-4">
          {/* Zone 1: Brand / Store wordmark */}
          <a
            href={isStorefront ? `#/store/${activeStore.slug}` : "#/marketplace"}
            onClick={(e) => {
              e.preventDefault();
              navigateTo(isStorefront ? "storefront" : "marketplace", activeStore.slug);
            }}
            className="text-sm sm:text-lg font-bold tracking-tight text-slate-900 dark:text-emerald-50 min-w-0"
          >
            <span className="inline-flex items-center gap-2 sm:gap-2.5 max-w-full">
              <StoreLogo
                name={
                  isStorefront
                    ? tr(lang, activeStore.nameAr, activeStore.nameEn)
                    : tr(lang, state.platformConfig.platformBrandAr, state.platformConfig.platformBrandEn)
                }
                imageUrl={isStorefront ? storeLogoUrl : platformLogoUrl}
                className="w-8 h-8 sm:w-9 sm:h-9 shrink-0"
              />
              <span className="truncate">
                {isStorefront
                  ? tr(lang, activeStore.nameAr, activeStore.nameEn)
                  : tr(lang, "سوق قطع الغيار — SPMP", "SPMP Spare Parts Marketplace")}
              </span>
            </span>
          </a>

          {/* Zone 2: 4 concise single-line navigation links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
            {isStorefront ? (
              <>
                <a
                  href="#catalog-grid"
                  className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                >
                  {tr(lang, "كتالوج المتجر", "Store Catalog")}
                </a>
                <button
                  type="button"
                  onClick={() => setOrderCheckOpen(true)}
                  className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                >
                  {tr(lang, "فحص حالة طلب", "Order Status")}
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo("portal", activeStore.slug)}
                  className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                >
                  {tr(lang, "بوابة عملاء المتجر", "Store Client Portal")}
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo("hub", activeStore.slug)}
                  className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                >
                  {tr(lang, "بوابة المنشأة", "Store Hub")}
                </button>
              </>
            ) : (
              <>
                <a
                  href="#catalog-grid"
                  className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                >
                  {tr(lang, "البحث والتوافق", "Parts Catalog")}
                </a>
                <a
                  href="#marketplace-stores"
                  className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                >
                  {tr(lang, "جميع المتاجر", "All Stores")}
                </a>
                <button
                  type="button"
                  onClick={() => setOrderCheckOpen(true)}
                  className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                >
                  {tr(lang, "فحص حالة طلب", "Order Status")}
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo("landing")}
                  className="hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                >
                  {tr(lang, "الرئيسية للمنصة", "Platform Home")}
                </button>
              </>
            )}
          </nav>

          {/* Zone 3: Theme, Language & Cart Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 text-xs">
            <div className="hidden sm:flex items-center gap-2">
              <HeaderStandaloneAndThemeControls />
              <button
                type="button"
                onClick={() => setShowMapsLocator((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border font-semibold transition-colors whitespace-nowrap ${
                  showMapsLocator
                    ? "border-emerald-600 bg-emerald-600 text-white"
                    : "border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-slate-700 dark:text-slate-200"
                }`}
              >
                <MapPin className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">{tr(lang, "الخريطة", "Map")}</span>
              </button>
              <a
                href={whatsappShareHref}
                target="_blank"
                rel="noopener noreferrer"
                title={tr(lang, "مشاركة الرابط عبر واتساب", "Share link on WhatsApp")}
                className="p-2 rounded-lg border border-emerald-600/40 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:border-emerald-600 transition-colors"
              >
                <MessageCircle className="w-3.5 h-3.5" />
              </a>
              <button
                type="button"
                onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                className="p-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-slate-700 dark:text-slate-200 transition-colors"
                title={tr(lang, "تبديل المظهر", "Toggle Theme")}
              >
                {theme === "dark" ? (
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <Moon className="w-3.5 h-3.5 text-slate-600" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setLang(lang === "ar" ? "en" : "ar")}
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-slate-700 dark:text-slate-200 font-semibold transition-colors whitespace-nowrap"
              >
                <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{lang === "ar" ? "English" : "العربية"}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setCartDrawerOpen(true)}
              className="min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <ShoppingBag className="w-4 h-4" />
              <span className="hidden sm:inline">{tr(lang, "سلة الطلبات", "Order Cart")}</span>
              <span className="font-mono tabular-nums">({relevantCartCount})</span>
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-expanded={mobileMenuOpen}
              aria-label={tr(lang, "القائمة", "Menu")}
              className="md:hidden min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-slate-700 dark:text-slate-200"
            >
              {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Navigation Sheet */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] px-4 py-3 space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2 font-semibold">
              <a
                href="#catalog-grid"
                onClick={() => setMobileMenuOpen(false)}
                className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] inline-flex items-center justify-center"
              >
                {isStorefront
                  ? tr(lang, "كتالوج المتجر", "Store Catalog")
                  : tr(lang, "البحث والتوافق", "Parts Catalog")}
              </a>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setOrderCheckOpen(true);
                }}
                className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] inline-flex items-center justify-center"
              >
                {tr(lang, "فحص حالة طلب", "Order Status")}
              </button>
              {isStorefront ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      navigateTo("portal", activeStore.slug);
                    }}
                    className="min-h-[44px] px-3 py-2 rounded-lg border border-emerald-600/45 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 inline-flex items-center justify-center"
                  >
                    {tr(lang, "بوابة عملاء المتجر", "Client Portal")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      navigateTo("hub", activeStore.slug);
                    }}
                    className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] inline-flex items-center justify-center"
                  >
                    {tr(lang, "بوابة المنشأة", "Store Hub")}
                  </button>
                </>
              ) : (
                <>
                  <a
                    href="#marketplace-stores"
                    onClick={() => setMobileMenuOpen(false)}
                    className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] inline-flex items-center justify-center"
                  >
                    {tr(lang, "جميع المتاجر", "All Stores")}
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      navigateTo("landing");
                    }}
                    className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] inline-flex items-center justify-center"
                  >
                    {tr(lang, "الرئيسية للمنصة", "Platform Home")}
                  </button>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-[#18332a]">
              <div className="flex items-center gap-1.5">
                <HeaderStandaloneAndThemeControls />
                <button
                  type="button"
                  onClick={() => setShowMapsLocator((v) => !v)}
                  className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] inline-flex items-center gap-1 font-semibold"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span>{tr(lang, "الخريطة", "Map")}</span>
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <a
                  href={whatsappShareHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-emerald-600/40 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1 font-bold"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>WhatsApp</span>
                </a>
                <button
                  type="button"
                  onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                  className="min-h-[40px] p-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {theme === "dark" ? (
                    <Sun className="w-3.5 h-3.5 text-amber-400" />
                  ) : (
                    <Moon className="w-3.5 h-3.5 text-slate-600" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setLang(lang === "ar" ? "en" : "ar")}
                  className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold"
                >
                  {lang === "ar" ? "EN" : "ع"}
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Storefront Banner OR Standalone Marketplace Header */}
      <section className="border-b border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#091813]">
        <div className="max-w-[1380px] mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
          {isStorefront && <StoreBrandBanner branding={storeBranding} lang={lang} />}
          {isStorefront ? (
            <div className="flex flex-wrap items-start justify-between gap-6">
              <div className="space-y-2 max-w-2xl">
                <button
                  type="button"
                  onClick={() => navigateTo("marketplace")}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                >
                  <BackArrow className="w-3.5 h-3.5" />
                  <span>
                    {tr(lang, "العودة إلى سوق قطع الغيار الموحد", "Back to Standalone Marketplace")}
                  </span>
                </button>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-emerald-50">
                  <span className="inline-flex items-center gap-3">
                    <StoreLogo name={tr(lang, activeStore.nameAr, activeStore.nameEn)} imageUrl={storeLogoUrl} className="w-14 h-14" />
                    <span>{tr(lang, activeStore.nameAr, activeStore.nameEn)}</span>
                  </span>
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  {tr(lang, activeStore.taglineAr, activeStore.taglineEn)}
                </p>
                {(storeBranding.addressAr || storeBranding.addressEn || storeBranding.workingHours) && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {[tr(lang, storeBranding.addressAr || storeBranding.addressEn || "", storeBranding.addressEn || storeBranding.addressAr || ""), storeBranding.workingHours]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  {tr(lang, activeStore.cityAr, activeStore.cityEn)} · {activeStore.phone} ·{" "}
                  {tr(lang, "العملة المعتمدة:", "Store Currency:")} {activeStore.defaultCurrency}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setOrderCheckOpen(true)}
                  className="px-4 py-2.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-xs font-semibold text-slate-800 dark:text-emerald-50 transition-colors whitespace-nowrap"
                >
                  {tr(lang, "استعلام حالة طلب", "Check Order Status")}
                </button>
                <a
                  href={`/portal/${encodeURIComponent(activeStore.slug)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  {tr(lang, "فتح بوابة عملاء المتجر (RFQ والسداد)", "Open Store Client Portal (RFQ & Payments)")}
                </a>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="space-y-1.5 max-w-2xl">
                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                  Marketplace for Spare Parts - Yemen Platform
                </p>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-emerald-50">
                  {tr(
                    lang,
                    "البحث الموحد لقطع غيار السيارات والمولدات الصناعية",
                    "Multi-Store OEM, Interchange & Generator Fitment Search"
                  )}
                </h1>
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {filteredParts.length} {tr(lang, "قطعة مطابقة عبر", "matching parts across")}{" "}
                {visibleStores.length} {tr(lang, "متاجر", "stores")}
              </div>
            </div>
          )}

          {/* Normalized Search & Fitment Filter Bar */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0d1f1a] space-y-3.5">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
              {/* Part-First Normalized Search */}
              <div className="lg:col-span-4 relative">
                <Search className="w-4 h-4 text-slate-400 absolute top-3 start-3.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={tr(
                    lang,
                    "ابحث بالاسم أو رقم OEM/البديل بدون شرطات (مثال: 0446560320 أو SX460)",
                    "Search part name or normalized SKU/OEM/interchange (e.g. 0446560320, SX460)"
                  )}
                  className="w-full ps-10 pe-3 py-2.5 text-xs sm:text-sm rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
                />
              </div>

              {/* World Companies, Factories & Brands Ready Dropdown */}
              <div className="lg:col-span-3">
                <WorldBrandDropdown
                  lang={lang}
                  value={makeFilter}
                  onChange={setMakeFilter}
                  partsForCounts={scopedParts}
                  verticalFilter={verticalFilter}
                />
              </div>

              {/* Model Year */}
              <div className="lg:col-span-2">
                <input
                  type="number"
                  min={1990}
                  max={2030}
                  value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                  placeholder={tr(lang, "سنة الصنع (مثال 2018)", "Model Year (e.g. 2018)")}
                  className="w-full px-3 py-2.5 text-xs sm:text-sm font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
                />
              </div>

              {/* Generator kVA */}
              <div className="lg:col-span-2">
                <input
                  type="number"
                  min={5}
                  max={3000}
                  value={kvaFilter}
                  onChange={(e) => setKvaFilter(e.target.value)}
                  placeholder={tr(lang, "قدرة المولد kVA (مثال 100)", "Gen Power kVA (e.g. 100)")}
                  className="w-full px-3 py-2.5 text-xs sm:text-sm font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
                />
              </div>

              {/* Reset Button */}
              <div className="lg:col-span-1 flex">
                <button
                  type="button"
                  onClick={resetFilters}
                  title={tr(lang, "إعادة ضبط الفلاتر", "Reset Filters")}
                  className="w-full inline-flex items-center justify-center gap-1 px-3 py-2.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713] hover:border-emerald-600 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="lg:hidden">{tr(lang, "مسح", "Reset")}</span>
                </button>
              </div>
            </div>

            {/* Interactive Segmented Filter Controls: Vertical & Condition */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 pe-1">
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>{tr(lang, "القطاع:", "Vertical:")}</span>
                </span>
                {(
                  [
                    { id: "all", ar: "الكل", en: "All Verticals" },
                    { id: "auto_vehicle", ar: "سيارات وشاحنات", en: "Automotive & Trucks" },
                    {
                      id: "industrial_generator_machinery",
                      ar: "مولدات ومعدات صناعية",
                      en: "Generators & Machinery",
                    },
                  ] as const
                ).map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setVerticalFilter(v.id)}
                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      verticalFilter === v.id
                        ? "bg-emerald-600 text-white"
                        : "bg-white dark:bg-[#112820] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-[#214237] hover:border-emerald-600"
                    }`}
                  >
                    {tr(lang, v.ar, v.en)}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-slate-500 dark:text-slate-400 pe-1">
                  {tr(lang, "الدرجة:", "Condition:")}
                </span>
                {(["all", "oem", "aftermarket", "refurbished", "used"] as const).map((cond) => (
                  <button
                    key={cond}
                    type="button"
                    onClick={() => setConditionFilter(cond)}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      conditionFilter === cond
                        ? "bg-slate-900 text-white dark:bg-emerald-500 dark:text-slate-950"
                        : "bg-white dark:bg-[#112820] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-[#214237] hover:border-emerald-600"
                    }`}
                  >
                    {cond === "all" ? tr(lang, "الكل", "All") : labelCondition(lang, cond)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Catalog Grid */}
      <section id="catalog-grid" className="max-w-[1380px] mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        {showMapsLocator && (
          <SpmpGoogleMapsHub
            scope={isStorefront ? "store" : "platform"}
            compact
            storeCityQuery={
              isStorefront
                ? tr(
                    lang,
                    `${activeStore.cityAr} قطع غيار وورش`,
                    `${activeStore.cityEn} spare parts`
                  )
                : undefined
            }
          />
        )}

        {filteredParts.length === 0 ? (
          <div className="p-12 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] text-center space-y-3">
            <p className="text-base font-bold text-slate-900 dark:text-emerald-50">
              {makeFilter !== "all"
                ? tr(
                    lang,
                    `لا توجد أصناف منشورة حالياً لشركة / مصنع (${makeFilter}) ضمن الفلاتر المختارة`,
                    `No published parts currently in stock for (${makeFilter}) with your active filters`
                  )
                : tr(
                    lang,
                    "لا توجد قطع غيار مطابقة لمعايير البحث الحالية",
                    "No spare parts match your active filters"
                  )}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              {tr(
                lang,
                "يمكنك طلب تسعير وتوريد خاص (RFQ) لأي قطعة من هذه الشركة أو المصنع عبر بوابة عملاء المتجر أو إعادة ضبط الفلاتر.",
                "You can submit a direct custom supply & RFQ order for this world company/factory via the Store Client Portal or reset filters."
              )}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={resetFilters}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
              >
                {tr(lang, "عرض جميع القطع", "Reset Search Filters")}
              </button>
              <button
                type="button"
                onClick={() => navigateTo("portal", activeStore.slug)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 text-xs font-semibold"
              >
                {makeFilter !== "all"
                  ? tr(lang, `طلب عرض سعر لقطع ${makeFilter} (RFQ)`, `Request ${makeFilter} Quote (RFQ)`)
                  : tr(lang, "طلب عرض سعر (RFQ)", "Request a Quote (RFQ)")}
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredParts.map((part) => {
              const partStore = state.stores.find((s) => s.slug === part.storeSlug);
              const stock = getPartStockTotals(part.id);
              const primaryFitment = part.fitments[0];

              return (
                <article
                  key={part.id}
                  className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] overflow-hidden flex flex-col justify-between transition-transform duration-150 hover:-translate-y-0.5"
                >
                  <div>
                    {/* Neutral Mechanical Schematic SVG / Image Slot */}
                    <button
                      type="button"
                      onClick={() => setInspectedPart(part)}
                      className="w-full h-44 block border-b border-slate-200 dark:border-[#1c382f] focus:outline-none"
                    >
                      <PartSchematicSvg
                        kind={part.schematic}
                        sku={`${part.brand} · ${part.sku}`}
                        customImageUrl={part.customImageUrl}
                        className="w-full h-full"
                      />
                    </button>

                    {/* Clean Unboxed Metadata (Zero Pill Spam) */}
                    <div className="p-5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span className="truncate">
                          {part.brand} · {labelCondition(lang, part.condition)}
                        </span>
                        <span className="font-mono tabular-nums shrink-0">
                          {stock.available > 0
                            ? `${tr(lang, "متاح:", "Avail:")} ${stock.available}`
                            : tr(lang, "حسب الطلب", "On Request")}
                        </span>
                      </div>

                      <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50 leading-snug">
                        <button
                          type="button"
                          onClick={() => setInspectedPart(part)}
                          className="text-start hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors"
                        >
                          {tr(lang, part.nameAr, part.nameEn)}
                        </button>
                      </h3>

                      <div className="text-xs font-mono text-slate-600 dark:text-slate-300 space-y-1 tabular-nums">
                        <p className="truncate">
                          SKU: <span className="font-semibold">{part.sku}</span> · OEM:{" "}
                          <span className="font-semibold">{part.oemNumber}</span>
                        </p>
                        {part.interchangeNumbers.length > 0 && (
                          <p className="text-slate-500 dark:text-slate-400 truncate">
                            {tr(lang, "بدائل:", "Alt:")} {part.interchangeNumbers.join(" / ")}
                          </p>
                        )}
                      </div>

                      {primaryFitment && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 truncate pt-0.5">
                          {primaryFitment.make} {primaryFitment.model} ({primaryFitment.yearFrom}–
                          {primaryFitment.yearTo})
                          {part.kvaMin && part.kvaMax
                            ? ` · ${part.kvaMin}–${part.kvaMax} kVA`
                            : ""}
                        </p>
                      )}

                      {!isStorefront && partStore && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-[#162d26] flex items-center justify-between">
                          <a
                            href={`/store/${encodeURIComponent(partStore.slug)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-emerald-700 dark:text-emerald-400 hover:underline truncate"
                          >
                            {tr(lang, partStore.nameAr, partStore.nameEn)}
                          </a>
                          <span>{tr(lang, partStore.cityAr, partStore.cityEn)}</span>
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Contiguous Price + Add to Cart Bar */}
                  <div className="px-5 py-3.5 bg-slate-50/80 dark:bg-[#0e221c] border-t border-slate-200 dark:border-[#1c382f] flex items-center justify-between gap-3">
                    <div>
                      <p className="font-mono text-base font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatMoney(part.unitPrice, part.currency)}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(lang, `لكل ${part.unitLabelAr}`, `per ${part.unitLabelEn}`)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      <a
                        href={buildPartWhatsAppUrl({
                          lang,
                          store: partStore || activeStore,
                          storeSlug: part.storeSlug,
                          targetPhone:
                            (isStorefront ? storeBranding.whatsapp : undefined) ||
                            partStore?.whatsapp ||
                            partStore?.phone,
                          part,
                          quantity: 1,
                        })}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={tr(lang, "إرسال عبر واتساب", "Send via WhatsApp")}
                        className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors whitespace-nowrap"
                      >
                        <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>{tr(lang, "إرسال عبر واتساب", "Send via WhatsApp")}</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => setInspectedPart(part)}
                        className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap"
                      >
                        {tr(lang, "التوافق", "Fitment")}
                      </button>
                      <button
                        type="button"
                        disabled={stock.available <= 0}
                        onClick={() => addToCart(part.id, 1)}
                        className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        {tr(lang, "أضف للسلة", "Add to Cart")}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* All Stores Directory in Standalone Marketplace */}
      {!isStorefront && (
        <section
          id="marketplace-stores"
          className="border-t border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#091813]"
        >
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-6">
            <div className="space-y-1">
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "دليل جميع المتاجر المعتمدة", "All Participating Spare Parts Stores")}
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300">
                {tr(
                  lang,
                  "انتقل إلى واجهة المتجر المنفردة (/store/{slug}) أو بوابة عملاء المتجر لطلبات الورش (/portal/{slug}).",
                  "Visit each store's dedicated storefront (/store/{slug}) or open its B2B Store Client Portal (/portal/{slug})."
                )}
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {visibleStores.map((st) => {
                const count = state.parts.filter(
                  (p) => p.storeSlug === st.slug && isPartInPlatformMarketplace(p)
                ).length;
                return (
                  <div
                    key={st.id}
                    className="p-6 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0c1e18] flex flex-col justify-between space-y-5"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono">
                        <span>/store/{st.slug}</span>
                        <span>{st.defaultCurrency}</span>
                      </div>
                      <h3 className="text-lg font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-2">
                        <StoreLogo name={tr(lang, st.nameAr, st.nameEn)} imageUrl={resolveStoreLogo(st)} className="w-10 h-10 shrink-0" />
                        <span className="truncate">{tr(lang, st.nameAr, st.nameEn)}</span>
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                        {tr(lang, st.taglineAr, st.taglineEn)}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {tr(lang, st.cityAr, st.cityEn)} · {labelVertical(lang, st.primaryVertical)} ·{" "}
                        <span className="font-mono tabular-nums">
                          {count} {tr(lang, "قطعة", "parts")}
                        </span>
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <a
                        href={`/store/${encodeURIComponent(st.slug)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        {tr(lang, "تصفح المتجر", "Visit Storefront")}
                      </a>
                      <a
                        href={`/portal/${encodeURIComponent(st.slug)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="py-2 px-3 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#112820] hover:border-emerald-600 text-slate-800 dark:text-emerald-50 text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        {tr(lang, "بوابة العملاء", "Store Client Portal")}
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* Part Technical Fitment & OEM Interchange Modal */}
      {inspectedPart && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-2xl rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-[#1c382f] flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                  {tr(inspectedPart ? lang : "ar", inspectedPart.nameAr, inspectedPart.nameEn)}
                </h3>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  SKU: {inspectedPart.sku} · OEM: {inspectedPart.oemNumber}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedPart(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 grid grid-cols-1 sm:grid-cols-12 gap-6">
              <div className="sm:col-span-5">
                <PartSchematicSvg
                  kind={inspectedPart.schematic}
                  sku={inspectedPart.oemNumber}
                  customImageUrl={inspectedPart.customImageUrl}
                  className="w-full h-48 rounded-xl border border-slate-200 dark:border-[#1c382f]"
                />
                <div className="mt-3 space-y-1 text-xs text-slate-600 dark:text-slate-300">
                  <p>
                    {tr(lang, "العلامة:", "Brand:")} <strong>{inspectedPart.brand}</strong>
                  </p>
                  <p>
                    {tr(lang, "الحالة:", "Grade:")}{" "}
                    <strong>{labelCondition(lang, inspectedPart.condition)}</strong>
                  </p>
                  <p>
                    {tr(lang, "الضمان:", "Warranty:")}{" "}
                    {tr(lang, inspectedPart.warrantyAr, inspectedPart.warrantyEn)}
                  </p>
                </div>
              </div>

              <div className="sm:col-span-7 space-y-4 text-xs">
                <div>
                  <h4 className="font-bold text-slate-900 dark:text-emerald-50 mb-1.5">
                    {tr(lang, "الأرقام البديلة والمتقاطعة (Interchange):", "OEM & Interchange Cross-Reference:")}
                  </h4>
                  <p className="font-mono text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-[#0e221c] p-2.5 rounded-lg border border-slate-200 dark:border-[#1c382f]">
                    {[inspectedPart.oemNumber, ...inspectedPart.interchangeNumbers].join("  ·  ")}
                  </p>
                </div>

                <div>
                  <h4 className="font-bold text-slate-900 dark:text-emerald-50 mb-1.5">
                    {tr(lang, "جدول التوافق والمعدات:", "Verified Vehicle & Generator Fitment:")}
                  </h4>
                  <div className="border border-slate-200 dark:border-[#1c382f] rounded-lg divide-y divide-slate-200 dark:divide-[#1c382f]">
                    {inspectedPart.fitments.map((f, idx) => (
                      <div key={idx} className="p-2.5 flex items-center justify-between gap-2">
                        <div>
                          <p className="font-semibold text-slate-800 dark:text-emerald-50">
                            {f.make} {f.model}
                          </p>
                          <p className="text-slate-500 dark:text-slate-400">{f.specNote}</p>
                        </div>
                        <div className="text-end font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                          <div>
                            {f.yearFrom}–{f.yearTo}
                          </div>
                          {f.kvaRating && (
                            <div className="text-emerald-700 dark:text-emerald-400 font-semibold">
                              {f.kvaRating} kVA
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 dark:border-[#1c382f]">
                  <span className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                    {formatMoney(inspectedPart.unitPrice, inspectedPart.currency)}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={buildPartWhatsAppUrl({
                        lang,
                        store:
                          state.stores.find((s) => s.slug === inspectedPart.storeSlug) ||
                          activeStore,
                        storeSlug: inspectedPart.storeSlug,
                        targetPhone:
                          (isStorefront ? storeBranding.whatsapp : undefined) ||
                          state.stores.find((s) => s.slug === inspectedPart.storeSlug)?.whatsapp ||
                          state.stores.find((s) => s.slug === inspectedPart.storeSlug)?.phone,
                        part: inspectedPart,
                        quantity: 1,
                      })}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 text-xs font-semibold transition-colors whitespace-nowrap"
                    >
                      <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{tr(lang, "إرسال عبر واتساب", "Send via WhatsApp")}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        addToCart(inspectedPart.id, 1);
                        setInspectedPart(null);
                        setCartDrawerOpen(true);
                      }}
                      className="px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors"
                    >
                      {tr(lang, "إضافة للسلة وإتمام الطلب", "Add to Cart & Checkout")}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Slide-over Cart & Order Status Lookup Modals */}
      <CartDrawer storeSlugContext={isStorefront ? activeStore.slug : undefined} />
      <OrderStatusLookupModal
        open={orderCheckOpen}
        onClose={() => setOrderCheckOpen(false)}
        storeSlugFilter={isStorefront ? activeStore.slug : undefined}
      />
    </div>
  );
};
