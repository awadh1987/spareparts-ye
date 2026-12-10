import React from "react";
import { CheckCircle2 } from "lucide-react";
import { PreviewTopBar } from "./components/PreviewTopBar.tsx";
import { SpmpProvider, useSpmp } from "./context/SpmpContext.tsx";
import { LandingShell } from "./shells/LandingShell.tsx";
import { MarketplaceAndStorefrontShell } from "./shells/MarketplaceAndStorefrontShell.tsx";
import { PlatformAdminShell } from "./shells/PlatformAdminShell.tsx";
import { StoreClientPortalShell } from "./shells/StoreClientPortalShell.tsx";
import { StoreWorkspaceShell } from "./shells/StoreWorkspaceShell.tsx";

const SpmpShellRouter: React.FC = () => {
  const { activeShell, toasts } = useSpmp();

  return (
    <div className="min-h-screen flex flex-col">
      {(import.meta.env.DEV || import.meta.env.VITE_ENABLE_PREVIEW_BAR === "true") && <PreviewTopBar />}

      <div className="flex-1">
        {activeShell === "landing" && <LandingShell />}
        {(activeShell === "marketplace" || activeShell === "storefront") && (
          <MarketplaceAndStorefrontShell />
        )}
        {activeShell === "portal" && <StoreClientPortalShell />}
        {activeShell === "workspace" && <StoreWorkspaceShell />}
        {activeShell === "admin" && <PlatformAdminShell />}
      </div>

      {/* Localized Toast Feedback Stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="no-print fixed bottom-5 end-5 z-50 flex flex-col gap-2 max-w-sm pointer-events-none"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl bg-slate-900 dark:bg-emerald-600 text-white text-xs font-semibold shadow-lg border border-slate-800 dark:border-emerald-500"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-400 dark:text-white shrink-0" />
              <span>{toast.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <SpmpProvider>
      <SpmpShellRouter />
    </SpmpProvider>
  );
};

export default App;
