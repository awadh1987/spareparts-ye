import React from "react";
import { Check } from "lucide-react";
import type { AccentThemeId, Language } from "../types/spmp.ts";
import { tr } from "./formatters.ts";

export interface IdentityThemeDefinition {
  id: AccentThemeId;
  labelAr: string;
  labelEn: string;
  descAr: string;
  descEn: string;
  /** WCAG-compliant primary brand hex (also synced to store primary_color) */
  primaryHex: string;
  /** Brighter 500-level accent hex */
  accentHex: string;
  /** Deep companion secondary hex (also synced to store secondary_color) */
  secondaryHex: string;
  /** Foreground text color on primary CTA buttons */
  buttonForegroundHex: string;
  /** Tailwind swatch dot/chip class */
  swatchClass: string;
}

export const IDENTITY_THEME_CATALOG: readonly IdentityThemeDefinition[] = [
  {
    id: "amber",
    labelAr: "ذهبي سيادي",
    labelEn: "Sovereign Amber",
    descAr: "هوية قيادية دافئة عالية التباين",
    descEn: "High-contrast executive gold & slate",
    primaryHex: "#d97706",
    accentHex: "#f59e0b",
    secondaryHex: "#0f172a",
    buttonForegroundHex: "#090d16",
    swatchClass: "bg-amber-500",
  },
  {
    id: "cobalt",
    labelAr: "كوبالت ملكي",
    labelEn: "Royal Cobalt",
    descAr: "أزرق مؤسسي للمنشآت الصناعية والطاقة",
    descEn: "Enterprise blue for industrial & power fleets",
    primaryHex: "#2563eb",
    accentHex: "#3b82f6",
    secondaryHex: "#0b1220",
    buttonForegroundHex: "#ffffff",
    swatchClass: "bg-blue-600",
  },
  {
    id: "emerald",
    labelAr: "زمردي تجاري",
    labelEn: "Trading Emerald",
    descAr: "الهوية التجارية الكلاسيكية لقطع الغيار",
    descEn: "Signature commercial spare-parts emerald",
    primaryHex: "#059669",
    accentHex: "#10b981",
    secondaryHex: "#0a1914",
    buttonForegroundHex: "#ffffff",
    swatchClass: "bg-emerald-600",
  },
  {
    id: "teal",
    labelAr: "سياني محيطي",
    labelEn: "Ocean Teal",
    descAr: "تيتانيوم سياني للمستودعات واللوجستيات",
    descEn: "Crisp cyan-teal for logistics & marine supply",
    primaryHex: "#0e7490",
    accentHex: "#06b6d4",
    secondaryHex: "#081c24",
    buttonForegroundHex: "#ffffff",
    swatchClass: "bg-cyan-600",
  },
  {
    id: "indigo",
    labelAr: "نيلي تيتانيوم",
    labelEn: "Titanium Indigo",
    descAr: "نيلي هندسي حديث للأنظمة المحاسبية",
    descEn: "Precision indigo for ERP & financial ops",
    primaryHex: "#4f46e5",
    accentHex: "#6366f1",
    secondaryHex: "#0f1026",
    buttonForegroundHex: "#ffffff",
    swatchClass: "bg-indigo-600",
  },
  {
    id: "violet",
    labelAr: "بنفسجي إمبراطوري",
    labelEn: "Imperial Violet",
    descAr: "هوية مميزة للوكالات الحصرية",
    descEn: "Distinctive violet for flagship agencies",
    primaryHex: "#7c3aed",
    accentHex: "#8b5cf6",
    secondaryHex: "#160d29",
    buttonForegroundHex: "#ffffff",
    swatchClass: "bg-violet-600",
  },
  {
    id: "rose",
    labelAr: "قرمزي ياقوتي",
    labelEn: "Crimson Rose",
    descAr: "أحمر ياقوتي جريء لمتاجر الأداء والمحركات",
    descEn: "Bold crimson for performance & heavy motors",
    primaryHex: "#e11d48",
    accentHex: "#f43f5e",
    secondaryHex: "#210b14",
    buttonForegroundHex: "#ffffff",
    swatchClass: "bg-rose-600",
  },
] as const;

const VALID_IDS = new Set<AccentThemeId>([
  "emerald",
  "cobalt",
  "amber",
  "teal",
  "indigo",
  "violet",
  "rose",
]);

const LEGACY_MAP: Record<string, AccentThemeId> = {
  trading_emerald: "emerald",
  emerald: "emerald",
  slate_dark: "cobalt",
  cobalt: "cobalt",
  blue: "cobalt",
  warm_sand: "amber",
  amber: "amber",
  gold: "amber",
  teal: "teal",
  cyan: "teal",
  ocean_teal: "teal",
  indigo: "indigo",
  titanium: "indigo",
  royal: "violet",
  violet: "violet",
  purple: "violet",
  rose: "rose",
  crimson: "rose",
};

export function isAccentThemeId(value: unknown): value is AccentThemeId {
  return typeof value === "string" && VALID_IDS.has(value as AccentThemeId);
}

/**
 * Normalizes any canonical or legacy `accent_theme` string (or falls back by inspecting `primaryColor` hex)
 * into one of the 7 unified `AccentThemeId` values.
 */
export function normalizeIdentityTheme(
  raw?: string | null,
  fallback: AccentThemeId = "emerald",
  primaryColorHex?: string | null
): AccentThemeId {
  if (raw) {
    const cleaned = raw.trim().toLowerCase();
    if (isAccentThemeId(cleaned)) return cleaned;
    if (LEGACY_MAP[cleaned]) return LEGACY_MAP[cleaned];
  }
  if (primaryColorHex && /^#[0-9a-f]{6}$/i.test(primaryColorHex.trim())) {
    const hex = primaryColorHex.trim().toLowerCase();
    if (["#0284c7", "#2563eb", "#1d4ed8", "#3b82f6"].includes(hex)) return "cobalt";
    if (["#b45309", "#d97706", "#f59e0b", "#eab308"].includes(hex)) return "amber";
    if (["#0891b2", "#0e7490", "#06b6d4"].includes(hex)) return "teal";
    if (["#4f46e5", "#4338ca", "#6366f1"].includes(hex)) return "indigo";
    if (["#7c3aed", "#6d28d9", "#8b5cf6"].includes(hex)) return "violet";
    if (["#e11d48", "#be123c", "#f43f5e", "#dc2626"].includes(hex)) return "rose";
    if (["#059669", "#10b981", "#047857"].includes(hex)) return "emerald";
  }
  return fallback;
}

export function getIdentityThemeMeta(
  raw?: string | null,
  fallback: AccentThemeId = "emerald",
  primaryColorHex?: string | null
): IdentityThemeDefinition {
  const id = normalizeIdentityTheme(raw, fallback, primaryColorHex);
  return (
    IDENTITY_THEME_CATALOG.find((item) => item.id === id) ||
    IDENTITY_THEME_CATALOG[2]
  );
}

export interface IdentityThemeSelectorProps {
  lang: Language;
  value: AccentThemeId;
  onChange: (theme: IdentityThemeDefinition) => void;
  disabled?: boolean;
  compact?: boolean;
}

/**
 * Reusable visual multi-color identity theme grid used in:
 * - Super Admin Portal (Header Popover, Studio & Operator Settings)
 * - Store Settings & Control Panel (Store Branding Studio & Store ERP Settings)
 * - Super Admin Store Branding Drawer & New Store Provisioning
 */
export const IdentityThemeSelector: React.FC<IdentityThemeSelectorProps> = ({
  lang,
  value,
  onChange,
  disabled = false,
  compact = false,
}) => {
  return React.createElement(
    "div",
    {
      role: "radiogroup",
      "aria-label": tr(lang, "اختيار سمة الهوية اللونية", "Select Identity Color Theme"),
      className: compact
        ? "grid grid-cols-2 gap-1.5"
        : "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2.5",
    },
    IDENTITY_THEME_CATALOG.map((item) => {
      const active = value === item.id;
      if (compact) {
        return React.createElement(
          "button",
          {
            key: item.id,
            type: "button",
            role: "radio",
            "aria-checked": active,
            disabled,
            onClick: () => onChange(item),
            className: `px-2.5 py-2 rounded-xl border text-start font-semibold flex items-center justify-between gap-2 transition-colors disabled:opacity-50 ${
              active
                ? "spmp-identity-border spmp-identity-soft text-slate-900 dark:text-white"
                : "border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/60 text-slate-700 dark:text-slate-300 hover:border-slate-400 dark:hover:border-slate-600"
            }`,
          },
          React.createElement(
            "span",
            { className: "inline-flex items-center gap-2 min-w-0" },
            React.createElement("span", {
              className: "w-3.5 h-3.5 rounded-full shrink-0 ring-1 ring-black/10 dark:ring-white/20",
              style: { backgroundColor: item.accentHex },
            }),
            React.createElement(
              "span",
              { className: "truncate text-xs" },
              tr(lang, item.labelAr, item.labelEn)
            )
          ),
          active
            ? React.createElement(Check, {
                className: "w-3.5 h-3.5 shrink-0 spmp-identity-text",
              })
            : null
        );
      }

      return React.createElement(
        "button",
        {
          key: item.id,
          type: "button",
          role: "radio",
          "aria-checked": active,
          disabled,
          onClick: () => onChange(item),
          className: `p-3 rounded-xl border text-start transition-all flex flex-col justify-between gap-2 disabled:opacity-50 ${
            active
              ? "border-2 bg-white dark:bg-slate-900/90 shadow-sm"
              : "border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/40 hover:border-slate-300 dark:hover:border-slate-700"
          }`,
          style: active ? { borderColor: item.accentHex } : undefined,
        },
        React.createElement(
          "div",
          { className: "flex items-center justify-between gap-2 w-full" },
          React.createElement(
            "div",
            { className: "inline-flex items-center gap-1.5" },
            React.createElement("span", {
              className: "w-5 h-5 rounded-lg ring-1 ring-black/10 dark:ring-white/15 shrink-0",
              style: { backgroundColor: item.accentHex },
            }),
            React.createElement("span", {
              className: "w-3.5 h-5 rounded-md ring-1 ring-black/10 dark:ring-white/10 shrink-0",
              style: { backgroundColor: item.secondaryHex },
            })
          ),
          active
            ? React.createElement(
                "span",
                {
                  className: "w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0",
                  style: {
                    backgroundColor: item.accentHex,
                    color: item.buttonForegroundHex,
                  },
                },
                React.createElement(Check, { className: "w-3 h-3" })
              )
            : React.createElement(
                "span",
                { className: "font-mono text-[10px] text-slate-400", dir: "ltr" },
                item.primaryHex
              )
        ),
        React.createElement(
          "div",
          { className: "space-y-0.5 min-w-0" },
          React.createElement(
            "p",
            { className: "font-bold text-xs text-slate-900 dark:text-white truncate" },
            tr(lang, item.labelAr, item.labelEn)
          ),
          React.createElement(
            "p",
            { className: "text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 leading-snug" },
            tr(lang, item.descAr, item.descEn)
          )
        )
      );
    })
  );
};

