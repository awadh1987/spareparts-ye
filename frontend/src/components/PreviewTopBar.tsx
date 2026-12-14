import React from "react";
import {
  Building2,
  Contrast,
  Globe,
  KeyRound,
  Landmark,
  Layers,
  Moon,
  RotateCcw,
  ShieldCheck,
  Store,
  Sun,
  UserCheck,
} from "lucide-react";
import { useSpmp } from "../context/SpmpContext.tsx";
import { isDemoDataEnabled } from "../data/mockSpmpData.ts";
import type { ShellId } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";

export const PreviewTopBar: React.FC = () => {
  if (!(import.meta.env.DEV || import.meta.env.VITE_ENABLE_PREVIEW_BAR === "true")) {
    return null;
  }

  const {
    state,
    lang,
    setLang,
    theme,
    setTheme,
    highContrast,
    setHighContrast,
    activeShell,
    activeStoreSlug,
    setActiveStoreSlug,
    navigateTo,
    resetSampleData,
  } = useSpmp();

  const shells: Array<{
    id: ShellId;
    routeLabel: string;
    labelAr: string;
    labelEn: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "landing",
      routeLabel: "/",
      labelAr: "1. المنصة والاشتراك",
      labelEn: "1. Main Platform",
      icon: <Layers className="w-3.5 h-3.5" />,
    },
    {
      id: "hub",
      routeLabel: `/hub/${activeStoreSlug}`,
      labelAr: "2. بوابة المتجر المعزولة",
      labelEn: "2. Isolated Store Hub",
      icon: <Landmark className="w-3.5 h-3.5" />,
    },
    {
      id: "store_login",
      routeLabel: `/login/${activeStoreSlug}`,
      labelAr: "3. دخول نظام المتجر",
      labelEn: "3. Store ERP Login",
      icon: <KeyRound className="w-3.5 h-3.5" />,
    },
    {
      id: "portal",
      routeLabel: `/portal/${activeStoreSlug}`,
      labelAr: "4. بوابة عملاء المتجر",
      labelEn: "4. Store Client Portal",
      icon: <UserCheck className="w-3.5 h-3.5" />,
    },
    {
      id: "workspace",
      routeLabel: `/app/${activeStoreSlug}`,
      labelAr: "5. نظام المتجر ERP",
      labelEn: "5. Store ERP Workspace",
      icon: <Building2 className="w-3.5 h-3.5" />,
    },
    {
      id: "marketplace",
      routeLabel: "/marketplace",
      labelAr: "6. السوق الموحد",
      labelEn: "6. Marketplace",
      icon: <Store className="w-3.5 h-3.5" />,
    },
    {
      id: "admin",
      routeLabel: "/admin",
      labelAr: "7. إدارة المنصة",
      labelEn: "7. Platform Admin",
      icon: <ShieldCheck className="w-3.5 h-3.5" />,
    },
  ];

  const isMarketplaceGroup = activeShell === "marketplace" || activeShell === "storefront";

  return (
    <div
      role="region"
      aria-label={tr(lang, "شريط معاينة الأسطح الخمسة لمنصة SPMP", "SPMP 5-Shell Preview Switcher")}
      className="no-print sticky top-0 z-50 border-b border-slate-200 dark:border-[#1c382f] bg-slate-100/95 dark:bg-[#050f0c]/95 backdrop-blur px-4 py-1.5 text-xs"
    >
      <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
        {/* Left: 5-Shell Switcher */}
        <div className="flex items-center gap-1 overflow-x-auto py-0.5">
          <span className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 px-1.5 whitespace-nowrap shrink-0">
            SPMP
          </span>
          {shells.map((sh) => {
            const isActive =
              sh.id === "marketplace" ? isMarketplaceGroup : activeShell === sh.id;
            return (
              <button
                key={sh.id}
                type="button"
                onClick={() => navigateTo(sh.id, activeStoreSlug)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? "bg-emerald-600 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-[#112921]"
                }`}
              >
                {sh.icon}
                <span>{tr(lang, sh.labelAr, sh.labelEn)}</span>
              </button>
            );
          })}
        </div>

        {/* Right: Active Store Context + Language + Theme + Contrast + Reset */}
        <div className="flex items-center gap-1.5 shrink-0">
          <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <span className="hidden xl:inline whitespace-nowrap">
              {tr(lang, "المتجر النشط:", "Store:")}
            </span>
            <select
              aria-label={tr(lang, "اختيار المتجر النشط للمعاينة", "Active Store Context")}
              value={activeStoreSlug}
              onChange={(e) => setActiveStoreSlug(e.target.value)}
              className="bg-white dark:bg-[#0d1f1a] border border-slate-300 dark:border-[#214237] rounded-md px-2 py-1 text-xs font-medium text-slate-800 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
            >
              {state.stores.map((s) => (
                <option key={s.id} value={s.slug}>
                  {lang === "ar" ? s.nameAr : s.nameEn} ({s.defaultCurrency})
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={() => setLang(lang === "ar" ? "en" : "ar")}
            title={tr(lang, "تبديل اللغة (العربية / English)", "Switch Language (AR / EN)")}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d1f1a] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-medium"
          >
            <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{lang === "ar" ? "EN" : "العربية"}</span>
          </button>

          <button
            type="button"
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            title={tr(lang, "تبديل المظهر الفاتح / الداكن", "Toggle Trading Emerald Light / Dark")}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d1f1a] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0"
          >
            {theme === "light" ? (
              <>
                <Moon className="w-3.5 h-3.5 text-slate-600" />
                <span className="hidden sm:inline">{tr(lang, "داكن", "Dark")}</span>
              </>
            ) : (
              <>
                <Sun className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">{tr(lang, "فاتح", "Light")}</span>
              </>
            )}
          </button>

          <button
            type="button"
            aria-pressed={highContrast}
            onClick={() => setHighContrast(!highContrast)}
            title={tr(lang, "وضع التباين العالي (إيقاف افتراضياً)", "High-Contrast Mode (Off by default)")}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              highContrast
                ? "bg-slate-900 text-yellow-300 border-yellow-400 dark:bg-yellow-400 dark:text-black font-semibold"
                : "border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d1f1a] text-slate-600 dark:text-slate-300 hover:border-emerald-600"
            }`}
          >
            <Contrast className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{tr(lang, "تباين", "Contrast")}</span>
          </button>

          {import.meta.env.DEV && isDemoDataEnabled() && (
            <button
              type="button"
              onClick={resetSampleData}
              title={tr(lang, "استعادة البيانات النموذجية", "Reset Sample Data")}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d1f1a] text-slate-600 dark:text-slate-300 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
