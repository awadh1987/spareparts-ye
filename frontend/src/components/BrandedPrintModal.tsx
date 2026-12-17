import React from "react";
import { ExternalLink, MessageCircle, Printer, ShieldCheck, X } from "lucide-react";
import type { ClientStatementSummary } from "../context/SpmpContext.tsx";
import type {
  Language,
  OrderRecord,
  PaymentProofRecord,
  RfqRecord,
  StoreRecord,
  WorkshopClientAccount,
} from "../types/spmp.ts";
import {
  formatDateDdMmYyyy,
  formatMoney,
  labelOrderStatus,
  labelPaymentMethod,
  tr,
} from "../utils/formatters.ts";
import { QrMatrixSvg, buildDocumentQrCode } from "../utils/qrVerify.tsx";
import { resolveStoreLogo, type StoreBranding } from "../utils/storeBranding.tsx";
import { buildStorePublicOrigin } from "../utils/whatsappShare.ts";
import { StoreLogo } from "./BrandImages.tsx";

export type BrandedPrintDocument =
  | { kind: "order"; order: OrderRecord }
  | { kind: "quote"; rfq: RfqRecord }
  | { kind: "receipt"; proof: PaymentProofRecord }
  | { kind: "statement"; client: WorkshopClientAccount; statement: ClientStatementSummary };

interface BrandedPrintModalProps {
  lang: Language;
  store: StoreRecord;
  branding: StoreBranding;
  document: BrandedPrintDocument | null;
  whatsappHref: string;
  onClose: () => void;
}

export const BrandedPrintModal: React.FC<BrandedPrintModalProps> = ({
  lang,
  store,
  branding,
  document: doc,
  whatsappHref,
  onClose,
}) => {
  if (!doc) return null;

  const isRtl = lang === "ar";
  const logoUrl = resolveStoreLogo(store, branding);
  const brandNameAr = branding.brandNameAr || store.nameAr;
  const brandNameEn = branding.brandNameEn || store.nameEn;
  const addressAr = branding.addressAr || store.addressAr || store.cityAr;
  const addressEn = branding.addressEn || store.addressEn || store.cityEn;
  const phone = branding.phone || store.phone;
  const whatsapp = branding.whatsapp || store.whatsapp;
  const taxOrCrNumber = branding.taxOrCrNumber || store.taxOrCrNumber;
  const footerAr = branding.invoiceFooterAr || store.invoiceFooterAr;
  const footerEn = branding.invoiceFooterEn || store.invoiceFooterEn;
  const publicStoreUrl = branding.subdomainHost
    ? `https://${branding.subdomainHost.replace(/^https?:\/\//i, "").split(/[/?#]/, 1)[0]}`
    : buildStorePublicOrigin(store.slug);

  const showQrStamp = store.publicQrVerifyEnabled !== false;

  const docTitle =
    doc.kind === "order"
      ? tr(lang, "فاتورة مبيعات / طلب قطع غيار", "Commercial Spare Parts Invoice / Order")
      : doc.kind === "quote"
        ? tr(lang, "عرض سعر قطع غيار معتمد", "Official Spare Parts Price Quotation")
        : doc.kind === "receipt"
          ? tr(lang, "سند قبض / إيصال سداد", "Official Payment Receipt Voucher")
          : tr(lang, "كشف حساب عميل معتمد (COA-6)", "Official Customer Account Statement (COA-6)");

  const docBadgeAr =
    doc.kind === "order"
      ? "فاتورة مبيعات"
      : doc.kind === "quote"
        ? "عرض سعر (RFQ)"
        : doc.kind === "receipt"
          ? "سند قبض مالي"
          : "كشف حساب عميل";

  const docBadgeEn =
    doc.kind === "order"
      ? "SALES INVOICE"
      : doc.kind === "quote"
        ? "PRICE QUOTATION"
        : doc.kind === "receipt"
          ? "PAYMENT RECEIPT"
          : "ACCOUNT STATEMENT";

  const docRefNumber =
    doc.kind === "order"
      ? doc.order.orderNumber
      : doc.kind === "quote"
        ? doc.rfq.rfqNumber
        : doc.kind === "receipt"
          ? doc.proof.referenceCode
          : `STM-${doc.client.code}`;

  const docDate =
    doc.kind === "order"
      ? formatDateDdMmYyyy(doc.order.createdAt)
      : doc.kind === "quote"
        ? formatDateDdMmYyyy(doc.rfq.createdAt)
        : doc.kind === "receipt"
          ? formatDateDdMmYyyy(doc.proof.createdAt)
          : formatDateDdMmYyyy(new Date().toISOString().slice(0, 10));

  const qrVerifyCode =
    doc.kind === "order"
      ? doc.order.qrVerifyCode || buildDocumentQrCode("INV", store.slug, doc.order.orderNumber)
      : doc.kind === "quote"
        ? doc.rfq.qrVerifyCode || buildDocumentQrCode("QTE", store.slug, doc.rfq.rfqNumber)
        : doc.kind === "receipt"
          ? doc.proof.qrVerifyCode ||
            buildDocumentQrCode("RCP", store.slug, doc.proof.referenceCode)
          : buildDocumentQrCode("STM", store.slug, doc.client.code);

  return (
    <div
      dir={isRtl ? "rtl" : "ltr"}
      role="dialog"
      aria-modal="true"
      aria-label={docTitle}
      className="spmp-print-modal fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-950/65 backdrop-blur-xs p-3 sm:p-6 overflow-y-auto"
    >
      <div className="spmp-print-sheet sm-modal-pop w-full max-w-3xl rounded-2xl bg-white text-slate-900 border border-slate-300 shadow-xl p-6 sm:p-8 space-y-6 my-4 sm:my-8">
        {/* Top Action Bar (hidden in print) */}
        <div className="no-print flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div className="space-y-0.5">
            <p className="text-xs font-bold text-slate-800">{docTitle}</p>
            <p className="text-[11px] text-slate-500 font-mono">
              {docRefNumber} · {qrVerifyCode}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-600 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <MessageCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{tr(lang, "إرسال عبر واتساب", "Send via WhatsApp")}</span>
              <ExternalLink className="w-3 h-3 opacity-70 shrink-0" />
            </a>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5 shrink-0" />
              <span>{tr(lang, "طباعة / تصدير PDF", "Print / Export PDF")}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label={tr(lang, "إغلاق", "Close")}
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Branded Store Header + Public SVG QR Stamp (Bilingual RTL/LTR) */}
        <header className="flex flex-col sm:flex-row sm:items-start justify-between gap-5 pb-5 border-b-2 border-emerald-700">
          <div className="flex items-start gap-3.5">
            <StoreLogo
              name={tr(lang, brandNameAr, brandNameEn)}
              imageUrl={logoUrl}
              className="w-16 h-16 rounded-xl border border-slate-200 bg-white p-1 shrink-0"
            />
            <div className="space-y-1">
              <h1 dir="rtl" className="text-lg sm:text-xl font-extrabold text-slate-900 leading-tight">
                {brandNameAr}
              </h1>
              <p dir="ltr" className="text-sm font-bold text-slate-700 leading-tight">
                {brandNameEn}
              </p>

              {taxOrCrNumber && (
                <p className="text-xs text-slate-700 font-medium pt-0.5">
                  <span className="text-slate-500">
                    {tr(lang, "الرقم الضريبي / السجل التجاري:", "Tax / CR No.:")}{" "}
                  </span>
                  <bdi dir="ltr" className="font-mono font-semibold text-slate-900">
                    {taxOrCrNumber}
                  </bdi>
                </p>
              )}

              <div className="text-xs text-slate-600 space-y-0.5 pt-0.5">
                {(addressAr || addressEn) && (
                  <p>
                    <span dir="rtl">{addressAr}</span>
                    {addressAr && addressEn && addressAr !== addressEn ? (
                      <>
                        {" · "}
                        <span dir="ltr">{addressEn}</span>
                      </>
                    ) : null}
                  </p>
                )}
                <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                  {phone && (
                    <span>
                      {tr(lang, "هاتف:", "Tel:")}{" "}
                      <bdi dir="ltr" className="font-mono font-medium text-slate-800">
                        {phone}
                      </bdi>
                    </span>
                  )}
                  {whatsapp && (
                    <span>
                      {tr(lang, "واتساب:", "WhatsApp:")}{" "}
                      <bdi dir="ltr" className="font-mono font-medium text-slate-800">
                        {whatsapp}
                      </bdi>
                    </span>
                  )}
                </p>
                <p dir="ltr" className="font-mono text-[11px] text-emerald-800">
                  {publicStoreUrl}
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3">
            <div className="sm:text-end space-y-1">
              <p className="text-[11px] font-bold tracking-wide text-emerald-800 uppercase">
                {docBadgeAr} · {docBadgeEn}
              </p>
              <p dir="ltr" className="font-mono text-base font-extrabold text-slate-900">
                {docRefNumber}
              </p>
              <p className="text-xs text-slate-600">
                {tr(lang, "التاريخ:", "Date:")}{" "}
                <bdi dir="ltr" className="font-mono font-semibold">
                  {docDate}
                </bdi>
              </p>
              {doc.kind === "order" && (
                <p className="text-xs font-semibold text-slate-800">
                  {labelOrderStatus("ar", doc.order.status)} /{" "}
                  {labelOrderStatus("en", doc.order.status)}
                </p>
              )}
              {doc.kind === "quote" && (
                <p className="text-xs font-semibold text-slate-800">
                  {doc.rfq.status === "open"
                    ? tr(lang, "طلب تسعير مفتوح / Open RFQ", "Open RFQ / طلب تسعير")
                    : tr(lang, "عرض سعر معتمد / Official Quote", "Official Quote / عرض سعر معتمد")}
                </p>
              )}
              {doc.kind === "receipt" && (
                <p className="text-xs font-semibold text-slate-800">
                  {doc.proof.status === "approved"
                    ? tr(lang, "معتمد ومرحّل / Approved", "Approved / معتمد ومرحّل")
                    : doc.proof.status === "rejected"
                      ? tr(lang, "مرفوض / Rejected", "Rejected / مرفوض")
                      : tr(lang, "قيد المراجعة / Pending", "Pending / قيد المراجعة")}
                </p>
              )}
              {doc.kind === "statement" && (
                <p className="text-xs font-mono font-semibold text-emerald-800">
                  COA-6 AR {doc.client.coaSubAccountCode}
                </p>
              )}
              {showQrStamp && (
                <p dir="ltr" className="font-mono text-[10px] text-slate-500 pt-0.5">
                  {qrVerifyCode}
                </p>
              )}
            </div>

            {showQrStamp && <QrMatrixSvg value={qrVerifyCode} size={76} />}
          </div>
        </header>

        {/* Variant 1: ORDER / INVOICE */}
        {doc.kind === "order" && (
          <div className="space-y-5">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-0.5">
                <p className="text-slate-500 font-semibold">
                  {tr(lang, "بيانات العميل / الورشة (Billed To)", "Billed To (Customer / Workshop)")}
                </p>
                <p className="text-sm font-bold text-slate-900">{doc.order.customerName}</p>
                <p className="text-slate-600">{doc.order.customerCity}</p>
              </div>
              <div className="sm:text-end space-y-0.5">
                <p className="text-slate-500 font-semibold">
                  {tr(lang, "هاتف العميل والعملة", "Customer Contact & Currency")}
                </p>
                <p>
                  <bdi dir="ltr" className="font-mono font-semibold text-slate-900">
                    {doc.order.customerPhone}
                  </bdi>
                </p>
                <p className="font-mono text-slate-700">
                  {tr(lang, "عملة الفاتورة:", "Currency:")} <strong>{doc.order.currency}</strong>
                </p>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                  <tr>
                    <th className="py-2.5 px-3 text-start font-bold">SKU / OEM</th>
                    <th className="py-2.5 px-3 text-start font-bold">
                      {tr(lang, "بيان القطعة / Description", "Part Description / البيان")}
                    </th>
                    <th className="py-2.5 px-3 text-center font-bold">
                      {tr(lang, "الوحدة", "Unit")}
                    </th>
                    <th className="py-2.5 px-3 text-end font-bold">
                      {tr(lang, "الكمية", "Qty")}
                    </th>
                    <th className="py-2.5 px-3 text-end font-bold">
                      {tr(lang, "سعر الوحدة", "Unit Price")}
                    </th>
                    <th className="py-2.5 px-3 text-end font-bold">
                      {tr(lang, "الإجمالي", "Line Total")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {doc.order.items.map((item) => {
                    const qty = item.deliveredQuantity ?? item.pickedQuantity ?? item.quantity;
                    return (
                      <tr key={`${item.partId}-${item.unitCode || "piece"}`}>
                        <td className="py-2.5 px-3 font-mono">
                          <div className="font-semibold text-slate-900">{item.sku}</div>
                          <div className="text-[11px] text-slate-500">OEM {item.oemNumber}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div dir="rtl" className="font-semibold text-slate-900">
                            {item.nameAr}
                          </div>
                          {item.nameEn && item.nameEn !== item.nameAr && (
                            <div dir="ltr" className="text-[11px] text-slate-500">
                              {item.nameEn}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center text-slate-700">
                          {item.unitLabel || tr(lang, "حبة", "Piece")}
                        </td>
                        <td className="py-2.5 px-3 text-end font-mono tabular-nums font-semibold">
                          {qty}
                        </td>
                        <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                          {formatMoney(item.unitPrice, doc.order.currency)}
                        </td>
                        <td className="py-2.5 px-3 text-end font-mono font-bold tabular-nums text-slate-900">
                          {formatMoney(item.lineTotal, doc.order.currency)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-50 border-t-2 border-slate-300 font-mono font-bold text-sm">
                  <tr>
                    <td colSpan={5} className="py-3 px-3 text-end text-slate-800">
                      {tr(lang, "الإجمالي المستحق (Total Due):", "Total Due (الإجمالي المستحق):")}
                    </td>
                    <td className="py-3 px-3 text-end tabular-nums text-emerald-800">
                      {formatMoney(doc.order.totalAmount, doc.order.currency)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {doc.order.notes && (
              <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 text-xs text-slate-700">
                <strong>{tr(lang, "ملاحظات الطلب:", "Order Notes:")} </strong>
                <span>{doc.order.notes}</span>
              </div>
            )}
          </div>
        )}

        {/* Variant 2: QUOTE / RFQ */}
        {doc.kind === "quote" && (
          <div className="space-y-5">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-0.5">
                <p className="text-slate-500 font-semibold">
                  {tr(lang, "مقدم الطلب / العميل (Prepared For)", "Prepared For (Buyer / Workshop)")}
                </p>
                <p className="text-sm font-bold text-slate-900">{doc.rfq.customerName}</p>
              </div>
              <div className="sm:text-end space-y-0.5">
                <p className="text-slate-500 font-semibold">
                  {tr(lang, "رقم التواصل / واتساب", "Contact / WhatsApp")}
                </p>
                <p>
                  <bdi dir="ltr" className="font-mono font-semibold text-slate-900">
                    {doc.rfq.customerPhone}
                  </bdi>
                </p>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                  <tr>
                    <th className="py-2.5 px-3 text-start font-bold">
                      {tr(lang, "القطعة المطلوبة", "Requested Part")}
                    </th>
                    <th className="py-2.5 px-3 text-start font-bold">SKU / OEM / kVA</th>
                    <th className="py-2.5 px-3 text-end font-bold">
                      {tr(lang, "الكمية", "Qty")}
                    </th>
                    <th className="py-2.5 px-3 text-end font-bold">
                      {tr(lang, "عرض السعر الإجمالي", "Quoted Total")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr>
                    <td className="py-3 px-3 font-semibold text-slate-900">{doc.rfq.partName}</td>
                    <td className="py-3 px-3 font-mono text-slate-700">
                      <div>{doc.rfq.skuOrOem || "—"}</div>
                      {doc.rfq.generatorKva && (
                        <div className="text-[11px] text-emerald-700 font-semibold">
                          {doc.rfq.generatorKva}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-end font-mono font-semibold tabular-nums">
                      {doc.rfq.quantity}
                    </td>
                    <td className="py-3 px-3 text-end font-mono font-bold tabular-nums text-emerald-800">
                      {doc.rfq.quotedPrice !== undefined && doc.rfq.quotedCurrency
                        ? formatMoney(doc.rfq.quotedPrice, doc.rfq.quotedCurrency)
                        : tr(lang, "قيد التسعير", "Pending Quote")}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {doc.rfq.vinOrNotes && (
              <div className="p-3 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700">
                <strong>
                  {tr(lang, "بيانات الشاصي / المحرك (VIN & Fitment):", "VIN / Fitment Notes:")}{" "}
                </strong>
                <span>{doc.rfq.vinOrNotes}</span>
              </div>
            )}

            {doc.rfq.sellerNote && (
              <div className="p-3.5 rounded-lg border border-emerald-200 bg-emerald-50/70 text-xs text-slate-800">
                <strong>
                  {tr(lang, "ملاحظات المتجر وشروط التوريد:", "Store Quote Terms & Notes:")}{" "}
                </strong>
                <span>{doc.rfq.sellerNote}</span>
              </div>
            )}
          </div>
        )}

        {/* Variant 3: PAYMENT RECEIPT */}
        {doc.kind === "receipt" && (
          <div className="space-y-5">
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="bg-slate-100 px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-slate-800">
                  {tr(lang, "تفاصيل سند القبض المالي", "Payment Receipt Voucher Details")}
                </span>
                <span className="font-mono font-bold text-emerald-800 text-sm">
                  {formatMoney(doc.proof.amount, doc.proof.currency)}
                </span>
              </div>
              <dl className="divide-y divide-slate-200 text-xs">
                <div className="px-4 py-2.5 grid grid-cols-3 gap-2">
                  <dt className="text-slate-500 font-semibold">
                    {tr(lang, "استلمنا من (Received From)", "Received From (الدافع)")}
                  </dt>
                  <dd className="col-span-2 font-bold text-slate-900">{doc.proof.payerName}</dd>
                </div>
                <div className="px-4 py-2.5 grid grid-cols-3 gap-2">
                  <dt className="text-slate-500 font-semibold">
                    {tr(lang, "المبلغ والعملة (Amount)", "Amount & Currency")}
                  </dt>
                  <dd className="col-span-2 font-mono font-bold text-slate-900">
                    {formatMoney(doc.proof.amount, doc.proof.currency)} ({doc.proof.currency})
                  </dd>
                </div>
                <div className="px-4 py-2.5 grid grid-cols-3 gap-2">
                  <dt className="text-slate-500 font-semibold">
                    {tr(lang, "قناة الدفع (Payment Channel)", "Payment Channel")}
                  </dt>
                  <dd className="col-span-2 font-semibold text-slate-800">
                    {labelPaymentMethod("ar", doc.proof.method)} /{" "}
                    {labelPaymentMethod("en", doc.proof.method)}
                  </dd>
                </div>
                <div className="px-4 py-2.5 grid grid-cols-3 gap-2">
                  <dt className="text-slate-500 font-semibold">
                    {tr(lang, "مرجع الحوالة / الإيداع", "Transfer / Deposit Reference")}
                  </dt>
                  <dd className="col-span-2 font-mono font-semibold text-slate-900">
                    <bdi dir="ltr">{doc.proof.transferReference}</bdi>
                  </dd>
                </div>
                {doc.proof.orderNumber && (
                  <div className="px-4 py-2.5 grid grid-cols-3 gap-2">
                    <dt className="text-slate-500 font-semibold">
                      {tr(lang, "مرتبط بالطلب رقم", "Linked Order Ref")}
                    </dt>
                    <dd className="col-span-2 font-mono font-semibold text-slate-900">
                      <bdi dir="ltr">{doc.proof.orderNumber}</bdi>
                    </dd>
                  </div>
                )}
                {doc.proof.notes && (
                  <div className="px-4 py-2.5 grid grid-cols-3 gap-2">
                    <dt className="text-slate-500 font-semibold">
                      {tr(lang, "البيان / ملاحظات الدافع", "Payer Notes")}
                    </dt>
                    <dd className="col-span-2 text-slate-700">{doc.proof.notes}</dd>
                  </div>
                )}
                {doc.proof.reviewerNote && (
                  <div className="px-4 py-2.5 grid grid-cols-3 gap-2 bg-emerald-50/50">
                    <dt className="text-slate-600 font-semibold">
                      {tr(lang, "ملاحظة المحاسب / المراجعة", "Treasury Verification Note")}
                    </dt>
                    <dd className="col-span-2 text-emerald-900 font-medium">
                      {doc.proof.reviewerNote}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          </div>
        )}

        {/* Variant 4: CUSTOMER SUB-LEDGER ACCOUNT STATEMENT (COA-6) */}
        {doc.kind === "statement" && (
          <div className="space-y-5">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-0.5">
                <p className="text-slate-500 font-semibold">
                  {tr(lang, "صاحب الحساب / الورشة", "Account Holder / Workshop")}
                </p>
                <p className="text-sm font-bold text-slate-900">
                  {tr(lang, doc.client.nameAr, doc.client.nameEn)}
                </p>
                <p className="text-slate-600">
                  {doc.client.contactPerson} · {doc.client.cityAr} ·{" "}
                  <bdi dir="ltr" className="font-mono">
                    {doc.client.phone}
                  </bdi>
                </p>
              </div>
              <div className="sm:text-end space-y-0.5 font-mono">
                <p className="text-slate-500 font-sans font-semibold">
                  {tr(lang, "رمز العميل وحساب الذمة (ج6)", "Client Code & COA-6 Sub-Account")}
                </p>
                <p className="font-bold text-slate-900">
                  {doc.client.code} · AR {doc.client.coaSubAccountCode}
                </p>
                <p className="text-slate-700">
                  {tr(lang, "الحد الائتماني:", "Credit Limit:")}{" "}
                  <strong>{formatMoney(doc.statement.creditLimit, doc.client.currency)}</strong>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl border border-slate-200 bg-slate-50">
                <p className="text-slate-500">{tr(lang, "الرصيد الافتتاحي", "Opening Balance")}</p>
                <p className="font-mono font-bold text-slate-900 tabular-nums mt-0.5">
                  {formatMoney(doc.statement.openingBalance, doc.client.currency)}
                </p>
              </div>
              <div className="p-3 rounded-xl border border-slate-200 bg-slate-50">
                <p className="text-slate-500">{tr(lang, "إجمالي الفواتير (مدين)", "Total Debits")}</p>
                <p className="font-mono font-bold text-slate-900 tabular-nums mt-0.5">
                  {formatMoney(doc.statement.totalDebits, doc.client.currency)}
                </p>
              </div>
              <div className="p-3 rounded-xl border border-slate-200 bg-slate-50">
                <p className="text-slate-500">{tr(lang, "إجمالي السداد (دائن)", "Total Credits")}</p>
                <p className="font-mono font-bold text-emerald-700 tabular-nums mt-0.5">
                  {formatMoney(doc.statement.totalCredits, doc.client.currency)}
                </p>
              </div>
              <div className="p-3 rounded-xl border border-emerald-300 bg-emerald-50/70">
                <p className="text-emerald-900 font-semibold">
                  {tr(lang, "صافي الرصيد المستحق", "Net Balance Due")}
                </p>
                <p className="font-mono font-extrabold text-emerald-900 tabular-nums mt-0.5">
                  {formatMoney(doc.statement.balanceDue, doc.client.currency)}
                </p>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                  <tr>
                    <th className="py-2.5 px-3 text-start font-bold">
                      {tr(lang, "التاريخ", "Date")}
                    </th>
                    <th className="py-2.5 px-3 text-start font-bold">
                      {tr(lang, "المرجع", "Ref")}
                    </th>
                    <th className="py-2.5 px-3 text-start font-bold">
                      {tr(lang, "البيان وتفاصيل الأصناف", "Description & Items")}
                    </th>
                    <th className="py-2.5 px-3 text-end font-bold">
                      {tr(lang, "مدين (DR)", "Debit")}
                    </th>
                    <th className="py-2.5 px-3 text-end font-bold">
                      {tr(lang, "دائن (CR)", "Credit")}
                    </th>
                    <th className="py-2.5 px-3 text-end font-bold">
                      {tr(lang, "الرصيد التراكمي", "Running Bal.")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {doc.statement.rows.map((row) => (
                    <tr key={row.id}>
                      <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap tabular-nums">
                        {formatDateDdMmYyyy(row.date)}
                      </td>
                      <td className="py-2 px-3 font-mono font-semibold whitespace-nowrap">
                        {row.reference}
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900">
                          {tr(lang, row.descriptionAr, row.descriptionEn)}
                        </div>
                        {row.itemsSummary && (
                          <div className="text-[11px] font-mono text-slate-500">
                            {row.itemsSummary}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-end font-mono tabular-nums whitespace-nowrap">
                        {row.debit > 0 ? formatMoney(row.debit, doc.client.currency) : "—"}
                      </td>
                      <td className="py-2 px-3 text-end font-mono tabular-nums whitespace-nowrap text-emerald-700">
                        {row.credit > 0 ? formatMoney(row.credit, doc.client.currency) : "—"}
                      </td>
                      <td className="py-2 px-3 text-end font-mono font-bold tabular-nums whitespace-nowrap text-slate-900">
                        {formatMoney(row.runningBalance, doc.client.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Branded Store Invoice Footer + QR Verification Instruction */}
        <footer className="pt-4 border-t border-slate-300 text-xs text-slate-600 space-y-1.5 text-center">
          {footerAr && (
            <p dir="rtl" className="font-medium text-slate-800 whitespace-pre-line">
              {footerAr}
            </p>
          )}
          {footerEn && (
            <p dir="ltr" className="text-slate-600 whitespace-pre-line">
              {footerEn}
            </p>
          )}
          {showQrStamp && (
            <p className="inline-flex items-center justify-center gap-1.5 text-[11px] font-mono text-emerald-800 pt-1">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>
                {tr(
                  lang,
                  `تحقق علناً من صحة المستند برمز (${qrVerifyCode}) عبر:`,
                  `Verify document authenticity (${qrVerifyCode}) at:`
                )}{" "}
                {publicStoreUrl}
              </span>
            </p>
          )}
          <p dir="ltr" className="text-[11px] font-mono text-slate-400">
            {publicStoreUrl} · SPMP Yemen Verified Commercial Document
          </p>
        </footer>
      </div>
    </div>
  );
};
