import React, { useEffect, useMemo, useState } from "react";
import { CheckCircle2, ShieldAlert, X, XCircle } from "lucide-react";
import { extractStoreSlugFromLocation, storeBrandAssetUrl } from "../utils/brandUrls.ts";
import { StoreLogo } from "./BrandImages.tsx";

export type ProcessingStatus = "idle" | "loading" | "success" | "error";

export interface ProcessingModalProps {
  open: boolean;
  status: ProcessingStatus;
  title: string;
  subtitle?: string;
  message?: string;
  onClose: () => void;
  closeLabel?: string;
  /** Brand domain or store host shown beneath the radial cycle emblem (e.g. spareparts-ye.online) */
  brandDomain?: string;
  /** Brand or store display name for accessible logo fallback */
  brandName?: string;
  /** Store or platform logo/favicon URL rendered inside the 12-spoke cycle emblem */
  brandLogoUrl?: string;
  /** Optional active identity hex override; defaults to CSS variable --spmp-accent-500 */
  accentHex?: string;
  /** Optional explicit step (1..12); if omitted during loading, animates smoothly 1 -> 12 */
  step?: number;
  /** Total cycle steps (defaults to 12 to match the 12-spoke & 12-capsule design) */
  totalSteps?: number;
  /** Optional guidance shown under error/status callouts */
  actionHint?: string;
  /** Optional retry callback rendered as a primary action when status === "error" */
  onRetry?: () => void;
  retryLabel?: string;
}

const TOTAL_SPOKES = 12;

/**
 * Branded & Identity Processing Popup with 12-Spoke Radial Emblem + 12-Segment Progress Bar
 * Matches the compact dark executive loading window design:
 *  - 12 radial spokes orbiting the active Store or Platform branded logo/favicon badge
 *  - Brand domain host (e.g. sanaa-auto-parts.spareparts-ye.online or spareparts-ye.online)
 *  - Primary Arabic / active status title (e.g. "جارٍ الانتقال...") + secondary subtitle ("Loading...")
 *  - 12-segment horizontal capsule cycle indicator + tabular "8 / 12" counter
 *  - Automatically inherits the active Store or Super Admin Portal identity color (--spmp-accent-500)
 */
export const ProcessingModal: React.FC<ProcessingModalProps> = ({
  open,
  status,
  title,
  subtitle,
  message,
  onClose,
  closeLabel = "إغلاق / Close",
  brandDomain,
  brandName,
  brandLogoUrl,
  accentHex,
  step,
  totalSteps = TOTAL_SPOKES,
  actionHint,
  onRetry,
  retryLabel = "إعادة المحاولة / Retry",
}) => {
  const safeTotal = Math.max(4, Math.min(16, totalSteps));
  const [animatedStep, setAnimatedStep] = useState<number>(1);

  useEffect(() => {
    if (!open) {
      setAnimatedStep(1);
      return;
    }
    if (status === "success") {
      setAnimatedStep(safeTotal);
      return;
    }
    if (typeof step === "number" && Number.isFinite(step)) {
      setAnimatedStep(Math.max(1, Math.min(safeTotal, Math.round(step))));
      return;
    }
    if (status !== "loading") return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      setAnimatedStep(Math.ceil(safeTotal * 0.66));
      return;
    }

    const timer = window.setInterval(() => {
      setAnimatedStep((prev) => (prev >= safeTotal ? 1 : prev + 1));
    }, 115);

    return () => window.clearInterval(timer);
  }, [open, status, step, safeTotal]);

  useEffect(() => {
    if (!open || status === "loading") return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, status, onClose]);

  // Auto-resolve brand domain & logo from DOM / current URL when legacy callers omit props
  const resolvedBrand = useMemo(() => {
    if (typeof window === "undefined") {
      return {
        domain: brandDomain || "spareparts-ye.online",
        logoUrl: brandLogoUrl || "/api/v1/brand/platform/favicon.svg",
        name: brandName || "SPMP",
      };
    }
    const loc = `${window.location.pathname}${window.location.hash}`;
    const slug = extractStoreSlugFromLocation();
    const isAdmin = /\/admin\b/i.test(loc);

    const activeFaviconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const fallbackLogo = slug
      ? storeBrandAssetUrl(slug, "favicon.svg")
      : activeFaviconLink?.href || "/api/v1/brand/platform/favicon.svg";

    const fallbackDomain = slug
      ? `${slug}.spareparts-ye.online`
      : isAdmin
        ? "admin.spareparts-ye.online"
        : "spareparts-ye.online";

    return {
      domain: brandDomain || fallbackDomain,
      logoUrl: brandLogoUrl || fallbackLogo,
      name: brandName || (slug ? slug : "SPMP Yemen"),
    };
  }, [brandDomain, brandLogoUrl, brandName, open]);

  if (!open || status === "idle") return null;

  const activeStep = status === "success" ? safeTotal : Math.max(1, Math.min(safeTotal, animatedStep));
  const activeColor =
    status === "error"
      ? "#f43f5e"
      : accentHex || "var(--spmp-accent-500, #10b981)";
  const activeBadgeBg =
    status === "error"
      ? "rgba(244, 63, 94, 0.18)"
      : accentHex
        ? `${accentHex}29`
        : "var(--spmp-accent-soft-bg, rgba(16, 185, 129, 0.18))";

  const secondaryLine =
    subtitle ||
    (status === "loading" ? (message || "Loading...") : message);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-live="polite"
      aria-busy={status === "loading"}
      aria-label={title}
      className="no-print fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/65 backdrop-blur-[3px] p-4"
    >
      <div
        className="relative w-[248px] sm:w-[264px] rounded-[22px] border border-slate-700/65 bg-[#0e1522]/98 px-6 py-7 shadow-2xl text-center select-none"
        style={{
          boxShadow:
            "0 24px 60px -12px rgba(2, 6, 23, 0.82), 0 0 0 1px rgba(148, 163, 184, 0.08)",
        }}
      >
        {status !== "loading" && (
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="absolute top-3 end-3 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/80 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}

        {/* 12-Spoke Radial Cycle Ring around Branded Identity Emblem */}
        <div className="relative mx-auto w-[104px] h-[104px] flex items-center justify-center">
          <svg
            viewBox="0 0 104 104"
            className="absolute inset-0 w-full h-full"
            aria-hidden="true"
          >
            {Array.from({ length: TOTAL_SPOKES }).map((_, idx) => {
              const spokeNumber = idx + 1;
              const angleDeg = idx * (360 / TOTAL_SPOKES);
              const normalizedActive = Math.round((activeStep / safeTotal) * TOTAL_SPOKES);
              const isLit =
                status === "success" ||
                status === "error" ||
                spokeNumber <= normalizedActive;
              // Highlight the leading spoke brightest and slightly taper earlier spokes
              const distanceBehind =
                status === "loading" && isLit
                  ? Math.max(0, normalizedActive - spokeNumber)
                  : 0;
              const opacity = !isLit
                ? 0.2
                : status === "loading"
                  ? Math.max(0.42, 1 - distanceBehind * 0.055)
                  : 0.95;

              return (
                <g key={spokeNumber} transform={`rotate(${angleDeg} 52 52)`}>
                  <rect
                    x="50.25"
                    y="7"
                    width="3.5"
                    height="13"
                    rx="1.75"
                    fill={isLit ? activeColor : "#64748b"}
                    fillOpacity={opacity}
                  />
                </g>
              );
            })}
          </svg>

          {/* Center Branded Store / Platform Badge */}
          <div
            className="relative z-10 w-11 h-11 rounded-xl flex items-center justify-center overflow-hidden ring-1 ring-white/15"
            style={{
              backgroundColor: activeBadgeBg,
              borderColor: activeColor,
            }}
          >
            {status === "error" ? (
              <XCircle className="w-6 h-6 text-rose-400" />
            ) : status === "success" ? (
              <CheckCircle2 className="w-6 h-6" style={{ color: activeColor }} />
            ) : (
              <StoreLogo
                name={resolvedBrand.name}
                imageUrl={resolvedBrand.logoUrl}
                className="w-8 h-8 rounded-lg"
              />
            )}
          </div>
        </div>

        {/* Brand Host + Bilingual Status Copy */}
        <div className="mt-3.5 space-y-1">
          <p
            dir="ltr"
            className="text-xs font-bold tracking-tight text-white truncate"
            title={resolvedBrand.domain}
          >
            {resolvedBrand.domain}
          </p>
          <h3 className="text-sm font-bold text-white leading-snug break-words">
            {title}
          </h3>
          {status === "error" && secondaryLine ? (
            <div className="mt-1.5 rounded-xl border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-[11px] text-rose-100 leading-relaxed break-words select-text">
              <p>{secondaryLine}</p>
              {actionHint && (
                <p className="mt-1 text-[10px] text-rose-200/80">{actionHint}</p>
              )}
            </div>
          ) : (
            secondaryLine && (
              <p className="text-[11px] text-slate-400 leading-relaxed break-words">
                {secondaryLine}
              </p>
            )
          )}
        </div>

        {/* 12-Capsule Horizontal Cycle Bar + Tabular X / 12 Counter */}
        <div className="mt-4 space-y-2">
          <div
            className="grid gap-1 px-1"
            style={{ gridTemplateColumns: `repeat(${safeTotal}, minmax(0, 1fr))` }}
            aria-hidden="true"
          >
            {Array.from({ length: safeTotal }).map((_, idx) => {
              const segNum = idx + 1;
              const lit =
                status === "success" ||
                status === "error" ||
                segNum <= activeStep;
              return (
                <span
                  key={segNum}
                  className="h-1.5 rounded-full transition-colors duration-100"
                  style={{
                    backgroundColor: lit ? activeColor : "rgba(100, 116, 139, 0.35)",
                  }}
                />
              );
            })}
          </div>

          <p
            dir="ltr"
            className="font-mono tabular-nums text-[11px] font-bold text-slate-200"
          >
            {activeStep} / {safeTotal}
          </p>
        </div>

        {status !== "loading" && (
          <div className="mt-4 flex flex-col gap-2">
            {status === "error" && onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="w-full py-2 px-4 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors"
              >
                {retryLabel}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className={`w-full py-2 px-4 rounded-xl text-xs font-bold transition-colors ${
                status === "error"
                  ? "bg-rose-600 hover:bg-rose-500 text-white"
                  : "spmp-identity-btn"
              }`}
            >
              {closeLabel}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export interface GlobalDuplicateClickNoticeProps {
  visible: boolean;
  label: string;
}

export const GlobalDuplicateClickNotice: React.FC<GlobalDuplicateClickNoticeProps> = ({
  visible,
  label,
}) => {
  if (!visible) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print fixed top-4 left-1/2 -translate-x-1/2 z-[95] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-700/80 bg-[#0e1522]/95 text-slate-100 text-xs font-semibold shadow-xl pointer-events-none"
    >
      <ShieldAlert className="w-3.5 h-3.5 spmp-identity-text shrink-0" />
      <span>{label}</span>
    </div>
  );
};
