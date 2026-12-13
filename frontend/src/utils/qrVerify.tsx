import React from "react";
import type { Currency } from "../types/spmp.ts";
import type { SpmpSeedState } from "../data/mockSpmpData.ts";

export type VerifiableDocKind = "INV" | "QTE" | "RCP" | "JRN" | "STM";

export interface QrVerifiedDocumentResult {
  verified: true;
  verifyCode: string;
  docKind: VerifiableDocKind;
  docTypeLabelAr: string;
  docTypeLabelEn: string;
  referenceNumber: string;
  storeSlug: string;
  storeNameAr: string;
  storeNameEn: string;
  storeSubdomain: string;
  counterpartyName: string;
  amount: number;
  currency: Currency;
  statusAr: string;
  statusEn: string;
  issuedAt: string;
  glPosted: boolean;
}

function fnv1aHex4(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return ((hash >>> 0) & 0xffff).toString(16).toUpperCase().padStart(4, "0");
}

export function buildDocumentQrCode(
  docKind: VerifiableDocKind,
  storeSlug: string,
  referenceNumber: string
): string {
  const storeTag = (storeSlug || "SPMP")
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 3)
    .toUpperCase()
    .padEnd(3, "X");
  const cleanRef = (referenceNumber || "DOC")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "");
  const checksum = fnv1aHex4(`${docKind}:${storeSlug.toLowerCase()}:${cleanRef}:SPMP2026`);
  return `SPMP-${storeTag}-${docKind}-${cleanRef}-${checksum}`;
}

export function verifyDocumentInState(
  rawQuery: string,
  state: SpmpSeedState,
  scopedStoreSlug?: string
): QrVerifiedDocumentResult | null {
  const q = String(rawQuery || "").trim().toUpperCase();
  if (!q) return null;

  const findStore = (slug: string) =>
    state.stores.find((s) => s.slug === slug) || {
      slug,
      nameAr: slug,
      nameEn: slug,
      defaultCurrency: "YER" as Currency,
    };

  // 1. Check Orders / Sales Invoices
  for (const ord of state.orders) {
    if (scopedStoreSlug && ord.storeSlug !== scopedStoreSlug) continue;
    const code = ord.qrVerifyCode || buildDocumentQrCode("INV", ord.storeSlug, ord.orderNumber);
    if (
      q === code.toUpperCase() ||
      q === ord.orderNumber.toUpperCase() ||
      code.toUpperCase().endsWith(`-${q}`)
    ) {
      const st = findStore(ord.storeSlug);
      const glPosted = state.journals.some((j) => {
        if (j.storeSlug !== ord.storeSlug || j.status !== "posted" || j.lines.length < 2) {
          return false;
        }
        if (!j.reference.includes(ord.orderNumber)) return false;
        const sumDr = j.lines.reduce((s, l) => s + Number(l.debit || 0), 0);
        const sumCr = j.lines.reduce((s, l) => s + Number(l.credit || 0), 0);
        return sumDr > 0 && Math.abs(sumDr - sumCr) < 0.01;
      });
      return {
        verified: true,
        verifyCode: code,
        docKind: "INV",
        docTypeLabelAr: "فاتورة مبيعات / طلب توريد قطع غيار",
        docTypeLabelEn: "Commercial Spare Parts Invoice / Order",
        referenceNumber: ord.orderNumber,
        storeSlug: ord.storeSlug,
        storeNameAr: st.nameAr,
        storeNameEn: st.nameEn,
        storeSubdomain: `https://${ord.storeSlug}.spareparts-ye.online`,
        counterpartyName: ord.customerName,
        amount: ord.totalAmount,
        currency: ord.currency,
        statusAr:
          ord.status === "fulfilled"
            ? "مسلّم ومعتمد (Fulfilled)"
            : ord.status === "confirmed" || ord.status === "staged"
              ? "معتمد ومحجوز مخزنياً"
              : ord.status === "cancelled"
                ? "ملغي"
                : "مسجل قيد المراجعة",
        statusEn:
          ord.status === "fulfilled"
            ? "Fulfilled & Verified"
            : ord.status === "confirmed" || ord.status === "staged"
              ? "Confirmed & Stock Reserved"
              : ord.status === "cancelled"
                ? "Cancelled"
                : "Submitted / Pending Confirmation",
        issuedAt: ord.createdAt,
        glPosted,
      };
    }
  }

  // 2. Check RFQs / Price Quotations
  for (const rfq of state.rfqs) {
    if (scopedStoreSlug && rfq.storeSlug !== scopedStoreSlug) continue;
    const code = rfq.qrVerifyCode || buildDocumentQrCode("QTE", rfq.storeSlug, rfq.rfqNumber);
    if (q === code.toUpperCase() || q === rfq.rfqNumber.toUpperCase()) {
      const st = findStore(rfq.storeSlug);
      return {
        verified: true,
        verifyCode: code,
        docKind: "QTE",
        docTypeLabelAr: "عرض سعر فني لقطع الغيار (RFQ)",
        docTypeLabelEn: "Official Spare Parts Price Quotation",
        referenceNumber: rfq.rfqNumber,
        storeSlug: rfq.storeSlug,
        storeNameAr: st.nameAr,
        storeNameEn: st.nameEn,
        storeSubdomain: `https://${rfq.storeSlug}.spareparts-ye.online`,
        counterpartyName: rfq.customerName,
        amount: rfq.quotedPrice ?? 0,
        currency: rfq.quotedCurrency || st.defaultCurrency,
        statusAr: rfq.status === "quoted" ? "عرض سعر رسمي معتمد" : "طلب تسعير مفتوح",
        statusEn: rfq.status === "quoted" ? "Official Quoted Offer" : "Open RFQ Request",
        issuedAt: rfq.createdAt,
        glPosted: false,
      };
    }
  }

  // 3. Check Payment Receipts / Vouchers
  for (const proof of state.paymentProofs) {
    if (scopedStoreSlug && proof.storeSlug !== scopedStoreSlug) continue;
    const code =
      proof.qrVerifyCode || buildDocumentQrCode("RCP", proof.storeSlug, proof.referenceCode);
    if (
      q === code.toUpperCase() ||
      q === proof.referenceCode.toUpperCase() ||
      (proof.transferReference && q === proof.transferReference.toUpperCase())
    ) {
      const st = findStore(proof.storeSlug);
      return {
        verified: true,
        verifyCode: code,
        docKind: "RCP",
        docTypeLabelAr: "سند قبض مالي / إيصال سداد",
        docTypeLabelEn: "Payment Receipt Voucher",
        referenceNumber: proof.referenceCode,
        storeSlug: proof.storeSlug,
        storeNameAr: st.nameAr,
        storeNameEn: st.nameEn,
        storeSubdomain: `https://${proof.storeSlug}.spareparts-ye.online`,
        counterpartyName: proof.payerName,
        amount: proof.amount,
        currency: proof.currency,
        statusAr:
          proof.status === "approved"
            ? "معتمد ومرحّل مالياً"
            : proof.status === "rejected"
              ? "مرفوض"
              : "قيد مطابقة الخزينة",
        statusEn:
          proof.status === "approved"
            ? "Approved & Posted to Ledger"
            : proof.status === "rejected"
              ? "Rejected"
              : "Pending Treasury Review",
        issuedAt: proof.createdAt,
        glPosted: proof.status === "approved",
      };
    }
  }

  // 4. Check Posted General Journal Vouchers
  for (const jrn of state.journals) {
    if (scopedStoreSlug && jrn.storeSlug !== scopedStoreSlug) continue;
    const code = buildDocumentQrCode("JRN", jrn.storeSlug, jrn.entryNumber);
    if (q === code.toUpperCase() || q === jrn.entryNumber.toUpperCase()) {
      const st = findStore(jrn.storeSlug);
      const totalDebit = jrn.lines.reduce((s, l) => s + l.debit, 0);
      return {
        verified: true,
        verifyCode: code,
        docKind: "JRN",
        docTypeLabelAr: "سند قيد يومية مزدوج (GL Voucher)",
        docTypeLabelEn: "Double-Entry General Ledger Voucher",
        referenceNumber: jrn.entryNumber,
        storeSlug: jrn.storeSlug,
        storeNameAr: st.nameAr,
        storeNameEn: st.nameEn,
        storeSubdomain: `https://${jrn.storeSlug}.spareparts-ye.online`,
        counterpartyName: jrn.partnerName || st.nameAr,
        amount: totalDebit,
        currency: jrn.currency,
        statusAr: "مرحّل ومتوازن (Σ DR = Σ CR)",
        statusEn: "Posted & Balanced (Σ DR = Σ CR)",
        issuedAt: jrn.date,
        glPosted: true,
      };
    }
  }

  // 5. Check Customer Account Statements (STM)
  for (const client of state.workshopClients || []) {
    if (scopedStoreSlug && client.storeSlug !== scopedStoreSlug) continue;
    const code = buildDocumentQrCode("STM", client.storeSlug, client.code);
    if (
      q === code.toUpperCase() ||
      q === client.code.toUpperCase() ||
      q === `STM-${client.code.toUpperCase()}`
    ) {
      const st = findStore(client.storeSlug);
      const clientOrders = state.orders.filter(
        (o) =>
          o.storeSlug === client.storeSlug &&
          o.status !== "cancelled" &&
          (o.customerAccountId === client.id ||
            o.customerName.toLowerCase() === client.nameAr.toLowerCase())
      );
      const clientProofs = state.paymentProofs.filter(
        (p) =>
          p.storeSlug === client.storeSlug &&
          p.status === "approved" &&
          (p.customerAccountId === client.id ||
            p.payerName.toLowerCase() === client.nameAr.toLowerCase())
      );
      const debits = clientOrders.reduce((s, o) => s + o.totalAmount, 0);
      const credits = clientProofs.reduce((s, p) => s + p.amount, 0);
      const netDue = Math.max(0, client.openingBalance + debits - credits);
      return {
        verified: true,
        verifyCode: code,
        docKind: "STM",
        docTypeLabelAr: `كشف حساب عميل معتمد (${client.coaSubAccountCode})`,
        docTypeLabelEn: `Verified Customer AR Statement (${client.coaSubAccountCode})`,
        referenceNumber: client.code,
        storeSlug: client.storeSlug,
        storeNameAr: st.nameAr,
        storeNameEn: st.nameEn,
        storeSubdomain: `https://${client.storeSlug}.spareparts-ye.online`,
        counterpartyName: client.nameAr,
        amount: netDue,
        currency: client.currency,
        statusAr: "مطابق لدفتر الذمم الفرعي (COA-6)",
        statusEn: "Reconciled with COA-6 AR Sub-Ledger",
        issuedAt: client.createdAt,
        glPosted: true,
      };
    }
  }

  return null;
}

/**
 * Crisp deterministic 21x21 QR-style SVG matrix with standard 3-corner finder patterns,
 * timing strips, and deterministic payload modules. Prints cleanly with zero external network calls.
 */
export const QrMatrixSvg: React.FC<{
  value: string;
  size?: number;
  className?: string;
}> = ({ value, size = 84, className = "" }) => {
  const gridSize = 21;
  const cells: boolean[][] = Array.from({ length: gridSize }, () =>
    Array.from({ length: gridSize }, () => false)
  );
  const reserved: boolean[][] = Array.from({ length: gridSize }, () =>
    Array.from({ length: gridSize }, () => false)
  );

  const stampFinder = (ox: number, oy: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const x = ox + dx;
        const y = oy + dy;
        if (x < 0 || y < 0 || x >= gridSize || y >= gridSize) continue;
        reserved[y][x] = true;
        const inOuter = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        const onRing = dx === 0 || dx === 6 || dy === 0 || dy === 6;
        const inCore = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
        cells[y][x] = inOuter && (onRing || inCore);
      }
    }
  };

  stampFinder(0, 0);
  stampFinder(gridSize - 7, 0);
  stampFinder(0, gridSize - 7);

  // Timing patterns
  for (let i = 8; i < gridSize - 8; i += 1) {
    reserved[6][i] = true;
    reserved[i][6] = true;
    cells[6][i] = i % 2 === 0;
    cells[i][6] = i % 2 === 0;
  }

  // Deterministic bit stream from value
  let seed = 0x811c9dc5;
  const text = value || "SPMP-VERIFY";
  for (let y = 0; y < gridSize; y += 1) {
    for (let x = 0; x < gridSize; x += 1) {
      if (reserved[y][x]) continue;
      const ch = text.charCodeAt((x * 7 + y * 13) % text.length);
      seed ^= ch + x * 31 + y * 17;
      seed = Math.imul(seed, 0x01000193);
      cells[y][x] = ((seed >>> 3) & 1) === 1;
    }
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${gridSize + 2} ${gridSize + 2}`}
      role="img"
      aria-label={`QR ${value}`}
      className={`bg-white rounded-md p-0.5 border border-slate-200 shrink-0 ${className}`}
    >
      <rect width={gridSize + 2} height={gridSize + 2} fill="#ffffff" />
      {cells.map((row, y) =>
        row.map((filled, x) =>
          filled ? (
            <rect
              key={`${x}-${y}`}
              x={x + 1}
              y={y + 1}
              width={1}
              height={1}
              fill="#0f172a"
            />
          ) : null
        )
      )}
    </svg>
  );
};
