import React from "react";
import { CheckCircle2, Loader2, X, XCircle } from "lucide-react";

export type ProcessingStatus = "idle" | "loading" | "success" | "error";

export interface ProcessingModalProps {
  open: boolean;
  status: ProcessingStatus;
  title: string;
  message?: string;
  onClose: () => void;
  closeLabel?: string;
}

export const ProcessingModal: React.FC<ProcessingModalProps> = ({
  open,
  status,
  title,
  message,
  onClose,
  closeLabel = "إغلاق / Close",
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-[#1f3d33] bg-white dark:bg-[#0a1a15] p-6 shadow-2xl space-y-4 text-center">
        <div className="flex justify-end">
          {status !== "loading" && (
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-emerald-200 hover:bg-slate-100 dark:hover:bg-[#122a22] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex justify-center">
          {status === "loading" && (
            <div className="w-12 h-12 rounded-full bg-emerald-50 dark:bg-emerald-950/60 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
          )}
          {status === "success" && (
            <div className="w-12 h-12 rounded-full bg-emerald-50 dark:bg-emerald-950/60 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-6 h-6" />
            </div>
          )}
          {status === "error" && (
            <div className="w-12 h-12 rounded-full bg-rose-50 dark:bg-rose-950/60 flex items-center justify-center text-rose-600 dark:text-rose-400">
              <XCircle className="w-6 h-6" />
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">{title}</h3>
          {message && (
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{message}</p>
          )}
        </div>

        {status !== "loading" && (
          <button
            type="button"
            onClick={onClose}
            className="w-full py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors"
          >
            {closeLabel}
          </button>
        )}
      </div>
    </div>
  );
};
