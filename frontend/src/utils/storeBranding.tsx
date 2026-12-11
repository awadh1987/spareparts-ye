import React, { useEffect, useState } from "react";
import type { Language } from "../types/spmp.ts";
import { tr } from "./formatters.ts";

export interface StoreBranding {
  loaded: boolean;
  logoUrl?: string;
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
  invoiceFooterAr?: string;
  invoiceFooterEn?: string;
}

const HEX = /^#[0-9a-f]{6}$/i;
const cache = new Map<string, StoreBranding>();
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/** Only allow same-origin uploads/static paths or https URLs into CSS / img src. */
const safeAsset = (v: unknown) => {
  const s = str(v);
  if (!s) return undefined;
  return /^\/(uploads|static|media)\/[\w./-]+$/.test(s) || /^https:\/\/[^\s"'()<>]+$/.test(s) ? s : undefined;
};

const REFRESH_EVENT = "spmp-store-branding-refresh";

/** Drop the cached branding for a store and ask mounted surfaces to refetch it (call after saving). */
export function refreshStoreBranding(slug: string): void {
  cache.delete(slug);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(REFRESH_EVENT, { detail: slug }));
}

/** Fetches the public store profile (logo, banner, colors, bilingual copy) for storefront / portal theming. */
export function useStoreBranding(slug: string | null | undefined): StoreBranding {
  const [branding, setBranding] = useState<StoreBranding>(() => (slug && cache.get(slug)) || { loaded: false });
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
    fetch(`/api/v1/stores/${encodeURIComponent(slug)}/profile`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Record<string, unknown> | null) => {
        if (!active || !d) return;
        const next: StoreBranding = {
          loaded: true,
          logoUrl: safeAsset(d.logo_url),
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
          invoiceFooterAr: str(d.invoice_footer_ar),
          invoiceFooterEn: str(d.invoice_footer_en),
        };
        cache.set(slug, next);
        setBranding(next);
      })
      .catch(() => undefined);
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
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const previous = meta?.content;
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.appendChild(meta);
    }
    meta.content = branding.primaryColor;
    return () => {
      root.style.removeProperty("--store-primary");
      root.style.removeProperty("--store-secondary");
      if (meta) {
        if (previous) meta.content = previous;
        else meta.remove();
      }
    };
  }, [slug, branding.primaryColor, branding.secondaryColor]);

  return branding;
}

/** Full-width banner strip using the uploaded banner, or a primary→secondary gradient fallback. */
export const StoreBrandBanner: React.FC<{ branding: StoreBranding; lang: Language; className?: string }> = ({ branding, lang, className = "" }) => {
  if (!branding.bannerUrl && !branding.primaryColor) return null;
  const primary = branding.primaryColor || "#059669";
  const secondary = branding.secondaryColor || "#0f172a";
  const style: React.CSSProperties = branding.bannerUrl
    ? { backgroundImage: `linear-gradient(to top, rgba(2,6,23,.45), rgba(2,6,23,0)), url("${branding.bannerUrl}")` }
    : { background: `linear-gradient(135deg, ${primary}, ${secondary})` };
  const tagline = tr(lang, branding.taglineAr || "", branding.taglineEn || "");
  return (
    <div
      role="img"
      aria-label={tr(lang, branding.brandNameAr || "", branding.brandNameEn || "")}
      className={`relative w-full h-32 sm:h-44 rounded-2xl bg-cover bg-center overflow-hidden ${className}`}
      style={{ ...style, borderBottom: `4px solid ${primary}` }}
    >
      {tagline && (
        <p className="absolute bottom-3 start-4 end-4 text-sm sm:text-base font-semibold text-white drop-shadow line-clamp-2">{tagline}</p>
      )}
    </div>
  );
};
