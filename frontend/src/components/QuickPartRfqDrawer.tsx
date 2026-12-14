import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ClipboardList,
  MessageCircle,
  Send,
  Wrench,
  X,
} from "lucide-react";
import type { Language, StoreRecord } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";
import { buildWhatsAppHref } from "../utils/whatsappShare.ts";

export interface QuickPartRfqSubmitInput {
  storeSlug: string;
  customerName: string;
  customerPhone: string;
  partName: string;
  skuOrOem: string;
  generatorKva?: string;
  vinOrNotes: string;
  quantity: number;
}

export interface QuickPartRfqDrawerProps {
  open: boolean;
  onClose: () => void;
  lang: Language;
  stores: StoreRecord[];
  defaultStoreSlug: string;
  lockStore?: boolean;
  initialPartQuery?: string;
  initialMake?: string;
  initialYear?: string;
  initialKva?: string;
  defaultCustomerName?: string;
  defaultCustomerPhone?: string;
  onSubmitRfq: (input: QuickPartRfqSubmitInput) => void;
}

export const QuickPartRfqDrawer: React.FC<QuickPartRfqDrawerProps> = ({
  open,
  onClose,
  lang,
  stores,
  defaultStoreSlug,
  lockStore = false,
  initialPartQuery = "",
  initialMake = "",
  initialYear = "",
  initialKva = "",
  defaultCustomerName = "",
  defaultCustomerPhone = "",
  onSubmitRfq,
}) => {
  const activeStores = useMemo(
    () => stores.filter((s) => s.isActive),
    [stores]
  );

  const [storeSlug, setStoreSlug] = useState<string>(defaultStoreSlug);
  const [partName, setPartName] = useState<string>("");
  const [oemNumber, setOemNumber] = useState<string>("");
  const [vehicleMakeModel, setVehicleMakeModel] = useState<string>("");
  const [modelYear, setModelYear] = useState<string>("");
  const [generatorKva, setGeneratorKva] = useState<string>("");
  const [quantity, setQuantity] = useState<number>(1);
  const [customerName, setCustomerName] = useState<string>("");
  const [customerPhone, setCustomerPhone] = useState<string>("");
  const [notes, setNotes] = useState<string>("");
  const [formError, setFormError] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submittedRecord, setSubmittedRecord] = useState<QuickPartRfqSubmitInput | null>(null);
  const submitLockRef = useRef<boolean>(false);
  const prevOpenRef = useRef<boolean>(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;
    setFormError("");
    setSubmittedRecord(null);
    setStoreSlug(defaultStoreSlug || activeStores[0]?.slug || "");

    const cleanQuery = initialPartQuery.trim();
    const looksLikeOem = cleanQuery.length >= 4 && /^[a-z0-9-]+$/i.test(cleanQuery);
    setPartName(looksLikeOem ? "" : cleanQuery);
    setOemNumber(looksLikeOem ? cleanQuery : "");

    const cleanMake =
      initialMake && initialMake !== "all" ? initialMake.trim() : "";
    setVehicleMakeModel(cleanMake);
    setModelYear(initialYear.trim());
    setGeneratorKva(initialKva.trim());
    setQuantity(1);
    setCustomerName(defaultCustomerName.trim());
    setCustomerPhone(defaultCustomerPhone.trim());
    setNotes("");
  }, [
    open,
    defaultStoreSlug,
    activeStores,
    initialPartQuery,
    initialMake,
    initialYear,
    initialKva,
    defaultCustomerName,
    defaultCustomerPhone,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const targetStore =
    activeStores.find((s) => s.slug === storeSlug) ||
    stores.find((s) => s.slug === storeSlug) ||
    activeStores[0];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || submitting) return;
    setFormError("");

    const resolvedSlug = (storeSlug || targetStore?.slug || "").trim();
    const cleanPart = partName.trim();
    const cleanOem = oemNumber.trim();
    const cleanName = customerName.trim();
    const cleanPhone = customerPhone.trim();
    const phoneDigits = cleanPhone.replace(/\D/g, "");

    if (!resolvedSlug) {
      setFormError(
        tr(lang, "يرجى اختيار المتجر المطلوب إرسال الطلب إليه.", "Please select a destination store.")
      );
      return;
    }
    if (cleanPart.length < 2 && cleanOem.length < 2) {
      setFormError(
        tr(
          lang,
          "يرجى كتابة اسم القطعة المطلوبة أو رقم OEM.",
          "Please enter the requested part name or OEM part number."
        )
      );
      return;
    }
    if (cleanName.length < 2) {
      setFormError(
        tr(
          lang,
          "يرجى إدخال اسم المشتري أو الورشة.",
          "Please enter buyer or workshop name."
        )
      );
      return;
    }
    if (phoneDigits.length < 7) {
      setFormError(
        tr(
          lang,
          "يرجى إدخال رقم جوال أو واتساب صالح للتواصل (7 أرقام على الأقل).",
          "Please enter a valid phone/WhatsApp number (at least 7 digits)."
        )
      );
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const specSegments = [
        vehicleMakeModel.trim()
          ? `${tr(lang, "المركبة/المعدة", "Make/Model")}: ${vehicleMakeModel.trim()}`
          : "",
        modelYear.trim()
          ? `${tr(lang, "الموديل", "Year")}: ${modelYear.trim()}`
          : "",
        notes.trim(),
      ].filter(Boolean);

      const payload: QuickPartRfqSubmitInput = {
        storeSlug: resolvedSlug,
        customerName: cleanName,
        customerPhone: cleanPhone,
        partName: cleanPart || `${tr(lang, "قطعة رقم", "Part #")} ${cleanOem}`,
        skuOrOem: cleanOem,
        generatorKva: generatorKva.trim() || undefined,
        vinOrNotes: specSegments.join(" · "),
        quantity: Math.max(1, Math.round(Number(quantity) || 1)),
      };

      onSubmitRfq(payload);
      setSubmittedRecord(payload);
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const targetWaPhone = targetStore?.whatsapp || targetStore?.phone || "";
  const waSummaryText = submittedRecord
    ? lang === "ar"
      ? `طلب تسعير قطعة (RFQ)\nالمتجر: ${targetStore?.nameAr || submittedRecord.storeSlug}\nالقطعة: ${submittedRecord.partName}${submittedRecord.skuOrOem ? `\nرقم OEM: ${submittedRecord.skuOrOem}` : ""}\nالكمية: ${submittedRecord.quantity}${submittedRecord.generatorKva ? `\nقدرة المولد: ${submittedRecord.generatorKva} kVA` : ""}${submittedRecord.vinOrNotes ? `\nتفاصيل: ${submittedRecord.vinOrNotes}` : ""}\nالعميل: ${submittedRecord.customerName} (${submittedRecord.customerPhone})`
      : `Quick Part Request (RFQ)\nStore: ${targetStore?.nameEn || submittedRecord.storeSlug}\nPart: ${submittedRecord.partName}${submittedRecord.skuOrOem ? `\nOEM #: ${submittedRecord.skuOrOem}` : ""}\nQty: ${submittedRecord.quantity}${submittedRecord.generatorKva ? `\nGenerator: ${submittedRecord.generatorKva} kVA` : ""}${submittedRecord.vinOrNotes ? `\nSpecs: ${submittedRecord.vinOrNotes}` : ""}\nBuyer: ${submittedRecord.customerName} (${submittedRecord.customerPhone})`
    : "";

  return (
    <div className="no-print fixed inset-0 z-50 flex justify-end bg-slate-950/55 backdrop-blur-xs">
      <div
        className="flex-1"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={tr(lang, "طلب تسعير قطعة سريع (RFQ)", "Quick Part Request / RFQ")}
        className="w-full max-w-lg h-full bg-white dark:bg-[#0b1b16] border-s border-slate-200 dark:border-[#1c382f] shadow-2xl flex flex-col"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1c382f] flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-[#0e221c]">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 inline-flex items-center justify-center shrink-0">
              <ClipboardList className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-emerald-50 truncate">
                {tr(lang, "طلب تسعير وتوفير قطعة (Quick RFQ)", "Quick Part Request / RFQ")}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {tr(
                  lang,
                  "أرسل رقم OEM أو مواصفات المركبة وسيرد المتجر بالسعر والتوفر",
                  "Send OEM #, vehicle/equipment specs & qty for fast store pricing"
                )}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={tr(lang, "إغلاق", "Close")}
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-[#132e26] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {submittedRecord ? (
            <div className="space-y-4 rounded-xl border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/25 p-5">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-emerald-900 dark:text-emerald-200">
                    {tr(lang, "تم استلام طلب التسعير وإرساله للمتجر", "RFQ Sent to Store Desk")}
                  </h3>
                  <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                    {tr(
                      lang,
                      `تم تسجيل طلب "${submittedRecord.partName}" (الكمية: ${submittedRecord.quantity}) وسيتواصل معك المتجر بالعرض والتوفر.`,
                      `Your request for "${submittedRecord.partName}" (Qty: ${submittedRecord.quantity}) was submitted cleanly to ${targetStore?.nameEn || submittedRecord.storeSlug}.`
                    )}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#0b1b16] p-3.5 space-y-1.5 text-xs">
                <p>
                  <span className="text-slate-500 dark:text-slate-400">{tr(lang, "المتجر:", "Store:")} </span>
                  <strong className="text-slate-900 dark:text-emerald-50">
                    {targetStore ? tr(lang, targetStore.nameAr, targetStore.nameEn) : submittedRecord.storeSlug}
                  </strong>
                </p>
                {submittedRecord.skuOrOem && (
                  <p className="font-mono">
                    <span className="text-slate-500 dark:text-slate-400">OEM: </span>
                    <strong>{submittedRecord.skuOrOem}</strong>
                  </p>
                )}
                {submittedRecord.vinOrNotes && (
                  <p className="text-slate-600 dark:text-slate-300">{submittedRecord.vinOrNotes}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                {targetWaPhone && (
                  <a
                    href={buildWhatsAppHref(targetWaPhone, waSummaryText)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition-colors"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>{tr(lang, "متابعة الطلب عبر واتساب", "Send Copy via WhatsApp")}</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSubmittedRecord(null);
                    setPartName("");
                    setOemNumber("");
                    setNotes("");
                    setQuantity(1);
                  }}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] hover:border-emerald-600 text-slate-800 dark:text-slate-100 font-semibold transition-colors"
                >
                  {tr(lang, "إرسال طلب قطعة أخرى", "Request Another Part")}
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {formError && (
                <p
                  role="alert"
                  className="rounded-lg border border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300"
                >
                  {formError}
                </p>
              )}

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  {tr(lang, "المتجر المستلم للطلب *", "Destination Store *")}
                </label>
                {lockStore && targetStore ? (
                  <div className="px-3.5 py-2.5 rounded-xl border border-emerald-500/35 bg-emerald-50/60 dark:bg-[#0e221c] text-slate-900 dark:text-emerald-50 font-semibold flex items-center justify-between gap-2">
                    <span className="truncate">{tr(lang, targetStore.nameAr, targetStore.nameEn)}</span>
                    <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400 shrink-0">
                      {targetStore.slug}
                    </span>
                  </div>
                ) : (
                  <select
                    value={storeSlug}
                    onChange={(e) => setStoreSlug(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-semibold"
                  >
                    {activeStores.map((st) => (
                      <option key={st.slug} value={st.slug}>
                        {tr(lang, st.nameAr, st.nameEn)} ({tr(lang, st.cityAr, st.cityEn)})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    {tr(lang, "اسم أو وصف القطعة المطلوبة *", "Part Name / Description *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={partName}
                    onChange={(e) => setPartName(e.target.value)}
                    placeholder={tr(
                      lang,
                      "مثال: فلتر ديزل، طقم فحمات فرامل أمامي، بخاخ كاتربيلر",
                      "e.g. Fuel Filter, Front Brake Pads, CAT Injector"
                    )}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    {tr(lang, "رقم OEM / القطعة", "OEM / Part Number")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={oemNumber}
                    onChange={(e) => setOemNumber(e.target.value)}
                    placeholder="e.g. 04465-60320"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    {tr(lang, "الكمية المطلوبة *", "Quantity *")}
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    dir="ltr"
                    value={quantity}
                    onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0d201a] p-3.5 space-y-3">
                <p className="font-bold text-slate-800 dark:text-emerald-200 flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>{tr(lang, "بيانات المركبة أو المولد (اختياري)", "Vehicle / Generator Specs (Optional)")}</span>
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      {tr(lang, "الشركة / الموديل", "Make & Model")}
                    </label>
                    <input
                      type="text"
                      value={vehicleMakeModel}
                      onChange={(e) => setVehicleMakeModel(e.target.value)}
                      placeholder="Toyota Hilux / Perkins 1104"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      {tr(lang, "سنة الصنع", "Year")}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={modelYear}
                      onChange={(e) => setModelYear(e.target.value)}
                      placeholder="2022"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] font-mono"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      {tr(lang, "قدرة المولد (kVA) إن وجدت", "Generator Rating (kVA) if applicable")}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={generatorKva}
                      onChange={(e) => setGeneratorKva(e.target.value)}
                      placeholder="e.g. 150 kVA"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    {tr(lang, "اسم العميل / الورشة *", "Buyer / Workshop Name *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder={tr(lang, "اسم الورشة أو المشتري", "Your name or workshop")}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    {tr(lang, "رقم الجوال / واتساب *", "Mobile / WhatsApp *")}
                  </label>
                  <input
                    type="text"
                    required
                    dir="ltr"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="+967 771 234 567"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  {tr(lang, "رقم الشاصي (VIN) أو ملاحظات فنية", "VIN / Technical Notes")}
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={tr(
                    lang,
                    "أدخل رقم الهيكل أو حالة القطعة المفضلة (أصلي / بديل ياباني / أوروبي)",
                    "Optional chassis/VIN, preferred brand or grade (Genuine / OEM)"
                  )}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors shadow-xs"
              >
                <Send className="w-4 h-4" />
                <span>
                  {submitting
                    ? tr(lang, "جارٍ إرسال الطلب...", "Sending RFQ...")
                    : tr(lang, "إرسال طلب التسعير الآن", "Submit Quick Part Request")}
                </span>
              </button>
            </form>
          )}
        </div>
      </aside>
    </div>
  );
};
