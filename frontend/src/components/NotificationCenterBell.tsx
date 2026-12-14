import React, { useEffect, useMemo, useState } from "react";
import { Archive, Bell, CheckCheck, RefreshCw, X } from "lucide-react";
import type { Language, NotificationSeverity } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";

export interface NotificationFeedItem {
  id: string;
  category: string;
  severity?: NotificationSeverity | string;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string;
  targetRoute?: string;
  entityType?: string;
  entityId?: string;
  isRead: boolean;
  createdAt: string;
}

export interface NotificationQuickLink {
  id: string;
  labelAr: string;
  labelEn: string;
  badge?: number;
  icon?: React.ReactNode;
  onClick: () => void;
}

interface NotificationCenterBellProps {
  lang: Language;
  titleAr: string;
  titleEn: string;
  items: NotificationFeedItem[];
  unreadCount?: number;
  extraBadgeCount?: number;
  onRefresh?: () => Promise<void> | void;
  onMarkRead?: (id: string) => Promise<void> | void;
  onMarkAllRead?: () => Promise<void> | void;
  onArchiveRead?: () => Promise<void> | void;
  onNavigate?: (item: NotificationFeedItem) => void;
  quickLinks?: NotificationQuickLink[];
  pollIntervalMs?: number;
  buttonClassName?: string;
  showCountInline?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const CATEGORY_LABELS: Record<string, { ar: string; en: string }> = {
  all: { ar: "الكل", en: "All" },
  order: { ar: "الطلبات", en: "Orders" },
  orders: { ar: "الطلبات", en: "Orders" },
  rfq: { ar: "التسعير", en: "RFQs" },
  payment: { ar: "المدفوعات", en: "Payments" },
  payments: { ar: "المدفوعات", en: "Payments" },
  stock: { ar: "المخزون", en: "Stock" },
  procurement: { ar: "المشتريات", en: "Procurement" },
  accounting: { ar: "المحاسبة", en: "Accounting" },
  governance: { ar: "الحوكمة", en: "Governance" },
  dispatch: { ar: "الشحن", en: "Dispatch" },
};

function normalizeCatKey(raw: string): string {
  const c = (raw || "").toLowerCase();
  if (c === "orders") return "order";
  if (c === "payments") return "payment";
  return c || "governance";
}

function severityDotClass(severity?: string): string {
  switch ((severity || "").toLowerCase()) {
    case "critical":
      return "bg-rose-500";
    case "warning":
      return "bg-amber-500";
    case "success":
      return "bg-emerald-500";
    default:
      return "bg-sky-500";
  }
}

export const NotificationCenterBell: React.FC<NotificationCenterBellProps> = ({
  lang,
  titleAr,
  titleEn,
  items,
  unreadCount,
  extraBadgeCount = 0,
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onArchiveRead,
  onNavigate,
  quickLinks,
  pollIntervalMs = 30000,
  buttonClassName,
  showCountInline = false,
  open: controlledOpen,
  onOpenChange,
}) => {
  const [internalOpen, setInternalOpen] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [refreshing, setRefreshing] = useState(false);

  const isOpen = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const computedUnread = useMemo(
    () => (typeof unreadCount === "number" ? unreadCount : items.filter((n) => !n.isRead).length),
    [items, unreadCount]
  );
  const totalBadge = computedUnread + Math.max(0, extraBadgeCount);
  const hasReadItems = useMemo(() => items.some((n) => n.isRead), [items]);

  // Visibility-aware background polling + mutation-triggered refresh events.
  useEffect(() => {
    if (!onRefresh) return;
    const runRefresh = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void onRefresh();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void onRefresh();
    };
    const onMutationEvent = () => {
      void onRefresh();
    };
    const timer = window.setInterval(runRefresh, pollIntervalMs);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("spmp-notifications-refresh", onMutationEvent);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("spmp-notifications-refresh", onMutationEvent);
    };
  }, [onRefresh, pollIntervalMs]);

  useEffect(() => {
    if (isOpen && onRefresh) void onRefresh();
  }, [isOpen, onRefresh]);

  const categories = useMemo(() => {
    const seen = new Set<string>(["all"]);
    for (const item of items) seen.add(normalizeCatKey(item.category));
    return Array.from(seen);
  }, [items]);

  const filteredItems = useMemo(() => {
    if (categoryFilter === "all") return items;
    return items.filter((item) => normalizeCatKey(item.category) === categoryFilter);
  }, [items, categoryFilter]);

  const handleManualRefresh = async () => {
    if (!onRefresh) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(!isOpen)}
        title={tr(lang, titleAr, titleEn)}
        className={
          buttonClassName ||
          "relative inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-xs font-medium transition-colors shrink-0"
        }
      >
        <Bell className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
        {showCountInline ? (
          <span className="font-mono tabular-nums">{totalBadge}</span>
        ) : (
          totalBadge > 0 && (
            <span className="absolute -top-1 -end-1 min-w-4 h-4 px-1 rounded-full bg-emerald-600 text-white font-mono text-[10px] font-bold flex items-center justify-center tabular-nums">
              {totalBadge}
            </span>
          )
        )}
      </button>

      {isOpen && (
        <div className="absolute end-0 mt-2 w-80 sm:w-96 max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] shadow-2xl p-3.5 space-y-2.5 text-xs z-50">
          <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-[#1c382f]">
            <span className="font-bold text-slate-900 dark:text-emerald-50">
              {tr(lang, titleAr, titleEn)} ({computedUnread})
            </span>
            <div className="flex items-center gap-1.5">
              {onRefresh && (
                <button
                  type="button"
                  onClick={() => void handleManualRefresh()}
                  title={tr(lang, "تحديث", "Refresh")}
                  className="p-1 rounded text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {quickLinks && quickLinks.length > 0 && (
            <div className="space-y-1 pb-2 border-b border-slate-200 dark:border-[#1c382f]">
              {quickLinks.map((ql) => (
                <button
                  key={ql.id}
                  type="button"
                  onClick={() => {
                    ql.onClick();
                    setOpen(false);
                  }}
                  className="w-full text-start p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-[#112820] flex items-center justify-between gap-2"
                >
                  <span className="truncate">{tr(lang, ql.labelAr, ql.labelEn)}</span>
                  {typeof ql.badge === "number" ? (
                    <strong className="font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {ql.badge}
                    </strong>
                  ) : (
                    ql.icon
                  )}
                </button>
              ))}
            </div>
          )}

          {categories.length > 2 && (
            <div className="flex flex-wrap gap-1">
              {categories.map((cat) => {
                const lbl = CATEGORY_LABELS[cat] || { ar: cat, en: cat };
                const active = categoryFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold transition-colors ${
                      active
                        ? "bg-emerald-600 text-white"
                        : "bg-slate-100 dark:bg-[#112820] text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-[#18352b]"
                    }`}
                  >
                    {tr(lang, lbl.ar, lbl.en)}
                  </button>
                );
              })}
            </div>
          )}

          {(computedUnread > 0 || (onArchiveRead && hasReadItems)) && (
            <div className="flex items-center justify-between gap-2 px-0.5 text-[11px]">
              {computedUnread > 0 && onMarkAllRead ? (
                <button
                  type="button"
                  onClick={() => void onMarkAllRead()}
                  className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>{tr(lang, "قراءة الكل", "Mark all read")}</span>
                </button>
              ) : (
                <span />
              )}
              {onArchiveRead && hasReadItems && (
                <button
                  type="button"
                  onClick={() => void onArchiveRead()}
                  className="inline-flex items-center gap-1 font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  <Archive className="w-3 h-3" />
                  <span>{tr(lang, "أرشفة المقروء", "Archive read")}</span>
                </button>
              )}
            </div>
          )}

          <div className="max-h-64 overflow-y-auto divide-y divide-slate-200/80 dark:divide-[#1c382f] rounded-lg border border-slate-200/80 dark:border-[#1c382f]">
            {filteredItems.length === 0 ? (
              <p className="p-4 text-center text-[11px] text-slate-500">
                {tr(lang, "لا توجد تنبيهات مسجلة.", "No notifications to display.")}
              </p>
            ) : (
              filteredItems.slice(0, 20).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (!item.isRead && onMarkRead) void onMarkRead(item.id);
                    if (onNavigate) {
                      onNavigate(item);
                      setOpen(false);
                    }
                  }}
                  className={`w-full text-start p-2.5 space-y-0.5 transition-colors ${
                    !item.isRead
                      ? "bg-emerald-50/50 dark:bg-emerald-950/25 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                      : "hover:bg-slate-50 dark:hover:bg-[#112820]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-emerald-50 flex items-center gap-1.5 min-w-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          item.isRead ? "bg-slate-300 dark:bg-slate-600" : severityDotClass(item.severity)
                        }`}
                      />
                      <span className="truncate">{tr(lang, item.titleAr, item.titleEn)}</span>
                    </span>
                    <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                      {(item.createdAt || "").slice(0, 10)}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2">
                    {tr(lang, item.bodyAr, item.bodyEn)}
                  </p>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
