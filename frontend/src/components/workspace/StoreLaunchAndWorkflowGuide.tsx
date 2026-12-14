import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Boxes,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Copy,
  MessageCircle,
  PackagePlus,
  Palette,
  Rocket,
  Share2,
  Sparkles,
  Upload,
  UserPlus,
} from "lucide-react";
import type { Language } from "../../types/spmp.ts";
import { tr } from "../../utils/formatters.ts";
import type { StoreBranding } from "../../utils/storeBranding.tsx";
import { buildStorePublicOrigin, buildWhatsAppHref } from "../../utils/whatsappShare.ts";

export interface StoreLaunchGuideCardProps {
  lang: Language;
  storeSlug: string;
  storeNameAr: string;
  storeNameEn: string;
  cityAr?: string;
  phone?: string;
  whatsapp?: string;
  branding?: StoreBranding | null;
  partsCount: number;
  warehousesCount: number;
  totalOnHand: number;
  purchaseOrdersCount: number;
  grnsCount: number;
  teamMemberCount: number;
  workshopClientsCount: number;
  ordersCount: number;
  onOpenBranding: () => void;
  onOpenCatalog: () => void;
  onOpenBulkCsv: () => void;
  onOpenWarehouses: () => void;
  onOpenProcurement: () => void;
  onOpenTeam: () => void;
  onOpenPortalDesk: () => void;
  onToast?: (msgAr: string, msgEn: string) => void;
}

export const StoreLaunchGuideCard: React.FC<StoreLaunchGuideCardProps> = ({
  lang,
  storeSlug,
  storeNameAr,
  storeNameEn,
  cityAr,
  phone,
  whatsapp,
  branding,
  partsCount,
  warehousesCount,
  totalOnHand,
  purchaseOrdersCount,
  grnsCount,
  teamMemberCount,
  workshopClientsCount,
  ordersCount,
  onOpenBranding,
  onOpenCatalog,
  onOpenBulkCsv,
  onOpenWarehouses,
  onOpenProcurement,
  onOpenTeam,
  onOpenPortalDesk,
  onToast,
}) => {
  const collapseKey = `spmp_launch_guide_collapsed:${storeSlug}`;
  const soloKey = `spmp_launch_solo:${storeSlug}`;
  const sharedKey = `spmp_launch_shared:${storeSlug}`;

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(collapseKey) === "1";
    } catch {
      return false;
    }
  });
  const [soloMode, setSoloMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(soloKey) === "1";
    } catch {
      return false;
    }
  });
  const [linksShared, setLinksShared] = useState<boolean>(() => {
    try {
      return localStorage.getItem(sharedKey) === "1";
    } catch {
      return false;
    }
  });
  const [copiedLinks, setCopiedLinks] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(collapseKey) === "1");
      setSoloMode(localStorage.getItem(soloKey) === "1");
      setLinksShared(localStorage.getItem(sharedKey) === "1");
    } catch {
      // ignore storage restrictions
    }
  }, [collapseKey, soloKey, sharedKey]);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(collapseKey, next ? "1" : "0");
    } catch {
      // ignore
    }
  };

  const toggleSoloMode = () => {
    const next = !soloMode;
    setSoloMode(next);
    try {
      localStorage.setItem(soloKey, next ? "1" : "0");
    } catch {
      // ignore
    }
  };

  const markLinksShared = () => {
    setLinksShared(true);
    try {
      localStorage.setItem(sharedKey, "1");
    } catch {
      // ignore
    }
  };

  const effectiveLogo = branding?.logoUrl || "";
  const hasCustomLogo =
    Boolean(effectiveLogo) && !effectiveLogo.endsWith("/logo.svg");
  const effectiveWhatsapp = (branding?.whatsapp || whatsapp || branding?.phone || phone || "").trim();
  const effectiveCity = (cityAr || branding?.addressAr || "").trim();
  const effectiveHours = (branding?.workingHours || "").trim();

  const brandContactDone =
    Boolean(effectiveWhatsapp) &&
    Boolean(effectiveCity) &&
    (hasCustomLogo || Boolean(effectiveHours) || Boolean(branding?.taglineAr));

  const catalogDone = partsCount > 0;
  const warehouseStockDone =
    warehousesCount > 0 &&
    (totalOnHand > 0 || purchaseOrdersCount > 0 || grnsCount > 0);
  const teamDone = teamMemberCount >= 2 || soloMode;
  const shareDone = linksShared || workshopClientsCount > 0 || ordersCount > 0;

  const steps = useMemo(
    () => [
      {
        id: "branding",
        done: brandContactDone,
        titleAr: "١. الهوية والتواصل (الشعار، واتساب، المدينة، ساعات العمل)",
        titleEn: "1. Brand & Contact Setup (Logo, WhatsApp, City, Working Hours)",
        statusAr: brandContactDone
          ? `${effectiveCity || "محدد"} · ${effectiveHours || effectiveWhatsapp}`
          : "أضف الشعار وساعات العمل وتأكد من رقم الواتساب",
        statusEn: brandContactDone
          ? `${effectiveCity || "Set"} · ${effectiveHours || effectiveWhatsapp}`
          : "Upload logo, working hours & verify WhatsApp contact",
      },
      {
        id: "catalog",
        done: catalogDone,
        titleAr: "٢. إضافة أول أصناف قطع الغيار أو استيراد CSV",
        titleEn: "2. Add First Spare Parts / Bulk CSV Catalog",
        statusAr: catalogDone
          ? `${partsCount} صنف مسجل في الكتالوج`
          : "لم تتم إضافة أصناف بعد",
        statusEn: catalogDone
          ? `${partsCount} SKU(s) active in catalog`
          : "No spare parts added yet",
      },
      {
        id: "warehouse",
        done: warehouseStockDone,
        titleAr: "٣. تهيئة المستودع والرصيد الافتتاحي أو أمر شراء وارد",
        titleEn: "3. Configure Warehouse & Opening Stock / Inbound PO",
        statusAr: warehouseStockDone
          ? `${warehousesCount} مستودع · ${totalOnHand} وحدة متوفرة · ${purchaseOrdersCount} أمر شراء`
          : `${warehousesCount} مستودع جاهز — أضف رصيداً افتتاحياً أو GRN`,
        statusEn: warehouseStockDone
          ? `${warehousesCount} warehouse(s) · ${totalOnHand} on-hand · ${purchaseOrdersCount} PO(s)`
          : `${warehousesCount} warehouse ready — add opening stock or PO/GRN`,
      },
      {
        id: "team",
        done: teamDone,
        titleAr: "٤. دعوة فريق العمل وتعيين الصلاحيات (store_memberships)",
        titleEn: "4. Invite Team & Assign Roles (store_memberships)",
        statusAr:
          teamMemberCount >= 2
            ? `${teamMemberCount} أعضاء نشطين في المتجر`
            : soloMode
              ? "وضع التشغيل الفردي مفعّل (يمكنك دعوة موظفين بأي وقت)"
              : `${teamMemberCount || 1} عضو (المالك فقط حالياً)`,
        statusEn:
          teamMemberCount >= 2
            ? `${teamMemberCount} active store member(s)`
            : soloMode
              ? "Solo operator mode confirmed (invite staff anytime)"
              : `${teamMemberCount || 1} member (owner only so far)`,
      },
      {
        id: "share",
        done: shareDone,
        titleAr: "٥. مشاركة روابط المتجر العام وبوابة العملاء (مع واتساب)",
        titleEn: "5. Share Storefront & Client Portal Links (1-Click WhatsApp)",
        statusAr: shareDone
          ? `جاهز للمشاركة · ${workshopClientsCount} عميل بوابة`
          : "شارك رابط المتجر وبوابة الورش مع عملائك",
        statusEn: shareDone
          ? `Shared & active · ${workshopClientsCount} portal client(s)`
          : "Share storefront & client portal links with your customers",
      },
    ],
    [
      brandContactDone,
      catalogDone,
      warehouseStockDone,
      teamDone,
      shareDone,
      effectiveCity,
      effectiveHours,
      effectiveWhatsapp,
      partsCount,
      warehousesCount,
      totalOnHand,
      purchaseOrdersCount,
      teamMemberCount,
      soloMode,
      workshopClientsCount,
    ]
  );

  const completedCount = steps.filter((s) => s.done).length;
  const pct = Math.round((completedCount / steps.length) * 100);

  const storefrontUrl = buildStorePublicOrigin(storeSlug, "store");
  const portalUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/portal/${storeSlug}`
      : buildStorePublicOrigin(storeSlug, "portal");

  const shareText =
    lang === "ar"
      ? `مرحباً بكم في ${storeNameAr}\nتصفح الكتالوج واطلب قطع الغيار مباشرة:\n${storefrontUrl}\nبوابة العملاء والورش:\n${portalUrl}`
      : `Welcome to ${storeNameEn}\nBrowse our spare parts catalog:\n${storefrontUrl}\nWorkshop & Client Portal:\n${portalUrl}`;
  const whatsappShareUrl = buildWhatsAppHref("", shareText);

  const handleCopyLinks = async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      markLinksShared();
      setCopiedLinks(true);
      onToast?.("تم نسخ روابط المتجر وبوابة العملاء", "Storefront & portal links copied");
      window.setTimeout(() => setCopiedLinks(false), 2200);
    } catch {
      markLinksShared();
    }
  };

  return (
    <section
      data-testid="store-launch-guide"
      className="rounded-xl border border-emerald-500/35 bg-white dark:bg-[#0b1b16] overflow-hidden"
    >
      <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 bg-emerald-50/60 dark:bg-emerald-950/25 border-b border-emerald-500/20">
        <div className="flex items-center gap-3 min-w-0">
          <span className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-emerald-600 text-white shrink-0">
            <Rocket className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "دليل إطلاق وتشغيل المتجر", "Store Launch & Operations Guide")}
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-emerald-600/15 text-emerald-700 dark:text-emerald-300">
                {completedCount} / {steps.length} ({pct}%)
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
              {completedCount === steps.length
                ? tr(
                    lang,
                    "تهانينا! متجرك مكتمل الجاهزية للتشغيل التجاري والمحاسبي.",
                    "Great! Your store setup is complete and ready for full commercial operations."
                  )
                : tr(
                    lang,
                    "اتبع هذه الخطوات السريعة لإكمال جاهزية متجرك والبدء بالبيع وإدارة المخزون.",
                    "Complete these live readiness steps to launch your storefront, inventory, and team."
                  )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden sm:block w-28 h-2 rounded-full bg-slate-200 dark:bg-[#163128] overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-emerald-500"
          >
            <span>{collapsed ? tr(lang, "عرض الدليل", "Show Guide") : tr(lang, "طيّ", "Collapse")}</span>
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${collapsed ? "" : "rotate-180"}`}
            />
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="p-4 sm:p-5 space-y-2.5 text-xs">
          {/* Step 1: Brand & Contact */}
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/50 dark:bg-[#0e221c]/60 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <span
                className={`mt-0.5 inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${
                  brandContactDone
                    ? "bg-emerald-600 text-white"
                    : "border border-slate-300 dark:border-slate-600 text-slate-400"
                }`}
              >
                {brandContactDone ? <Check className="w-3 h-3" /> : <Palette className="w-3 h-3" />}
              </span>
              <div className="min-w-0 space-y-1">
                <p className="font-bold text-slate-900 dark:text-white">
                  {tr(lang, steps[0].titleAr, steps[0].titleEn)}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr(lang, steps[0].statusAr, steps[0].statusEn)}
                </p>
                <div className="flex flex-wrap gap-1.5 pt-0.5 text-[10px]">
                  {[
                    [hasCustomLogo, tr(lang, "الشعار", "Logo")],
                    [Boolean(effectiveWhatsapp), tr(lang, "واتساب", "WhatsApp")],
                    [Boolean(effectiveCity), tr(lang, "المدينة", "City")],
                    [Boolean(effectiveHours), tr(lang, "ساعات العمل", "Hours")],
                  ].map(([ok, label], idx) => (
                    <span
                      key={idx}
                      className={`px-2 py-0.5 rounded-md font-semibold ${
                        ok
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : "bg-slate-200/70 dark:bg-[#132c24] text-slate-500 dark:text-slate-400"
                      }`}
                    >
                      {ok ? "✓ " : ""}
                      {label}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenBranding}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-600/50 bg-white dark:bg-[#0b1b16] hover:bg-emerald-600 hover:text-white text-emerald-700 dark:text-emerald-300 font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Palette className="w-3.5 h-3.5" />
              <span>{tr(lang, "إعداد الهوية والتواصل", "Setup Brand & Contact")}</span>
            </button>
          </div>

          {/* Step 2: Catalog / CSV */}
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/50 dark:bg-[#0e221c]/60 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <span
                className={`mt-0.5 inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${
                  catalogDone
                    ? "bg-emerald-600 text-white"
                    : "border border-slate-300 dark:border-slate-600 text-slate-400"
                }`}
              >
                {catalogDone ? <Check className="w-3 h-3" /> : <PackagePlus className="w-3 h-3" />}
              </span>
              <div className="min-w-0">
                <p className="font-bold text-slate-900 dark:text-white">
                  {tr(lang, steps[1].titleAr, steps[1].titleEn)}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {tr(lang, steps[1].statusAr, steps[1].statusEn)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenCatalog}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold whitespace-nowrap"
              >
                <PackagePlus className="w-3.5 h-3.5" />
                <span>{tr(lang, "إضافة صنف", "Add Part")}</span>
              </button>
              <button
                type="button"
                onClick={onOpenBulkCsv}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] hover:border-emerald-500 font-semibold whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{tr(lang, "استيراد CSV", "Bulk CSV")}</span>
              </button>
            </div>
          </div>

          {/* Step 3: Warehouse & Opening Stock / Inbound PO */}
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/50 dark:bg-[#0e221c]/60 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <span
                className={`mt-0.5 inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${
                  warehouseStockDone
                    ? "bg-emerald-600 text-white"
                    : "border border-slate-300 dark:border-slate-600 text-slate-400"
                }`}
              >
                {warehouseStockDone ? <Check className="w-3 h-3" /> : <Boxes className="w-3 h-3" />}
              </span>
              <div className="min-w-0">
                <p className="font-bold text-slate-900 dark:text-white">
                  {tr(lang, steps[2].titleAr, steps[2].titleEn)}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {tr(lang, steps[2].statusAr, steps[2].statusEn)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenWarehouses}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] hover:border-emerald-500 font-semibold whitespace-nowrap"
              >
                <Boxes className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{tr(lang, "المستودع والرصيد", "Warehouse & Stock")}</span>
              </button>
              <button
                type="button"
                onClick={onOpenProcurement}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] hover:border-emerald-500 font-semibold whitespace-nowrap"
              >
                <ClipboardList className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{tr(lang, "أمر شراء PO", "Inbound PO")}</span>
              </button>
            </div>
          </div>

          {/* Step 4: Team & Roles */}
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/50 dark:bg-[#0e221c]/60 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <span
                className={`mt-0.5 inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${
                  teamDone
                    ? "bg-emerald-600 text-white"
                    : "border border-slate-300 dark:border-slate-600 text-slate-400"
                }`}
              >
                {teamDone ? <Check className="w-3 h-3" /> : <UserPlus className="w-3 h-3" />}
              </span>
              <div className="min-w-0">
                <p className="font-bold text-slate-900 dark:text-white">
                  {tr(lang, steps[3].titleAr, steps[3].titleEn)}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {tr(lang, steps[3].statusAr, steps[3].statusEn)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {teamMemberCount < 2 && (
                <button
                  type="button"
                  onClick={toggleSoloMode}
                  className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold whitespace-nowrap ${
                    soloMode
                      ? "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : "border-slate-300 dark:border-[#214237] text-slate-600 dark:text-slate-300"
                  }`}
                >
                  {soloMode
                    ? tr(lang, "✓ أعمل بمفردي", "✓ Operating Solo")
                    : tr(lang, "أعمل بمفردي حالياً", "Solo Operator")}
                </button>
              )}
              <button
                type="button"
                onClick={onOpenTeam}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-emerald-600/50 bg-white dark:bg-[#0b1b16] hover:bg-emerald-600 hover:text-white text-emerald-700 dark:text-emerald-300 font-semibold transition-colors whitespace-nowrap"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>{tr(lang, "دعوة الفريق والصلاحيات", "Invite Team & Roles")}</span>
              </button>
            </div>
          </div>

          {/* Step 5: Share Storefront & Client Portal Links */}
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/50 dark:bg-[#0e221c]/60 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <span
                className={`mt-0.5 inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${
                  shareDone
                    ? "bg-emerald-600 text-white"
                    : "border border-slate-300 dark:border-slate-600 text-slate-400"
                }`}
              >
                {shareDone ? <Check className="w-3 h-3" /> : <Share2 className="w-3 h-3" />}
              </span>
              <div className="min-w-0">
                <p className="font-bold text-slate-900 dark:text-white">
                  {tr(lang, steps[4].titleAr, steps[4].titleEn)}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {tr(lang, steps[4].statusAr, steps[4].statusEn)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <a
                href={whatsappShareUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={markLinksShared}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold whitespace-nowrap"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>{tr(lang, "مشاركة واتساب", "WhatsApp Share")}</span>
              </a>
              <button
                type="button"
                onClick={() => void handleCopyLinks()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] hover:border-emerald-500 font-semibold whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {copiedLinks
                    ? tr(lang, "تم النسخ", "Copied")
                    : tr(lang, "نسخ الروابط", "Copy Links")}
                </span>
              </button>
              <button
                type="button"
                onClick={onOpenPortalDesk}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-slate-600 dark:text-slate-300 hover:border-emerald-500 font-semibold whitespace-nowrap"
              >
                <span>{tr(lang, "العملاء والبوابة", "Portal Desk")}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

export interface WorkflowStageItem {
  id: string;
  labelAr: string;
  labelEn: string;
  count?: number;
  state: "completed" | "active" | "upcoming";
}

export interface WorkflowProcessStepperProps {
  lang: Language;
  variant: "o2c" | "p2p" | "r2r";
  stages: WorkflowStageItem[];
  nextStepAr: string;
  nextStepEn: string;
  nextActionLabelAr?: string;
  nextActionLabelEn?: string;
  onNextAction?: () => void;
  onSelectStage?: (stageId: string) => void;
}

const PIPELINE_TITLES: Record<
  WorkflowProcessStepperProps["variant"],
  { titleAr: string; titleEn: string }
> = {
  o2c: {
    titleAr: "دورة المبيعات والتسليم والتحصيل (RFQ -> Quote -> Order -> Pick/Pack -> Dispatch/POD -> Invoice/Settlement)",
    titleEn: "Order-to-Cash Pipeline (RFQ -> Quote -> Order -> Pick/Pack -> Dispatch/POD -> Invoice/Settlement)",
  },
  p2p: {
    titleAr: "دورة المشتريات والتوريد (PO -> GRN (WAC) -> 3-Way Bill -> Payment)",
    titleEn: "Procure-to-Pay Pipeline (PO -> GRN (WAC) -> 3-Way Bill -> Payment)",
  },
  r2r: {
    titleAr: "دورة الخزينة والإقفال المالي (Treasury Recon -> VAT/WHT -> Statements -> Period Close)",
    titleEn: "Record-to-Report Pipeline (Treasury Recon -> VAT/WHT -> Statements -> Period Close)",
  },
};

export const WorkflowProcessStepper: React.FC<WorkflowProcessStepperProps> = ({
  lang,
  variant,
  stages,
  nextStepAr,
  nextStepEn,
  nextActionLabelAr,
  nextActionLabelEn,
  onNextAction,
  onSelectStage,
}) => {
  const ArrowIcon = lang === "ar" ? ArrowLeft : ArrowRight;
  const header = PIPELINE_TITLES[variant];

  return (
    <div
      data-testid={`workflow-stepper-${variant}`}
      className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span>{tr(lang, header.titleAr, header.titleEn)}</span>
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {stages.map((st, index) => {
          const isActive = st.state === "active";
          const isDone = st.state === "completed";
          return (
            <React.Fragment key={st.id}>
              <button
                type="button"
                onClick={() => onSelectStage?.(st.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors ${
                  isActive
                    ? "border-emerald-500 bg-emerald-600 text-white shadow-xs"
                    : isDone
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:border-emerald-500"
                      : "border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-slate-600 dark:text-slate-300 hover:border-emerald-500"
                }`}
              >
                <span className="inline-flex items-center justify-center w-4 h-4 rounded-full text-[10px] font-mono font-bold bg-black/10 dark:bg-white/10">
                  {isDone ? <CheckCircle2 className="w-3 h-3" /> : index + 1}
                </span>
                <span>{tr(lang, st.labelAr, st.labelEn)}</span>
                {typeof st.count === "number" && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full font-mono text-[10px] tabular-nums ${
                      isActive
                        ? "bg-white/20 text-white"
                        : "bg-slate-200/80 dark:bg-[#163128] text-slate-700 dark:text-emerald-200"
                    }`}
                  >
                    {st.count}
                  </span>
                )}
              </button>
              {index < stages.length - 1 && (
                <ArrowIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              )}
            </React.Fragment>
          );
        })}
      </div>

      <div className="rounded-lg border border-emerald-500/25 bg-emerald-50/50 dark:bg-emerald-950/20 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <p className="text-slate-700 dark:text-emerald-100">
          <strong className="text-emerald-700 dark:text-emerald-300">
            {tr(lang, "الخطوة التالية:", "Next Step:")}
          </strong>{" "}
          {tr(lang, nextStepAr, nextStepEn)}
        </p>
        {onNextAction && nextActionLabelAr && nextActionLabelEn && (
          <button
            type="button"
            onClick={onNextAction}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold whitespace-nowrap shrink-0"
          >
            <span>{tr(lang, nextActionLabelAr, nextActionLabelEn)}</span>
            <ArrowIcon className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );
};
