import React, { useEffect, useRef, useState } from "react";
import { Pin, PinOff, X } from "lucide-react";
import type { Language } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";

export interface HoverRevealSidebarProps {
  lang: Language;
  /** Mobile drawer open state (< lg viewports) */
  mobileOpen: boolean;
  onCloseMobile: () => void;
  /** Desktop pinned state (>= lg viewports). When false, sidebar hides and appears on mouse hover. */
  pinned: boolean;
  onTogglePin: () => void;
  /** Optional compact icon rail rendered on desktop when unpinned so icons stay glanceable and trigger hover reveal */
  railContent: React.ReactNode;
  /** Full 288px (w-72) sidebar menu content */
  children: React.ReactNode;
  /** Accent styling variant ("emerald" for Store ERP, "amber" for Super-Admin) */
  variant?: "emerald" | "amber";
  className?: string;
}

/**
 * Universal Hover-Reveal & Mobile Slide-Over Side Navbar:
 * - On Desktop (>= 1024px / `lg:`):
 *   - Automatically appears when moving the mouse over the side rail or screen start edge (`onMouseEnter`),
 *     and automatically hides back when moving the mouse away (`onMouseLeave`), using compositor-only
 *     `transform` + `opacity` transitions (<= 160ms) with zero main-canvas layout shift.
 *   - Supports optional Pinning (`pinned = true`) if the operator chooses to lock it open.
 * - On Mobile & Tablet (< 1024px):
 *   - Consumes zero inline flex width so forms and tables get 100% mobile viewport width.
 *   - Opens as a touch-friendly slide-over drawer (`min-h-[44px]` hit targets) with backdrop.
 */
export const HoverRevealSidebar: React.FC<HoverRevealSidebarProps> = ({
  lang,
  mobileOpen,
  onCloseMobile,
  pinned,
  onTogglePin,
  railContent,
  children,
  variant = "emerald",
  className = "",
}) => {
  const [hovered, setHovered] = useState(false);
  const leaveTimerRef = useRef<number | null>(null);

  const clearLeaveTimer = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    clearLeaveTimer();
    setHovered(true);
  };

  const handleMouseLeave = () => {
    clearLeaveTimer();
    leaveTimerRef.current = window.setTimeout(() => {
      setHovered(false);
    }, 130);
  };

  useEffect(() => {
    return () => clearLeaveTimer();
  }, []);

  // Close mobile drawer on Escape key
  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseMobile();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const isExpandedDesktop = pinned || hovered;
  const hiddenTranslate = lang === "ar" ? "translate-x-full" : "-translate-x-full";

  const surfaceClasses =
    variant === "amber"
      ? "border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#0b121e]"
      : "border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15]";

  const pinBtnClasses = pinned
    ? "spmp-identity-border spmp-identity-soft spmp-identity-text"
    : variant === "amber"
      ? "border-slate-200 dark:border-slate-800 text-slate-500 spmp-identity-border-hover spmp-identity-text-hover"
      : "border-slate-200 dark:border-[#214237] text-slate-500 spmp-identity-border-hover spmp-identity-text-hover";

  return (
    <>
      {/* =====================================================================
          1. DESKTOP HOVER-REVEAL SIDE NAVBAR (`lg:block`)
         ===================================================================== */}
      {/* Steady layout spacer: w-14 rail when auto-hide mode is active, w-72 when pinned */}
      <div
        className={`no-print hidden lg:block shrink-0 relative select-none ${
          pinned ? "w-72" : "w-14"
        }`}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        {/* Invisible 10px start-edge hover sensor so moving mouse to the screen edge always triggers reveal */}
        {!pinned && (
          <div
            aria-hidden="true"
            onMouseEnter={handleMouseEnter}
            className="fixed inset-y-0 start-0 z-30 w-3 cursor-pointer"
          />
        )}

        {/* Compact Icon Rail (visible on desktop when unpinned) */}
        {!pinned && (
          <aside
            aria-label={tr(lang, "شريط التنقل السريع (مرر الماوس للتوسيع)", "Quick Navigation Rail (Hover to expand)")}
            onMouseEnter={handleMouseEnter}
            className={`fixed inset-y-0 start-0 z-30 w-14 border-e ${surfaceClasses} flex flex-col items-center py-3 px-1.5 overflow-y-auto`}
          >
            {railContent}
          </aside>
        )}

        {/* Full w-72 Side Navbar Panel (Slides/fades in on mouse hover or stays open when pinned) */}
        <aside
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          aria-label={tr(lang, "القائمة الجانبية الرئيسية", "Main Side Navigation")}
          className={`fixed inset-y-0 start-0 z-40 w-72 border-e ${surfaceClasses} flex flex-col justify-between transition-all duration-150 ease-out ${
            isExpandedDesktop
              ? "translate-x-0 opacity-100 pointer-events-auto"
              : `${hiddenTranslate} opacity-0 pointer-events-none`
          } ${!pinned && isExpandedDesktop ? "shadow-2xl" : ""} ${className}`}
        >
          {/* Auto-Hide / Pin Bar at top of expanded desktop sidebar */}
          <div className="px-3.5 pt-2.5 pb-1 flex items-center justify-between gap-2 text-[11px]">
            <span className="text-slate-400 dark:text-slate-500 font-medium truncate">
              {pinned
                ? tr(lang, "القائمة مثبتة", "Sidebar pinned")
                : tr(lang, "تظهر وتختفي بحركة الماوس", "Auto-hide on mouse hover")}
            </span>
            <button
              type="button"
              onClick={onTogglePin}
              title={
                pinned
                  ? tr(lang, "تفعيل الإخفاء التلقائي بالماوس", "Enable auto-hide on mouse leave")
                  : tr(lang, "تثبيت القائمة الجانبية مفتوحة", "Pin sidebar open")
              }
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border font-semibold transition-colors whitespace-nowrap shrink-0 ${pinBtnClasses}`}
            >
              {pinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
              <span>{pinned ? tr(lang, "إلغاء التثبيت", "Auto-Hide") : tr(lang, "تثبيت", "Pin")}</span>
            </button>
          </div>

          <div className="flex-1 min-h-0 flex flex-col justify-between overflow-hidden">
            {children}
          </div>
        </aside>
      </div>

      {/* =====================================================================
          2. MOBILE & TABLET SLIDE-OVER DRAWER (`lg:hidden`)
         ===================================================================== */}
      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          {/* Backdrop */}
          <div
            aria-hidden="true"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity"
          />

          {/* Slide-over drawer anchored to start-0 */}
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={tr(lang, "القائمة الجانبية", "Navigation Menu")}
            className={`relative z-10 w-72 max-w-[86vw] h-full border-e ${surfaceClasses} shadow-2xl flex flex-col justify-between overflow-hidden`}
          >
            <div className="px-3.5 pt-2.5 pb-1 flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800/70">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                {tr(lang, "قائمة التنقل", "Navigation Menu")}
              </span>
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label={tr(lang, "إغلاق القائمة", "Close Menu")}
                className="min-h-[44px] min-w-[44px] -me-2 inline-flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-0 flex flex-col justify-between overflow-hidden">
              {children}
            </div>
          </aside>
        </div>
      )}
    </>
  );
};
