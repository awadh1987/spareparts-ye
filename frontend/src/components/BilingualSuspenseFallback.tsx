import React from "react";
import type { Language } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";

interface BilingualSuspenseFallbackProps {
  lang: Language;
  compact?: boolean;
}

export const BilingualSuspenseFallback: React.FC<BilingualSuspenseFallbackProps> = ({
  lang,
  compact = false,
}) => {
  const isRtl = lang === "ar";
  return (
    <div
      dir={isRtl ? "rtl" : "ltr"}
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={
        compact
          ? "w-full py-12 px-4 flex items-center justify-center"
          : "min-h-[60vh] w-full py-16 px-4 flex items-center justify-center"
      }
    >
      <div className="inline-flex items-center gap-3 rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white/95 dark:bg-[#0b1b16]/95 px-5 py-3.5 shadow-sm">
        <span
          aria-hidden="true"
          className="h-5 w-5 shrink-0 rounded-full border-2 border-emerald-600/30 border-t-emerald-600 animate-spin"
        />
        <div className="text-start">
          <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-emerald-50">
            {tr(lang, "جارٍ تحميل الواجهة...", "Loading view...")}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {tr(
              lang,
              "تحميل فوري خفيف للشبكات المحدودة · On-demand chunk",
              "Low-bandwidth on-demand load · تحميل خفيف عند الطلب"
            )}
          </p>
        </div>
      </div>
    </div>
  );
};
