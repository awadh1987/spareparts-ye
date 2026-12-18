import React, { Suspense, useEffect, useState } from "react";
import { CheckCircle2, CloudOff } from "lucide-react";
import { StandardGlobalLoginShell } from "./components/AuthSignInCard.tsx";
import { BilingualSuspenseFallback } from "./components/BilingualSuspenseFallback.tsx";
import {
  GlobalDuplicateClickNotice,
  ProcessingModal,
} from "./components/ProcessingModal.tsx";
import { StandaloneOfflineAndNativeAppsHub } from "./components/UniversalOperationsKit.tsx";
import { SlideMotionProvider } from "./components/SlideMotion.tsx";
import { SparePartsAiConciergeWidget } from "./components/SparePartsAiConciergeWidget.tsx";
import { SpmpProvider, useSpmp } from "./context/SpmpContext.tsx";
import { IsolatedStoreHubShell } from "./shells/IsolatedStoreHubShell.tsx";
import { LandingShell } from "./shells/LandingShell.tsx";
import { StoreErpLoginShell } from "./shells/StoreErpLoginShell.tsx";
import { recordBlockedDuplicateClick } from "./utils/concurrencyGuard.ts";
import { tr } from "./utils/formatters.ts";
import { DynamicBrowserBrandingSync } from "./utils/storeBranding.tsx";

const MarketplaceAndStorefrontShell = React.lazy(() =>
  import("./shells/MarketplaceAndStorefrontShell.tsx").then((m) => ({
    default: m.MarketplaceAndStorefrontShell,
  }))
);
const PlatformAdminShell = React.lazy(() =>
  import("./shells/PlatformAdminShell.tsx").then((m) => ({
    default: m.PlatformAdminShell,
  }))
);
const StoreClientPortalShell = React.lazy(() =>
  import("./shells/StoreClientPortalShell.tsx").then((m) => ({
    default: m.StoreClientPortalShell,
  }))
);
const StoreWorkspaceShell = React.lazy(() =>
  import("./shells/StoreWorkspaceShell.tsx").then((m) => ({
    default: m.StoreWorkspaceShell,
  }))
);

const SpmpShellRouter: React.FC = () => {
  const {
    activeShell,
    toasts,
    lang,
    localDbTelemetry,
    setOfflineArchModalOpen,
    globalProcessing,
    dismissProcessingFeedback,
  } = useSpmp();
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);
  const [duplicateNoticeOpen, setDuplicateNoticeOpen] = useState(false);

  // Listen for Google Maps Platform Demo Key quota exhaustion events
  useEffect(() => {
    const handleQuota = () => setGmpQuotaExceeded(true);
    window.addEventListener("gmp-quota-exceeded", handleQuota);
    return () => window.removeEventListener("gmp-quota-exceeded", handleQuota);
  }, []);

  // Platform-wide Double-Click & Duplicate-Form-Submit Interceptor (Capture Phase)
  useEffect(() => {
    let noticeTimer = 0;
    const flashDuplicateBlocked = (label?: string) => {
      recordBlockedDuplicateClick(label);
      setDuplicateNoticeOpen(true);
      if (noticeTimer) window.clearTimeout(noticeTimer);
      noticeTimer = window.setTimeout(() => {
        setDuplicateNoticeOpen(false);
      }, 1500);
    };

    const onFormSubmitCapture = (ev: SubmitEvent) => {
      const form = ev.target as HTMLFormElement | null;
      if (!form || !(form instanceof HTMLFormElement)) return;
      const now = Date.now();
      const lockedUntil = Number(form.dataset.spmpSubmitLockUntil || "0");
      if (lockedUntil > now) {
        ev.preventDefault();
        ev.stopPropagation();
        flashDuplicateBlocked(form.getAttribute("aria-label") || "form-submit");
        return;
      }
      form.dataset.spmpSubmitLockUntil = String(now + 850);
    };

    const onButtonClickCapture = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      const btn = target?.closest<HTMLButtonElement>("button");
      if (!btn || btn.disabled) return;

      // Only guard submit buttons and primary mutation CTAs; never block quantity +/- steppers, tabs, radios, or toggles
      const role = btn.getAttribute("role");
      if (
        role === "tab" ||
        role === "radio" ||
        role === "switch" ||
        role === "option" ||
        btn.dataset.spmpAllowRapid === "true"
      ) {
        return;
      }

      const isSubmit = btn.type === "submit";
      const cls = btn.className || "";
      const isPrimaryMutationCta =
        isSubmit ||
        cls.includes("spmp-identity-btn") ||
        cls.includes("bg-emerald-600") ||
        cls.includes("bg-rose-600") ||
        cls.includes("bg-amber-500");

      if (!isPrimaryMutationCta) return;

      const text = (btn.textContent || "").trim();
      // Skip tiny +/- quantity stepper buttons
      if (text === "+" || text === "-" || text.length === 0) return;

      const now = Date.now();
      const lockedUntil = Number(btn.dataset.spmpClickLockUntil || "0");
      if (lockedUntil > now) {
        ev.preventDefault();
        ev.stopPropagation();
        flashDuplicateBlocked(text.slice(0, 40));
        return;
      }
      btn.dataset.spmpClickLockUntil = String(now + 650);
    };

    document.addEventListener("submit", onFormSubmitCapture, true);
    document.addEventListener("click", onButtonClickCapture, true);
    return () => {
      document.removeEventListener("submit", onFormSubmitCapture, true);
      document.removeEventListener("click", onButtonClickCapture, true);
      if (noticeTimer) window.clearTimeout(noticeTimer);
    };
  }, []);

  // Lightweight cursor-reactive spotlight variables (--spmp-mx, --spmp-my) for lightable hover cards
  useEffect(() => {
    let rafId = 0;
    const onPointerMove = (ev: PointerEvent) => {
      if (rafId) return;
      const clientX = ev.clientX;
      const clientY = ev.clientY;
      const target = ev.target as HTMLElement | null;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const card = target?.closest<HTMLElement>(
          ".spmp-card, section.rounded-xl, div.rounded-2xl.border, div.rounded-xl.border"
        );
        if (!card) return;
        const rect = card.getBoundingClientRect();
        card.style.setProperty("--spmp-mx", `${Math.round(clientX - rect.left)}px`);
        card.style.setProperty("--spmp-my", `${Math.round(clientY - rect.top)}px`);
      });
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div className="min-h-screen flex flex-col overflow-x-clip">
      <DynamicBrowserBrandingSync />

      {/* Global Branded 12-Spoke Identity Processing & Navigation Cycle Window */}
      <ProcessingModal
        open={globalProcessing.open}
        status={globalProcessing.status}
        title={globalProcessing.title}
        subtitle={globalProcessing.subtitle}
        brandDomain={globalProcessing.brandDomain}
        brandName={globalProcessing.brandName}
        brandLogoUrl={globalProcessing.brandLogoUrl}
        accentHex={globalProcessing.accentHex}
        step={globalProcessing.step}
        totalSteps={globalProcessing.totalSteps}
        onClose={dismissProcessingFeedback}
        closeLabel={tr(lang, "إغلاق", "Close")}
      />

      {/* Non-intrusive Duplicate Click Blocked Notice */}
      <GlobalDuplicateClickNotice
        visible={duplicateNoticeOpen}
        label={tr(
          lang,
          "العملية قيد التنفيذ — تم منع النقر المزدوج وتكرار الإرسال",
          "Action in progress — duplicate click prevented"
        )}
      />

      {gmpQuotaExceeded && (
        <div className="no-print bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{" "}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{" "}
            for instructions to update your account.
          </span>
        </div>
      )}

      <div className="flex-1">
        {activeShell === "landing" && <LandingShell />}
        {activeShell === "global_login" && <StandardGlobalLoginShell scope="global" />}
        {activeShell === "hub" && <IsolatedStoreHubShell />}
        {activeShell === "store_login" && <StoreErpLoginShell />}
        {(activeShell === "marketplace" ||
          activeShell === "storefront" ||
          activeShell === "portal" ||
          activeShell === "workspace" ||
          activeShell === "admin") && (
          <Suspense fallback={<BilingualSuspenseFallback lang={lang} />}>
            {(activeShell === "marketplace" || activeShell === "storefront") && (
              <MarketplaceAndStorefrontShell />
            )}
            {activeShell === "portal" && <StoreClientPortalShell />}
            {activeShell === "workspace" && <StoreWorkspaceShell />}
            {activeShell === "admin" && <PlatformAdminShell />}
          </Suspense>
        )}
      </div>

      {/* Global Standalone Local IndexedDB, Offline Sync & Native APK/EXE Modal */}
      <StandaloneOfflineAndNativeAppsHub />

      {/* Non-Intrusive Offline Mode Indicator */}
      {!localDbTelemetry.effectiveOnline && (
        <button
          type="button"
          onClick={() => setOfflineArchModalOpen(true)}
          className="no-print fixed bottom-4 start-3 sm:start-5 z-40 max-w-[calc(100vw-1.5rem)] inline-flex items-center gap-2 rounded-xl bg-amber-600 hover:bg-amber-700 px-3.5 py-2 text-xs font-bold text-white shadow-lg"
        >
          <CloudOff className="w-4 h-4 shrink-0" />
          <span className="truncate">
            {tr(
              lang,
              `وضع العمل بدون إنترنت (IndexedDB نشط · ${localDbTelemetry.queuedCount} بالانتظار)`,
              `Offline Mode Active (Local IndexedDB · ${localDbTelemetry.queuedCount} queued)`
            )}
          </span>
        </button>
      )}

      {/* Localized Toast Feedback Stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="no-print fixed bottom-4 end-3 sm:end-5 z-50 flex flex-col gap-2 max-w-[calc(100vw-1.5rem)] sm:max-w-sm pointer-events-none"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-xs font-semibold shadow-lg border border-slate-700"
            >
              <CheckCircle2 className="w-4 h-4 spmp-identity-text shrink-0" />
              <span className="break-words">{toast.text}</span>
            </div>
          ))}
        </div>
      )}

      <SparePartsAiConciergeWidget uiLang={lang === "en" ? "en" : "ar"} />
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <SlideMotionProvider>
      <SpmpProvider>
        <SpmpShellRouter />
      </SpmpProvider>
    </SlideMotionProvider>
  );
};

export default App;
