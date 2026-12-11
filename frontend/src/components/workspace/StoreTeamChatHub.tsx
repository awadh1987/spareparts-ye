import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Hash,
  MessageSquarePlus,
  Package,
  Pin,
  PinOff,
  Search,
  ShoppingCart,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import { getAuthToken } from "../../utils/authSession.ts";
import { labelStaffRole, tr } from "../../utils/formatters.ts";
import { SpmpRichChatPanel } from "../SpmpRichChatPanel.tsx";

interface StoreTeamChannelItem {
  id: string;
  storeSlug: string;
  roomId: string;
  kind: "channel" | "direct";
  nameAr: string;
  nameEn: string;
  descriptionAr: string;
  descriptionEn: string;
  messageCount: number;
  onlineCount: number;
  lastMessageAt: string;
  lastMessagePreview: string;
}

interface StoreTeamChatHubProps {
  currentStaffName: string;
}

export const StoreTeamChatHub: React.FC<StoreTeamChatHubProps> = ({
  currentStaffName,
}) => {
  const { state, lang, activeStore, activeStaffRole } = useSpmp();

  const [channels, setChannels] = useState<StoreTeamChannelItem[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState<string>("warehouse-fitment");
  const [channelQuery, setChannelQuery] = useState<string>("");
  const [createModalOpen, setCreateModalOpen] = useState<boolean>(false);
  const [newChannelKind, setNewChannelKind] = useState<"channel" | "direct">("channel");
  const [newNameAr, setNewNameAr] = useState<string>("");
  const [newNameEn, setNewNameEn] = useState<string>("");
  const [newDescAr, setNewDescAr] = useState<string>("");
  const [injectedPartTag, setInjectedPartTag] = useState<string>("");

  // Hover-reveal side navbar state (desktop) + collapsible channel sheet (mobile)
  const [channelsPinned, setChannelsPinned] = useState<boolean>(false);
  const [channelsHovered, setChannelsHovered] = useState<boolean>(false);
  const [mobileChannelsOpen, setMobileChannelsOpen] = useState<boolean>(false);
  const hoverLeaveRef = useRef<number | null>(null);

  const handleChannelsEnter = () => {
    if (hoverLeaveRef.current !== null) {
      window.clearTimeout(hoverLeaveRef.current);
      hoverLeaveRef.current = null;
    }
    setChannelsHovered(true);
  };

  const handleChannelsLeave = () => {
    if (hoverLeaveRef.current !== null) {
      window.clearTimeout(hoverLeaveRef.current);
    }
    hoverLeaveRef.current = window.setTimeout(() => {
      setChannelsHovered(false);
    }, 130);
  };

  useEffect(() => {
    return () => {
      if (hoverLeaveRef.current !== null) window.clearTimeout(hoverLeaveRef.current);
    };
  }, []);

  const storeParts = useMemo(
    () => state.parts.filter((p) => p.storeSlug === activeStore.slug),
    [state.parts, activeStore.slug]
  );

  const storeOrders = useMemo(
    () => state.orders.filter((o) => o.storeSlug === activeStore.slug),
    [state.orders, activeStore.slug]
  );

  const buildWorkspaceHeaders = useCallback(
    (json = false): Record<string, string> => {
      const headers: Record<string, string> = {
        "X-SPMP-Store-Workspace": activeStore.slug,
      };
      if (json) headers["Content-Type"] = "application/json";
      const token = getAuthToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      return headers;
    },
    [activeStore.slug]
  );

  const loadChannels = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/v1/chat/team/${encodeURIComponent(activeStore.slug)}/channels`,
        { headers: buildWorkspaceHeaders(false) }
      );
      if (!res.ok) return;
      const data = (await res.json()) as { channels?: StoreTeamChannelItem[] };
      if (Array.isArray(data.channels) && data.channels.length > 0) {
        setChannels(data.channels);
        setSelectedChannelId((prev) =>
          data.channels!.some((c) => c.id === prev) ? prev : data.channels![0].id
        );
      }
    } catch {
      // Offline fallback keeps current channels list
    }
  }, [activeStore.slug, buildWorkspaceHeaders]);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNameAr.trim()) return;
    try {
      const res = await fetch(
        `/api/v1/chat/team/${encodeURIComponent(activeStore.slug)}/channels`,
        {
          method: "POST",
          headers: buildWorkspaceHeaders(true),
          body: JSON.stringify({
            kind: newChannelKind,
            nameAr: newNameAr.trim(),
            nameEn: newNameEn.trim() || newNameAr.trim(),
            descriptionAr: newDescAr.trim() || undefined,
          }),
        }
      );
      if (!res.ok) return;
      const created = (await res.json()) as StoreTeamChannelItem;
      setChannels((prev) =>
        prev.some((c) => c.id === created.id) ? prev : [...prev, created]
      );
      setSelectedChannelId(created.id);
      setNewNameAr("");
      setNewNameEn("");
      setNewDescAr("");
      setCreateModalOpen(false);
    } catch {
      // Ignore network failure
    }
  };

  const filteredChannels = useMemo(() => {
    const q = channelQuery.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (c) =>
        c.nameAr.toLowerCase().includes(q) ||
        c.nameEn.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q)
    );
  }, [channels, channelQuery]);

  const activeChannel =
    channels.find((c) => c.id === selectedChannelId) ||
    channels[0] || {
      id: "warehouse-fitment",
      storeSlug: activeStore.slug,
      roomId: `team:${activeStore.slug}:warehouse-fitment`,
      kind: "channel" as const,
      nameAr: "المستودع والمطابقة الفنية وأرقام OEM",
      nameEn: "Warehouse & OEM Fitment Desk",
      descriptionAr: "مشاركة صور القطع بالكاميرا وجداول Excel ومخططات PDF للمطابقة",
      descriptionEn: "Camera part photos, Excel cross-references & PDF technical schematics",
      messageCount: 1,
      onlineCount: 1,
      lastMessageAt: "",
      lastMessagePreview: "",
    };

  const roleTitle = labelStaffRole(lang, activeStaffRole);
  const isChannelsExpanded = channelsPinned || channelsHovered;
  const hiddenSlideClass = lang === "ar" ? "translate-x-4" : "-translate-x-4";

  const renderChannelListBody = (onPick?: () => void) => (
    <div className="space-y-3.5 text-xs">
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3" />
        <input
          type="text"
          value={channelQuery}
          onChange={(e) => setChannelQuery(e.target.value)}
          placeholder={tr(lang, "بحث في قنوات الفريق...", "Filter team channels...")}
          className="w-full ps-8 pe-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] focus:outline-none focus:border-emerald-600"
        />
      </div>

      {/* Department Channels & Direct Threads */}
      <div className="space-y-1">
        <p className="px-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
          {tr(lang, "قنوات الأقسام والمحادثات الداخلية", "Store Channels & Direct Threads")}
        </p>
        <div className="space-y-1 max-h-64 overflow-y-auto">
          {filteredChannels.map((ch) => {
            const isSelected = ch.id === activeChannel.id;
            return (
              <button
                key={ch.id}
                type="button"
                onClick={() => {
                  setSelectedChannelId(ch.id);
                  onPick?.();
                }}
                className={`w-full px-3 py-2.5 rounded-lg text-start transition-colors space-y-0.5 ${
                  isSelected
                    ? "bg-emerald-600 text-white"
                    : "hover:bg-slate-100 dark:hover:bg-[#10241d] text-slate-800 dark:text-slate-200"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-bold truncate">
                    {ch.kind === "direct" ? (
                      <UserCheck className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <Hash className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate">{tr(lang, ch.nameAr, ch.nameEn)}</span>
                  </span>
                  <span
                    className={`font-mono text-[11px] tabular-nums shrink-0 ${
                      isSelected
                        ? "text-emerald-100"
                        : "text-slate-400 dark:text-slate-500"
                    }`}
                  >
                    {ch.messageCount}
                  </span>
                </div>
                {ch.lastMessagePreview && (
                  <p
                    className={`text-[11px] truncate ${
                      isSelected
                        ? "text-emerald-100/90"
                        : "text-slate-500 dark:text-slate-400"
                    }`}
                  >
                    {ch.lastMessagePreview}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Quick Reference Tagging into Team Chat (Orders & Spare Parts) */}
      <div className="pt-3 border-t border-slate-200 dark:border-[#1c382f] space-y-2">
        <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
          {tr(
            lang,
            "إشارة سريعة لطلب أو قطعة غيار داخل الرسالة:",
            "Quick-tag Order or Spare Part SKU in message:"
          )}
        </p>

        <div className="flex flex-wrap gap-1.5">
          {storeOrders.slice(0, 3).map((ord) => (
            <button
              key={ord.id}
              type="button"
              onClick={() => {
                setInjectedPartTag(ord.orderNumber);
                onPick?.();
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-500 font-mono text-[11px] text-slate-700 dark:text-slate-200 whitespace-nowrap"
            >
              <ShoppingCart className="w-3 h-3 text-emerald-600" />
              <span>{ord.orderNumber}</span>
            </button>
          ))}
          {storeParts.slice(0, 3).map((pt) => (
            <button
              key={pt.id}
              type="button"
              onClick={() => {
                setInjectedPartTag(pt.oemNumber || pt.sku);
                onPick?.();
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-500 font-mono text-[11px] text-slate-700 dark:text-slate-200 whitespace-nowrap"
            >
              <Package className="w-3 h-3 text-sky-600" />
              <span>{pt.sku}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  return (
    <section className="space-y-4">
      {/* Top Context Header */}
      <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-emerald-50">
            {tr(
              lang,
              `منصة محادثات فريق العمل الداخلية — ${activeStore.nameAr}`,
              `Internal Store Team Chat — ${activeStore.nameEn}`
            )}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(
              lang,
              "تواصل فوري معزول لموظفي المتجر والأقسام مع دعم كامل لملفات PDF والصور وجداول Excel والتقاط الكاميرا المباشر.",
              "Isolated real-time collaboration for store departments with PDF, photos, Excel spreadsheets, and live camera capture."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span className="text-slate-500 dark:text-slate-400">
            {tr(lang, "هويتك الحالية:", "Active Staff:")}{" "}
            <strong className="text-slate-900 dark:text-emerald-50">{currentStaffName}</strong> ·{" "}
            <span>{roleTitle}</span>
          </span>
          <button
            type="button"
            onClick={() => setCreateModalOpen(true)}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap shrink-0 transition-colors"
          >
            <MessageSquarePlus className="w-4 h-4" />
            <span>{tr(lang, "قناة أو محادثة جديدة", "New Team Channel")}</span>
          </button>
        </div>
      </div>

      {/* Mobile Collapsible Channels Bar (`< lg`) */}
      <div className="lg:hidden rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-3 space-y-3">
        <button
          type="button"
          onClick={() => setMobileChannelsOpen((v) => !v)}
          className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-slate-50 dark:bg-[#0e221c] border border-slate-200 dark:border-[#214237] flex items-center justify-between gap-2 text-xs font-bold"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            {activeChannel.kind === "direct" ? (
              <UserCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <Hash className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <span className="truncate">{tr(lang, activeChannel.nameAr, activeChannel.nameEn)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 shrink-0">
            <span>{tr(lang, `القنوات (${channels.length || 1})`, `Channels (${channels.length || 1})`)}</span>
            <ChevronDown className={`w-4 h-4 transition-transform ${mobileChannelsOpen ? "rotate-180" : ""}`} />
          </span>
        </button>

        {mobileChannelsOpen && renderChannelListBody(() => setMobileChannelsOpen(false))}
      </div>

      {/* Desktop Hover-Reveal Channels Side Navbar + Active Team Chat Stream */}
      <div className="flex flex-col lg:flex-row gap-4 items-start relative">
        {/* Desktop Channels Hover-Reveal Side Navbar (`lg:block`) */}
        <div
          className={`hidden lg:block shrink-0 relative ${
            channelsPinned ? "w-80" : "w-14"
          }`}
          onMouseEnter={handleChannelsEnter}
          onMouseLeave={handleChannelsLeave}
        >
          {/* Compact Icon Rail when unpinned */}
          {!channelsPinned && (
            <aside
              aria-label={tr(lang, "قنوات الفريق (مرر الماوس للتوسيع)", "Team Channels Rail (Hover to expand)")}
              className="w-14 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] py-3 px-1.5 flex flex-col items-center gap-1.5"
            >
              {(channels.length > 0 ? channels : [activeChannel]).map((ch) => {
                const isSelected = ch.id === activeChannel.id;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    title={tr(lang, ch.nameAr, ch.nameEn)}
                    onClick={() => setSelectedChannelId(ch.id)}
                    className={`relative w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${
                      isSelected
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#10241d]"
                    }`}
                  >
                    {ch.kind === "direct" ? (
                      <UserCheck className="w-4 h-4" />
                    ) : (
                      <Hash className="w-4 h-4" />
                    )}
                    {ch.messageCount > 0 && (
                      <span className="absolute -top-0.5 -end-0.5 min-w-4 h-4 px-1 rounded-full bg-emerald-500 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center tabular-nums">
                        {ch.messageCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </aside>
          )}

          {/* Expanded Channels Side Navbar (Reveals on mouse hover or stays open when pinned) */}
          <aside
            onMouseEnter={handleChannelsEnter}
            onMouseLeave={handleChannelsLeave}
            className={`${
              channelsPinned
                ? "relative w-80"
                : "absolute top-0 start-0 z-30 w-80 shadow-2xl"
            } rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 space-y-3 transition-all duration-150 ease-out ${
              isChannelsExpanded
                ? "translate-x-0 opacity-100 pointer-events-auto"
                : `${hiddenSlideClass} opacity-0 pointer-events-none`
            }`}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-[#1c382f] text-[11px]">
              <span className="font-semibold text-slate-500 dark:text-slate-400">
                {channelsPinned
                  ? tr(lang, "قائمة القنوات مثبتة", "Channels pinned")
                  : tr(lang, "تظهر وتختفي بحركة الماوس", "Auto-hide on mouse hover")}
              </span>
              <button
                type="button"
                onClick={() => setChannelsPinned((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-[#214237] hover:border-emerald-600 text-slate-600 dark:text-slate-300 font-semibold"
              >
                {channelsPinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                <span>{channelsPinned ? tr(lang, "إخفاء تلقائي", "Auto-Hide") : tr(lang, "تثبيت", "Pin")}</span>
              </button>
            </div>

            {renderChannelListBody()}
          </aside>
        </div>

        {/* Main Active Team Chat Stream */}
        <div className="flex-1 w-full min-w-0">
          <SpmpRichChatPanel
            lang={lang}
            kind="team"
            storeSlug={activeStore.slug}
            targetKey={activeChannel.id}
            titleAr={activeChannel.nameAr}
            titleEn={activeChannel.nameEn}
            subtitleAr={activeChannel.descriptionAr}
            subtitleEn={activeChannel.descriptionEn}
            senderSide="team"
            senderName={currentStaffName}
            senderRole={roleTitle}
            externalPartTag={injectedPartTag}
            onClearExternalPartTag={() => setInjectedPartTag("")}
            isInternalWorkspace
            messagesMaxHeightClass="max-h-[500px]"
            onMessagePosted={() => void loadChannels()}
          />
        </div>
      </div>

      {/* Create New Internal Channel / Direct Staff Thread Modal */}
      {createModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={tr(lang, "إنشاء قناة فريق داخلية", "Create Internal Team Channel")}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "إنشاء قناة أو محادثة فريق داخلية", "Create Internal Team Channel")}
              </h3>
              <button
                type="button"
                onClick={() => setCreateModalOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateChannel} className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setNewChannelKind("channel")}
                  className={`py-2 px-3 rounded-lg border font-semibold inline-flex items-center justify-center gap-1.5 ${
                    newChannelKind === "channel"
                      ? "bg-emerald-600 border-emerald-600 text-white"
                      : "border-slate-300 dark:border-[#214237]"
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>{tr(lang, "قناة قسم", "Department Channel")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setNewChannelKind("direct")}
                  className={`py-2 px-3 rounded-lg border font-semibold inline-flex items-center justify-center gap-1.5 ${
                    newChannelKind === "direct"
                      ? "bg-emerald-600 border-emerald-600 text-white"
                      : "border-slate-300 dark:border-[#214237]"
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>{tr(lang, "محادثة موظفين", "Direct Thread")}</span>
                </button>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم القناة / المحادثة (عربي) *", "Channel / Thread Title (Arabic) *")}
                </label>
                <input
                  type="text"
                  required
                  value={newNameAr}
                  onChange={(e) => setNewNameAr(e.target.value)}
                  placeholder={tr(
                    lang,
                    "مثال: جرد مستودع الفلاتر والمولدات",
                    "e.g. Generator Filters Stocktake"
                  )}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الاسم بالإنجليزية (اختياري)", "English Title (Optional)")}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={newNameEn}
                  onChange={(e) => setNewNameEn(e.target.value)}
                  placeholder="e.g. Generator Filters Audit"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511]"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "وصف مختصر", "Purpose / Topic")}
                </label>
                <input
                  type="text"
                  value={newDescAr}
                  onChange={(e) => setNewDescAr(e.target.value)}
                  placeholder={tr(
                    lang,
                    "مشاركة صور القطع بالكاميرا وجداول الجرد",
                    "Camera photos, PDF specs, and Excel sheets"
                  )}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                >
                  {tr(lang, "إنشاء وفتح المحادثة", "Create & Open")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
