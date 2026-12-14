import React, { useEffect, useState } from "react";
import {
  extractStoreSlugFromLocation,
  normalizeStoreSlug,
  PLATFORM_LOGO_PNG_URL,
  PLATFORM_LOGO_URL,
  safeAssetUrl,
  storeBrandAssetUrl,
} from "./brandUrls.ts";

export { PLATFORM_LOGO_PNG_URL, PLATFORM_LOGO_URL, safeAssetUrl };
import { Check, Copy, Globe, MessageCircle } from "lucide-react";
import { StoreLogo } from "../components/BrandImages.tsx";
import { useSpmp } from "../context/SpmpContext.tsx";
import type { Language, PlatformStudioConfig, ShellId, StoreRecord } from "../types/spmp.ts";
import { tr } from "./formatters.ts";
import { getIdentityThemeMeta, normalizeIdentityTheme } from "./identityThemes.ts";
import { buildPlatformPublicOrigin, buildStorePublicOrigin, buildWhatsAppHref } from "./whatsappShare.ts";

export interface StoreBranding {
  loaded: boolean;
  logoUrl?: string;
  faviconUrl?: string;
  bannerUrl?: string;
  primaryColor?: string;
  secondaryColor?: string;
  accentTheme?: string;
  brandNameAr?: string;
  brandNameEn?: string;
  taglineAr?: string;
  taglineEn?: string;
  addressAr?: string;
  addressEn?: string;
  workingHours?: string;
  whatsapp?: string;
  phone?: string;
  supportEmail?: string;
  taxOrCrNumber?: string;
  subdomainHost?: string;
  invoiceFooterAr?: string;
  invoiceFooterEn?: string;
}

const HEX = /^#[0-9a-f]{6}$/i;
const cache = new Map<string, StoreBranding>();
const inflight = new Map<string, Promise<StoreBranding | null>>();
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Allow same-origin uploads/static/brand endpoints, data:image URLs, or https URLs. */
const safeAsset = (v: unknown) => {
  const s = str(v);
  if (!s) return undefined;
  return (
    /^\/(uploads|static|media|api\/v1\/brand)\/[\w./-]+(\?[\w=&-]*)?$/.test(s) ||
    /^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(s) ||
    /^https:\/\/[^\s"'()<>]+$/.test(s)
  )
    ? s
    : undefined;
};

const REFRESH_EVENT = "spmp-store-branding-refresh";

/** Drop the cached branding for a store and ask mounted surfaces to refetch it (call after saving). */
export function refreshStoreBranding(slug: string): void {
  cache.delete(slug);
  inflight.delete(slug);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT, { detail: slug }));
  }
}

export function resolveStoreLogo(store: StoreRecord, branding?: StoreBranding | null): string {
  const effectiveSlug = normalizeStoreSlug(store?.slug) || extractStoreSlugFromLocation();
  return (
    safeAssetUrl(branding?.logoUrl) ||
    safeAssetUrl(store.logoDataUrl) ||
    (store.logoUrl && store.logoUrl !== "/static/logo.png" ? safeAssetUrl(store.logoUrl) : undefined) ||
    storeBrandAssetUrl(effectiveSlug, "logo.svg")
  );
}

export function resolveStoreFavicon(store: StoreRecord, branding?: StoreBranding | null): string {
  const effectiveSlug = normalizeStoreSlug(store?.slug) || extractStoreSlugFromLocation();
  return (
    safeAssetUrl(branding?.faviconUrl) ||
    safeAssetUrl(store.faviconDataUrl) ||
    safeAssetUrl(store.faviconUrl) ||
    safeAssetUrl(branding?.logoUrl) ||
    safeAssetUrl(store.logoDataUrl) ||
    storeBrandAssetUrl(effectiveSlug, "favicon.svg")
  );
}

export function resolveStoreDisplayName(
  store: StoreRecord | null | undefined,
  branding: StoreBranding | null | undefined,
  lang: Language,
): string {
  const brandAr = branding?.brandNameAr?.trim() || "";
  const brandEn = branding?.brandNameEn?.trim() || "";
  const storeAr = store?.nameAr?.trim() || "";
  const storeEn = store?.nameEn?.trim() || "";
  const fromLocalized =
    (lang === "ar" ? brandAr || storeAr : brandEn || storeEn) ||
    brandAr ||
    brandEn ||
    storeAr ||
    storeEn;
  if (fromLocalized) return fromLocalized;
  const slugFallback = normalizeStoreSlug(store?.slug) || extractStoreSlugFromLocation();
  if (slugFallback) return slugFallback;
  return tr(lang, "منصة قطع الغيار — SPMP", "SPMP Spare Parts");
}

export function resolvePlatformLogo(cfg: PlatformStudioConfig): string {
  return safeAssetUrl(cfg.platformLogoUrl) || PLATFORM_LOGO_URL;
}

export function resolvePlatformFavicon(cfg: PlatformStudioConfig): string {
  return safeAssetUrl(cfg.platformFaviconUrl) || safeAssetUrl(cfg.platformLogoUrl) || PLATFORM_LOGO_URL;
}

/** Fetches the public store profile (logo, favicon, banner, colors, bilingual copy) for storefront / portal theming. */
export function useStoreBranding(slug: string | null | undefined): StoreBranding {
  const [branding, setBranding] = useState<StoreBranding>(
    () => (slug && cache.get(slug)) || { loaded: false }
  );
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const onRefresh = (event: Event) => {
      if ((event as CustomEvent<string>).detail === slug) setRevision((r) => r + 1);
    };
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, [slug]);

  useEffect(() => {
    if (!slug) return;
    let active = true;
    const cached = cache.get(slug);
    if (cached) setBranding(cached);
    let request = inflight.get(slug);
    if (!request) {
      request = fetch(`/api/v1/stores/${encodeURIComponent(slug)}/profile`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d: Record<string, unknown> | null) => {
          if (!d) return null;
          const next: StoreBranding = {
            loaded: true,
            logoUrl: safeAsset(d.logo_url),
            faviconUrl: safeAsset(d.favicon_url),
            bannerUrl: safeAsset(d.banner_url),
            primaryColor: HEX.test(String(d.primary_color || "")) ? String(d.primary_color) : undefined,
            secondaryColor: HEX.test(String(d.secondary_color || "")) ? String(d.secondary_color) : undefined,
            accentTheme: str(d.accent_theme),
            brandNameAr: str(d.brand_name_ar),
            brandNameEn: str(d.brand_name_en),
            taglineAr: str(d.tagline_ar),
            taglineEn: str(d.tagline_en),
            addressAr: str(d.address_ar),
            addressEn: str(d.address_en),
            workingHours: str(d.working_hours),
            whatsapp: str(d.whatsapp),
            phone: str(d.phone),
            supportEmail: str(d.support_email),
            taxOrCrNumber: str(d.tax_or_cr_number),
            subdomainHost: str(d.subdomain_host),
            invoiceFooterAr: str(d.invoice_footer_ar),
            invoiceFooterEn: str(d.invoice_footer_en),
          };
          cache.set(slug, next);
          return next;
        })
        .catch(() => null)
        .finally(() => {
          inflight.delete(slug);
        });
      inflight.set(slug, request);
    }
    void request.then((next) => {
      if (active && next) setBranding(next);
    });
    return () => {
      active = false;
    };
  }, [slug, revision]);

  // Expose the accent as CSS variables + browser theme-color while this surface is mounted.
  useEffect(() => {
    if (!slug || !branding.primaryColor) return;
    const root = document.documentElement;
    root.style.setProperty("--store-primary", branding.primaryColor);
    root.style.setProperty("--store-secondary", branding.secondaryColor || branding.primaryColor);
    return () => {
      root.style.removeProperty("--store-primary");
      root.style.removeProperty("--store-secondary");
    };
  }, [slug, branding.primaryColor, branding.secondaryColor]);

  return branding;
}

const STORE_SCOPED_SHELLS: ReadonlySet<ShellId> = new Set([
  "hub",
  "storefront",
  "portal",
  "store_login",
  "workspace",
]);

function upsertHeadMeta(id: string, attrName: "name" | "property", attrValue: string, content: string) {
  let el = document.getElementById(id) as HTMLMetaElement | null;
  if (!el) {
    el = document.querySelector<HTMLMetaElement>(`meta[${attrName}="${attrValue}"]`);
  }
  if (!el) {
    el = document.createElement("meta");
    el.id = id;
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.content = content;
}

function upsertHeadLink(id: string, rel: string, href: string, type?: string) {
  let el = document.getElementById(id) as HTMLLinkElement | null;
  if (!el) {
    el = document.createElement("link");
    el.id = id;
    el.rel = rel;
    document.head.appendChild(el);
  }
  if (type) el.type = type;
  else el.removeAttribute("type");
  el.href = href;
}

/**
 * Synchronizes the live browser tab title, per-store or platform favicon, Apple touch icon,
 * theme-color, and OpenGraph / WhatsApp social metadata tags whenever the active shell or store changes.
 */
export const DynamicBrowserBrandingSync: React.FC = () => {
  const { activeShell, activeStore, activeStoreSlug, adminAccentTheme, platformAccentTheme, state, lang } = useSpmp();
  const isStoreSurface = STORE_SCOPED_SHELLS.has(activeShell);
  const effectiveSlug = normalizeStoreSlug(
    activeStore?.slug || activeStoreSlug || extractStoreSlugFromLocation()
  );
  const storeBranding = useStoreBranding(isStoreSurface && effectiveSlug ? effectiveSlug : null);

  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const origin = window.location.origin;

    if (isStoreSurface && activeStore && effectiveSlug) {
      const resolvedStore = activeStore.slug ? activeStore : { ...activeStore, slug: effectiveSlug };
      const nameAr = storeBranding.brandNameAr || activeStore.nameAr;
      const nameEn = storeBranding.brandNameEn || activeStore.nameEn;
      const displayStore = tr(lang, nameAr, nameEn);

      const surfaceLabel =
        activeShell === "workspace"
          ? tr(lang, "نظام ERP والمستودعات", "Store ERP & Warehouses")
          : activeShell === "portal"
            ? tr(lang, "بوابة العملاء", "Client Portal")
            : activeShell === "storefront"
              ? tr(lang, "سوق المتجر", "Storefront")
              : activeShell === "store_login"
                ? tr(lang, "دخول الموظفين", "Staff Sign-In")
                : tr(lang, "البوابة الرئيسية للمتجر", "Official Store Hub");

      const pageTitle = `${displayStore} — ${surfaceLabel}`;
      const desc =
        tr(
          lang,
          storeBranding.taglineAr || activeStore.taglineAr,
          storeBranding.taglineEn || activeStore.taglineEn
        ) || pageTitle;

      const favHref = resolveStoreFavicon(resolvedStore, storeBranding);
      const ogPngUrl = `${origin}${storeBrandAssetUrl(effectiveSlug, "og.png")}`;
      const shareSurface =
        activeShell === "portal" ? "portal" : activeShell === "hub" ? "hub" : "store";
      const canonicalUrl = buildStorePublicOrigin(effectiveSlug, shareSurface);
      const resolvedStoreTheme = normalizeIdentityTheme(
        storeBranding.accentTheme || activeStore.accentTheme,
        "emerald",
        storeBranding.primaryColor || activeStore.primaryColor
      );
      const themeMeta = getIdentityThemeMeta(resolvedStoreTheme);
      const themeColor =
        storeBranding.primaryColor || activeStore.primaryColor || themeMeta.primaryHex;

      document.documentElement.setAttribute("data-surface-scope", "store");
      document.documentElement.setAttribute("data-accent", resolvedStoreTheme);

      document.title = pageTitle;
      upsertHeadLink(
        "faviconLink",
        "icon",
        favHref,
        favHref.endsWith(".svg") ? "image/svg+xml" : undefined
      );
      upsertHeadLink("shortcutFaviconLink", "shortcut icon", ogPngUrl, "image/png");
      upsertHeadLink("appleTouchIconLink", "apple-touch-icon", ogPngUrl);
      upsertHeadLink("canonicalLink", "canonical", canonicalUrl);

      upsertHeadMeta("metaDescription", "name", "description", desc);
      upsertHeadMeta("ogSiteName", "property", "og:site_name", `${nameAr} · ${nameEn}`);
      upsertHeadMeta("ogUrl", "property", "og:url", canonicalUrl);
      upsertHeadMeta("ogTitle", "property", "og:title", pageTitle);
      upsertHeadMeta("ogDescription", "property", "og:description", desc);
      upsertHeadMeta("ogImage", "property", "og:image", ogPngUrl);
      upsertHeadMeta("twitterTitle", "name", "twitter:title", pageTitle);
      upsertHeadMeta("twitterDescription", "name", "twitter:description", desc);
      upsertHeadMeta("twitterImage", "name", "twitter:image", ogPngUrl);
      upsertHeadMeta("metaThemeColor", "name", "theme-color", themeColor);
      return;
    }

    // Platform-scoped surfaces: Landing, Unified Marketplace, Global Sign-In, Super-Admin
    const cfg = state.platformConfig;
    const brandTitle = tr(lang, cfg.platformBrandAr, cfg.platformBrandEn);
    const subLabel =
      activeShell === "marketplace"
        ? tr(lang, "السوق الموحد لقطع الغيار", "Unified Spare Parts Marketplace")
        : activeShell === "admin"
          ? tr(lang, "إدارة المنصة المركزية", "Super Admin Control Portal")
          : activeShell === "global_login"
            ? tr(lang, "بوابة الدخول الموحدة", "Unified Sign-In")
            : tr(lang, "منصة المتاجر والمستودعات", "Spare Parts Marketplace & ERP");

    const pageTitle = `${brandTitle} — ${subLabel}`;
    const desc = tr(lang, cfg.heroDescriptionAr, cfg.heroDescriptionEn);
    const favHref = resolvePlatformFavicon(cfg);
    const ogPngUrl = `${origin}${PLATFORM_LOGO_PNG_URL}`;
    const canonicalUrl = buildPlatformPublicOrigin();

    document.title = pageTitle;
    upsertHeadLink(
      "faviconLink",
      "icon",
      favHref,
      favHref.endsWith(".svg") ? "image/svg+xml" : undefined
    );
    upsertHeadLink("shortcutFaviconLink", "shortcut icon", ogPngUrl, "image/png");
    upsertHeadLink("appleTouchIconLink", "apple-touch-icon", ogPngUrl);
    upsertHeadLink("canonicalLink", "canonical", canonicalUrl);

    upsertHeadMeta("metaDescription", "name", "description", desc);
    upsertHeadMeta("ogSiteName", "property", "og:site_name", "SPMP — SpareParts-YE");
    upsertHeadMeta("ogUrl", "property", "og:url", canonicalUrl);
    upsertHeadMeta("ogTitle", "property", "og:title", pageTitle);
    upsertHeadMeta("ogDescription", "property", "og:description", desc);
    upsertHeadMeta("ogImage", "property", "og:image", ogPngUrl);
    upsertHeadMeta("twitterTitle", "name", "twitter:title", pageTitle);
    upsertHeadMeta("twitterDescription", "name", "twitter:description", desc);
    upsertHeadMeta("twitterImage", "name", "twitter:image", ogPngUrl);
    const activeThemeMeta = getIdentityThemeMeta(
      activeShell === "admin" ? adminAccentTheme : platformAccentTheme
    );
    upsertHeadMeta("metaThemeColor", "name", "theme-color", activeThemeMeta.primaryHex);
  }, [
    activeShell,
    activeStore,
    adminAccentTheme,
    isStoreSurface,
    lang,
    platformAccentTheme,
    state.platformConfig,
    storeBranding,
  ]);

  return null;
};

/** Full-width banner strip using the uploaded banner, or a primary→secondary gradient fallback. */
export const StoreBrandBanner: React.FC<{
  branding: StoreBranding;
  lang: Language;
  className?: string;
}> = ({ branding, lang, className = "" }) => {
  if (!branding.bannerUrl && !branding.primaryColor) return null;
  const primary = branding.primaryColor || "#059669";
  const secondary = branding.secondaryColor || "#0f172a";
  const style: React.CSSProperties = branding.bannerUrl
    ? {
        backgroundImage: `linear-gradient(to top, rgba(2,6,23,.45), rgba(2,6,23,0)), url("${branding.bannerUrl}")`,
      }
    : { background: `linear-gradient(135deg, ${primary}, ${secondary})` };
  const tagline = tr(lang, branding.taglineAr || "", branding.taglineEn || "");
  return (
    <div
      role="img"
      aria-label={tr(lang, branding.brandNameAr || "", branding.brandNameEn || "")}
      className={`relative w-full h-28 sm:h-44 rounded-2xl bg-cover bg-center overflow-hidden ${className}`}
      style={{ ...style, borderBottom: `4px solid ${primary}` }}
    >
      {tagline && (
        <p className="absolute bottom-3 start-4 end-4 text-xs sm:text-base font-semibold text-white drop-shadow line-clamp-2">
          {tagline}
        </p>
      )}
    </div>
  );
};

/**
 * Interactive Browser Tab Favicon + WhatsApp Link Preview & Share Card
 * Used inside Store Branding Studio and Super-Admin Platform Branding Studio.
 */
export const WhatsAppBrandPreviewCard: React.FC<{
  lang: Language;
  title: string;
  description: string;
  shareUrl: string;
  logoUrl: string;
  faviconUrl: string;
  whatsappPhone?: string;
  accentColor?: string;
}> = ({
  lang,
  title,
  description,
  shareUrl,
  logoUrl,
  faviconUrl,
  whatsappPhone,
  accentColor = "#059669",
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const waHref = buildWhatsAppHref(
    whatsappPhone,
    lang === "ar"
      ? `${title}\n${description}\n${shareUrl}`
      : `${title}\n${description}\n${shareUrl}`
  );

  let hostOnly = "spareparts-ye.online";
  try {
    hostOnly = new URL(shareUrl).host;
  } catch {
    // keep fallback
  }

  return (
    <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#091511] p-3.5 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-bold text-slate-900 dark:text-emerald-50 inline-flex items-center gap-1.5">
          <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>
            {tr(
              lang,
              "معاينة أيقونة المتصفح وبطاقة رابط واتساب",
              "Browser Tab Favicon & WhatsApp Link Preview"
            )}
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopyLink()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold transition-colors"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? tr(lang, "تم النسخ", "Copied") : tr(lang, "نسخ الرابط", "Copy Link")}</span>
          </button>
          <a
            href={waHref}
            target="_blank"
            rel="noopener noreferrer"
            className="spmp-whatsapp-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition-colors"
          >
            <MessageCircle className="w-3.5 h-3.5" />
            <span>{tr(lang, "مشاركة عبر واتساب", "Share on WhatsApp")}</span>
          </a>
        </div>
      </div>

      {/* Simulated Browser Tab Strip */}
      <div className="rounded-lg bg-slate-100 dark:bg-[#0d1f19] border border-slate-200 dark:border-[#1f3b31] px-2.5 py-1.5 flex items-center gap-2 max-w-xs">
        <StoreLogo name={title} imageUrl={faviconUrl} className="w-4 h-4 rounded-sm border-0" />
        <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
          {title}
        </span>
      </div>

      {/* Simulated WhatsApp Rich Link Preview Bubble */}
      <div
        className="rounded-xl border border-emerald-600/30 bg-[#e7f8ee] dark:bg-[#0d281f] p-2.5 space-y-2"
        style={{ borderTopColor: accentColor }}
      >
        <div className="rounded-lg bg-white/90 dark:bg-[#081712] border border-emerald-600/20 p-2.5 flex items-center gap-3">
          <StoreLogo name={title} imageUrl={logoUrl || faviconUrl} className="w-12 h-12 shrink-0" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-bold text-slate-900 dark:text-white truncate">{title}</p>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2">
              {description}
            </p>
            <p dir="ltr" className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400 truncate text-start">
              {hostOnly}
            </p>
          </div>
        </div>
        <p dir="ltr" className="text-[11px] font-mono text-emerald-800 dark:text-emerald-300 underline break-all text-start px-1">
          {shareUrl}
        </p>
      </div>
    </div>
  );
};
