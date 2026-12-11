import type {
  Language,
  OrderRecord,
  PartRecord,
  PaymentProofRecord,
  RfqRecord,
  StoreRecord,
} from "../types/spmp.ts";
import {
  formatMoney,
  labelOrderStatus,
  labelPaymentMethod,
  tr,
} from "./formatters.ts";

const SLUG_SAFE_RE = /^[a-z0-9-]+$/i;

/**
 * Sanitizes a raw phone/WhatsApp number into E.164 digits suitable for `https://wa.me/<digits>`.
 * Normalizes leading `00` and 9-digit Yemeni mobile numbers (`7xxxxxxxx` -> `9677xxxxxxxx`).
 * Returns `""` if no valid 8..15 digit number is present so `wa.me/?text=...` can open contact picker safely.
 */
export function sanitizeWhatsAppPhone(raw?: string | null): string {
  if (!raw) return "";
  let digits = raw.replace(/[^0-9]/g, "");
  if (!digits) return "";
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }
  if (digits.length === 10 && digits.startsWith("07")) {
    digits = `967${digits.slice(1)}`;
  } else if (digits.length === 9 && digits.startsWith("7")) {
    digits = `967${digits}`;
  }
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : "";
}

/**
 * Builds a crawlable platform URL whose server-side HTML includes the platform's
 * branded OpenGraph PNG logo/favicon for WhatsApp link previews.
 */
export function buildPlatformPublicOrigin(subPath = "/"): string {
  const normalizedPath = subPath.startsWith("/") ? subPath : `/${subPath}`;
  if (typeof window !== "undefined" && window.location.origin) {
    return `${window.location.origin}${normalizedPath}`;
  }
  return `https://spareparts-ye.online${normalizedPath}`;
}

/**
 * Builds a crawlable per-store URL (`/store/<slug>`, `/portal/<slug>`, or `/hub/<slug>`)
 * so WhatsApp's link preview crawler fetches server-rendered OpenGraph metadata
 * containing that exact store's branded logo/favicon.
 */
export function buildStorePublicOrigin(
  slug: string,
  surface: "store" | "portal" | "hub" = "store"
): string {
  const cleaned = slug.trim().toLowerCase();
  if (!cleaned || !SLUG_SAFE_RE.test(cleaned)) return buildPlatformPublicOrigin("/marketplace");
  const safeSlug = cleaned;
  if (typeof window !== "undefined" && window.location.origin) {
    const host = window.location.hostname.toLowerCase();
    if (host === "spareparts-ye.online" || host.endsWith(".spareparts-ye.online")) {
      return `https://${safeSlug}.spareparts-ye.online/${surface}/${safeSlug}`;
    }
    return `${window.location.origin}/${surface}/${safeSlug}`;
  }
  return `https://${safeSlug}.spareparts-ye.online/${surface}/${safeSlug}`;
}

export function buildWhatsAppHref(targetPhone: string | null | undefined, message: string): string {
  const cleanPhone = sanitizeWhatsAppPhone(targetPhone);
  const encoded = encodeURIComponent(message);
  return cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
}

export function buildPlatformWhatsAppUrl(params: {
  lang: Language;
  brandAr?: string;
  brandEn?: string;
  targetPhone?: string | null;
}): string {
  const link = buildPlatformPublicOrigin("/");
  const title =
    params.lang === "ar"
      ? params.brandAr || "منصة قطع الغيار والمستودعات الموحدة (SPMP)"
      : params.brandEn || "SPMP Unified Spare Parts Platform";
  const text =
    params.lang === "ar"
      ? `${title}\nتصفح المتاجر المعتمدة، مطابقة أرقام OEM، وتأسيس متجرك المعزول:\n${link}`
      : `${title}\nBrowse verified spare-parts stores, OEM fitment search, and instant store ERP:\n${link}`;
  return buildWhatsAppHref(params.targetPhone, text);
}

export function buildPartWhatsAppUrl(params: {
  lang: Language;
  store?: StoreRecord | null;
  storeSlug: string;
  targetPhone?: string | null;
  part: PartRecord;
  quantity?: number;
}): string {
  const { lang, store, storeSlug, targetPhone, part, quantity = 1 } = params;
  const storeLabel = store ? tr(lang, store.nameAr, store.nameEn) : storeSlug;
  const partTitle = tr(lang, part.nameAr, part.nameEn);
  const link = buildStorePublicOrigin(storeSlug, "store");
  const phone = targetPhone ?? store?.whatsapp ?? store?.phone;

  const lines =
    lang === "ar"
      ? [
          `مرحباً ${storeLabel}، أرغب بالاستفسار / طلب القطعة التالية:`,
          `• القطعة: ${partTitle} (${part.brand})`,
          `• SKU: ${part.sku} | OEM: ${part.oemNumber}`,
          `• الكمية: ${quantity} | السعر: ${formatMoney(part.unitPrice, part.currency)} (${part.currency})`,
          `• رابط المتجر الرسمي: ${link}`,
        ]
      : [
          `Hello ${storeLabel}, I would like to order / inquire about this spare part:`,
          `• Part: ${partTitle} (${part.brand})`,
          `• SKU: ${part.sku} | OEM: ${part.oemNumber}`,
          `• Qty: ${quantity} | Unit Price: ${formatMoney(part.unitPrice, part.currency)} (${part.currency})`,
          `• Official Store Link: ${link}`,
        ];

  return buildWhatsAppHref(phone, lines.join("\n"));
}

export function buildQuoteWhatsAppUrl(params: {
  lang: Language;
  store: StoreRecord;
  targetPhone?: string | null;
  rfq: RfqRecord;
}): string {
  const { lang, store, targetPhone, rfq } = params;
  const storeLabel = tr(lang, store.nameAr, store.nameEn);
  const link = buildStorePublicOrigin(store.slug, "portal");
  const quoteLine =
    rfq.quotedPrice !== undefined && rfq.quotedCurrency
      ? lang === "ar"
        ? `• السعر المعروض: ${formatMoney(rfq.quotedPrice, rfq.quotedCurrency)} (${rfq.quotedCurrency})`
        : `• Quoted Price: ${formatMoney(rfq.quotedPrice, rfq.quotedCurrency)} (${rfq.quotedCurrency})`
      : lang === "ar"
        ? "• الحالة: قيد التسعير"
        : "• Status: Awaiting Quote";

  const lines =
    lang === "ar"
      ? [
          `عرض سعر / طلب تسعير — ${storeLabel}`,
          `• رقم الطلب: ${rfq.rfqNumber}`,
          `• القطعة: ${rfq.partName} (الكمية: ${rfq.quantity})`,
          rfq.skuOrOem ? `• SKU / OEM: ${rfq.skuOrOem}` : "",
          rfq.generatorKva ? `• قدرة المولد: ${rfq.generatorKva}` : "",
          quoteLine,
          rfq.sellerNote ? `• ملاحظة المتجر: ${rfq.sellerNote}` : "",
          `• بوابة عملاء المتجر: ${link}`,
        ]
      : [
          `Price Quote / RFQ — ${storeLabel}`,
          `• Ref: ${rfq.rfqNumber}`,
          `• Part: ${rfq.partName} (Qty: ${rfq.quantity})`,
          rfq.skuOrOem ? `• SKU / OEM: ${rfq.skuOrOem}` : "",
          rfq.generatorKva ? `• Genset Rating: ${rfq.generatorKva}` : "",
          quoteLine,
          rfq.sellerNote ? `• Store Note: ${rfq.sellerNote}` : "",
          `• Store Client Portal: ${link}`,
        ];

  return buildWhatsAppHref(targetPhone, lines.filter(Boolean).join("\n"));
}

export function buildOrderWhatsAppUrl(params: {
  lang: Language;
  store: StoreRecord;
  targetPhone?: string | null;
  order: OrderRecord;
}): string {
  const { lang, store, targetPhone, order } = params;
  const storeLabel = tr(lang, store.nameAr, store.nameEn);
  const link = buildStorePublicOrigin(store.slug, "store");
  const itemsSummary = order.items
    .map((item) => {
      const qty = item.deliveredQuantity ?? item.pickedQuantity ?? item.quantity;
      return `  - ${qty}× ${tr(lang, item.nameAr, item.nameEn)} [SKU: ${item.sku} | OEM: ${item.oemNumber}]`;
    })
    .join("\n");

  const lines =
    lang === "ar"
      ? [
          `تفاصيل طلب قطع غيار — ${storeLabel}`,
          `• رقم الطلب: ${order.orderNumber} (${labelOrderStatus("ar", order.status)})`,
          `• العميل: ${order.customerName}`,
          `• الأصناف:\n${itemsSummary}`,
          `• الإجمالي: ${formatMoney(order.totalAmount, order.currency)} (${order.currency})`,
          `• رابط المتجر: ${link}`,
        ]
      : [
          `Spare Parts Order — ${storeLabel}`,
          `• Order: ${order.orderNumber} (${labelOrderStatus("en", order.status)})`,
          `• Customer: ${order.customerName}`,
          `• Items:\n${itemsSummary}`,
          `• Total: ${formatMoney(order.totalAmount, order.currency)} (${order.currency})`,
          `• Storefront: ${link}`,
        ];

  return buildWhatsAppHref(targetPhone, lines.join("\n"));
}

export function buildReceiptWhatsAppUrl(params: {
  lang: Language;
  store: StoreRecord;
  targetPhone?: string | null;
  proof: PaymentProofRecord;
}): string {
  const { lang, store, targetPhone, proof } = params;
  const storeLabel = tr(lang, store.nameAr, store.nameEn);
  const link = buildStorePublicOrigin(store.slug, "portal");
  const statusLabel =
    proof.status === "approved"
      ? tr(lang, "معتمد ومرحّل", "Approved & Posted")
      : proof.status === "rejected"
        ? tr(lang, "مرفوض", "Rejected")
        : tr(lang, "قيد المراجعة", "Pending Verification");

  const lines =
    lang === "ar"
      ? [
          `إيصال / إشعار سداد — ${storeLabel}`,
          `• رقم السند: ${proof.referenceCode}${proof.orderNumber ? ` (الطلب: ${proof.orderNumber})` : ""}`,
          `• قناة السداد: ${labelPaymentMethod("ar", proof.method)} | مرجع الحوالة: ${proof.transferReference}`,
          `• المبلغ: ${formatMoney(proof.amount, proof.currency)} (${proof.currency})`,
          `• الحالة: ${statusLabel}`,
          `• بوابة المتجر: ${link}`,
        ]
      : [
          `Payment Receipt — ${storeLabel}`,
          `• Receipt Ref: ${proof.referenceCode}${proof.orderNumber ? ` (Order: ${proof.orderNumber})` : ""}`,
          `• Method: ${labelPaymentMethod("en", proof.method)} | Transfer Ref: ${proof.transferReference}`,
          `• Amount: ${formatMoney(proof.amount, proof.currency)} (${proof.currency})`,
          `• Status: ${statusLabel}`,
          `• Store Portal: ${link}`,
        ];

  return buildWhatsAppHref(targetPhone, lines.join("\n"));
}
