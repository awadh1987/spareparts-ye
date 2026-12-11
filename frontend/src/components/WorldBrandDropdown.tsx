import React, { useEffect, useMemo, useRef, useState } from "react";
import { Building2, Check, ChevronDown, Factory, Search, X } from "lucide-react";
import {
  WORLD_BRAND_SECTORS,
  WORLD_BRANDS_CATALOG,
  findWorldBrandEntry,
  partMatchesWorldBrand,
  type MatchablePartLike,
  type WorldBrandEntry,
  type WorldBrandSectorId,
} from "../data/worldBrandsCatalog.ts";
import type { Language } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";

type QuickSectorGroup =
  | "all"
  | "stocked"
  | "jp_kr"
  | "eu_us"
  | "chinese"
  | "heavy_trucks"
  | "generators"
  | "tier1_factories";

export interface WorldBrandDropdownProps {
  lang: Language;
  value: string;
  onChange: (nextValue: string) => void;
  partsForCounts?: readonly MatchablePartLike[];
  verticalFilter?: "all" | "auto_vehicle" | "industrial_generator_machinery";
  allowAllOption?: boolean;
  allowCustomInput?: boolean;
  allLabelAr?: string;
  allLabelEn?: string;
  compact?: boolean;
  className?: string;
}

/**
 * Ready-to-use World Companies, Factories (OEM & Tier-1), and Brands Dropdown Selector
 * Shared across Platform Marketplace, Storefronts, Workshop Client Portals,
 * Store Catalog Control Grids, Add-Part Forms, and Warehouse Inventory Panels.
 */
export const WorldBrandDropdown: React.FC<WorldBrandDropdownProps> = ({
  lang,
  value,
  onChange,
  partsForCounts,
  verticalFilter = "all",
  allowAllOption = true,
  allowCustomInput = false,
  allLabelAr = "كل الشركات والمصانع والعلامات العالمية",
  allLabelEn = "All World Companies, Factories & Brands",
  compact = false,
  className = "",
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [quickGroup, setQuickGroup] = useState<QuickSectorGroup>("all");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocPointerDown = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocPointerDown);
    window.addEventListener("keydown", onKeyDown);
    const focusTimer = window.setTimeout(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    }, 30);
    return () => {
      document.removeEventListener("mousedown", onDocPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(focusTimer);
    };
  }, [open]);

  // Compute matching SKU counts per world brand entry
  const countsById = useMemo(() => {
    const map = new Map<string, number>();
    if (!partsForCounts || partsForCounts.length === 0) return map;
    for (const brand of WORLD_BRANDS_CATALOG) {
      let count = 0;
      for (const part of partsForCounts) {
        if (partMatchesWorldBrand(part, brand.nameEn)) {
          count += 1;
        }
      }
      if (count > 0) map.set(brand.id, count);
    }
    return map;
  }, [partsForCounts]);

  // Also collect any custom store brands/makes present in partsForCounts that aren't in the global catalog
  const extraStoreBrands = useMemo(() => {
    if (!partsForCounts || partsForCounts.length === 0) return [] as Array<{ label: string; count: number }>;
    const seen = new Map<string, number>();
    for (const part of partsForCounts) {
      const candidates = [
        part.brand?.trim(),
        ...(part.fitments || []).map((f) => f.make?.trim()),
      ].filter((x): x is string => Boolean(x && x.length >= 2));
      for (const cand of candidates) {
        if (!findWorldBrandEntry(cand)) {
          seen.set(cand, (seen.get(cand) || 0) + 1);
        }
      }
    }
    return Array.from(seen.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count);
  }, [partsForCounts]);

  const selectedEntry = useMemo(() => findWorldBrandEntry(value), [value]);

  const filteredBySector = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchesQuickGroup = (entry: WorldBrandEntry): boolean => {
      if (quickGroup === "all") return true;
      if (quickGroup === "stocked") return (countsById.get(entry.id) || 0) > 0;
      if (quickGroup === "jp_kr") {
        return entry.sector === "japanese_auto" || entry.sector === "korean_auto";
      }
      if (quickGroup === "eu_us") {
        return entry.sector === "european_auto" || entry.sector === "american_auto";
      }
      if (quickGroup === "chinese") return entry.sector === "chinese_auto";
      if (quickGroup === "heavy_trucks") return entry.sector === "heavy_trucks_machinery";
      if (quickGroup === "generators") return entry.sector === "generators_marine_engines";
      if (quickGroup === "tier1_factories") return entry.sector === "tier1_parts_factories";
      return true;
    };

    const grouped = new Map<WorldBrandSectorId, WorldBrandEntry[]>();
    for (const entry of WORLD_BRANDS_CATALOG) {
      if (
        verticalFilter !== "all" &&
        entry.vertical !== "both" &&
        entry.vertical !== verticalFilter
      ) {
        continue;
      }
      if (!matchesQuickGroup(entry)) continue;

      if (q) {
        const hit =
          entry.nameEn.toLowerCase().includes(q) ||
          entry.nameAr.toLowerCase().includes(q) ||
          entry.countryEn.toLowerCase().includes(q) ||
          entry.countryAr.toLowerCase().includes(q) ||
          (entry.aliases || []).some((al) => al.toLowerCase().includes(q));
        if (!hit) continue;
      }

      const list = grouped.get(entry.sector) || [];
      list.push(entry);
      grouped.set(entry.sector, list);
    }
    return grouped;
  }, [query, quickGroup, verticalFilter, countsById]);

  const totalMatchingBrands = useMemo(() => {
    let sum = 0;
    for (const arr of filteredBySector.values()) sum += arr.length;
    return sum;
  }, [filteredBySector]);

  const isAllSelected = !value || value === "all";

  const displayLabel = useMemo(() => {
    if (isAllSelected && allowAllOption) {
      return tr(lang, allLabelAr, allLabelEn);
    }
    if (selectedEntry) {
      return lang === "ar"
        ? `${selectedEntry.nameAr} · ${selectedEntry.nameEn}`
        : `${selectedEntry.nameEn} · ${selectedEntry.countryEn}`;
    }
    if (value && value !== "all") {
      return value;
    }
    return tr(lang, "اختر الشركة أو المصنع", "Select Company / Factory");
  }, [isAllSelected, allowAllOption, lang, allLabelAr, allLabelEn, selectedEntry, value]);

  const selectBrand = (nextVal: string) => {
    onChange(nextVal);
    setOpen(false);
    setQuery("");
  };

  const quickTabs: Array<{ id: QuickSectorGroup; ar: string; en: string }> = [
    { id: "all", ar: `الكل (${WORLD_BRANDS_CATALOG.length})`, en: `All (${WORLD_BRANDS_CATALOG.length})` },
    ...(countsById.size > 0
      ? [{ id: "stocked" as const, ar: `متوفر (${countsById.size})`, en: `In Stock (${countsById.size})` }]
      : []),
    { id: "jp_kr", ar: "ياباني وكوري", en: "JP & KR" },
    { id: "eu_us", ar: "أوروبي وأمريكي", en: "EU & US" },
    { id: "chinese", ar: "صيني", en: "Chinese" },
    { id: "heavy_trucks", ar: "شاحنات ومعدات", en: "Trucks & Heavy" },
    { id: "generators", ar: "مولدات ومحركات", en: "Generators" },
    { id: "tier1_factories", ar: "مصانع قطع Tier-1", en: "Parts Factories" },
  ];

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={`w-full flex items-center justify-between gap-2 rounded-lg border transition-colors text-start ${
            compact ? "px-2.5 py-2 text-xs" : "px-3 py-2.5 text-xs sm:text-sm"
          } ${
            !isAllSelected && allowAllOption
              ? "border-emerald-600/70 bg-emerald-50/50 dark:bg-emerald-950/25 text-slate-900 dark:text-emerald-50"
              : "border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713] text-slate-800 dark:text-emerald-50 hover:border-emerald-600"
          }`}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <Factory className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="truncate font-medium">{displayLabel}</span>
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${
              open ? "rotate-180" : ""
            }`}
          />
        </button>

        {allowAllOption && !isAllSelected && (
          <button
            type="button"
            onClick={() => selectBrand("all")}
            title={tr(lang, "إلغاء فلتر الشركة/المصنع", "Clear brand filter")}
            className="p-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713] text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && (
        <div
          role="listbox"
          className="absolute z-50 mt-1.5 start-0 w-[min(92vw,420px)] rounded-xl border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#0b1b16] shadow-2xl overflow-hidden text-xs"
        >
          {/* Search Input Inside Dropdown */}
          <div className="p-2.5 border-b border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#081410] space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr(
                  lang,
                  "ابحث في +135 شركة ومصنع وعلامة عالمية (مثال: تويوتا، بوش، بيركنز، موبيس)...",
                  "Search 135+ world companies, factories & brands (Toyota, Bosch, Perkins, CAT)..."
                )}
                className="w-full ps-8 pe-7 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0c1f19] text-xs text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="absolute top-2 end-2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Quick Sector Filter Buttons */}
            <div className="flex flex-wrap items-center gap-1">
              {quickTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setQuickGroup(tab.id)}
                  className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    quickGroup === tab.id
                      ? "bg-emerald-600 text-white"
                      : "bg-white dark:bg-[#10261f] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-[#1f3c32] hover:border-emerald-500"
                  }`}
                >
                  {tr(lang, tab.ar, tab.en)}
                </button>
              ))}
            </div>
          </div>

          {/* Scrollable Grouped World Companies, Factories & Brands */}
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-[#162d25]">
            {allowAllOption && (
              <button
                type="button"
                onClick={() => selectBrand("all")}
                className={`w-full px-3.5 py-2.5 flex items-center justify-between text-start font-semibold transition-colors ${
                  isAllSelected
                    ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300"
                    : "hover:bg-slate-50 dark:hover:bg-[#10251e] text-slate-800 dark:text-slate-200"
                }`}
              >
                <span>{tr(lang, allLabelAr, allLabelEn)}</span>
                {isAllSelected && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
              </button>
            )}

            {allowCustomInput && query.trim().length >= 2 && !findWorldBrandEntry(query.trim()) && (
              <button
                type="button"
                onClick={() => selectBrand(query.trim())}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-start bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 font-semibold"
              >
                <span>
                  {tr(
                    lang,
                    `استخدام العلامة / المصنع المخصص: "${query.trim()}"`,
                    `Use custom brand / factory: "${query.trim()}"`
                  )}
                </span>
                <Building2 className="w-3.5 h-3.5 shrink-0" />
              </button>
            )}

            {extraStoreBrands.length > 0 && quickGroup === "all" && !query.trim() && (
              <div className="py-1">
                <div className="px-3.5 py-1.5 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-50/80 dark:bg-[#08130f]">
                  {tr(lang, "علامات إضافية مسجلة في المتجر", "Additional Store-Indexed Brands")}
                </div>
                {extraStoreBrands.map((eb) => {
                  const active = value.toLowerCase() === eb.label.toLowerCase();
                  return (
                    <button
                      key={eb.label}
                      type="button"
                      onClick={() => selectBrand(eb.label)}
                      className={`w-full px-3.5 py-2 flex items-center justify-between gap-2 text-start transition-colors ${
                        active
                          ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 font-bold"
                          : "hover:bg-slate-50 dark:hover:bg-[#10251e] text-slate-800 dark:text-slate-200"
                      }`}
                    >
                      <span className="truncate">{eb.label}</span>
                      <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                        {eb.count} {tr(lang, "صنف", "SKU")}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {WORLD_BRAND_SECTORS.map((sectorMeta) => {
              const items = filteredBySector.get(sectorMeta.id);
              if (!items || items.length === 0) return null;
              return (
                <div key={sectorMeta.id} className="py-1">
                  <div className="px-3.5 py-1.5 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-50/90 dark:bg-[#08130f] sticky top-0 z-10 flex items-center justify-between">
                    <span className="truncate">{tr(lang, sectorMeta.labelAr, sectorMeta.labelEn)}</span>
                    <span className="font-mono text-[10px] tabular-nums shrink-0">{items.length}</span>
                  </div>
                  {items.map((entry) => {
                    const count = countsById.get(entry.id) || 0;
                    const isSelected =
                      selectedEntry?.id === entry.id ||
                      value.toLowerCase() === entry.nameEn.toLowerCase();
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => selectBrand(entry.nameEn)}
                        className={`w-full px-3.5 py-2 flex items-center justify-between gap-2 text-start transition-colors ${
                          isSelected
                            ? "bg-emerald-50 dark:bg-emerald-950/45 text-emerald-800 dark:text-emerald-300"
                            : "hover:bg-slate-50 dark:hover:bg-[#10251e] text-slate-800 dark:text-slate-100"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold truncate">
                              {lang === "ar" ? entry.nameAr : entry.nameEn}
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              · {lang === "ar" ? entry.nameEn : entry.nameAr}
                            </span>
                          </div>
                          <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                            {tr(lang, entry.countryAr, entry.countryEn)}
                            {entry.kind === "tier1_parts_factory"
                              ? ` · ${tr(lang, "مصنع قطع غيار أصلي Tier-1", "Tier-1 Parts Factory")}`
                              : entry.kind === "engine_generator_factory"
                                ? ` · ${tr(lang, "مصنع مولدات ومحركات", "Engine & Generator Factory")}`
                                : entry.kind === "heavy_machinery_oem"
                                  ? ` · ${tr(lang, "مصنع شاحنات ومعدات ثقيلة", "Heavy Trucks & Machinery")}`
                                  : ` · ${tr(lang, "شركة مصنّعة OEM", "Vehicle OEM")}`}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {count > 0 && (
                            <span className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                              {count} {tr(lang, "صنف", "SKU")}
                            </span>
                          )}
                          {isSelected && <Check className="w-3.5 h-3.5 text-emerald-600" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              );
            })}

            {totalMatchingBrands === 0 && (
              <div className="px-4 py-6 text-center text-slate-500 dark:text-slate-400 space-y-1">
                <p className="font-semibold">
                  {tr(lang, "لا توجد شركة أو مصنع مطابق للبحث", "No matching world company or factory")}
                </p>
                {quickGroup === "stocked" && (
                  <button
                    type="button"
                    onClick={() => setQuickGroup("all")}
                    className="text-emerald-600 dark:text-emerald-400 font-semibold hover:underline"
                  >
                    {tr(lang, "عرض جميع الشركات والمصانع العالمية (+135)", "Show all 135+ world companies & factories")}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="px-3.5 py-2 border-t border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#081410] flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              {tr(
                lang,
                "يشمل شركات السيارات، الشاحنات، المولدات، ومصانع القطع العالمية",
                "Covers Vehicle OEMs, Heavy Machinery, Generators & Tier-1 Factories"
              )}
            </span>
            <span className="font-mono tabular-nums">
              {totalMatchingBrands} / {WORLD_BRANDS_CATALOG.length}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
