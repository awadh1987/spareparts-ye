import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  FilePlus2,
  Lock,
  Send,
  UserPlus,
  X,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type {
  Currency,
  PartVertical,
  PaymentMethod,
  PurchaseOrderRecord,
  VendorBillRecord,
} from "../../types/spmp.ts";
import {
  formatDateDdMmYyyy,
  formatMoney,
  labelPaymentMethod,
  labelPoStatus,
  labelVertical,
  tr,
} from "../../utils/formatters.ts";
import { UniversalFormOpsBar } from "../UniversalOperationsKit.tsx";
import { RbacReadOnlyBanner } from "./RbacLockBadge.tsx";
import { WorkflowProcessStepper, type WorkflowStageItem } from "./StoreLaunchAndWorkflowGuide.tsx";

type ProcurementSubTab = "pos_grn" | "bills" | "vendors";

export const InboundProcurementView: React.FC = () => {
  const {
    state,
    lang,
    activeStore,
    canCurrentRole,
    addVendor,
    createPurchaseOrder,
    advancePurchaseOrderStatus,
    postGrnReceipt,
    settleVendorBill,
  } = useSpmp();

  const [subTab, setSubTab] = useState<ProcurementSubTab>("pos_grn");
  const [poStatusFilter, setPoStatusFilter] = useState<string>("all");

  const canProcure = canCurrentRole("manage_procurement");
  const canReceiveGrn =
    canCurrentRole("manage_procurement") || canCurrentRole("manage_warehouse_stock");
  const canSettleAccounting = canCurrentRole("manage_treasury_accounting");

  const storeVendors = useMemo(
    () => state.vendors.filter((v) => v.storeSlug === activeStore.slug),
    [state.vendors, activeStore.slug]
  );

  const storeWarehouses = useMemo(
    () => state.warehouses.filter((w) => w.storeSlug === activeStore.slug),
    [state.warehouses, activeStore.slug]
  );

  const storeParts = useMemo(
    () => state.parts.filter((p) => p.storeSlug === activeStore.slug),
    [state.parts, activeStore.slug]
  );

  const storePurchaseOrders = useMemo(
    () => state.purchaseOrders.filter((p) => p.storeSlug === activeStore.slug),
    [state.purchaseOrders, activeStore.slug]
  );

  const filteredPos = useMemo(() => {
    if (poStatusFilter === "all") return storePurchaseOrders;
    return storePurchaseOrders.filter((po) => po.status === poStatusFilter);
  }, [storePurchaseOrders, poStatusFilter]);

  const storeGrns = useMemo(
    () => state.grns.filter((g) => g.storeSlug === activeStore.slug),
    [state.grns, activeStore.slug]
  );

  const storeVendorBills = useMemo(
    () => state.vendorBills.filter((b) => b.storeSlug === activeStore.slug),
    [state.vendorBills, activeStore.slug]
  );

  // Add Vendor Modal State
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [vndCode, setVndCode] = useState("VND-09");
  const [vndNameAr, setVndNameAr] = useState("");
  const [vndNameEn, setVndNameEn] = useState("");
  const [vndCityAr, setVndCityAr] = useState(activeStore.cityAr);
  const [vndCityEn, setVndCityEn] = useState(activeStore.cityEn);
  const [vndPhone, setVndPhone] = useState("+967 773 400 880");
  const [vndCurrency, setVndCurrency] = useState<Currency>(activeStore.defaultCurrency);
  const [vndTermsAr, setVndTermsAr] = useState("آجل 30 يوماً");
  const [vndTermsEn, setVndTermsEn] = useState("Net 30 Days");
  const [vndVertical, setVndVertical] = useState<PartVertical>(activeStore.primaryVertical);

  // Create PO Modal State
  const [poModalOpen, setPoModalOpen] = useState(false);
  const [poVendorId, setPoVendorId] = useState("");
  const [poWarehouseId, setPoWarehouseId] = useState("");
  const [poPartId, setPoPartId] = useState("");
  const [poQty, setPoQty] = useState<number>(12);
  const [poUnitCost, setPoUnitCost] = useState<string>("");
  const [poExpectedDate, setPoExpectedDate] = useState("2026-12-18");
  const [poNotes, setPoNotes] = useState("");

  // Receive & Post GRN Modal State
  const [receivingPo, setReceivingPo] = useState<PurchaseOrderRecord | null>(null);
  const [grnReceivedQty, setGrnReceivedQty] = useState<number>(0);
  const [grnRejectedQty, setGrnRejectedQty] = useState<number>(0);
  const [grnVarianceNote, setGrnVarianceNote] = useState("");

  // Settle Vendor Bill Modal State
  const [settlingBill, setSettlingBill] = useState<VendorBillRecord | null>(null);
  const [settleMethod, setSettleMethod] = useState<PaymentMethod>("kuraimi");
  const [settleNote, setSettleNote] = useState("");

  const unpaidBillsTotalCount = storeVendorBills.filter((b) => b.status !== "paid").length;

  const p2pStepper = useMemo(() => {
    const openPos = storePurchaseOrders.filter((p) => p.status !== "grn_posted").length;
    const postedGrns = storeGrns.length;
    const paidBills = storeVendorBills.filter((b) => b.status === "paid").length;

    let currentIdx = 0;
    let nextStepAr = "أنشئ أمر شراء (PO) لمورد معتمد لبدء دورة التوريد.";
    let nextStepEn = "Create a Purchase Order (PO) to start an inbound procurement cycle.";
    let nextActionLabelAr = "+ أمر شراء جديد";
    let nextActionLabelEn = "+ New PO";
    let nextSubTab: ProcurementSubTab = "pos_grn";

    if (unpaidBillsTotalCount > 0) {
      currentIdx = 2;
      nextStepAr = `يوجد ${unpaidBillsTotalCount} فاتورة مورد مطابقة بانتظار السداد من الخزينة.`;
      nextStepEn = `${unpaidBillsTotalCount} 3-way matched vendor bill(s) awaiting payment settlement.`;
      nextActionLabelAr = "مراجعة فواتير الموردين";
      nextActionLabelEn = "Open Vendor Bills";
      nextSubTab = "bills";
    } else if (openPos > 0) {
      currentIdx = 1;
      nextStepAr = `يوجد ${openPos} أمر شراء مفتوح — نفّذ الاستلام وفحص الجودة (GRN) لتحديث متوسط التكلفة WAC.`;
      nextStepEn = `${openPos} open PO(s) — post QC GRN receipt to update WAC stock valuation.`;
      nextActionLabelAr = "استلام GRN";
      nextActionLabelEn = "Receive GRN";
      nextSubTab = "pos_grn";
    } else if (paidBills > 0) {
      currentIdx = 3;
      nextStepAr = `تم سداد ${paidBills} فاتورة مورد بنجاح وتحديث دفتر الأستاذ العام.`;
      nextStepEn = `${paidBills} vendor bill(s) paid and reconciled in the general ledger.`;
      nextActionLabelAr = "سجل الفواتير المسددة";
      nextActionLabelEn = "View Paid Bills";
      nextSubTab = "bills";
    }

    const stages: WorkflowStageItem[] = [
      {
        id: "po",
        labelAr: "أمر الشراء PO",
        labelEn: "PO",
        count: storePurchaseOrders.length,
        state: currentIdx > 0 ? "completed" : "active",
      },
      {
        id: "grn",
        labelAr: "الاستلام GRN (WAC)",
        labelEn: "GRN (WAC)",
        count: postedGrns,
        state: currentIdx > 1 ? "completed" : currentIdx === 1 ? "active" : "upcoming",
      },
      {
        id: "bill",
        labelAr: "المطابقة الثلاثية",
        labelEn: "3-Way Bill",
        count: unpaidBillsTotalCount,
        state: currentIdx > 2 ? "completed" : currentIdx === 2 ? "active" : "upcoming",
      },
      {
        id: "payment",
        labelAr: "السداد للمورد",
        labelEn: "Payment",
        count: paidBills,
        state: currentIdx === 3 ? "active" : "upcoming",
      },
    ];

    return { stages, nextStepAr, nextStepEn, nextActionLabelAr, nextActionLabelEn, nextSubTab };
  }, [storePurchaseOrders, storeGrns.length, storeVendorBills, unpaidBillsTotalCount]);

  const openGrnModal = (po: PurchaseOrderRecord) => {
    const firstLine = po.lines[0];
    setReceivingPo(po);
    setGrnReceivedQty(firstLine ? firstLine.orderedQty : 1);
    setGrnRejectedQty(0);
    setGrnVarianceNote("");
  };

  const handleCreateVendor = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canProcure || !vndNameAr.trim()) return;
    addVendor({
      storeSlug: activeStore.slug,
      code: vndCode,
      nameAr: vndNameAr,
      nameEn: vndNameEn || vndNameAr,
      cityAr: vndCityAr,
      cityEn: vndCityEn,
      phone: vndPhone,
      currency: vndCurrency,
      paymentTermsAr: vndTermsAr,
      paymentTermsEn: vndTermsEn,
      specialtyVertical: vndVertical,
    });
    setVendorModalOpen(false);
    setVndNameAr("");
    setVndNameEn("");
  };

  const handleCreatePo = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canProcure) return;
    const vendorId = poVendorId || storeVendors[0]?.id;
    const warehouseId = poWarehouseId || storeWarehouses[0]?.id;
    const part = storeParts.find((p) => p.id === (poPartId || storeParts[0]?.id));
    if (!vendorId || !warehouseId || !part) return;

    const fallbackCost = part.unitCost ?? 0;
    const parsedCost = Number(poUnitCost);
    const effectiveCost = Number.isFinite(parsedCost) && parsedCost > 0 ? parsedCost : fallbackCost;

    createPurchaseOrder({
      storeSlug: activeStore.slug,
      vendorId,
      warehouseId,
      partId: part.id,
      orderedQty: Math.max(1, poQty),
      unitCost: effectiveCost,
      expectedDate: poExpectedDate,
      notes: poNotes,
    });
    setPoModalOpen(false);
    setPoUnitCost("");
    setPoNotes("");
  };

  const handlePostGrn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!receivingPo || !canReceiveGrn) return;
    postGrnReceipt({
      poId: receivingPo.id,
      receivedQty: grnReceivedQty,
      rejectedQcQty: grnRejectedQty,
      varianceNote: grnVarianceNote,
    });
    setReceivingPo(null);
  };

  const handleSettleBill = (e: React.FormEvent) => {
    e.preventDefault();
    if (!settlingBill || !canSettleAccounting) return;
    settleVendorBill(settlingBill.id, settleMethod, settleNote);
    setSettlingBill(null);
    setSettleNote("");
  };

  return (
    <div className="space-y-6">
      <RbacReadOnlyBanner
        permission="manage_procurement"
        secondaryPermission="manage_warehouse_stock"
      />

      <WorkflowProcessStepper
        lang={lang}
        variant="p2p"
        stages={p2pStepper.stages}
        nextStepAr={p2pStepper.nextStepAr}
        nextStepEn={p2pStepper.nextStepEn}
        nextActionLabelAr={p2pStepper.nextActionLabelAr}
        nextActionLabelEn={p2pStepper.nextActionLabelEn}
        onNextAction={() => setSubTab(p2pStepper.nextSubTab)}
        onSelectStage={(stageId) => {
          if (stageId === "bill" || stageId === "payment") setSubTab("bills");
          else setSubTab("pos_grn");
        }}
      />

      {/* Top Summary & Segmented Sub-Navigation */}
      <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "المشتريات والتوريد والاستلام المخزني (Vendors -> PO -> GRN -> Bills)",
                "Inbound Procurement: Suppliers, Purchase Orders, QC GRN & Vendor Bills"
              )}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "ترحيل سند الاستلام وفحص الجودة (GRN) يرفع الرصيد الفعلي (on_hand) وينشئ فاتورة المورد وقيد اليومية (مدين مخزون 1130 / دائن موردين 2110).",
                "Posting a QC-verified GRN increments warehouse on_hand stock, generates the Vendor Bill, and posts a balanced Inventory/AP journal entry."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canProcure}
              onClick={() => setVendorModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold transition-colors whitespace-nowrap"
            >
              {!canProcure ? <Lock className="w-3.5 h-3.5" /> : <UserPlus className="w-3.5 h-3.5" />}
              <span>{tr(lang, "+ مورد جديد", "+ Add Vendor")}</span>
            </button>
            <button
              type="button"
              disabled={!canProcure}
              onClick={() => setPoModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors whitespace-nowrap"
            >
              {!canProcure ? <Lock className="w-3.5 h-3.5" /> : <FilePlus2 className="w-3.5 h-3.5" />}
              <span>{tr(lang, "+ إنشاء أمر شراء (PO)", "+ New Purchase Order")}</span>
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-1">
          <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(lang, "الموردون المعتمدون", "Registered Vendors")}
            </p>
            <p className="font-mono text-xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
              {storeVendors.length}
            </p>
          </div>
          <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(lang, "أوامر الشراء (POs)", "Purchase Orders")}
            </p>
            <p className="font-mono text-xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
              {storePurchaseOrders.length}
            </p>
          </div>
          <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(lang, "سندات الاستلام والفحص (GRNs)", "Posted QC GRNs")}
            </p>
            <p className="font-mono text-xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1">
              {storeGrns.length}
            </p>
          </div>
          <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c]">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(lang, "فواتير الموردين غير المسددة", "Unpaid Vendor Bills")}
            </p>
            <p className="font-mono text-xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1">
              {unpaidBillsTotalCount} / {storeVendorBills.length}
            </p>
          </div>
        </div>

        {/* Interactive Sub-Tabs */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] w-fit text-xs">
          <button
            type="button"
            onClick={() => setSubTab("pos_grn")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
              subTab === "pos_grn"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300 hover:text-slate-900"
            }`}
          >
            {tr(lang, "أوامر الشراء والاستلام (PO & GRN)", "Purchase Orders & QC GRN")} ({storePurchaseOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("bills")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
              subTab === "bills"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300 hover:text-slate-900"
            }`}
          >
            {tr(lang, "فواتير الموردين والسداد", "Vendor Bills & Settlements")} ({storeVendorBills.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("vendors")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap ${
              subTab === "vendors"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300 hover:text-slate-900"
            }`}
          >
            {tr(lang, "دليل الموردين", "Supplier Directory")} ({storeVendors.length})
          </button>
        </div>
      </div>

      {/* TAB 1: PO LIFECYCLE & GRN RECEIVING */}
      {subTab === "pos_grn" && (
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "دورة حياة أوامر الشراء (po_draft -> po_sent -> grn_receiving -> grn_posted)",
                  "Purchase Order Lifecycle & QC Receiving"
                )}
              </h2>

              <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] text-xs">
                {[
                  { id: "all", ar: "الكل", en: "All" },
                  { id: "po_draft", ar: "مسودة", en: "Draft" },
                  { id: "po_sent", ar: "مرسل", en: "Sent" },
                  { id: "grn_receiving", ar: "قيد الفحص", en: "QC Receiving" },
                  { id: "grn_posted", ar: "مرحّل GRN", en: "Posted" },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setPoStatusFilter(f.id)}
                    className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap ${
                      poStatusFilter === f.id
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 dark:text-slate-300"
                    }`}
                  >
                    {tr(lang, f.ar, f.en)}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-3 px-4 text-start font-semibold">
                      {tr(lang, "رقم PO / التاريخ", "PO Code / Date")}
                    </th>
                    <th className="py-3 px-4 text-start font-semibold">
                      {tr(lang, "المورد والمستودع", "Vendor & Warehouse")}
                    </th>
                    <th className="py-3 px-4 text-start font-semibold">
                      {tr(lang, "البنود والكميات", "Line Items & QC")}
                    </th>
                    <th className="py-3 px-4 text-end font-semibold">
                      {tr(lang, "الإجمالي", "PO Value")}
                    </th>
                    <th className="py-3 px-4 text-start font-semibold">
                      {tr(lang, "المرحلة", "Lifecycle Stage")}
                    </th>
                    <th className="py-3 px-4 text-end font-semibold">
                      {tr(lang, "الإجراء التشغيلي", "Action")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  {filteredPos.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        {tr(lang, "لا توجد أوامر شراء مطابقة لهذا الفلتر.", "No purchase orders match this filter.")}
                      </td>
                    </tr>
                  ) : (
                    filteredPos.map((po) => {
                      const vendor = storeVendors.find((v) => v.id === po.vendorId);
                      const wh = storeWarehouses.find((w) => w.id === po.warehouseId);
                      return (
                        <tr key={po.id} className="hover:bg-slate-50/70 dark:hover:bg-[#0e221c]/50">
                          <td className="py-3 px-4 font-mono tabular-nums">
                            <p className="font-bold text-slate-900 dark:text-emerald-50">
                              {po.poNumber}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {formatDateDdMmYyyy(po.createdAt)} · {tr(lang, "توريد:", "ETA:")}{" "}
                              {formatDateDdMmYyyy(po.expectedDate)}
                            </p>
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-semibold text-slate-900 dark:text-emerald-50">
                              {vendor ? tr(lang, vendor.nameAr, vendor.nameEn) : po.vendorId}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500">
                              {wh?.code || po.warehouseId}
                            </p>
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] tabular-nums">
                            {po.lines.map((ln, idx) => (
                              <div key={idx}>
                                <span>
                                  {ln.orderedQty}× <strong>{ln.sku}</strong> @{" "}
                                  {formatMoney(ln.unitCost, po.currency)}
                                </span>
                                {po.status === "grn_posted" && (
                                  <span className="text-slate-500 ms-1.5">
                                    (Acc: {Math.max(0, ln.receivedQty - ln.rejectedQcQty)} / Rej:{" "}
                                    {ln.rejectedQcQty})
                                  </span>
                                )}
                              </div>
                            ))}
                          </td>
                          <td className="py-3 px-4 text-end font-mono font-bold tabular-nums whitespace-nowrap">
                            {formatMoney(po.totalAmount, po.currency)}
                          </td>
                          <td className="py-3 px-4 font-semibold text-emerald-700 dark:text-emerald-400">
                            {labelPoStatus(lang, po.status)}
                          </td>
                          <td className="py-3 px-4 text-end">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {po.status === "po_draft" && (
                                <button
                                  type="button"
                                  disabled={!canProcure}
                                  onClick={() => advancePurchaseOrderStatus(po.id, "po_sent")}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold whitespace-nowrap"
                                >
                                  {!canProcure ? (
                                    <Lock className="w-3 h-3" />
                                  ) : (
                                    <Send className="w-3 h-3" />
                                  )}
                                  <span>{tr(lang, "إرسال للمورد", "Send PO")}</span>
                                </button>
                              )}

                              {po.status === "po_sent" && (
                                <button
                                  type="button"
                                  disabled={!canProcure}
                                  onClick={() =>
                                    advancePurchaseOrderStatus(po.id, "grn_receiving")
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-600 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-45 disabled:cursor-not-allowed font-semibold whitespace-nowrap"
                                >
                                  {!canProcure && <Lock className="w-3 h-3" />}
                                  <span>{tr(lang, "بدء الفحص", "Start QC")}</span>
                                </button>
                              )}

                              {(po.status === "po_sent" || po.status === "grn_receiving") && (
                                <button
                                  type="button"
                                  disabled={!canReceiveGrn}
                                  onClick={() => openGrnModal(po)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold whitespace-nowrap"
                                >
                                  {!canReceiveGrn ? (
                                    <Lock className="w-3 h-3" />
                                  ) : (
                                    <ClipboardCheck className="w-3.5 h-3.5" />
                                  )}
                                  <span>{tr(lang, "استلام وترحيل GRN", "Receive & Post GRN")}</span>
                                </button>
                              )}

                              {po.status === "grn_posted" && (
                                <span className="inline-flex items-center gap-1 text-slate-500 font-medium whitespace-nowrap">
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                  <span>{tr(lang, "مكتمل ومرحّل", "GRN Posted")}</span>
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Posted GRNs History */}
          <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
            <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "سجل سندات الاستلام المخزني وفحص الجودة (GRN & QC Variance Log)",
                "Posted Goods Receipt Notes (GRN) & QC Inspection Log"
              )}
            </h2>

            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-2.5 px-4 text-start font-semibold">GRN / PO</th>
                    <th className="py-2.5 px-4 text-start font-semibold">
                      {tr(lang, "التاريخ", "Date")}
                    </th>
                    <th className="py-2.5 px-4 text-end font-semibold">
                      {tr(lang, "مقبول للفحص", "Accepted Qty")}
                    </th>
                    <th className="py-2.5 px-4 text-end font-semibold">
                      {tr(lang, "مرفوض QC", "Rejected QC")}
                    </th>
                    <th className="py-2.5 px-4 text-start font-semibold">
                      {tr(lang, "نتيجة الفحص والملاحظات", "QC Result & Variance Note")}
                    </th>
                    <th className="py-2.5 px-4 text-start font-semibold">
                      {tr(lang, "المستلم", "Received By")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  {storeGrns.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        {tr(lang, "لا توجد سندات استلام مرحلة بعد.", "No posted GRNs yet.")}
                      </td>
                    </tr>
                  ) : (
                    storeGrns.map((grn) => (
                      <tr key={grn.id}>
                        <td className="py-2.5 px-4 font-mono tabular-nums">
                          <span className="font-bold text-slate-900 dark:text-emerald-50">
                            {grn.grnNumber}
                          </span>{" "}
                          <span className="text-slate-500">/ {grn.poNumber}</span>
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">
                          {formatDateDdMmYyyy(grn.createdAt)}
                        </td>
                        <td className="py-2.5 px-4 text-end font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          +{grn.receivedAcceptedQty}
                        </td>
                        <td className="py-2.5 px-4 text-end font-mono tabular-nums text-amber-700 dark:text-amber-400">
                          {grn.rejectedQcQty}
                        </td>
                        <td className="py-2.5 px-4 text-slate-700 dark:text-slate-200">
                          <span className="font-semibold">
                            {grn.qcStatus === "passed"
                              ? tr(lang, "مطابق", "QC Passed")
                              : tr(lang, "فرق مسجل", "Variance Noted")}
                          </span>
                          {" · "}
                          <span className="text-slate-500">{grn.varianceNote}</span>
                        </td>
                        <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                          {grn.receivedBy}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: VENDOR BILLS & TREASURY SETTLEMENTS */}
      {subTab === "bills" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "فواتير الموردين وسندات الصرف من الخزينة والمحافظ",
                  "Vendor Bills & Treasury AP Settlements"
                )}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {tr(
                  lang,
                  "سداد فاتورة المورد يخصم من الخزينة أو المحفظة المختارة ويقفل ذمة المورد (مدين ذمم موردين 2110 / دائن خزينة 111x).",
                  "Settling a vendor bill credits the selected Treasury wallet/cashbox and debits Vendor Accounts Payable (2110)."
                )}
              </p>
            </div>
          </div>

          {!canSettleAccounting && (
            <RbacReadOnlyBanner permission="manage_treasury_accounting" />
          )}

          <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                <tr>
                  <th className="py-3 px-4 text-start font-semibold">
                    {tr(lang, "رقم الفاتورة / المرجع", "Bill / PO & GRN")}
                  </th>
                  <th className="py-3 px-4 text-start font-semibold">
                    {tr(lang, "المورد", "Vendor")}
                  </th>
                  <th className="py-3 px-4 text-start font-semibold">
                    {tr(lang, "تاريخ الاستحقاق", "Due Date")}
                  </th>
                  <th className="py-3 px-4 text-end font-semibold">
                    {tr(lang, "قيمة الفاتورة", "Total Bill")}
                  </th>
                  <th className="py-3 px-4 text-end font-semibold">
                    {tr(lang, "المتبقي للسداد", "Outstanding")}
                  </th>
                  <th className="py-3 px-4 text-end font-semibold">
                    {tr(lang, "السداد المالي", "Settlement")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                {storeVendorBills.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      {tr(lang, "لا توجد فواتير موردين مسجلة حالياً.", "No vendor bills recorded.")}
                    </td>
                  </tr>
                ) : (
                  storeVendorBills.map((bill) => {
                    const vendor = storeVendors.find((v) => v.id === bill.vendorId);
                    const outstanding = Math.max(0, bill.totalAmount - bill.paidAmount);
                    return (
                      <tr key={bill.id}>
                        <td className="py-3 px-4 font-mono tabular-nums">
                          <p className="font-bold text-slate-900 dark:text-emerald-50">
                            {bill.billNumber}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {bill.poNumber}
                            {bill.grnNumber ? ` · ${bill.grnNumber}` : ""}
                          </p>
                        </td>
                        <td className="py-3 px-4 font-semibold">
                          {vendor ? tr(lang, vendor.nameAr, vendor.nameEn) : bill.vendorId}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {formatDateDdMmYyyy(bill.dueDate)}
                        </td>
                        <td className="py-3 px-4 text-end font-mono tabular-nums">
                          {formatMoney(bill.totalAmount, bill.currency)}
                        </td>
                        <td className="py-3 px-4 text-end font-mono font-bold tabular-nums">
                          {outstanding > 0 ? (
                            <span className="text-amber-700 dark:text-amber-400">
                              {formatMoney(outstanding, bill.currency)}
                            </span>
                          ) : (
                            <span className="text-emerald-700 dark:text-emerald-400">
                              0 {bill.currency}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-end">
                          {bill.status === "paid" ? (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              {tr(lang, "مسددة بالكامل", "Paid & Settled")}
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={!canSettleAccounting}
                              onClick={() => setSettlingBill(bill)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold whitespace-nowrap"
                            >
                              {!canSettleAccounting ? (
                                <Lock className="w-3 h-3" />
                              ) : (
                                <CreditCard className="w-3.5 h-3.5" />
                              )}
                              <span>{tr(lang, "سداد من الخزينة", "Settle Bill")}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 3: SUPPLIER DIRECTORY */}
      {subTab === "vendors" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
            {tr(lang, "دليل موردي قطع الغيار والوكلاء المعتمدين", "Store Approved Suppliers & OEM Vendors")}
          </h2>

          <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                <tr>
                  <th className="py-3 px-4 text-start font-semibold">
                    {tr(lang, "الكود / اسم المورد", "Code / Supplier Name")}
                  </th>
                  <th className="py-3 px-4 text-start font-semibold">
                    {tr(lang, "التخصص", "Specialty")}
                  </th>
                  <th className="py-3 px-4 text-start font-semibold">
                    {tr(lang, "المدينة والهاتف", "City & Contact")}
                  </th>
                  <th className="py-3 px-4 text-start font-semibold">
                    {tr(lang, "شروط الدفع", "Payment Terms")}
                  </th>
                  <th className="py-3 px-4 text-end font-semibold">
                    {tr(lang, "الذمم المفتوحة (AP)", "Open AP Balance")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                {storeVendors.map((vnd) => {
                  const openAp = storeVendorBills
                    .filter((b) => b.vendorId === vnd.id && b.status !== "paid")
                    .reduce((sum, b) => sum + Math.max(0, b.totalAmount - b.paidAmount), 0);
                  return (
                    <tr key={vnd.id}>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900 dark:text-emerald-50">
                          {tr(lang, vnd.nameAr, vnd.nameEn)}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">{vnd.code}</p>
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                        {labelVertical(lang, vnd.specialtyVertical)}
                      </td>
                      <td className="py-3 px-4">
                        <span>{tr(lang, vnd.cityAr, vnd.cityEn)}</span>
                        <span className="mx-1.5 text-slate-400">·</span>
                        <span className="font-mono">{vnd.phone}</span>
                      </td>
                      <td className="py-3 px-4">
                        {tr(lang, vnd.paymentTermsAr, vnd.paymentTermsEn)} ·{" "}
                        <span className="font-mono">{vnd.currency}</span>
                      </td>
                      <td className="py-3 px-4 text-end font-mono font-bold tabular-nums">
                        {formatMoney(openAp, vnd.currency)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* MODAL 1: + Add Vendor */}
      {vendorModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "تسجيل مورد جديد في دليل المتجر", "Register New Store Supplier")}
              </h3>
              <button
                type="button"
                onClick={() => setVendorModalOpen(false)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateVendor} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "كود المورد *", "Vendor Code *")}
                </label>
                <input
                  type="text"
                  required
                  value={vndCode}
                  onChange={(e) => setVndCode(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "عملة التوريد", "Billing Currency")}
                </label>
                <select
                  value={vndCurrency}
                  onChange={(e) => setVndCurrency(e.target.value as Currency)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  <option value="YER">YER</option>
                  <option value="USD">USD</option>
                  <option value="SAR">SAR</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم المورد (عربي) *", "Supplier Name (Arabic) *")}
                </label>
                <input
                  type="text"
                  required
                  value={vndNameAr}
                  onChange={(e) => setVndNameAr(e.target.value)}
                  placeholder="شركة الخليج لتوريد قطع الغيار"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم المورد (English)", "Supplier Name (English)")}
                </label>
                <input
                  type="text"
                  value={vndNameEn}
                  onChange={(e) => setVndNameEn(e.target.value)}
                  placeholder="Gulf Spare Parts Supply Co."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المدينة", "City")}
                </label>
                <input
                  type="text"
                  value={lang === "ar" ? vndCityAr : vndCityEn}
                  onChange={(e) => {
                    setVndCityAr(e.target.value);
                    setVndCityEn(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "رقم الهاتف", "Contact Phone")}
                </label>
                <input
                  type="text"
                  value={vndPhone}
                  onChange={(e) => setVndPhone(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "قطاع التوريد", "Specialty Vertical")}
                </label>
                <select
                  value={vndVertical}
                  onChange={(e) => setVndVertical(e.target.value as PartVertical)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  <option value="auto_vehicle">{labelVertical(lang, "auto_vehicle")}</option>
                  <option value="industrial_generator_machinery">
                    {labelVertical(lang, "industrial_generator_machinery")}
                  </option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "شروط السداد", "Payment Terms")}
                </label>
                <input
                  type="text"
                  value={lang === "ar" ? vndTermsAr : vndTermsEn}
                  onChange={(e) => {
                    setVndTermsAr(e.target.value);
                    setVndTermsEn(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setVendorModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "حفظ المورد", "Save Vendor")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: + Create Purchase Order */}
      {poModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "إنشاء أمر شراء جديد (PO Draft)", "Create Purchase Order (po_draft)")}
              </h3>
              <button
                type="button"
                onClick={() => setPoModalOpen(false)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreatePo} className="space-y-3.5">
              <UniversalFormOpsBar
                compact
                enableDraftsAndApprovals
                scope="store"
                storeSlug={activeStore.slug}
                module="procurement"
                formKey={`po_create_${activeStore.slug}`}
                titleAr="أمر شراء توريد مخزني (PO)"
                titleEn="Purchase Order Processing Form"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "المورد *", "Supplier *")}
                  </label>
                  <select
                    value={poVendorId || storeVendors[0]?.id || ""}
                    onChange={(e) => setPoVendorId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  >
                    {storeVendors.map((v) => (
                      <option key={v.id} value={v.id}>
                        {tr(lang, v.nameAr, v.nameEn)} ({v.currency})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "مستودع الاستلام *", "Destination Warehouse *")}
                  </label>
                  <select
                    value={poWarehouseId || storeWarehouses[0]?.id || ""}
                    onChange={(e) => setPoWarehouseId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  >
                    {storeWarehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} — {tr(lang, w.nameAr, w.nameEn)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الصنف المطلوب توريده (SKU) *", "Part SKU to Order *")}
                </label>
                <select
                  value={poPartId || storeParts[0]?.id || ""}
                  onChange={(e) => setPoPartId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  {storeParts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.sku} — {tr(lang, p.nameAr, p.nameEn)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "الكمية المطلوبة *", "Ordered Qty *")}
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={poQty}
                    onChange={(e) => setPoQty(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "تكلفة الوحدة", "Unit Cost")}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min={0.5}
                    value={poUnitCost}
                    onChange={(e) => setPoUnitCost(e.target.value)}
                    placeholder={tr(lang, "تلقائي من الصنف", "Auto from SKU")}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "تاريخ التوريد المتوقع", "Expected Date")}
                  </label>
                  <input
                    type="date"
                    value={poExpectedDate}
                    onChange={(e) => setPoExpectedDate(e.target.value)}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "شروط وملاحظات الشحن", "Shipping & QC Notes")}
                </label>
                <input
                  type="text"
                  value={poNotes}
                  onChange={(e) => setPoNotes(e.target.value)}
                  placeholder={tr(
                    lang,
                    "توريد أصلي مرفق بشهادة المنشأ وأرقام الدفعة...",
                    "OEM batch verification required upon warehouse arrival..."
                  )}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPoModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "حفظ مسودة أمر الشراء", "Create Draft PO")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Receive & Post GRN (with QC Inspection & Variance) */}
      {receivingPo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "فحص واستلام مخزني (GRN) —", "QC & Post GRN —")} {receivingPo.poNumber}
              </h3>
              <button
                type="button"
                onClick={() => setReceivingPo(null)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {receivingPo.lines[0] && (
              <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#0e221c] border border-slate-200 dark:border-[#214237] space-y-1 font-mono tabular-nums">
                <p className="font-bold text-slate-900 dark:text-emerald-50">
                  {receivingPo.lines[0].sku} —{" "}
                  {tr(lang, receivingPo.lines[0].nameAr, receivingPo.lines[0].nameEn)}
                </p>
                <p className="text-slate-600 dark:text-slate-300">
                  {tr(lang, "الكمية المطلوبة في PO:", "Ordered Qty:")}{" "}
                  <strong>{receivingPo.lines[0].orderedQty}</strong> ·{" "}
                  {tr(lang, "التكلفة:", "Unit Cost:")}{" "}
                  {formatMoney(receivingPo.lines[0].unitCost, receivingPo.currency)}
                </p>
              </div>
            )}

            <form onSubmit={handlePostGrn} className="space-y-3.5">
              <UniversalFormOpsBar
                compact
                enableDraftsAndApprovals
                scope="store"
                storeSlug={activeStore.slug}
                module="procurement"
                formKey={`grn_post_${activeStore.slug}`}
                titleAr="ترحيل استلام بضاعة وإصدار فاتورة مورد لدفتر الأستاذ (GRN -> GL)"
                titleEn="GRN Inventory & Vendor Bill GL Posting Form"
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "الكمية الواردة فعلياً *", "Total Delivered Qty *")}
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={grnReceivedQty}
                    onChange={(e) => setGrnReceivedQty(Math.max(0, Number(e.target.value) || 0))}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "مرفوض فحص الجودة (QC)", "Rejected QC Qty")}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={grnReceivedQty}
                    value={grnRejectedQty}
                    onChange={(e) =>
                      setGrnRejectedQty(
                        Math.min(grnReceivedQty, Math.max(0, Number(e.target.value) || 0))
                      )
                    }
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>

              <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/25 font-mono flex items-center justify-between tabular-nums">
                <span>{tr(lang, "صافي الكمية المقبولة للمخزون (on_hand):", "Net Accepted to Stock:")}</span>
                <strong className="text-sm text-emerald-700 dark:text-emerald-400">
                  +{Math.max(0, grnReceivedQty - grnRejectedQty)}
                </strong>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "ملاحظات الفحص الفني / سبب الفرق", "QC Inspection / Variance Note")}
                </label>
                <input
                  type="text"
                  value={grnVarianceNote}
                  onChange={(e) => setGrnVarianceNote(e.target.value)}
                  placeholder={tr(
                    lang,
                    "مثال: مطابقة أرقام OEM وسلامة العبوات...",
                    "e.g. Verified OEM seals; 1 dented filter rejected..."
                  )}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReceivingPo(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "ترحيل GRN وإصدار فاتورة المورد", "Post GRN & Generate Vendor Bill")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: Settle Vendor Bill from Treasury */}
      {settlingBill && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "سند صرف وسداد فاتورة مورد —", "Settle Vendor Bill —")}{" "}
                {settlingBill.billNumber}
              </h3>
              <button
                type="button"
                onClick={() => setSettlingBill(null)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#0e221c] border border-slate-200 dark:border-[#214237] flex items-center justify-between font-mono tabular-nums">
              <span>{tr(lang, "المبلغ المستحق للسداد:", "Amount to Settle:")}</span>
              <strong className="text-sm text-emerald-700 dark:text-emerald-400">
                {formatMoney(
                  Math.max(0, settlingBill.totalAmount - settlingBill.paidAmount),
                  settlingBill.currency
                )}
              </strong>
            </div>

            <form onSubmit={handleSettleBill} className="space-y-3.5">
              <UniversalFormOpsBar
                compact
                enableDraftsAndApprovals
                scope="store"
                storeSlug={activeStore.slug}
                module="treasury_gl"
                formKey={`settle_vendor_bill_${activeStore.slug}`}
                titleAr="سند صرف وسداد ذمم موردين وترحيل للخزينة والأستاذ العام"
                titleEn="Vendor Bill Payment Voucher & Treasury GL Posting"
              />
              <div>
                <label className="block font-semibold mb-1.5">
                  {tr(lang, "حساب الخزينة / المحفظة المسدد منها *", "Pay From Treasury Account *")}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      "kuraimi",
                      "jawali",
                      "onecash",
                      "jeeb",
                      "bank_transfer",
                      "cash",
                    ] as PaymentMethod[]
                  ).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSettleMethod(m)}
                      className={`py-2 px-2.5 rounded-lg border font-semibold text-start transition-colors ${
                        settleMethod === m
                          ? "border-emerald-600 bg-emerald-600 text-white"
                          : "border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                      }`}
                    >
                      {labelPaymentMethod(lang, m)}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "مرجع سند الصرف / الحوالة", "Payment Voucher / Transfer Reference")}
                </label>
                <input
                  type="text"
                  value={settleNote}
                  onChange={(e) => setSettleNote(e.target.value)}
                  placeholder="VCH-AP-2026-901"
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSettlingBill(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "اعتماد السداد وترحيل القيد", "Confirm Settlement & Post GL")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
