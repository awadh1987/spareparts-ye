import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Lock,
  PackageCheck,
  Printer,
  Scissors,
  Truck,
  X,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type {
  DispatchTripRecord,
  DispatchTripStatus,
  OrderRecord,
} from "../../types/spmp.ts";
import {
  computeAvailableBucket,
  formatDateDdMmYyyy,
  formatMoney,
  labelOrderStatus,
  labelTripStatus,
  tr,
} from "../../utils/formatters.ts";
import { SpmpGoogleMapsHub } from "../SpmpGoogleMapsHub.tsx";
import { UniversalFormOpsBar } from "../UniversalOperationsKit.tsx";
import { RbacReadOnlyBanner } from "./RbacLockBadge.tsx";
import { WorkflowProcessStepper, type WorkflowStageItem } from "./StoreLaunchAndWorkflowGuide.tsx";

export const OutboundDispatchPodView: React.FC = () => {
  const {
    state,
    lang,
    activeStore,
    canCurrentRole,
    stageOrderWithPickPack,
    splitBulkPartUnits,
    createDispatchTrip,
    updateDispatchTripPod,
  } = useSpmp();

  const canWarehouse = canCurrentRole("manage_warehouse_stock");
  const canDispatch = canCurrentRole("manage_dispatch_pod");

  const storeWarehouses = useMemo(
    () => state.warehouses.filter((w) => w.storeSlug === activeStore.slug),
    [state.warehouses, activeStore.slug]
  );

  const storeParts = useMemo(
    () => state.parts.filter((p) => p.storeSlug === activeStore.slug),
    [state.parts, activeStore.slug]
  );

  const storeBuckets = useMemo(
    () => state.stockBuckets.filter((b) => b.storeSlug === activeStore.slug),
    [state.stockBuckets, activeStore.slug]
  );

  const storeOrders = useMemo(
    () => state.orders.filter((o) => o.storeSlug === activeStore.slug),
    [state.orders, activeStore.slug]
  );

  const storeRfqs = useMemo(
    () => state.rfqs.filter((r) => r.storeSlug === activeStore.slug),
    [state.rfqs, activeStore.slug]
  );

  const storeTrips = useMemo(
    () => state.dispatchTrips.filter((t) => t.storeSlug === activeStore.slug),
    [state.dispatchTrips, activeStore.slug]
  );

  const o2cDispatchStepper = useMemo(() => {
    const openRfqs = storeRfqs.filter((r) => r.status === "open").length;
    const quotedRfqs = storeRfqs.filter((r) => r.status === "quoted").length;
    const submittedOrders = storeOrders.filter((o) => o.status === "submitted").length;
    const confirmedPickCount = storeOrders.filter((o) => o.status === "confirmed").length;
    const stagedCount = storeOrders.filter((o) => o.status === "staged" && !o.dispatchTripId).length;
    const inTransitCount = storeTrips.filter(
      (t) => t.status === "trip_planned" || t.status === "in_transit"
    ).length;
    const deliveredCount = storeTrips.filter(
      (t) => t.status === "delivered" || t.status === "partial_return"
    ).length;

    let currentIdx = 3;
    let nextStepAr = "تابع التحضير (Pick/Pack) ثم أنشئ رحلة توصيل لتوثيق إثبات التسليم (POD).";
    let nextStepEn = "Stage confirmed orders with Pick/Pack, then dispatch a trip to capture POD.";
    if (confirmedPickCount > 0) {
      currentIdx = 3;
      nextStepAr = `يوجد ${confirmedPickCount} طلب مؤكد بانتظار التحضير والتغليف (reserved -> staged).`;
      nextStepEn = `${confirmedPickCount} confirmed order(s) waiting for Pick & Pack staging.`;
    } else if (stagedCount > 0 || inTransitCount > 0) {
      currentIdx = 4;
      nextStepAr =
        inTransitCount > 0
          ? `يوجد ${inTransitCount} رحلة قيد التوصيل بانتظار تأكيد POD.`
          : `يوجد ${stagedCount} شحنة جاهزة لإنشاء رحلة توصيل (Dispatch Trip).`;
      nextStepEn =
        inTransitCount > 0
          ? `${inTransitCount} active dispatch trip(s) awaiting POD confirmation.`
          : `${stagedCount} staged order(s) ready to assign to a dispatch trip.`;
    } else if (deliveredCount > 0) {
      currentIdx = 5;
      nextStepAr = `تم توثيق ${deliveredCount} رحلة تسليم POD — راجع الفواتير والتحصيل في الخزينة.`;
      nextStepEn = `${deliveredCount} trip(s) delivered with POD — proceed to invoicing & settlement.`;
    }

    const counts = [
      openRfqs,
      quotedRfqs,
      submittedOrders + confirmedPickCount,
      confirmedPickCount,
      stagedCount + inTransitCount,
      deliveredCount,
    ];
    const meta = [
      ["rfq", "طلب RFQ", "RFQ"],
      ["quote", "عرض سعر", "Quote"],
      ["order", "الطلب", "Order"],
      ["pick_pack", "التحضير", "Pick/Pack"],
      ["dispatch_pod", "التوصيل POD", "Dispatch/POD"],
      ["settlement", "الفوترة والتحصيل", "Invoice/Settlement"],
    ] as const;

    const stages: WorkflowStageItem[] = meta.map(([id, labelAr, labelEn], idx) => ({
      id,
      labelAr,
      labelEn,
      count: counts[idx],
      state: idx < currentIdx ? "completed" : idx === currentIdx ? "active" : "upcoming",
    }));

    return { stages, nextStepAr, nextStepEn };
  }, [storeRfqs, storeOrders, storeTrips]);

  const confirmedOrdersForPick = useMemo(
    () => storeOrders.filter((o) => o.status === "confirmed"),
    [storeOrders]
  );

  const stagedReadyForTrip = useMemo(
    () => storeOrders.filter((o) => o.status === "staged" && !o.dispatchTripId),
    [storeOrders]
  );

  // 1. Pick, Pack & Short-Pick Modal State
  const [pickingOrder, setPickingOrder] = useState<OrderRecord | null>(null);
  const [pickedQtyMap, setPickedQtyMap] = useState<Record<string, number>>({});
  const [packBoxes, setPackBoxes] = useState<number>(2);
  const [shortPickNote, setShortPickNote] = useState("");

  // 2. Bulk-to-Partial Unit Split State
  const [splitWhId, setSplitWhId] = useState<string>("");
  const [splitPartId, setSplitPartId] = useState<string>("");
  const [packsToSplit, setPacksToSplit] = useState<number>(1);
  const [subUnitsPerPack, setSubUnitsPerPack] = useState<number>(4);

  // 3. Create Dispatch Trip Modal State
  const [tripModalOpen, setTripModalOpen] = useState(false);
  const [selectedTripOrderIds, setSelectedTripOrderIds] = useState<string[]>([]);
  const [driverName, setDriverName] = useState("أكرم الحداد");
  const [driverPhone, setDriverPhone] = useState("+967 774 820 310");
  const [vehiclePlate, setVehiclePlate] = useState("1-88412 نقل");
  const [routeCity, setRouteCity] = useState(
    `${activeStore.cityAr} — خط الورش الصناعية`
  );

  // 4. Confirm POD Modal State
  const [podModalTrip, setPodModalTrip] = useState<DispatchTripRecord | null>(null);
  const [podDecision, setPodDecision] = useState<"delivered" | "partial_return">("delivered");
  const [podReceiverName, setPodReceiverName] = useState("");
  const [podReturnedUnits, setPodReturnedUnits] = useState<number>(1);
  const [podNote, setPodNote] = useState("");

  // 5. Printable Dispatch Manifest Modal State
  const [manifestTrip, setManifestTrip] = useState<DispatchTripRecord | null>(null);

  const openPickModal = (ord: OrderRecord) => {
    const initialMap: Record<string, number> = {};
    for (const item of ord.items) {
      initialMap[item.partId] = item.quantity;
    }
    setPickingOrder(ord);
    setPickedQtyMap(initialMap);
    setPackBoxes(Math.max(1, ord.items.length));
    setShortPickNote("");
  };

  const hasShortPickInModal = useMemo(() => {
    if (!pickingOrder) return false;
    return pickingOrder.items.some(
      (it) => (pickedQtyMap[it.partId] ?? it.quantity) < it.quantity
    );
  }, [pickingOrder, pickedQtyMap]);

  const handleConfirmPickPack = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pickingOrder || !canWarehouse) return;
    stageOrderWithPickPack({
      orderId: pickingOrder.id,
      pickedByPartId: pickedQtyMap,
      packBoxCount: packBoxes,
      shortPickNote,
    });
    setPickingOrder(null);
  };

  const activeSplitWhId = splitWhId || storeWarehouses[0]?.id || "";
  const activeSplitPartId = splitPartId || storeParts[0]?.id || "";
  const activeSplitPart = storeParts.find((p) => p.id === activeSplitPartId);
  const activeSplitBucket = storeBuckets.find(
    (b) => b.warehouseId === activeSplitWhId && b.partId === activeSplitPartId
  );
  const activeSplitAvail = activeSplitBucket ? computeAvailableBucket(activeSplitBucket) : 0;

  const handleUnitSplitSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWarehouse || !activeSplitWhId || !activeSplitPartId) return;
    splitBulkPartUnits({
      storeSlug: activeStore.slug,
      warehouseId: activeSplitWhId,
      partId: activeSplitPartId,
      packsToSplit,
      subUnitsPerPack,
    });
  };

  const openNewTripModal = () => {
    setSelectedTripOrderIds(stagedReadyForTrip.map((o) => o.id));
    setRouteCity(`${tr(lang, activeStore.cityAr, activeStore.cityEn)} — Industrial Route`);
    setTripModalOpen(true);
  };

  const toggleOrderInTrip = (ordId: string) => {
    setSelectedTripOrderIds((prev) =>
      prev.includes(ordId) ? prev.filter((x) => x !== ordId) : [...prev, ordId]
    );
  };

  const handleCreateTripSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canDispatch || selectedTripOrderIds.length === 0) return;
    createDispatchTrip({
      storeSlug: activeStore.slug,
      warehouseId: storeWarehouses[0]?.id || "wh-san-01",
      orderIds: selectedTripOrderIds,
      driverName,
      driverPhone,
      vehiclePlate,
      routeCity,
    });
    setTripModalOpen(false);
  };

  const openPodModal = (trip: DispatchTripRecord) => {
    const firstOrder = storeOrders.find((o) => trip.orderIds.includes(o.id));
    setPodModalTrip(trip);
    setPodDecision("delivered");
    setPodReceiverName(firstOrder ? firstOrder.customerName : "");
    setPodReturnedUnits(1);
    setPodNote("");
  };

  const handlePodSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!podModalTrip || !canDispatch) return;
    updateDispatchTripPod({
      tripId: podModalTrip.id,
      nextStatus: podDecision as DispatchTripStatus,
      podReceiverName,
      podNote,
      returnedUnits: podDecision === "partial_return" ? podReturnedUnits : 0,
    });
    setPodModalTrip(null);
  };

  return (
    <div className="space-y-6">
      {(!canWarehouse || !canDispatch) && (
        <RbacReadOnlyBanner
          permission={!canDispatch ? "manage_dispatch_pod" : "manage_warehouse_stock"}
        />
      )}

      <WorkflowProcessStepper
        lang={lang}
        variant="o2c"
        stages={o2cDispatchStepper.stages}
        nextStepAr={o2cDispatchStepper.nextStepAr}
        nextStepEn={o2cDispatchStepper.nextStepEn}
      />

      {/* 1. ORDER PICK, PACK & SHORT-PICK WORKBENCH */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "التحضير والتغليف وتجزئة العبوات ورحلات التوصيل (Pick/Pack & POD)",
                "Outbound Pick/Pack, Bulk Unit Split & Dispatch Trips (POD)"
              )}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "ينقل التحضير أرصدة الطلب من المحجوز (reserved) إلى المجهز (staged) مع رصد أي نقص تحضير (Short-Pick)، ثم تُزامن حالة إثبات التسليم (POD) مباشرة مع بوابة العميل.",
                "Pick/Pack moves stock from Reserved to Staged (routing Short-Pick variances to Governance), and Dispatch Trips sync live POD status to the Client Portal."
              )}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-1">
          {/* Confirmed Orders awaiting Pick & Pack */}
          <div className="lg:col-span-7 border border-slate-200 dark:border-[#1c382f] rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "طلبات مؤكدة بانتظار التحضير والتعبئة (reserved -> staged)",
                  "Confirmed Orders Ready for Pick & Pack (reserved -> staged)"
                )}
              </h2>
              <span className="font-mono text-xs text-emerald-700 dark:text-emerald-400 tabular-nums">
                {confirmedOrdersForPick.length} {tr(lang, "طلب", "ready")}
              </span>
            </div>

            {confirmedOrdersForPick.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                {tr(
                  lang,
                  "لا توجد طلبات في مرحلة (مؤكد ومحجوز) حالياً. قم بتأكيد طلب جديد من قسم المبيعات ليظهر هنا.",
                  "No orders currently in Confirmed & Reserved status. Confirm a submitted order in Sales to pick it here."
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                {confirmedOrdersForPick.map((ord) => (
                  <div
                    key={ord.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5">
                      <p className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                        {ord.orderNumber} — {ord.customerName}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {ord.items.map((i) => `${i.quantity}× ${i.sku}`).join(" · ")} ·{" "}
                        {ord.customerCity}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={!canWarehouse}
                      onClick={() => openPickModal(ord)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold whitespace-nowrap"
                    >
                      {!canWarehouse ? (
                        <Lock className="w-3.5 h-3.5" />
                      ) : (
                        <PackageCheck className="w-3.5 h-3.5" />
                      )}
                      <span>{tr(lang, "تحضير وتغليف", "Pick & Pack")}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Bulk-to-Partial Unit Split Simulator */}
          <div className="lg:col-span-5 border border-slate-200 dark:border-[#1c382f] rounded-xl p-4 space-y-3 bg-slate-50/50 dark:bg-[#0e221c]/50">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "تجزئة عبوات الجملة إلى وحدات مفردة",
                  "Bulk-to-Partial Unit Split"
                )}
              </h2>
              <Scissors className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {tr(
                lang,
                "فك طقم أو كرتون جملة إلى قطع بيع مفردة (-UNIT) مع توثيق حركة المخزون المزدوجة.",
                "Split bulk cartons/kits into single sellable sub-units (-UNIT SKU) with paired ledger movements."
              )}
            </p>

            <form onSubmit={handleUnitSplitSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المستودع", "Warehouse")}
                </label>
                <select
                  value={activeSplitWhId}
                  onChange={(e) => setSplitWhId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                >
                  {storeWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {tr(lang, w.nameAr, w.nameEn)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "صنف العبوة / الطقم (المتاح:", "Bulk Part SKU (Avail:")}{" "}
                  <span className="font-mono">{activeSplitAvail}</span>)
                </label>
                <select
                  value={activeSplitPartId}
                  onChange={(e) => {
                    const nextP = storeParts.find((p) => p.id === e.target.value);
                    setSplitPartId(e.target.value);
                    if (nextP?.packSize && nextP.packSize > 1) {
                      setSubUnitsPerPack(nextP.packSize);
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                >
                  {storeParts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.sku} — {tr(lang, p.nameAr, p.nameEn)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "عدد العبوات للفك", "Packs to Split")}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, activeSplitAvail)}
                    value={packsToSplit}
                    onChange={(e) => setPacksToSplit(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3 py-1.5 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "وحدات فرعية لكل عبوة", "Sub-Units / Pack")}
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={48}
                    value={subUnitsPerPack}
                    onChange={(e) => setSubUnitsPerPack(Math.max(2, Number(e.target.value) || 2))}
                    className="w-full px-3 py-1.5 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={!canWarehouse || activeSplitAvail < packsToSplit}
                className="w-full py-2 px-3 rounded-lg bg-slate-900 dark:bg-emerald-600 hover:opacity-95 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold inline-flex items-center justify-center gap-1.5"
              >
                {!canWarehouse ? <Lock className="w-3.5 h-3.5" /> : <Boxes className="w-3.5 h-3.5" />}
                <span>
                  {tr(
                    lang,
                    `تجزئة إلى +${packsToSplit * subUnitsPerPack} وحدة (${
                      activeSplitPart ? `${activeSplitPart.sku}-UNIT` : "UNIT"
                    })`,
                    `Split into +${packsToSplit * subUnitsPerPack} Partial Units`
                  )}
                </span>
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* 1B. LIVE GOOGLE MAPS DELIVERY ROUTE & WORKSHOP LOCATOR */}
      <SpmpGoogleMapsHub
        scope="store"
        compact
        storeCityQuery={tr(
          lang,
          `${activeStore.cityAr} قطع غيار وورش صيانة`,
          `${activeStore.cityEn} auto parts workshops`
        )}
        titleAr={`خريطة مسارات توصيل رحلات ${activeStore.nameAr} وحساب المسافة والوقت (Routes API)`}
        titleEn={`${activeStore.nameEn} Live Dispatch Route & Workshop ETA Calculator`}
        onApplyRouteToForm={(summary) => {
          setRouteCity(
            `${summary.destinationLabel} (${summary.distanceKm} km · ~${summary.durationMinutes} min)`
          );
          if (canDispatch && stagedReadyForTrip.length > 0) {
            setSelectedTripOrderIds(stagedReadyForTrip.map((o) => o.id));
            setTripModalOpen(true);
          }
        }}
      />

      {/* 2. DISPATCH TRIPS, MANIFESTS & LIVE POD SYNC */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "رحلات التوصيل وبوالص الحمولة وإثبات التسليم (Dispatch Trips & POD)",
                "Dispatch Trips, Printable Manifests & Proof of Delivery (POD)"
              )}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                `الطلبات المجهزة بانتظار الجدولة على رحلة: ${stagedReadyForTrip.length} طلب.`,
                `Staged orders ready to assign to a dispatch trip: ${stagedReadyForTrip.length}.`
              )}
            </p>
          </div>

          <button
            type="button"
            disabled={!canDispatch || stagedReadyForTrip.length === 0}
            onClick={openNewTripModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors whitespace-nowrap"
          >
            {!canDispatch ? <Lock className="w-3.5 h-3.5" /> : <Truck className="w-4 h-4" />}
            <span>
              {tr(lang, "+ جدولة رحلة توصيل جديدة", "+ Plan Dispatch Trip")} (
              {stagedReadyForTrip.length})
            </span>
          </button>
        </div>

        <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
              <tr>
                <th className="py-3 px-4 text-start font-semibold">
                  {tr(lang, "رقم الرحلة / الخط", "Trip / Route")}
                </th>
                <th className="py-3 px-4 text-start font-semibold">
                  {tr(lang, "السائق والمركبة", "Driver & Vehicle")}
                </th>
                <th className="py-3 px-4 text-start font-semibold">
                  {tr(lang, "الطلبات والطرود", "Orders & Packages")}
                </th>
                <th className="py-3 px-4 text-start font-semibold">
                  {tr(lang, "حالة الرحلة وPOD", "POD Status")}
                </th>
                <th className="py-3 px-4 text-end font-semibold">
                  {tr(lang, "إجراءات التوصيل والبوليصة", "Dispatch & Manifest")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
              {storeTrips.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500">
                    {tr(
                      lang,
                      "لا توجد رحلات توصيل مجدولة لهذا المتجر بعد.",
                      "No dispatch trips scheduled for this store yet."
                    )}
                  </td>
                </tr>
              ) : (
                storeTrips.map((trip) => {
                  const linkedOrders = storeOrders.filter((o) =>
                    trip.orderIds.includes(o.id)
                  );
                  return (
                    <tr key={trip.id}>
                      <td className="py-3 px-4">
                        <p className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                          {trip.tripNumber}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {trip.routeCity} · {formatDateDdMmYyyy(trip.createdAt)}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold">{trip.driverName}</p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {trip.vehiclePlate} · {trip.driverPhone}
                        </p>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] tabular-nums">
                        <p className="font-semibold text-slate-800 dark:text-emerald-100">
                          {linkedOrders.map((o) => o.orderNumber).join(", ") ||
                            trip.orderIds.join(", ")}
                        </p>
                        <p className="text-slate-500">
                          {trip.totalPackages} {tr(lang, "طرد مشحون", "packages")}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {labelTripStatus(lang, trip.status)}
                        </p>
                        {trip.podNote && (
                          <p className="text-[11px] text-slate-500 max-w-xs truncate">
                            {trip.podNote}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-end">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {trip.status === "trip_planned" && (
                            <button
                              type="button"
                              disabled={!canDispatch}
                              onClick={() =>
                                updateDispatchTripPod({
                                  tripId: trip.id,
                                  nextStatus: "in_transit",
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold whitespace-nowrap"
                            >
                              {!canDispatch && <Lock className="w-3 h-3" />}
                              <span>{tr(lang, "بدء التوصيل", "Start Transit")}</span>
                            </button>
                          )}

                          {(trip.status === "trip_planned" ||
                            trip.status === "in_transit") && (
                            <button
                              type="button"
                              disabled={!canDispatch}
                              onClick={() => openPodModal(trip)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold whitespace-nowrap"
                            >
                              {!canDispatch ? (
                                <Lock className="w-3 h-3" />
                              ) : (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              )}
                              <span>{tr(lang, "تأكيد التسليم POD", "Record POD")}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setManifestTrip(trip)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 text-slate-700 dark:text-slate-200 font-medium whitespace-nowrap"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>{tr(lang, "بوليصة الشحن", "Manifest")}</span>
                          </button>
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

      {/* MODAL 1: Interactive Order Pick, Pack & Short-Pick Sheet */}
      {pickingOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                  {tr(lang, "ورقة التحضير والتعبئة —", "Pick & Pack Sheet —")}{" "}
                  {pickingOrder.orderNumber}
                </h3>
                <p className="text-slate-500">
                  {pickingOrder.customerName} · {pickingOrder.customerCity}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickingOrder(null)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmPickPack} className="space-y-4">
              <UniversalFormOpsBar
                compact
                enableDraftsAndApprovals
                scope="store"
                storeSlug={activeStore.slug}
                module="dispatch"
                formKey={`pick_pack_${activeStore.slug}`}
                titleAr="اعتماد محضر التحضير والتعبئة وحجز المخزون (Pick & Pack)"
                titleEn="Pick & Pack Stock Allocation Processing Form"
              />
              <div className="border border-slate-200 dark:border-[#1c382f] rounded-xl divide-y divide-slate-200 dark:divide-[#1c382f]">
                {pickingOrder.items.map((item) => {
                  const picked = pickedQtyMap[item.partId] ?? item.quantity;
                  const isShort = picked < item.quantity;
                  return (
                    <div
                      key={item.partId}
                      className="p-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-emerald-50 truncate">
                          {tr(lang, item.nameAr, item.nameEn)}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {item.sku} · {tr(lang, "المطلوب:", "Ordered:")} {item.quantity}
                          {isShort && (
                            <span className="text-amber-600 dark:text-amber-400 font-bold ms-2">
                              Short-Pick (-{item.quantity - picked})
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <label className="text-[11px] text-slate-500">
                          {tr(lang, "المحضّر:", "Picked:")}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={item.quantity}
                          value={picked}
                          onChange={(e) =>
                            setPickedQtyMap((prev) => ({
                              ...prev,
                              [item.partId]: Math.min(
                                item.quantity,
                                Math.max(0, Number(e.target.value) || 0)
                              ),
                            }))
                          }
                          className="w-16 px-2 py-1.5 text-center font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {hasShortPickInModal && (
                <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 space-y-2">
                  <div className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300 font-semibold">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      {tr(
                        lang,
                        "تم رصد نقص تحضير (Short-Pick) — سيتم توجيه إشعار مراجعة لطابور الحوكمة تلقائياً.",
                        "Short-Pick detected — a variance item will automatically queue to Store Governance."
                      )}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={shortPickNote}
                    onChange={(e) => setShortPickNote(e.target.value)}
                    placeholder={tr(
                      lang,
                      "سبب نقص التحضير (تلف عبوة في الرف، عجز جردي...)",
                      "Short-pick reason (damaged box on shelf, bin discrepancy...)"
                    )}
                    className="w-full px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-[#0b1b16]"
                  />
                </div>
              )}

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "عدد الطرود / الصناديق المعبأة للبوليصة", "Packed Cartons / Boxes Count")}
                </label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={packBoxes}
                  onChange={(e) => setPackBoxes(Math.max(1, Number(e.target.value) || 1))}
                  className="w-28 px-3 py-1.5 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPickingOrder(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(
                    lang,
                    "اعتماد التجهيز ونقل الرصيد إلى Staged",
                    "Confirm Pick/Pack & Move to Staged"
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Plan New Dispatch Trip */}
      {tripModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "إنشاء رحلة توصيل وبوليصة شحن", "Plan Outbound Dispatch Trip")}
              </h3>
              <button
                type="button"
                onClick={() => setTripModalOpen(false)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateTripSubmit} className="space-y-3.5">
              <div>
                <label className="block font-semibold mb-1.5">
                  {tr(lang, "اختر الطلبات المجهزة (Staged) لإدراجها في الرحلة *", "Select Staged Orders *")}
                </label>
                <div className="space-y-1.5 max-h-40 overflow-y-auto border border-slate-200 dark:border-[#214237] rounded-lg p-2.5">
                  {stagedReadyForTrip.map((ord) => (
                    <label
                      key={ord.id}
                      className="flex items-center justify-between gap-2 p-2 rounded hover:bg-slate-50 dark:hover:bg-[#0e221c] cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedTripOrderIds.includes(ord.id)}
                          onChange={() => toggleOrderInTrip(ord.id)}
                          className="rounded border-slate-300 text-emerald-600"
                        />
                        <span className="font-mono font-semibold">{ord.orderNumber}</span>
                        <span>— {ord.customerName}</span>
                      </span>
                      <span className="font-mono text-slate-500">
                        {ord.packBoxCount || 1} {tr(lang, "طرد", "box")}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "اسم السائق / المندوب *", "Driver / Courier Name *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={driverName}
                    onChange={(e) => setDriverName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "هاتف السائق *", "Driver Phone *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={driverPhone}
                    onChange={(e) => setDriverPhone(e.target.value)}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "رقم لوحة المركبة *", "Vehicle Plate *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={vehiclePlate}
                    onChange={(e) => setVehiclePlate(e.target.value)}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "خط السير / المنطقة *", "Delivery Route *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={routeCity}
                    onChange={(e) => setRouteCity(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTripModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  disabled={selectedTripOrderIds.length === 0}
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
                >
                  {tr(lang, "اعتماد الرحلة ومزامنة البوابة", "Create Trip & Sync Portal")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Record POD (Delivered or Partial Return) */}
      {podModalTrip && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "توثيق إثبات التسليم (POD) —", "Record Proof of Delivery (POD) —")}{" "}
                {podModalTrip.tripNumber}
              </h3>
              <button
                type="button"
                onClick={() => setPodModalTrip(null)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handlePodSubmit} className="space-y-3.5">
              <UniversalFormOpsBar
                compact
                enableDraftsAndApprovals
                scope="store"
                storeSlug={activeStore.slug}
                module="dispatch"
                formKey={`pod_confirm_${activeStore.slug}`}
                titleAr="توثيق إثبات التسليم النهائي وصرف المخزون (POD)"
                titleEn="Proof of Delivery (POD) & Final Stock Issue Processing Form"
              />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPodDecision("delivered")}
                  className={`py-2.5 px-3 rounded-lg border font-semibold transition-colors ${
                    podDecision === "delivered"
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  }`}
                >
                  {tr(lang, "تسليم كامل (delivered)", "Full Delivery (delivered)")}
                </button>
                <button
                  type="button"
                  onClick={() => setPodDecision("partial_return")}
                  className={`py-2.5 px-3 rounded-lg border font-semibold transition-colors ${
                    podDecision === "partial_return"
                      ? "border-amber-600 bg-amber-600 text-white"
                      : "border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  }`}
                >
                  {tr(lang, "تسليم جزئي / مرتجع", "Partial Return")}
                </button>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم المستلم لدى العميل / الورشة *", "Receiver Name at Buyer Site *")}
                </label>
                <input
                  type="text"
                  required
                  value={podReceiverName}
                  onChange={(e) => setPodReceiverName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              {podDecision === "partial_return" && (
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(
                      lang,
                      "عدد الوحدات المرتجعة إلى رصيد المستودع المتاح *",
                      "Returned Units Restored to Warehouse Stock *"
                    )}
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={podReturnedUnits}
                    onChange={(e) => setPodReturnedUnits(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              )}

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "ملاحظات سند الاستلام (تظهر في بوابة العميل)", "POD Note (Synced to Client Portal)")}
                </label>
                <input
                  type="text"
                  value={podNote}
                  onChange={(e) => setPodNote(e.target.value)}
                  placeholder={tr(
                    lang,
                    "تم الاستلام ومطابقة الأرقام بنجاح...",
                    "Signed & verified at workshop gate..."
                  )}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPodModalTrip(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "حفظ POD وتحديث المخزون والبوابة", "Confirm POD & Sync Portal")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: Printable Dispatch Manifest */}
      {manifestTrip && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl bg-white text-slate-900 border border-slate-300 p-8 space-y-6 my-8 text-xs">
            <div className="no-print flex items-center justify-between pb-4 border-b border-slate-200">
              <span className="font-semibold text-slate-500">
                {tr(lang, "معاينة بوليصة شحن وحمولة رحلة التوصيل", "Printable Outbound Dispatch Manifest")}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{tr(lang, "طباعة البوليصة", "Print Manifest")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setManifestTrip(null)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold">
                  {tr(lang, activeStore.nameAr, activeStore.nameEn)}
                </h2>
                <p className="text-slate-600">
                  {tr(lang, "بوليصة حمولة وتوصيل قطع غيار (POD Manifest)", "Spare Parts Dispatch & POD Manifest")}
                </p>
              </div>
              <div className="text-end font-mono space-y-0.5">
                <p className="text-base font-bold">{manifestTrip.tripNumber}</p>
                <p>{formatDateDdMmYyyy(manifestTrip.createdAt)}</p>
                <p>{labelTripStatus(lang, manifestTrip.status)}</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 p-4 rounded-lg bg-slate-50 border border-slate-200">
              <div>
                <p className="text-slate-500">{tr(lang, "السائق والمركبة:", "Driver & Vehicle:")}</p>
                <p className="font-bold">{manifestTrip.driverName}</p>
                <p className="font-mono">
                  {manifestTrip.vehiclePlate} · {manifestTrip.driverPhone}
                </p>
              </div>
              <div>
                <p className="text-slate-500">{tr(lang, "خط السير والطرود:", "Route & Packages:")}</p>
                <p className="font-bold">{manifestTrip.routeCity}</p>
                <p className="font-mono">
                  {manifestTrip.totalPackages} {tr(lang, "طرد", "Packages")}
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[540px] border border-slate-200">
                <thead className="bg-slate-100 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3 text-start">{tr(lang, "رقم الطلب", "Order")}</th>
                    <th className="py-2.5 px-3 text-start">{tr(lang, "العميل والوجهة", "Customer")}</th>
                    <th className="py-2.5 px-3 text-start">{tr(lang, "البنود", "Items")}</th>
                    <th className="py-2.5 px-3 text-end">{tr(lang, "القيمة", "Value")}</th>
                    <th className="py-2.5 px-3 text-start">{tr(lang, "توقيع المستلم", "POD Sign-off")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {storeOrders
                    .filter((o) => manifestTrip.orderIds.includes(o.id))
                    .map((ord) => (
                      <tr key={ord.id}>
                        <td className="py-2.5 px-3 font-mono font-bold">{ord.orderNumber}</td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold">{ord.customerName}</div>
                          <div className="text-slate-500">{ord.customerCity}</div>
                        </td>
                        <td className="py-2.5 px-3 font-mono">
                          {ord.items
                            .map((i) => `${i.pickedQuantity ?? i.quantity}× ${i.sku}`)
                            .join(", ")}
                        </td>
                        <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                          {formatMoney(ord.totalAmount, ord.currency)}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-600">
                          {manifestTrip.podReceiverName || "________________"}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
