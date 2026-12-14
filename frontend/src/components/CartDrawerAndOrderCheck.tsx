import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  MessageSquare,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import { useSpmp } from "../context/SpmpContext.tsx";
import type { OrderRecord } from "../types/spmp.ts";
import {
  formatDateDdMmYyyy,
  formatMoney,
  labelOrderStatus,
  labelTripStatus,
  normalizePartCode,
  tr,
} from "../utils/formatters.ts";
import { PartSchematicSvg } from "./PartSchematicSvg.tsx";
import { SpmpRichChatPanel } from "./SpmpRichChatPanel.tsx";
import { asAppNotification } from "../api/liveState.ts";
import type { AppNotification } from "../types/spmp.ts";

interface CartDrawerProps {
  storeSlugContext?: string;
}

export const CartDrawer: React.FC<CartDrawerProps> = ({ storeSlugContext }) => {
  const fitmentGate = useCheckoutFitmentGate([]);
  const {
    state,
    lang,
    cart,
    cartDrawerOpen,
    setCartDrawerOpen,
    updateCartQty,
    clearStoreCart,
    placeOrderFromCart,
    activeStoreSlug,
  } = useSpmp();

  const distinctCartStores = useMemo(() => {
    const slugs = Array.from(new Set(cart.map((c) => c.storeSlug)));
    return slugs;
  }, [cart]);

  const [selectedCartStore, setSelectedCartStore] = useState<string>("");
  const effectiveStoreSlug =
    storeSlugContext ||
    (selectedCartStore && distinctCartStores.includes(selectedCartStore)
      ? selectedCartStore
      : distinctCartStores[0] || activeStoreSlug);

  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerCity, setCustomerCity] = useState("");
  const [notes, setNotes] = useState("");
  const [confirmedOrder, setConfirmedOrder] = useState<OrderRecord | null>(null);
  const [confirmedChatOpen, setConfirmedChatOpen] = useState<boolean>(false);

  if (!cartDrawerOpen) return null;

  const targetStore = state.stores.find((s) => s.slug === effectiveStoreSlug) || state.stores[0];
  const storeItems = cart
    .filter((c) => c.storeSlug === effectiveStoreSlug)
    .map((c) => {
      const part = state.parts.find((p) => p.id === c.partId);
      return part ? { part, quantity: c.quantity } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const subtotal = storeItems.reduce((sum, item) => sum + item.part.unitPrice * item.quantity, 0);
  const currency = targetStore?.defaultCurrency || "YER";

  const handleCheckout = (e: React.FormEvent) => {
    e.preventDefault();
    const created = placeOrderFromCart({
      storeSlug: effectiveStoreSlug,
      customerName:
        customerName.trim() || tr(lang, "ورشة النخبة الهندسية", "Al-Nukhba Engineering Workshop"),
      customerPhone: customerPhone.trim() || "+967 771 450 900",
      customerCity:
        customerCity.trim() ||
        (targetStore ? tr(lang, targetStore.cityAr, targetStore.cityEn) : "Sana'a"),
      notes,
    });
    if (created) {
      setConfirmedOrder(created);
      setCartDrawerOpen(true);
      setNotes("");
    }
  };

  const unverifiedFitmentLines = fitmentGate.lineStates.filter(
    (l) => l.classification !== "VERIFIED_FIT"
  );
  const showFitmentBanner = unverifiedFitmentLines.length > 0 || Boolean(fitmentGate.lastOrder);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr(lang, "سلة طلبات المتجر", "Store Order Cart")}
        className="w-full max-w-lg h-full bg-white dark:bg-[#0b1b16] border-s border-slate-200 dark:border-[#1c382f] flex flex-col justify-between overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-[#1c382f] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShoppingBag className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50 truncate">
                {tr(lang, "سلة طلبات المتجر", "Store Cart & Checkout")}
              </h2>
              {targetStore && (
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {tr(lang, targetStore.nameAr, targetStore.nameEn)} · {currency}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setConfirmedOrder(null);
              setCartDrawerOpen(false);
            }}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#132c24] transition-colors"
            aria-label={tr(lang, "إغلاق", "Close")}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Multi-store cart selector when opened from Standalone Marketplace */}
        {!storeSlugContext && distinctCartStores.length > 1 && !confirmedOrder && (
          <div className="px-4 sm:px-6 py-2.5 bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] flex items-center gap-2 overflow-x-auto">
            <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {tr(lang, "سلة المتجر:", "Store Basket:")}
            </span>
            {distinctCartStores.map((slug) => {
              const st = state.stores.find((s) => s.slug === slug);
              const count = cart
                .filter((c) => c.storeSlug === slug)
                .reduce((acc, c) => acc + c.quantity, 0);
              return (
                <button
                  key={slug}
                  type="button"
                  onClick={() => setSelectedCartStore(slug)}
                  className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                    effectiveStoreSlug === slug
                      ? "bg-emerald-600 text-white"
                      : "bg-white dark:bg-[#132c24] text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-[#214237]"
                  }`}
                >
                  {st ? tr(lang, st.nameAr, st.nameEn) : slug} ({count})
                </button>
              );
            })}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 space-y-5">
          <section
            data-testid="spmp-checkout-fitment-live-panel"
            className={showFitmentBanner ? "rounded-lg border border-amber-300/60 p-3 space-y-2" : "hidden"}
          >
            {unverifiedFitmentLines.map((line) => (
              <label key={line.lineId} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={line.acknowledged}
                  onChange={(e) => fitmentGate.acknowledgeLine(line.lineId, e.target.checked)}
                />
                <span>
                  Acknowledge <bdi dir="ltr">{line.lineId}</bdi> ({line.classification})
                </span>
              </label>
            ))}
            {fitmentGate.lastOrder && (
              <PartialFulfillmentBanner
                compositeStatus={
                  (fitmentGate.lastOrder as unknown as {
                    compositeStatus?: string;
                    composite_status?: string;
                  })?.compositeStatus ??
                  (fitmentGate.lastOrder as unknown as {
                    composite_status?: string;
                  })?.composite_status
                }
              />
            )}
          </section>
          {confirmedOrder ? (
            <div className="p-5 rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/30 space-y-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, "تم تسجيل الطلب وإرساله للمتجر", "Order Confirmed & Sent to Store")}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {tr(
                      lang,
                      "احفظ رقم الطلب التالي لمتابعة حالة التجهيز أو إرفاق إشعار السداد عبر بوابة عملاء المتجر.",
                      "Save this order code to check fulfillment progress or attach payment proof in the Store Client Portal."
                    )}
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-lg bg-white dark:bg-[#0d1f1a] border border-slate-200 dark:border-[#1c382f] space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    {tr(lang, "رقم الطلب:", "Order Code:")}
                  </span>
                  <span className="font-mono font-bold text-sm text-emerald-700 dark:text-emerald-400 tabular-nums">
                    {confirmedOrder.orderNumber}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    {tr(lang, "الحالة الحالية:", "Current Status:")}
                  </span>
                  <span className="font-medium text-slate-900 dark:text-emerald-50">
                    {labelOrderStatus(lang, confirmedOrder.status)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    {tr(lang, "إجمالي الفاتورة:", "Total Amount:")}
                  </span>
                  <span className="font-mono font-semibold text-slate-900 dark:text-emerald-50 tabular-nums">
                    {formatMoney(confirmedOrder.totalAmount, confirmedOrder.currency)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setConfirmedChatOpen((v) => !v)}
                className="w-full py-2.5 px-4 rounded-lg border border-emerald-600 bg-white dark:bg-[#0b1b16] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-[#10261f] text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <MessageSquare className="w-4 h-4" />
                <span>
                  {confirmedChatOpen
                    ? tr(lang, "إخفاء محادثة الطلب والمرفقات", "Hide Request Chat")
                    : tr(
                        lang,
                        "فتح محادثة الطلب وإرفاق صور / PDF / Excel / كاميرا",
                        "Open Request Chat (PDF / Photos / Excel / Camera)"
                      )}
                </span>
              </button>

              {confirmedChatOpen && (
                <SpmpRichChatPanel
                  lang={lang}
                  kind="request"
                  storeSlug={confirmedOrder.storeSlug}
                  targetKey={confirmedOrder.orderNumber}
                  titleAr="محادثة طلب قطع الغيار والمرفقات الفنية"
                  titleEn="Spare Part Request Chat & Technical Files"
                  subtitleAr="تواصل مباشر مع مبيعات ومستودع المتجر"
                  subtitleEn="Direct thread with store sales & fitment desk"
                  senderSide="client"
                  senderName={confirmedOrder.customerName}
                  senderRole={tr(lang, "طالب القطعة / المشتري", "Buyer / Requestor")}
                  messagesMaxHeightClass="max-h-64"
                />
              )}

              <button
                type="button"
                onClick={() => {
                  setConfirmedChatOpen(false);
                  setConfirmedOrder(null);
                  setCartDrawerOpen(false);
                }}
                className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors"
              >
                {tr(lang, "متابعة التصفح", "Continue Browsing")}
              </button>
            </div>
          ) : storeItems.length === 0 ? (
            <div className="py-16 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                {tr(lang, "سلة هذا المتجر فارغة حالياً", "No parts in this store's cart")}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {tr(
                  lang,
                  "أضف قطع الغيار أو الفلاتر من الكتالوج لإرسال طلب حجز مخزون مباشر.",
                  "Add spare parts from the catalog to submit a direct stock reservation order."
                )}
              </p>
            </div>
          ) : (
            <>
              <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl overflow-hidden">
                {storeItems.map(({ part, quantity }) => (
                  <div
                    key={part.id}
                    className="p-3.5 bg-white dark:bg-[#0e221c] flex items-center gap-3.5"
                  >
                    <PartSchematicSvg
                      kind={part.schematic}
                      customImageUrl={part.customImageUrl}
                      className="w-16 h-14 rounded-lg shrink-0 border border-slate-200 dark:border-[#214237]"
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-emerald-50 truncate">
                        {tr(lang, part.nameAr, part.nameEn)}
                      </p>
                      <p className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums truncate">
                        {part.sku} · OEM {part.oemNumber}
                      </p>
                      <p className="text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1">
                        {formatMoney(part.unitPrice * quantity, part.currency)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateCartQty(part.id, quantity - 1)}
                        className="p-1.5 rounded-md border border-slate-200 dark:border-[#214237] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#15332a]"
                        aria-label={tr(lang, "إنقاص الكمية", "Decrease quantity")}
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-7 text-center font-mono text-xs font-semibold tabular-nums">
                        {quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(part.id, quantity + 1)}
                        className="p-1.5 rounded-md border border-slate-200 dark:border-[#214237] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#15332a]"
                        aria-label={tr(lang, "زيادة الكمية", "Increase quantity")}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => clearStoreCart(effectiveStoreSlug)}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{tr(lang, "إفراغ سلة المتجر", "Clear Store Cart")}</span>
                </button>
                <div className="font-mono font-bold text-sm text-slate-900 dark:text-emerald-50 tabular-nums">
                  {tr(lang, "الإجمالي:", "Subtotal:")} {formatMoney(subtotal, currency)}
                </div>
              </div>

              {/* Buyer verification form */}
              <form onSubmit={handleCheckout} className="space-y-3 pt-2 border-t border-slate-200 dark:border-[#1c382f]">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {tr(lang, "بيانات العميل / الورشة لتأكيد الحجز", "Buyer / Workshop Verification")}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder={tr(lang, "اسم العميل أو الورشة *", "Buyer or Workshop Name *")}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d1f1a] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
                  />
                  <input
                    type="text"
                    required
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder={tr(lang, "رقم الهاتف / واتساب *", "Phone / WhatsApp *")}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d1f1a] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <input
                  type="text"
                  value={customerCity}
                  onChange={(e) => setCustomerCity(e.target.value)}
                  placeholder={tr(lang, "المدينة / عنوان التوصيل", "City / Delivery Address")}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d1f1a] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
                />
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={tr(
                    lang,
                    "ملاحظات رقم الشاصي VIN أو طريقة السداد المفضلة (الكريمي، جوالي، نقداً...)",
                    "Optional VIN fitment check or preferred settlement method (Kuraimi, Jawali, Cash...)"
                  )}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0d1f1a] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
                />
                <button
                  type="submit"
                  className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors"
                >
                  {tr(lang, "إرسال الطلب وحجز القطع", "Submit Order & Request Stock Hold")}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

interface OrderStatusModalProps {
  open: boolean;
  onClose: () => void;
  storeSlugFilter?: string;
}

export const OrderStatusLookupModal: React.FC<OrderStatusModalProps> = ({
  open,
  onClose,
  storeSlugFilter,
}) => {
  const { state, lang } = useSpmp();
  const sampleOrders = useMemo(
    () =>
      storeSlugFilter
        ? state.orders.filter((o) => o.storeSlug === storeSlugFilter)
        : state.orders,
    [state.orders, storeSlugFilter]
  );

  const [query, setQuery] = useState<string>(sampleOrders[0]?.orderNumber || "");
  const [requestChatOpen, setRequestChatOpen] = useState<boolean>(true);
  const [remoteOrderNotifs, setRemoteOrderNotifs] = useState<AppNotification[]>([]);

  const normalizedQuery = normalizePartCode(query);
  const matchedOrder =
    sampleOrders.find((o) => normalizePartCode(o.orderNumber) === normalizedQuery) ||
    state.orders.find((o) => normalizePartCode(o.orderNumber) === normalizedQuery);

  const matchedStore = matchedOrder
    ? state.stores.find((s) => s.slug === matchedOrder.storeSlug)
    : null;

  useEffect(() => {
    if (!open || !matchedOrder) {
      setRemoteOrderNotifs([]);
      return;
    }
    const token = (matchedOrder as { accessToken?: string }).accessToken;
    if (!token) {
      setRemoteOrderNotifs([]);
      return;
    }
    let active = true;
    fetch(`/api/v1/public/portal/orders/${encodeURIComponent(matchedOrder.id)}/notifications?limit=20`, {
      headers: {
        "X-Tenant-Slug": matchedOrder.storeSlug,
        "X-Portal-Access-Token": token,
      },
    })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        if (active && Array.isArray(rows)) {
          setRemoteOrderNotifs(
            rows.map((row) => asAppNotification(row as Record<string, unknown>, matchedOrder.storeSlug))
          );
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open, matchedOrder]);

  const orderNotifications = useMemo(() => {
    if (!matchedOrder) return [];
    const localMatches = state.notifications.filter(
      (n) =>
        n.storeSlug === matchedOrder.storeSlug &&
        (n.entityId === matchedOrder.id ||
          n.detailAr.includes(matchedOrder.orderNumber) ||
          n.detailEn.includes(matchedOrder.orderNumber))
    );
    const seen = new Set<string>();
    return [...remoteOrderNotifs, ...localMatches].filter((n) => {
      if (seen.has(n.id)) return false;
      seen.add(n.id);
      return true;
    });
  }, [matchedOrder, remoteOrderNotifs, state.notifications]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr(lang, "فحص حالة طلب قطع الغيار", "Check Order Status")}
        className="w-full max-w-2xl rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 my-6 max-h-[92vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
              {tr(lang, "استعلام حالة الطلب برقم المرجع", "Order Status Verification")}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "أدخل رقم الطلب لمتابعة حالة الحجز والتجهيز دون الحاجة لدخول لوحة الموظفين.",
                "Enter your order code to verify stock reservation and dispatch stage."
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute top-2.5 start-3" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr(lang, "أدخل رقم الطلب...", "Enter order number...")}
              className="w-full ps-9 pe-3 py-2 text-sm font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <span>{tr(lang, "أرقام نموذجية:", "Sample codes:")}</span>
            {sampleOrders.slice(0, 3).map((ord) => (
              <button
                key={ord.id}
                type="button"
                onClick={() => setQuery(ord.orderNumber)}
                className="font-mono text-emerald-700 dark:text-emerald-400 hover:underline px-1"
              >
                {ord.orderNumber}
              </button>
            ))}
          </div>
        </div>

        {matchedOrder ? (
          <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#1c382f] pb-2.5">
              <div>
                <p className="font-mono font-bold text-sm text-slate-900 dark:text-emerald-50 tabular-nums">
                  {matchedOrder.orderNumber}
                </p>
                <p className="text-slate-500 dark:text-slate-400">
                  {matchedStore ? tr(lang, matchedStore.nameAr, matchedStore.nameEn) : matchedOrder.storeSlug} ·{" "}
                  {formatDateDdMmYyyy(matchedOrder.createdAt)}
                </p>
              </div>
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                {labelOrderStatus(lang, matchedOrder.status)}
              </span>
            </div>

            {matchedOrder.podStatus && (
              <div className="p-2.5 rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-white dark:bg-[#0b1b16] space-y-0.5">
                <div className="flex items-center justify-between font-semibold text-emerald-700 dark:text-emerald-400">
                  <span>{labelTripStatus(lang, matchedOrder.podStatus)}</span>
                  {matchedOrder.podUpdatedAt && (
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {matchedOrder.podUpdatedAt}
                    </span>
                  )}
                </div>
                {matchedOrder.podNote && (
                  <p className="text-slate-600 dark:text-slate-300">{matchedOrder.podNote}</p>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              {matchedOrder.items.map((it) => (
                <div key={it.partId} className="flex items-center justify-between font-mono tabular-nums">
                  <span className="text-slate-700 dark:text-slate-200 truncate pe-2">
                    {it.deliveredQuantity ?? it.pickedQuantity ?? it.quantity}×{" "}
                    {tr(lang, it.nameAr, it.nameEn)} ({it.sku})
                  </span>
                  <span className="text-slate-900 dark:text-emerald-50 font-semibold shrink-0">
                    {formatMoney(it.lineTotal, matchedOrder.currency)}
                  </span>
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-slate-200 dark:border-[#1c382f] flex flex-wrap items-center justify-between gap-2 font-mono font-bold text-sm tabular-nums">
              <span>{tr(lang, "الإجمالي", "Total")}</span>
              <span className="text-emerald-700 dark:text-emerald-400">
                {formatMoney(matchedOrder.totalAmount, matchedOrder.currency)}
              </span>
            </div>

            {orderNotifications.length > 0 && (
              <div className="pt-2 border-t border-slate-200 dark:border-[#1c382f] space-y-1.5 font-sans">
                <p className="font-bold text-slate-800 dark:text-emerald-100">
                  {tr(lang, "سجل تحديثات الطلب", "Order Status Updates")}
                </p>
                <div className="max-h-36 overflow-y-auto space-y-1.5">
                  {orderNotifications.slice(0, 6).map((ntf) => (
                    <div
                      key={ntf.id}
                      className="p-2 rounded-lg border border-slate-200/80 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-emerald-50">
                          {tr(lang, ntf.titleAr, ntf.titleEn)}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                          {formatDateDdMmYyyy(ntf.createdAt)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                        {tr(lang, ntf.detailAr, ntf.detailEn)}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="pt-2 border-t border-slate-200 dark:border-[#1c382f] space-y-3 font-sans">
              <button
                type="button"
                onClick={() => setRequestChatOpen((v) => !v)}
                className="w-full py-2 px-3.5 rounded-lg border border-emerald-600/60 bg-emerald-500/10 hover:border-emerald-500 text-emerald-800 dark:text-emerald-300 font-bold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <MessageSquare className="w-4 h-4" />
                <span>
                  {requestChatOpen
                    ? tr(
                        lang,
                        "إخفاء محادثة الطلب والمرفقات الفنية",
                        "Hide Spare Part Request Chat"
                      )
                    : tr(
                        lang,
                        "محادثة الطلب وإرفاق PDF / صور / Excel / كاميرا",
                        "Spare Part Request Chat (PDF / Photos / Excel / Camera)"
                      )}
                </span>
              </button>

              {requestChatOpen && (
                <SpmpRichChatPanel
                  lang={lang}
                  kind="request"
                  storeSlug={matchedOrder.storeSlug}
                  targetKey={matchedOrder.orderNumber}
                  titleAr={`محادثة طلب قطع الغيار — ${matchedOrder.customerName}`}
                  titleEn={`Spare Part Request Thread — ${matchedOrder.customerName}`}
                  subtitleAr={
                    matchedStore
                      ? `التواصل المباشر مع ${matchedStore.nameAr} (PDF · صور · Excel · كاميرا)`
                      : undefined
                  }
                  subtitleEn={
                    matchedStore
                      ? `Direct technical chat with ${matchedStore.nameEn}`
                      : undefined
                  }
                  senderSide="client"
                  senderName={matchedOrder.customerName}
                  senderRole={tr(lang, "طالب القطعة / العميل", "Client / Buyer")}
                  messagesMaxHeightClass="max-h-64"
                />
              )}
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] text-center text-xs text-slate-500 dark:text-slate-400">
            {tr(lang, "لم يتم العثور على طلب مطابق لهذا الرقم.", "No matching order found for this code.")}
          </div>
        )}
      </div>
    </div>
  );
};

export interface CheckoutLineGateState {
  lineId: string;
  classification: "VERIFIED_FIT" | "CONDITIONAL_FIT" | "UNVERIFIED";
  acknowledged: boolean;
}

export function canSubmitFitmentGatedCheckout(lines: CheckoutLineGateState[]): boolean {
  return lines.every((line) => line.classification === "VERIFIED_FIT" || line.acknowledged);
}

export const PartialFulfillmentBanner: React.FC<{
  compositeStatus?: string;
  summaryMessage?: string | null;
}> = ({ compositeStatus, summaryMessage }) => {
  if (
    compositeStatus !== "PARTIALLY_CANCELLED" &&
    compositeStatus !== "CANCELLED" &&
    !summaryMessage
  ) {
    return null;
  }
  return (
    <div
      role="alert"
      className="mb-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
    >
      {summaryMessage ||
        "One or more store sub-orders were rejected or partially cancelled; unaffected items remain active."}
    </div>
  );
};

export async function classifyCartLineFitment(
  payload: {
    part_id: string;
    condition_grade?: string;
    make?: string;
    model?: string;
    year?: number;
    engine_spec?: string;
    chassis_code?: string;
    vin?: string;
  },
  token?: string | null,
): Promise<{ classification: "VERIFIED_FIT" | "CONDITIONAL_FIT" | "UNVERIFIED"; qualifierCode?: string | null }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch("/api/v1/catalog/fitment/classify", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    return { classification: "UNVERIFIED", qualifierCode: null };
  }
  const data = await res.json();
  return {
    classification: data.classification ?? "UNVERIFIED",
    qualifierCode: data.qualifierCode ?? data.qualifier_code ?? null,
  };
}

export async function submitIdempotentSplitCheckout(
  idempotencyKey: string,
  payload: Record<string, unknown>,
  token?: string | null,
): Promise<import("../types/spmp.ts").ParentOrderResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch("/api/v1/orders", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Checkout failed (${res.status}): ${detail}`);
  }
  return (await res.json()) as import("../types/spmp.ts").ParentOrderResponse;
}

export async function lookupOrderByReference(
  orderReference: string,
  lookupToken?: string | null,
  authToken?: string | null,
): Promise<import("../types/spmp.ts").ParentOrderResponse> {
  const headers: Record<string, string> = {};
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const query = lookupToken ? `?token=${encodeURIComponent(lookupToken)}` : "";
  const res = await fetch(`/api/v1/orders/${encodeURIComponent(orderReference)}${query}`, { headers });
  if (!res.ok) {
    throw new Error(`Order lookup failed (${res.status})`);
  }
  return (await res.json()) as import("../types/spmp.ts").ParentOrderResponse;
}


export function useCheckoutFitmentGate(
  initialLines: Omit<CheckoutLineGateState, "acknowledged">[],
  token?: string | null,
) {
  const [lineStates, setLineStates] = useState<CheckoutLineGateState[]>(() =>
    initialLines.map((l) => ({ ...l, acknowledged: l.classification === "VERIFIED_FIT" })),
  );
  const [lastOrder, setLastOrder] = useState<import("../types/spmp.ts").ParentOrderResponse | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const acknowledgeLine = useCallback((lineId: string, acknowledged = true) => {
    setLineStates((prev) =>
      prev.map((line) => (line.lineId === lineId ? { ...line, acknowledged } : line)),
    );
  }, []);

  const canCheckout = useMemo(() => canSubmitFitmentGatedCheckout(lineStates), [lineStates]);

  const classifyAndUpdateLine = useCallback(
    async (
      lineId: string,
      payload: Parameters<typeof classifyCartLineFitment>[0],
    ) => {
      const result = await classifyCartLineFitment(payload, token);
      setLineStates((prev) =>
        prev.map((line) =>
          line.lineId === lineId
            ? {
                ...line,
                classification: result.classification,
                acknowledged: result.classification === "VERIFIED_FIT" ? true : line.acknowledged,
              }
            : line,
        ),
      );
      return result;
    },
    [token],
  );

  const submitCheckout = useCallback(
    async (idempotencyKey: string, payload: Record<string, unknown>) => {
      if (!canCheckout) {
        throw new Error("Acknowledge conditional or unverified fitment lines before checkout");
      }
      setSubmitting(true);
      try {
        const order = await submitIdempotentSplitCheckout(idempotencyKey, payload, token);
        setLastOrder(order);
        return order;
      } finally {
        setSubmitting(false);
      }
    },
    [canCheckout, token],
  );

  return {
    lineStates,
    canCheckout,
    submitting,
    lastOrder,
    acknowledgeLine,
    classifyAndUpdateLine,
    submitCheckout,
    lookupOrderByReference,
    PartialFulfillmentBanner,
  };
}
