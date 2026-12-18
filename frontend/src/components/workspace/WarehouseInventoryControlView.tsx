import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  Camera,
  CheckSquare,
  ClipboardCheck,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderPlus,
  Globe,
  ImagePlus,
  Layers,
  Lock,
  PackagePlus,
  Printer,
  Search,
  Store,
  Trash2,
  Upload,
  UserCheck,
  Warehouse,
  X,
} from "lucide-react";
import { PartSchematicSvg } from "../PartSchematicSvg.tsx";
import {
  ItemMediaManager,
  MAX_PART_GALLERY_IMAGES,
  MAX_PART_IMAGE_BYTES,
  MAX_PART_VIDEO_BYTES,
  MAX_PART_VIDEO_TOLERANCE_SEC,
  formatPartDuration,
  probePartVideoDuration,
} from "../catalog/ItemMediaManager.tsx";
import type { PartMediaItem } from "../../types/spmp.ts";
import { useSpmp } from "../../context/SpmpContext.tsx";
import { isDemoDataEnabled } from "../../data/mockSpmpData.ts";
import type {
  BulkPartImportRow,
  ConditionGrade,
  IsolatedPublishChannels,
  PartRecord,
  PartVertical,
  SchematicKind,
} from "../../types/spmp.ts";
import {
  computeAvailableBucket,
  formatDateDdMmYyyy,
  formatMoney,
  labelCondition,
  normalizePartCode,
  tr,
} from "../../utils/formatters.ts";
import {
  isPartInClientPortal,
  isPartInPlatformMarketplace,
  isPartInStoreMarketplace,
} from "../../utils/partChannelVisibility.ts";
import { UniversalFormOpsBar } from "../UniversalOperationsKit.tsx";
import { WorldBrandDropdown } from "../WorldBrandDropdown.tsx";
import { partMatchesWorldBrand } from "../../data/worldBrandsCatalog.ts";
import { RbacReadOnlyBanner } from "./RbacLockBadge.tsx";

type WarehousePanelTab = "inventory_grid" | "bulk_import" | "transfers_count" | "branches_ledger";

interface StagedImportRow extends BulkPartImportRow {
  localId: string;
}

interface WarehouseInventoryControlViewProps {
  activeWarehouseFilter: string;
  onChangeWarehouseFilter: (whId: string) => void;
  initialTab?: WarehousePanelTab;
}

const SCHEMATIC_OPTIONS: Array<{ value: SchematicKind; label: string }> = [
  { value: "spin_filter", label: "Spin-On Filter" },
  { value: "brake_disc", label: "Brake Disc & Pad" },
  { value: "fuel_separator", label: "Fuel / Water Separator" },
  { value: "diesel_injector", label: "Diesel Injector" },
  { value: "avr_module", label: "Generator AVR" },
  { value: "alternator", label: "Alternator" },
  { value: "turbocharger", label: "Turbocharger" },
  { value: "gear", label: "Gear / Assembly" },
];

export {
  isPartInClientPortal,
  isPartInPlatformMarketplace,
  isPartInStoreMarketplace,
};

export const WarehouseInventoryControlView: React.FC<WarehouseInventoryControlViewProps> = ({
  activeWarehouseFilter,
  onChangeWarehouseFilter,
  initialTab = "inventory_grid",
}) => {
  const {
    state,
    lang,
    activeStore,
    navigateTo,
    canCurrentRole,
    updatePartInline,
    bulkImportStructuredParts,
    bulkSetPartPublishChannels,
    addWarehouse,
    toggleWarehouseActive,
    reconcileBucketPhysicalCount,
    simulateStockOperation,
    showToast,
  } = useSpmp();

  const canWarehouse = canCurrentRole("manage_warehouse_stock");
  const canCatalog = canCurrentRole("manage_catalog");
  const canEditInventory = canWarehouse || canCatalog;

  const [panelTab, setPanelTab] = useState<WarehousePanelTab>(initialTab);

  // Store-scoped collections
  const storeWarehouses = useMemo(
    () => state.warehouses.filter((w) => w.storeSlug === activeStore.slug),
    [state.warehouses, activeStore.slug]
  );
  const activeWarehouses = useMemo(
    () => storeWarehouses.filter((w) => w.isActive),
    [storeWarehouses]
  );
  const storeParts = useMemo(
    () => state.parts.filter((p) => p.storeSlug === activeStore.slug),
    [state.parts, activeStore.slug]
  );
  const storeBuckets = useMemo(
    () => state.stockBuckets.filter((b) => b.storeSlug === activeStore.slug),
    [state.stockBuckets, activeStore.slug]
  );
  const storeMovements = useMemo(
    () => state.stockMovements.filter((m) => m.storeSlug === activeStore.slug),
    [state.stockMovements, activeStore.slug]
  );

  // Inventory Grid Filters & Multi-Selection
  const [searchQuery, setSearchQuery] = useState("");
  const [brandFilter, setBrandFilter] = useState<string>("all");
  const [stockFilter, setStockFilter] = useState<"all" | "low" | "out" | "committed">("all");
  const [channelFilter, setChannelFilter] = useState<
    "all" | "client_portal" | "store_mkt" | "platform_mkt" | "internal_only"
  >("all");
  const [selectedPartIds, setSelectedPartIds] = useState<string[]>([]);
  const [mediaModalPartId, setMediaModalPartId] = useState<string | null>(null);

  // Quick Cycle-Count Modal State
  const [countingTarget, setCountingTarget] = useState<{
    part: PartRecord;
    warehouseId: string;
    currentOnHand: number;
    currentDamaged: number;
    currentBin: string;
  } | null>(null);
  const [countPhysicalQty, setCountPhysicalQty] = useState<number>(0);
  const [countDamagedQty, setCountDamagedQty] = useState<number>(0);
  const [countBinCode, setCountBinCode] = useState<string>("");
  const [countReason, setCountReason] = useState<string>("مطابقة جرد مخزني دوري");
  const [countRouteGov, setCountRouteGov] = useState<boolean>(false);

  // New Branch / Warehouse Modal or Drawer State
  const [newWhOpen, setNewWhOpen] = useState(false);
  const [whCode, setWhCode] = useState("");
  const [whNameAr, setWhNameAr] = useState("");
  const [whNameEn, setWhNameEn] = useState("");
  const [whCityAr, setWhCityAr] = useState(activeStore.cityAr || "صنعاء");
  const [whCityEn, setWhCityEn] = useState(activeStore.cityEn || "Sana'a");
  const [whKeeper, setWhKeeper] = useState("");
  const [whZones, setWhZones] = useState<number>(6);

  // Transfer & Stock Adjustment Simulator State
  const [simMode, setSimMode] = useState<"adjust" | "transfer">("transfer");
  const [simSourceWh, setSimSourceWh] = useState<string>("");
  const [simTargetWh, setSimTargetWh] = useState<string>("");
  const [simPartId, setSimPartId] = useState<string>("");
  const [simQty, setSimQty] = useState<number>(5);
  const [simReason, setSimReason] = useState("تحويل تغذية مخزنية بين الفروع");
  const [simRequireApproval, setSimRequireApproval] = useState<boolean>(false);

  // Movement Ledger Filter
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState<string>("all");
  const [ledgerSearch, setLedgerSearch] = useState<string>("");

  // =========================================================================
  // BULK IMPORT STUDIO STATE (CSV + MULTI-PHOTO + 3 ISOLATED CHANNELS)
  // =========================================================================
  const [bulkWhId, setBulkWhId] = useState<string>("");
  const [bulkUpdateExisting, setBulkUpdateExisting] = useState<boolean>(true);
  const [bulkChannels, setBulkChannels] = useState<IsolatedPublishChannels>({
    clientPortal: true,
    storeMarketplace: true,
    platformMarketplace: false,
  });
  const [rawCsvPaste, setRawCsvPaste] = useState<string>("");
  const [stagedRows, setStagedRows] = useState<StagedImportRow[]>(() => [
    {
      localId: "stg-1",
      sku: `${activeStore.slug.slice(0, 3).toUpperCase()}-TOY-90915`,
      oemNumber: "90915-YZZD4",
      interchangeRaw: "90915-20004, W712/83",
      brand: "Toyota Genuine",
      nameAr: "فلتر زيت محرك هايلكس وبرادو أصلي",
      nameEn: "Toyota Hilux & Prado Spin-On Oil Filter",
      vertical: "auto_vehicle",
      condition: "oem",
      unitPrice: activeStore.defaultCurrency === "YER" ? 11500 : activeStore.defaultCurrency === "SAR" ? 68 : 18,
      wholesalePrice: activeStore.defaultCurrency === "YER" ? 10200 : activeStore.defaultCurrency === "SAR" ? 60 : 15.5,
      packSize: 6,
      minReorderQty: 10,
      initialOnHand: 36,
      binLocation: "A-01-R2",
      schematic: "spin_filter",
      make: "Toyota",
      model: "Hilux / Prado",
      yearFrom: 2016,
      yearTo: 2026,
    },
    {
      localId: "stg-2",
      sku: `${activeStore.slug.slice(0, 3).toUpperCase()}-PRK-26560`,
      oemNumber: "26560201",
      interchangeRaw: "P551433, FS19532",
      brand: "Perkins Genuine",
      nameAr: "فلتر فاصل ماء وديزل مولد بيركنز 150kVA",
      nameEn: "Perkins 150kVA Diesel Fuel Water Separator",
      vertical: "industrial_generator_machinery",
      condition: "oem",
      unitPrice: activeStore.defaultCurrency === "YER" ? 29000 : activeStore.defaultCurrency === "SAR" ? 175 : 46,
      wholesalePrice: activeStore.defaultCurrency === "YER" ? 26000 : activeStore.defaultCurrency === "SAR" ? 158 : 41,
      packSize: 4,
      minReorderQty: 6,
      initialOnHand: 20,
      binLocation: "G-03-R1",
      schematic: "fuel_separator",
      make: "Perkins",
      model: "1106A-70TG1",
      yearFrom: 2015,
      yearTo: 2026,
      kvaRating: 150,
    },
  ]);

  // Computed Metrics & Enriched Inventory Rows
  const inventoryRows = useMemo(() => {
    return storeParts.map((part) => {
      const partBuckets =
        activeWarehouseFilter === "all"
          ? storeBuckets.filter((b) => b.partId === part.id)
          : storeBuckets.filter(
              (b) => b.partId === part.id && b.warehouseId === activeWarehouseFilter
            );
      const onHand = partBuckets.reduce((s, b) => s + b.onHand, 0);
      const reserved = partBuckets.reduce((s, b) => s + b.reserved, 0);
      const staged = partBuckets.reduce((s, b) => s + b.staged, 0);
      const damaged = partBuckets.reduce((s, b) => s + (b.damaged || 0), 0);
      const available = partBuckets.reduce((s, b) => s + computeAvailableBucket(b), 0);
      const primaryBucket = partBuckets[0] || storeBuckets.find((b) => b.partId === part.id);
      const primaryWh =
        storeWarehouses.find((w) => w.id === primaryBucket?.warehouseId) || storeWarehouses[0];
      const binLocation = primaryBucket?.binLocation || part.binLocation || "A-01-R1";
      const minReorder = part.minReorderQty ?? 5;
      const unitCost = part.unitCost ?? 0;
      const inClientPortal = isPartInClientPortal(part);
      const inStoreMkt = isPartInStoreMarketplace(part);
      const inPlatformMkt = isPartInPlatformMarketplace(part);

      return {
        part,
        partBuckets,
        primaryWh,
        binLocation,
        onHand,
        reserved,
        staged,
        damaged,
        available,
        minReorder,
        unitCost,
        costValue: Math.round(onHand * unitCost * 100) / 100,
        retailValue: Math.round(onHand * part.unitPrice * 100) / 100,
        inClientPortal,
        inStoreMkt,
        inPlatformMkt,
      };
    });
  }, [storeParts, storeBuckets, storeWarehouses, activeWarehouseFilter]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const norm = normalizePartCode(searchQuery);

    return inventoryRows.filter((row) => {
      if (brandFilter !== "all" && !partMatchesWorldBrand(row.part, brandFilter)) {
        return false;
      }
      if (stockFilter === "low" && !(row.available > 0 && row.available <= row.minReorder)) {
        return false;
      }
      if (stockFilter === "out" && row.available > 0) return false;
      if (stockFilter === "committed" && row.reserved + row.staged === 0) return false;

      if (channelFilter === "client_portal" && !row.inClientPortal) return false;
      if (channelFilter === "store_mkt" && !row.inStoreMkt) return false;
      if (channelFilter === "platform_mkt" && !row.inPlatformMkt) return false;
      if (
        channelFilter === "internal_only" &&
        (row.inClientPortal || row.inStoreMkt || row.inPlatformMkt)
      ) {
        return false;
      }

      if (q) {
        const textHit =
          row.part.nameAr.toLowerCase().includes(q) ||
          row.part.nameEn.toLowerCase().includes(q) ||
          row.part.brand.toLowerCase().includes(q) ||
          row.binLocation.toLowerCase().includes(q);
        const codeHit =
          norm.length > 0 &&
          (normalizePartCode(row.part.sku).includes(norm) ||
            normalizePartCode(row.part.oemNumber).includes(norm) ||
            row.part.interchangeNumbers.some((ic) => normalizePartCode(ic).includes(norm)));
        if (!textHit && !codeHit) return false;
      }
      return true;
    });
  }, [inventoryRows, searchQuery, brandFilter, stockFilter, channelFilter]);

  const kpis = useMemo(() => {
    let totalOnHand = 0;
    let totalReserved = 0;
    let totalStaged = 0;
    let totalDamaged = 0;
    let totalAvailable = 0;
    let totalCostVal = 0;
    let totalRetailVal = 0;
    let lowOrOutCount = 0;
    let clientPortalCount = 0;
    let storeMktCount = 0;
    let platformMktCount = 0;

    for (const r of inventoryRows) {
      totalOnHand += r.onHand;
      totalReserved += r.reserved;
      totalStaged += r.staged;
      totalDamaged += r.damaged;
      totalAvailable += r.available;
      totalCostVal += r.costValue;
      totalRetailVal += r.retailValue;
      if (r.available <= r.minReorder) lowOrOutCount += 1;
      if (r.inClientPortal) clientPortalCount += 1;
      if (r.inStoreMkt) storeMktCount += 1;
      if (r.inPlatformMkt) platformMktCount += 1;
    }

    return {
      totalOnHand,
      totalReserved,
      totalStaged,
      totalDamaged,
      totalAvailable,
      totalCostVal,
      totalRetailVal,
      grossMarginPotential: Math.max(0, totalRetailVal - totalCostVal),
      lowOrOutCount,
      clientPortalCount,
      storeMktCount,
      platformMktCount,
    };
  }, [inventoryRows]);

  const filteredMovements = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return storeMovements.filter((mv) => {
      if (activeWarehouseFilter !== "all") {
        const wh = storeWarehouses.find((w) => w.id === activeWarehouseFilter);
        if (wh && mv.warehouseCode !== wh.code) return false;
      }
      if (ledgerTypeFilter !== "all" && mv.movementType !== ledgerTypeFilter) return false;
      if (q) {
        const match =
          mv.partSku.toLowerCase().includes(q) ||
          mv.reference.toLowerCase().includes(q) ||
          mv.warehouseCode.toLowerCase().includes(q) ||
          mv.actor.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [storeMovements, activeWarehouseFilter, storeWarehouses, ledgerTypeFilter, ledgerSearch]);

  // Selection Helpers
  const allFilteredSelected =
    filteredRows.length > 0 &&
    filteredRows.every((r) => selectedPartIds.includes(r.part.id));

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      const filteredSet = new Set(filteredRows.map((r) => r.part.id));
      setSelectedPartIds((prev) => prev.filter((id) => !filteredSet.has(id)));
    } else {
      const next = new Set(selectedPartIds);
      for (const r of filteredRows) next.add(r.part.id);
      setSelectedPartIds(Array.from(next));
    }
  };

  const toggleSelectPart = (partId: string) => {
    setSelectedPartIds((prev) =>
      prev.includes(partId) ? prev.filter((id) => id !== partId) : [...prev, partId]
    );
  };

  // Inline Part Photo Replacement on Existing Inventory Row
  const handleReplaceExistingPartPhoto = (
    partId: string,
    ev: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = ev.target.files?.[0];
    if (!file || !canEditInventory) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        updatePartInline(partId, { customImageUrl: reader.result });
      }
    };
    reader.readAsDataURL(file);
    ev.target.value = "";
  };

  // Open Quick Physical Count Modal
  const openCycleCountModal = (row: (typeof inventoryRows)[number]) => {
    const targetWhId =
      activeWarehouseFilter !== "all"
        ? activeWarehouseFilter
        : row.primaryWh?.id || storeWarehouses[0]?.id || "";
    const bucket = storeBuckets.find(
      (b) => b.warehouseId === targetWhId && b.partId === row.part.id
    );
    const curHand = bucket?.onHand ?? 0;
    const curDmg = bucket?.damaged ?? 0;
    const curBin = bucket?.binLocation || row.binLocation || "A-01-R1";

    setCountingTarget({
      part: row.part,
      warehouseId: targetWhId,
      currentOnHand: curHand,
      currentDamaged: curDmg,
      currentBin: curBin,
    });
    setCountPhysicalQty(curHand);
    setCountDamagedQty(curDmg);
    setCountBinCode(curBin);
    setCountReason("مطابقة جرد مخزني دوري");
    setCountRouteGov(false);
  };

  const handleCommitCycleCount = (e: React.FormEvent) => {
    e.preventDefault();
    if (!countingTarget) return;
    reconcileBucketPhysicalCount({
      storeSlug: activeStore.slug,
      warehouseId: countingTarget.warehouseId,
      partId: countingTarget.part.id,
      physicalOnHand: countPhysicalQty,
      damagedQty: countDamagedQty,
      binLocation: countBinCode,
      reason: countReason,
      routeGovernance: countRouteGov,
    });
    setCountingTarget(null);
  };

  const handleCreateWarehouse = (e: React.FormEvent) => {
    e.preventDefault();
    if (!whCode.trim() || !whNameAr.trim()) return;
    addWarehouse({
      storeSlug: activeStore.slug,
      code: whCode,
      nameAr: whNameAr,
      nameEn: whNameEn || whNameAr,
      cityAr: whCityAr,
      cityEn: whCityEn || whCityAr,
      keeperName: whKeeper,
      zoneCount: whZones,
    });
    setWhCode("");
    setWhNameAr("");
    setWhNameEn("");
    setWhKeeper("");
    setNewWhOpen(false);
  };

  const handleStockSimSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWarehouse) return;
    const srcWh = simSourceWh || activeWarehouses[0]?.id || storeWarehouses[0]?.id;
    const dstWh =
      simTargetWh ||
      storeWarehouses.find((w) => w.id !== srcWh)?.id ||
      storeWarehouses[0]?.id;
    const targetPart = simPartId || storeParts[0]?.id;
    if (!srcWh || !targetPart || simQty === 0) return;

    simulateStockOperation({
      mode: simMode,
      storeSlug: activeStore.slug,
      sourceWarehouseId: srcWh,
      targetWarehouseId: simMode === "transfer" ? dstWh : undefined,
      partId: targetPart,
      quantity: simQty,
      reason: simReason,
      requireApproval: simRequireApproval,
    });
  };

  // Export Inventory Valuation & 3-Channel Status CSV
  const handleExportInventoryCsv = () => {
    const header = [
      "SKU",
      "OEM",
      "Name_AR",
      "Name_EN",
      "Brand",
      "Bin_Location",
      "On_Hand",
      "Reserved",
      "Staged",
      "Available",
      "Unit_Cost",
      "Retail_Price",
      "Currency",
      "Client_Portal",
      "Store_Marketplace",
      "Platform_Marketplace",
    ].join(",");
    const lines = filteredRows.map((r) =>
      [
        r.part.sku,
        r.part.oemNumber,
        `"${r.part.nameAr.replace(/"/g, '""')}"`,
        `"${r.part.nameEn.replace(/"/g, '""')}"`,
        `"${r.part.brand.replace(/"/g, '""')}"`,
        r.binLocation,
        r.onHand,
        r.reserved,
        r.staged,
        r.available,
        r.unitCost,
        r.part.unitPrice,
        r.part.currency,
        r.inClientPortal ? "YES" : "NO",
        r.inStoreMkt ? "YES" : "NO",
        r.inPlatformMkt ? "YES" : "NO",
      ].join(",")
    );
    const blob = new Blob([[header, ...lines].join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `spmp-${activeStore.slug}-warehouse-inventory.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // =========================================================================
  // BULK IMPORT STUDIO HANDLERS
  // =========================================================================
  const handleDownloadBulkCsvTemplate = () => {
    const header =
      "sku,oemNumber,nameAr,nameEn,brand,condition,vertical,unitPrice,wholesalePrice,initialOnHand,binLocation,make,model,kvaRating,gallery_urls,short_video_url";
    const rows = isDemoDataEnabled()
      ? [
          header,
          `${activeStore.slug.slice(0, 3).toUpperCase()}-TOY-04465,04465-0K380,طقم فحمات فرامل أمامية هايلكس أصلي,Toyota Hilux Front Brake Pad Kit,Toyota Genuine,oem,auto_vehicle,28500,25800,24,A-02-R1,Toyota,Hilux,`,
          `${activeStore.slug.slice(0, 3).toUpperCase()}-CAT-1R0750,1R-0750,فلتر ديزل كاتربيلر مولد 250kVA,Caterpillar 250kVA Fuel Filter,Caterpillar,oem,industrial_generator_machinery,34000,30500,15,G-01-R3,Caterpillar,C9 Generator,250`,
          `${activeStore.slug.slice(0, 3).toUpperCase()}-DEN-23670,23670-30050,بخاخ ديزل كومن ريل لاندكروزر وبرادو,Denso Common-Rail Diesel Injector,Denso OEM,oem,auto_vehicle,96000,89000,12,B-04-R2,Toyota,Prado 1KD,`,
        ]
      : [header];
    const csv = rows.join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `spmp-${activeStore.slug}-bulk-parts-template.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const parseCsvIntoStagedRows = (rawText: string) => {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    const parsed: StagedImportRow[] = [];
    lines.forEach((line, idx) => {
      const cols = line.split(/[,;\t]+/).map((c) => c.trim().replace(/^"|"$/g, ""));
      if (cols.length < 2) return;
      if (cols[0].toLowerCase() === "sku" || cols[0].includes("رمز")) return;

      const [
        skuRaw,
        oemRaw,
        nameArRaw,
        nameEnRaw,
        brandRaw,
        condRaw,
        vertRaw,
        priceRaw,
        wsPriceRaw,
        qtyRaw,
        binRaw,
        makeRaw,
        modelRaw,
        kvaRaw,
        galleryUrlsRaw,
        shortVideoUrlRaw,
      ] = cols;

      const cleanCond: ConditionGrade =
        condRaw === "aftermarket" || condRaw === "refurbished" || condRaw === "used"
          ? condRaw
          : "oem";
      const cleanVert: PartVertical =
        vertRaw === "industrial_generator_machinery" || Number(kvaRaw) > 0
          ? "industrial_generator_machinery"
          : activeStore.primaryVertical;
      const retail = Math.max(1, Number(priceRaw) || 12000);
      const ws = Math.max(1, Number(wsPriceRaw) || Math.round(retail * 0.9));
      const qty = Math.max(0, Number(qtyRaw) || 12);
      const kva = Number(kvaRaw) > 0 ? Number(kvaRaw) : undefined;

      const parsedGalleryUrls = (galleryUrlsRaw || "")
        .split(/[|]+/)
        .map((u) => u.trim())
        .filter((u) => u.startsWith("/api/v1/media/") || /^https?:\/\//i.test(u))
        .slice(0, MAX_PART_GALLERY_IMAGES);
      const parsedMediaGallery: PartMediaItem[] = parsedGalleryUrls.map((url, gIdx) => ({
        id: `imp_${Date.now()}_${idx}_${gIdx}`,
        url,
        type: "image",
        isPrimary: gIdx === 0,
        sortOrder: gIdx,
        isPublic: true,
      }));
      const cleanShortVideo =
        shortVideoUrlRaw && (shortVideoUrlRaw.startsWith("/api/v1/media/") || /^https?:\/\//i.test(shortVideoUrlRaw))
          ? shortVideoUrlRaw.trim()
          : undefined;

      parsed.push({
        localId: `stg-csv-${Date.now()}-${idx}`,
        sku: (skuRaw || `SKU-${idx + 1}`).toUpperCase(),
        oemNumber: (oemRaw || skuRaw || `OEM-${idx + 1}`).toUpperCase(),
        interchangeRaw: (oemRaw || skuRaw || "").toUpperCase(),
        brand: brandRaw || "OEM",
        nameAr: nameArRaw || skuRaw || "قطعة غيار",
        nameEn: nameEnRaw || nameArRaw || skuRaw || "Spare Part",
        vertical: cleanVert,
        condition: cleanCond,
        unitPrice: retail,
        wholesalePrice: ws,
        packSize: 4,
        minReorderQty: 5,
        initialOnHand: qty,
        binLocation: binRaw || `A-0${(idx % 5) + 1}-R1`,
        schematic: kva ? "avr_module" : "gear",
        customImageUrl: parsedGalleryUrls[0] || undefined,
        mediaGallery: parsedMediaGallery.length > 0 ? parsedMediaGallery : undefined,
        shortVideoUrl: cleanShortVideo,
        galleryUrlsRaw: galleryUrlsRaw || undefined,
        make: makeRaw || undefined,
        model: modelRaw || undefined,
        kvaRating: kva,
      });
    });

    if (parsed.length === 0) {
      showToast("لم يتم العثور على أسطر صالحة في النص", "No valid SKU rows found in CSV text");
      return;
    }
    setStagedRows((prev) => [...parsed, ...prev]);
    setRawCsvPaste("");
    showToast(
      `تم تحليل وإدراج ${parsed.length} صنف في جدول المعاينة`,
      `Parsed ${parsed.length} rows into visual staging table`
    );
  };

  const handleCsvFileUpload = (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        parseCsvIntoStagedRows(reader.result);
      }
    };
    reader.readAsText(file);
    ev.target.value = "";
  };

  // Multi-Media Batch Upload: supports CODE_1.jpg, CODE_2.jpg, CODE_video.mp4 (<=15s)
  const handleBatchPhotosUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(ev.target.files || []);
    if (files.length === 0) return;

    type LoadedMedia = {
      filename: string;
      kind: "image" | "video";
      url: string;
      durationSec?: number;
      sizeBytes: number;
      mimeType: string;
    };

    const loaded: LoadedMedia[] = [];
    let rejectedCount = 0;

    for (const file of files) {
      const isVid = file.type.startsWith("video/") || /\.(mp4|webm)$/i.test(file.name);
      if (isVid) {
        if (file.size > MAX_PART_VIDEO_BYTES) {
          rejectedCount += 1;
          showToast(
            `تم رفض ${file.name}: حجم الفيديو يتجاوز 5 ميجابايت (استخدم ضغط HD-First في بطاقة القطعة)`,
            `Rejected ${file.name}: video exceeds 5 MB (use HD-First compressor in item media)`
          );
          continue;
        }
        try {
          const dur = await probePartVideoDuration(file);
          if (dur > MAX_PART_VIDEO_TOLERANCE_SEC) {
            rejectedCount += 1;
            showToast(
              `تم رفض ${file.name}: مدة الفيديو (${Math.ceil(dur)}ث) تتجاوز 15 ثانية`,
              `Rejected ${file.name}: video duration (${Math.ceil(dur)}s) exceeds 15s limit`
            );
            continue;
          }
          loaded.push({
            filename: file.name,
            kind: "video",
            url: URL.createObjectURL(file),
            durationSec: Math.min(15, Math.round(dur * 10) / 10),
            sizeBytes: file.size,
            mimeType: file.type || "video/mp4",
          });
        } catch {
          rejectedCount += 1;
        }
        continue;
      }

      if (file.size > MAX_PART_IMAGE_BYTES) {
        rejectedCount += 1;
        continue;
      }

      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
        reader.readAsDataURL(file);
      });
      if (dataUrl) {
        loaded.push({
          filename: file.name,
          kind: "image",
          url: dataUrl,
          sizeBytes: file.size,
          mimeType: file.type || "image/jpeg",
        });
      }
    }

    let matchedCount = 0;
    let createdCount = 0;

    setStagedRows((prev) => {
      const next = prev.map((r) => ({
        ...r,
        mediaGallery: Array.isArray(r.mediaGallery) ? [...r.mediaGallery] : [],
      }));
      const appended: StagedImportRow[] = [];

      loaded.forEach((item, idx) => {
        const rawBase = item.filename.replace(/\.[^.]+$/, "").trim();
        const strippedBase = rawBase.replace(/(?:[_-](?:video|vid|clip|\d+))$/i, "").trim();
        const normFile = normalizePartCode(strippedBase || rawBase);

        const matchIdx = next.findIndex(
          (r) =>
            normFile.length >= 3 &&
            (normalizePartCode(r.sku) === normFile ||
              normalizePartCode(r.oemNumber) === normFile ||
              normalizePartCode(r.sku).includes(normFile) ||
              normFile.includes(normalizePartCode(r.sku)))
        );

        const attachToRow = (target: StagedImportRow) => {
          const gal = Array.isArray(target.mediaGallery) ? [...target.mediaGallery] : [];
          if (item.kind === "video") {
            target.shortVideoUrl = item.url;
            target.videoDurationSec = item.durationSec;
            const withoutOldVid = gal.filter((m) => m.type !== "video");
            withoutOldVid.push({
              id: `vid_${Date.now()}_${idx}`,
              url: item.url,
              type: "video",
              isPrimary: false,
              sortOrder: withoutOldVid.length,
              durationSec: item.durationSec,
              mimeType: item.mimeType,
              sizeBytes: item.sizeBytes,
              isPublic: true,
            });
            target.mediaGallery = withoutOldVid;
          } else {
            const imgs = gal.filter((m) => m.type === "image");
            if (imgs.length < MAX_PART_GALLERY_IMAGES) {
              if (!target.customImageUrl) target.customImageUrl = item.url;
              gal.push({
                id: `img_${Date.now()}_${idx}`,
                url: item.url,
                type: "image",
                isPrimary: imgs.length === 0,
                sortOrder: imgs.length,
                mimeType: item.mimeType,
                sizeBytes: item.sizeBytes,
                isPublic: true,
              });
              target.mediaGallery = gal;
            }
          }
        };

        if (matchIdx >= 0) {
          attachToRow(next[matchIdx]);
          matchedCount += 1;
        } else {
          const cleanCode =
            (strippedBase || rawBase)
              .toUpperCase()
              .replace(/[^A-Z0-9-]+/g, "-")
              .replace(/^-+|-+$/g, "") || `IMG-SKU-${Date.now().toString().slice(-4)}-${idx + 1}`;
          const existingAppended = appended.find((a) => a.sku === cleanCode);
          if (existingAppended) {
            attachToRow(existingAppended);
            matchedCount += 1;
          } else {
            const newRow: StagedImportRow = {
              localId: `stg-img-${Date.now()}-${idx}`,
              sku: cleanCode,
              oemNumber: cleanCode,
              interchangeRaw: cleanCode,
              brand: "OEM",
              nameAr: `قطعة غيار (${strippedBase || rawBase})`,
              nameEn: `Spare Part (${strippedBase || rawBase})`,
              vertical: activeStore.primaryVertical,
              condition: "oem",
              unitPrice: activeStore.defaultCurrency === "YER" ? 15000 : 25,
              wholesalePrice: activeStore.defaultCurrency === "YER" ? 13500 : 22,
              packSize: 4,
              minReorderQty: 5,
              initialOnHand: 10,
              binLocation: `P-0${(idx % 5) + 1}-R1`,
              schematic: "gear",
              mediaGallery: [],
            };
            attachToRow(newRow);
            appended.push(newRow);
            createdCount += 1;
          }
        }
      });

      return [...next, ...appended];
    });

    showToast(
      `تم ربط ${matchedCount} ملف وسائط وإنشاء ${createdCount} سطر جديد${rejectedCount > 0 ? ` (مرفوض ${rejectedCount})` : ""}`,
      `Matched ${matchedCount} media file(s) by SKU and added ${createdCount} row(s)${rejectedCount > 0 ? ` (${rejectedCount} rejected)` : ""}`
    );

    ev.target.value = "";
  };

  const handleSingleRowPhotoUpload = (
    localId: string,
    ev: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        const dataUrl = reader.result;
        setStagedRows((prev) =>
          prev.map((r) => (r.localId === localId ? { ...r, customImageUrl: dataUrl } : r))
        );
      }
    };
    reader.readAsDataURL(file);
    ev.target.value = "";
  };

  const updateStagedRow = (localId: string, patch: Partial<StagedImportRow>) => {
    setStagedRows((prev) =>
      prev.map((r) => (r.localId === localId ? { ...r, ...patch } : r))
    );
  };

  const addBlankStagedRow = () => {
    const seq = stagedRows.length + 1;
    const prefix = activeStore.slug.slice(0, 3).toUpperCase();
    setStagedRows((prev) => [
      ...prev,
      {
        localId: `stg-man-${Date.now()}`,
        sku: `${prefix}-PRT-${100 + seq}`,
        oemNumber: `OEM-${1000 + seq}`,
        interchangeRaw: "",
        brand: "OEM",
        nameAr: "",
        nameEn: "",
        vertical: activeStore.primaryVertical,
        condition: "oem",
        unitPrice: activeStore.defaultCurrency === "YER" ? 12000 : 20,
        wholesalePrice: activeStore.defaultCurrency === "YER" ? 10800 : 18,
        packSize: 4,
        minReorderQty: 5,
        initialOnHand: 15,
        binLocation: `A-0${(seq % 6) + 1}-R1`,
        schematic: "gear",
      },
    ]);
  };

  const loadSampleShipmentBatch = () => {
    if (!import.meta.env.DEV || !isDemoDataEnabled()) return;
    const prefix = activeStore.slug.slice(0, 3).toUpperCase();
    const isYer = activeStore.defaultCurrency === "YER";
    const isSar = activeStore.defaultCurrency === "SAR";
    const fx = (yer: number, sar: number, usd: number) => (isYer ? yer : isSar ? sar : usd);

    setStagedRows([
      {
        localId: `smp-1-${Date.now()}`,
        sku: `${prefix}-TOY-04465`,
        oemNumber: "04465-0K380",
        interchangeRaw: "04465-0K240, DB1841",
        brand: "Toyota Genuine",
        nameAr: "طقم فحمات فرامل أمامية هايلكس وفورتشنر أصلي",
        nameEn: "Toyota Hilux & Fortuner Front Brake Pad Set",
        vertical: "auto_vehicle",
        condition: "oem",
        unitPrice: fx(28500, 165, 44),
        wholesalePrice: fx(25500, 148, 39),
        packSize: 4,
        minReorderQty: 8,
        initialOnHand: 32,
        binLocation: "A-02-R1",
        schematic: "brake_disc",
        make: "Toyota",
        model: "Hilux / Fortuner",
        yearFrom: 2016,
        yearTo: 2026,
      },
      {
        localId: `smp-2-${Date.now()}`,
        sku: `${prefix}-DEN-23670`,
        oemNumber: "23670-30050",
        interchangeRaw: "23670-39095, 095000-5880",
        brand: "Denso Japan",
        nameAr: "بخاخ ديزل كومن ريل محرك 1KD برادو وهايلكس",
        nameEn: "Denso 1KD Common-Rail Diesel Fuel Injector",
        vertical: "auto_vehicle",
        condition: "oem",
        unitPrice: fx(98000, 570, 152),
        wholesalePrice: fx(89500, 520, 138),
        packSize: 4,
        minReorderQty: 4,
        initialOnHand: 16,
        binLocation: "B-01-R3",
        schematic: "diesel_injector",
        make: "Toyota",
        model: "Land Cruiser Prado 1KD",
        yearFrom: 2014,
        yearTo: 2025,
      },
      {
        localId: `smp-3-${Date.now()}`,
        sku: `${prefix}-LRS-R450`,
        oemNumber: "AEP-R450-AVR",
        interchangeRaw: "R450M, 10000-47135",
        brand: "Leroy-Somer / FG Wilson",
        nameAr: "منظم جهد أوتوماتيكي AVR لمولدات الديزل 100-350kVA",
        nameEn: "Leroy-Somer R450 Automatic Voltage Regulator (100-350kVA)",
        vertical: "industrial_generator_machinery",
        condition: "oem",
        unitPrice: fx(112000, 650, 175),
        wholesalePrice: fx(101000, 585, 156),
        packSize: 2,
        minReorderQty: 3,
        initialOnHand: 10,
        binLocation: "G-02-R2",
        schematic: "avr_module",
        make: "FG Wilson / Perkins",
        model: "P150-P350 Series",
        yearFrom: 2015,
        yearTo: 2026,
        kvaRating: 250,
      },
      {
        localId: `smp-4-${Date.now()}`,
        sku: `${prefix}-GAR-GT2256`,
        oemNumber: "17201-30110",
        interchangeRaw: "17201-30160, 765985-5008S",
        brand: "Garrett Turbo",
        nameAr: "شاحن توربيني تيربو ديزل مع حساس إلكتروني",
        nameEn: "Garrett VNT Turbocharger Assembly w/ Actuator",
        vertical: "auto_vehicle",
        condition: "aftermarket",
        unitPrice: fx(215000, 1250, 335),
        wholesalePrice: fx(194000, 1130, 300),
        packSize: 2,
        minReorderQty: 2,
        initialOnHand: 6,
        binLocation: "C-01-R1",
        schematic: "turbocharger",
        make: "Toyota",
        model: "Hiace / Hilux 3.0D",
        yearFrom: 2015,
        yearTo: 2025,
      },
    ]);
  };

  const handleCommitBulkImport = () => {
    const validRows = stagedRows.filter((r) => r.sku.trim().length > 0);
    if (validRows.length === 0) {
      showToast("أضف صنفاً واحداً على الأقل للاستيراد", "Add at least one valid SKU row to import");
      return;
    }
    const targetWh = bulkWhId || activeWarehouses[0]?.id || storeWarehouses[0]?.id || "";
    const count = bulkImportStructuredParts({
      storeSlug: activeStore.slug,
      warehouseId: targetWh,
      rows: validRows,
      channels: bulkChannels,
      updateExistingSkus: bulkUpdateExisting,
    });
    if (count > 0) {
      setPanelTab("inventory_grid");
    }
  };

  const bulkSummary = useMemo(() => {
    const totalSkus = stagedRows.filter((r) => r.sku.trim()).length;
    const withPhotos = stagedRows.filter((r) => Boolean(r.customImageUrl)).length;
    const totalUnits = stagedRows.reduce((s, r) => s + Math.max(0, Number(r.initialOnHand) || 0), 0);
    const totalRetail = stagedRows.reduce(
      (s, r) => s + Math.max(0, Number(r.initialOnHand) || 0) * Math.max(0, Number(r.unitPrice) || 0),
      0
    );
    return { totalSkus, withPhotos, totalUnits, totalRetail };
  }, [stagedRows]);

  return (
    <div className="space-y-6">
      <RbacReadOnlyBanner permission="manage_warehouse_stock" />

      {/* 1. EXECUTIVE WAREHOUSE & 3-CHANNEL INVENTORY CONTROL HEADER */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-emerald-50">
              {tr(
                lang,
                "لوحة التحكم المتكاملة بالمستودعات والمخزون والاستيراد الجماعي",
                "Warehouse & Inventory Control Panel — Bulk Import & 3-Channel Publishing"
              )}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {tr(
                lang,
                "إدارة الفروع والمواقع الرفية، الأرصدة الأربعة (فعلي / محجوز / مجهز / متاح)، استيراد قطع الغيار بالصور، والنشر الجماعي المعزول لـ (بوابة العملاء · سوق المتجر · سوق المنصة).",
                "Manage branch warehouses, shelf bins, 4-bucket balances, photo-backed bulk spare-parts import, and isolated bulk publishing to Client Portal, Store Marketplace, and Platform Marketplace."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={!canEditInventory}
              onClick={() => setPanelTab("bulk_import")}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>
                {tr(lang, "استيراد جماعي بالصور وقنوات النشر", "Bulk Import w/ Photos & Channels")}
              </span>
            </button>

            <button
              type="button"
              disabled={!canWarehouse}
              onClick={() => setNewWhOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <FolderPlus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{tr(lang, "+ مستودع / فرع", "+ Branch Warehouse")}</span>
            </button>

            <button
              type="button"
              onClick={handleExportInventoryCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 text-slate-500" />
              <span>{tr(lang, "تصدير الجرد CSV", "Export CSV")}</span>
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5 text-slate-500" />
              <span>{tr(lang, "طباعة كشف الجرد", "Print Stock Sheet")}</span>
            </button>
          </div>
        </div>

        {/* Inline Create Branch Warehouse Drawer */}
        {newWhOpen && (
          <form
            onSubmit={handleCreateWarehouse}
            className="rounded-xl border border-emerald-600/35 bg-slate-50 dark:bg-[#0e221c] p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs"
          >
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "رمز المستودع *", "Warehouse Code *")}
              </label>
              <input
                type="text"
                required
                dir="ltr"
                value={whCode}
                onChange={(e) => setWhCode(e.target.value)}
                placeholder="WH-SAN-03"
                className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
            </div>
            <div className="lg:col-span-2">
              <label className="block font-semibold mb-1">
                {tr(lang, "اسم المستودع / الفرع (عربي) *", "Warehouse Name (Arabic) *")}
              </label>
              <input
                type="text"
                required
                value={whNameAr}
                onChange={(e) => setWhNameAr(e.target.value)}
                placeholder="مستودع شارع تعز المركزي لقطع الغيار"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "المدينة", "City")}
              </label>
              <input
                type="text"
                value={whCityAr}
                onChange={(e) => {
                  setWhCityAr(e.target.value);
                  setWhCityEn(e.target.value);
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "أمين المستودع / الممرات", "Keeper & Zones")}
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={whKeeper}
                  onChange={(e) => setWhKeeper(e.target.value)}
                  placeholder={tr(lang, "أمين المخزن", "Keeper")}
                  className="flex-1 min-w-0 px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                />
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={whZones}
                  onChange={(e) => setWhZones(Number(e.target.value))}
                  title={tr(lang, "عدد الممرات الرفية", "Aisle zones")}
                  className="w-14 px-2 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                />
              </div>
            </div>
            <div className="flex items-end gap-2">
              <button
                type="submit"
                className="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap"
              >
                {tr(lang, "حفظ المستودع", "Save Branch")}
              </button>
              <button
                type="button"
                onClick={() => setNewWhOpen(false)}
                className="py-2 px-2.5 rounded-lg border border-slate-300 dark:border-[#214237]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </form>
        )}

        {/* 4 Executive KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 text-xs">
          <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] p-4 space-y-1.5">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
              <span>{tr(lang, "الفروع والأصناف المخزنية", "Warehouses & Catalog SKUs")}</span>
              <Warehouse className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <p className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {activeWarehouses.length} {tr(lang, "مستودع", "WH")} · {inventoryRows.length} SKU
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {kpis.lowOrOutCount > 0 ? (
                <span className="text-amber-700 dark:text-amber-400 font-semibold">
                  {tr(
                    lang,
                    `${kpis.lowOrOutCount} أصناف تحت حد إعادة الطلب`,
                    `${kpis.lowOrOutCount} SKUs at or below reorder threshold`
                  )}
                </span>
              ) : (
                <span>{tr(lang, "جميع الأصناف فوق حد الطلب الآمن", "All SKUs above safety stock")}</span>
              )}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] p-4 space-y-1.5">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
              <span>{tr(lang, "الأرصدة الأربعة (وحدات)", "Four-Bucket Unit Totals")}</span>
              <Layers className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <p className="text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {kpis.totalAvailable}{" "}
              <span className="text-xs font-normal text-slate-500">
                / {kpis.totalOnHand} {tr(lang, "فعلي", "on-hand")}
              </span>
            </p>
            <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {tr(lang, "محجوز:", "Res:")} {kpis.totalReserved} ·{" "}
              {tr(lang, "مجهز:", "Stg:")} {kpis.totalStaged} ·{" "}
              {tr(lang, "تالف:", "Dmg:")} {kpis.totalDamaged}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] p-4 space-y-1.5">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
              <span>{tr(lang, "تقييم المخزون (تكلفة / بيع)", "Inventory Cost & Retail Value")}</span>
              <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <p className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {formatMoney(kpis.totalCostVal, activeStore.defaultCurrency)}
            </p>
            <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {tr(lang, "بسعر البيع:", "Retail:")}{" "}
              {formatMoney(kpis.totalRetailVal, activeStore.defaultCurrency)} ·{" "}
              {tr(lang, "هامش:", "Margin:")}{" "}
              {formatMoney(kpis.grossMarginPotential, activeStore.defaultCurrency)}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#0e221c] p-4 space-y-1.5">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
              <span>{tr(lang, "قنوات النشر المعزولة الثلاث", "3 Isolated Publish Channels")}</span>
              <Globe className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums pt-0.5">
              <button
                type="button"
                onClick={() => navigateTo("portal", activeStore.slug)}
                className="hover:text-emerald-600 dark:hover:text-emerald-400 underline-offset-2 hover:underline"
              >
                {tr(lang, "العملاء:", "Portal:")} <strong>{kpis.clientPortalCount}</strong>
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => navigateTo("storefront", activeStore.slug)}
                className="hover:text-emerald-600 dark:hover:text-emerald-400 underline-offset-2 hover:underline"
              >
                {tr(lang, "سوق المتجر:", "Store:")} <strong>{kpis.storeMktCount}</strong>
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => navigateTo("marketplace")}
                className="hover:text-emerald-600 dark:hover:text-emerald-400 underline-offset-2 hover:underline"
              >
                {tr(lang, "المنصة:", "Platform:")} <strong>{kpis.platformMktCount}</strong>
              </button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {tr(
                lang,
                "اضغط أي قناة لمعاينتها مباشرة في نافذتها المعزولة",
                "Click any channel count to preview its live isolated surface"
              )}
            </p>
          </div>
        </div>

        {/* Sub-Navigation Segmented Control */}
        <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-xl bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] text-xs">
          {(
            [
              {
                id: "inventory_grid",
                labelAr: "1. جدول المخزون والرفوف والنشر الجماعي",
                labelEn: "1. Inventory Grid, Bins & Bulk Publish",
              },
              {
                id: "bulk_import",
                labelAr: "2. الاستيراد الجماعي بالصور وقنوات النشر الـ 3",
                labelEn: "2. Bulk Import (Photos + 3 Isolated Channels)",
              },
              {
                id: "transfers_count",
                labelAr: "3. التحويلات بين الفروع والتسويات الجردية",
                labelEn: "3. Inter-Branch Transfers & Adjustments",
              },
              {
                id: "branches_ledger",
                labelAr: "4. سجل المستودعات ودفتر حركات المخزون",
                labelEn: "4. Branch Registry & Movement Ledger",
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setPanelTab(tab.id)}
              className={`px-3.5 py-2 rounded-lg font-semibold transition-colors whitespace-nowrap shrink-0 ${
                panelTab === tab.id
                  ? "bg-emerald-600 text-white"
                  : "text-slate-700 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-[#132d25]"
              }`}
            >
              {tr(lang, tab.labelAr, tab.labelEn)}
            </button>
          ))}
        </div>
      </section>

      {/* =================================================================== */}
      {/* TAB 1: FULL INVENTORY CONTROL GRID + 3 ISOLATED BULK PUBLISH BAR    */}
      {/* =================================================================== */}
      {panelTab === "inventory_grid" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
          {/* Warehouse Branch Filter Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => onChangeWarehouseFilter("all")}
                className={`px-3 py-1.5 rounded-lg border font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  activeWarehouseFilter === "all"
                    ? "border-emerald-600 bg-emerald-600/15 text-emerald-800 dark:text-emerald-300"
                    : "border-slate-200 dark:border-[#214237] text-slate-600 dark:text-slate-300 hover:border-emerald-500"
                }`}
              >
                {tr(
                  lang,
                  `كل الفروع والمستودعات (${storeWarehouses.length})`,
                  `All Branches (${storeWarehouses.length})`
                )}
              </button>
              {storeWarehouses.map((wh) => (
                <button
                  key={wh.id}
                  type="button"
                  onClick={() => onChangeWarehouseFilter(wh.id)}
                  className={`px-3 py-1.5 rounded-lg border font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                    activeWarehouseFilter === wh.id
                      ? "border-emerald-600 bg-emerald-600/15 text-emerald-800 dark:text-emerald-300 font-bold"
                      : "border-slate-200 dark:border-[#214237] text-slate-600 dark:text-slate-300 hover:border-emerald-500"
                  }`}
                >
                  {wh.code} · {tr(lang, wh.nameAr, wh.nameEn)}
                  {!wh.isActive ? ` (${tr(lang, "موقوف", "Paused")})` : ""}
                </button>
              ))}
            </div>
          </div>

          {/* Search, World Brand/Factory, Stock Health & Isolated Channel Filter Bar */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <div className="md:col-span-4 relative">
              <Search className="w-4 h-4 text-slate-400 absolute top-2.5 start-3 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tr(
                  lang,
                  "ابحث برقم الصنف SKU أو OEM أو الاسم أو موقع الرف (A-01-R2)...",
                  "Search by SKU, OEM, interchange, part name, or shelf bin..."
                )}
                className="w-full ps-9 pe-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              />
            </div>

            <div className="md:col-span-3">
              <WorldBrandDropdown
                lang={lang}
                value={brandFilter}
                onChange={setBrandFilter}
                partsForCounts={storeParts}
                allLabelAr="كل الشركات والمصانع (+135)"
                allLabelEn="All World Brands (135+)"
                compact
              />
            </div>

            <div className="md:col-span-2">
              <select
                value={stockFilter}
                onChange={(e) =>
                  setStockFilter(e.target.value as "all" | "low" | "out" | "committed")
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              >
                <option value="all">
                  {tr(lang, "حالة الرصيد: الكل", "Stock: All SKUs")}
                </option>
                <option value="low">
                  {tr(lang, "تحت حد الطلب (Low Stock)", "Low Stock (At/Below Min)")}
                </option>
                <option value="out">
                  {tr(lang, "نافد من المتاح (Out of Stock)", "Out of Available Stock")}
                </option>
                <option value="committed">
                  {tr(lang, "عليه حجز أو تجهيز (Reserved/Staged)", "Has Reserved or Staged")}
                </option>
              </select>
            </div>

            <div className="md:col-span-3">
              <select
                value={channelFilter}
                onChange={(e) =>
                  setChannelFilter(
                    e.target.value as
                      | "all"
                      | "client_portal"
                      | "store_mkt"
                      | "platform_mkt"
                      | "internal_only"
                  )
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              >
                <option value="all">
                  {tr(lang, "قناة النشر: كل القنوات", "Publish Channel: All Channels")}
                </option>
                <option value="client_portal">
                  {tr(lang, "منشور في بوابة العملاء (Client Portal)", "Published in Client Portal")}
                </option>
                <option value="store_mkt">
                  {tr(lang, "منشور في سوق المتجر (Store Marketplace)", "Published in Store Marketplace")}
                </option>
                <option value="platform_mkt">
                  {tr(
                    lang,
                    "منشور في سوق المنصة (Platform Marketplace)",
                    "Published in Platform Marketplace"
                  )}
                </option>
                <option value="internal_only">
                  {tr(
                    lang,
                    "مخزني داخلي فقط (غير منشور خارجياً)",
                    "Internal Warehouse Only (Unpublished)"
                  )}
                </option>
              </select>
            </div>
          </div>

          {/* 3-CHANNEL ISOLATED BULK PUBLISHING COMMAND BAR */}
          <div className="rounded-xl border border-emerald-600/35 bg-slate-50 dark:bg-[#0e221c] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <CheckSquare className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="font-semibold text-slate-800 dark:text-emerald-50">
                {selectedPartIds.length > 0
                  ? tr(
                      lang,
                      `تم تحديد ${selectedPartIds.length} صنف — اختر قناة النشر الجماعي المعزولة:`,
                      `${selectedPartIds.length} SKUs selected — Apply isolated bulk publishing:`
                    )
                  : tr(
                      lang,
                      "حدد أصنافاً من الجدول لتطبيق النشر أو الإخفاء الجماعي على أي من القنوات المعزولة الثلاث:",
                      "Select SKUs below to bulk-publish or unpublish across the 3 isolated channels:"
                    )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {/* Isolated Choice 1: Client Portal */}
              <button
                type="button"
                disabled={!canEditInventory || selectedPartIds.length === 0}
                onClick={() =>
                  bulkSetPartPublishChannels(activeStore.slug, selectedPartIds, {
                    clientPortal: true,
                  })
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-semibold whitespace-nowrap shrink-0"
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>{tr(lang, "نشر لبوابة العملاء", "+ Client Portal")}</span>
              </button>
              <button
                type="button"
                disabled={!canEditInventory || selectedPartIds.length === 0}
                onClick={() =>
                  bulkSetPartPublishChannels(activeStore.slug, selectedPartIds, {
                    clientPortal: false,
                  })
                }
                className="px-2 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-rose-500 disabled:opacity-40 text-[11px] whitespace-nowrap shrink-0"
                title={tr(lang, "إخفاء المحدد من بوابة العملاء", "Hide selected from Client Portal")}
              >
                {tr(lang, "إخفاء عملاء", "− Portal")}
              </button>

              {/* Isolated Choice 2: Store Marketplace */}
              <button
                type="button"
                disabled={!canEditInventory || selectedPartIds.length === 0}
                onClick={() =>
                  bulkSetPartPublishChannels(activeStore.slug, selectedPartIds, {
                    storeMarketplace: true,
                  })
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-40 text-white font-semibold whitespace-nowrap shrink-0"
              >
                <Store className="w-3.5 h-3.5" />
                <span>{tr(lang, "نشر لسوق المتجر", "+ Store Mkt")}</span>
              </button>
              <button
                type="button"
                disabled={!canEditInventory || selectedPartIds.length === 0}
                onClick={() =>
                  bulkSetPartPublishChannels(activeStore.slug, selectedPartIds, {
                    storeMarketplace: false,
                  })
                }
                className="px-2 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-rose-500 disabled:opacity-40 text-[11px] whitespace-nowrap shrink-0"
                title={tr(lang, "إخفاء المحدد من سوق المتجر", "Hide selected from Store Marketplace")}
              >
                {tr(lang, "إخفاء متجر", "− Store")}
              </button>

              {/* Isolated Choice 3: Platform Marketplace */}
              <button
                type="button"
                disabled={!canEditInventory || selectedPartIds.length === 0}
                onClick={() =>
                  bulkSetPartPublishChannels(activeStore.slug, selectedPartIds, {
                    platformMarketplace: true,
                  })
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-40 text-white font-semibold whitespace-nowrap shrink-0"
              >
                <Globe className="w-3.5 h-3.5" />
                <span>{tr(lang, "نشر لسوق المنصة", "+ Platform Mkt")}</span>
              </button>
              <button
                type="button"
                disabled={!canEditInventory || selectedPartIds.length === 0}
                onClick={() =>
                  bulkSetPartPublishChannels(activeStore.slug, selectedPartIds, {
                    platformMarketplace: false,
                  })
                }
                className="px-2 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-rose-500 disabled:opacity-40 text-[11px] whitespace-nowrap shrink-0"
                title={tr(
                  lang,
                  "إخفاء المحدد من سوق المنصة الموحد",
                  "Hide selected from Platform Marketplace"
                )}
              >
                {tr(lang, "إخفاء منصة", "− Platform")}
              </button>

              {selectedPartIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedPartIds([])}
                  className="px-2.5 py-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                >
                  {tr(lang, "إلغاء التحديد", "Clear")}
                </button>
              )}
            </div>
          </div>

          {/* Full Inventory & 3-Channel Table */}
          <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="py-3 px-3 text-start w-9">
                    <input
                      type="checkbox"
                      checked={allFilteredSelected}
                      onChange={toggleSelectAllFiltered}
                      aria-label={tr(lang, "تحديد كل الأصناف المعروضة", "Select all visible SKUs")}
                      className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                  </th>
                  <th className="py-3 px-3 text-start font-semibold">
                    {tr(lang, "الصورة والصنف", "Photo & Spare Part")}
                  </th>
                  <th className="py-3 px-3 text-start font-semibold whitespace-nowrap">
                    {tr(lang, "SKU / OEM / الرف", "SKU / OEM / Shelf Bin")}
                  </th>
                  <th className="py-3 px-2.5 text-end font-mono font-semibold">on_hand</th>
                  <th className="py-3 px-2.5 text-end font-mono font-semibold">reserved</th>
                  <th className="py-3 px-2.5 text-end font-mono font-semibold">staged</th>
                  <th className="py-3 px-2.5 text-end font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                    available
                  </th>
                  <th className="py-3 px-3 text-end font-semibold whitespace-nowrap">
                    {tr(lang, "التكلفة / البيع", "Cost / Retail")}
                  </th>
                  <th className="py-3 px-3 text-center font-semibold whitespace-nowrap">
                    {tr(
                      lang,
                      "قنوات النشر المعزولة (عملاء · متجر · منصة)",
                      "Isolated Publish (Portal · Store · Platform)"
                    )}
                  </th>
                  <th className="py-3 px-3 text-end font-semibold whitespace-nowrap">
                    {tr(lang, "جرد فعلي", "Cycle Count")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-slate-500">
                      {tr(
                        lang,
                        "لا توجد أصناف مطابقة لمعايير التصفية الحالية.",
                        "No spare parts match the active warehouse or channel filter."
                      )}
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => {
                    const isChecked = selectedPartIds.includes(row.part.id);
                    const isLow = row.available <= row.minReorder;
                    return (
                      <tr
                        key={row.part.id}
                        className={`hover:bg-slate-50/70 dark:hover:bg-[#0e221c]/60 ${
                          isChecked ? "bg-emerald-50/50 dark:bg-emerald-950/20" : ""
                        }`}
                      >
                        <td className="py-2.5 px-3">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelectPart(row.part.id)}
                            className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                          />
                        </td>

                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-3">
                            <label
                              className="relative group w-12 h-10 shrink-0 cursor-pointer"
                              title={tr(
                                lang,
                                "اضغط لرفع أو تغيير صورة قطعة الغيار",
                                "Click to upload or replace spare-part photo"
                              )}
                            >
                              <PartSchematicSvg
                                kind={row.part.schematic}
                                customImageUrl={row.part.customImageUrl}
                                className="w-12 h-10 rounded-lg border border-slate-200 dark:border-[#214237] object-cover"
                              />
                              {canEditInventory && (
                                <>
                                  <span className="absolute inset-0 rounded-lg bg-slate-950/60 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity">
                                    <Camera className="w-3.5 h-3.5" />
                                  </span>
                                  <input
                                    type="file"
                                    accept="image/*"
                                    onChange={(ev) => handleReplaceExistingPartPhoto(row.part.id, ev)}
                                    className="hidden"
                                  />
                                </>
                              )}
                            </label>
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 dark:text-emerald-50 truncate max-w-[230px]">
                                {tr(lang, row.part.nameAr, row.part.nameEn)}
                              </p>
                              <p className="text-[11px] text-slate-500 truncate">
                                {row.part.brand} · {labelCondition(lang, row.part.condition)}
                              </p>
                              {canEditInventory && (
                                <button
                                  type="button"
                                  onClick={() => setMediaModalPartId(row.part.id)}
                                  className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold hover:bg-indigo-100"
                                >
                                  <ImagePlus className="w-3 h-3" />
                                  <span>
                                    {tr(
                                      lang,
                                      `الوسائط (${(row.part.mediaGallery || []).filter((m) => m.type === "image").length || (row.part.customImageUrl ? 1 : 0)}${row.part.shortVideoUrl ? " + ▶" : ""})`,
                                      `Media (${(row.part.mediaGallery || []).filter((m) => m.type === "image").length || (row.part.customImageUrl ? 1 : 0)}${row.part.shortVideoUrl ? " + ▶" : ""})`
                                    )}
                                  </span>
                                </button>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                          <div className="font-semibold text-slate-900 dark:text-emerald-50">
                            {row.part.sku}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            OEM {row.part.oemNumber} ·{" "}
                            <span className="text-emerald-700 dark:text-emerald-400">
                              {row.primaryWh?.code || "WH"} [{row.binLocation}]
                            </span>
                          </div>
                        </td>

                        <td className="py-2.5 px-2.5 text-end font-mono tabular-nums font-semibold">
                          {row.onHand}
                        </td>
                        <td className="py-2.5 px-2.5 text-end font-mono tabular-nums text-amber-700 dark:text-amber-400">
                          {row.reserved}
                        </td>
                        <td className="py-2.5 px-2.5 text-end font-mono tabular-nums text-sky-700 dark:text-sky-400">
                          {row.staged}
                        </td>
                        <td className="py-2.5 px-2.5 text-end font-mono tabular-nums">
                          <span
                            className={`font-bold ${
                              row.available <= 0
                                ? "text-rose-600 dark:text-rose-400"
                                : isLow
                                  ? "text-amber-600 dark:text-amber-400"
                                  : "text-emerald-700 dark:text-emerald-400"
                            }`}
                          >
                            {row.available}
                          </span>
                          {isLow && (
                            <div className="text-[10px] text-amber-600 dark:text-amber-400">
                              Min {row.minReorder}
                            </div>
                          )}
                        </td>

                        <td className="py-2.5 px-3 text-end font-mono tabular-nums whitespace-nowrap">
                          <div className="font-semibold">
                            {formatMoney(row.part.unitPrice, row.part.currency)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {tr(lang, "تكلفة:", "Cost:")}{" "}
                            {formatMoney(row.unitCost, row.part.currency)}
                          </div>
                        </td>

                        {/* 3 Isolated Channel Checkboxes per Row */}
                        <td className="py-2.5 px-3">
                          <div className="flex items-center justify-center gap-2 text-[11px]">
                            <label
                              className="inline-flex items-center gap-1 cursor-pointer select-none"
                              title={tr(
                                lang,
                                "بوابة عملاء المتجر (Client Portal)",
                                "Isolated Store Client Portal"
                              )}
                            >
                              <input
                                type="checkbox"
                                disabled={!canEditInventory}
                                checked={row.inClientPortal}
                                onChange={(e) =>
                                  updatePartInline(row.part.id, {
                                    publishInClientPortal: e.target.checked,
                                  })
                                }
                                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                              />
                              <span>{tr(lang, "عملاء", "Portal")}</span>
                            </label>

                            <span className="text-slate-300 dark:text-slate-700">|</span>

                            <label
                              className="inline-flex items-center gap-1 cursor-pointer select-none"
                              title={tr(
                                lang,
                                "سوق المتجر المعزول (Store Marketplace)",
                                "Isolated Store Marketplace"
                              )}
                            >
                              <input
                                type="checkbox"
                                disabled={!canEditInventory}
                                checked={row.inStoreMkt}
                                onChange={(e) =>
                                  updatePartInline(row.part.id, {
                                    publishInStoreMarketplace: e.target.checked,
                                  })
                                }
                                className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                              />
                              <span>{tr(lang, "متجر", "Store")}</span>
                            </label>

                            <span className="text-slate-300 dark:text-slate-700">|</span>

                            <label
                              className="inline-flex items-center gap-1 cursor-pointer select-none"
                              title={tr(
                                lang,
                                "السوق الموحد للمنصة (Platform Marketplace)",
                                "Unified Platform Marketplace"
                              )}
                            >
                              <input
                                type="checkbox"
                                disabled={!canEditInventory}
                                checked={row.inPlatformMkt}
                                onChange={(e) =>
                                  updatePartInline(row.part.id, {
                                    publishInPlatformMarketplace: e.target.checked,
                                  })
                                }
                                className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                              />
                              <span>{tr(lang, "منصة", "Platform")}</span>
                            </label>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-end whitespace-nowrap">
                          <button
                            type="button"
                            disabled={!canWarehouse}
                            onClick={() => openCycleCountModal(row)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 disabled:opacity-45 font-semibold text-[11px]"
                          >
                            <ClipboardCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            <span>{tr(lang, "جرد / رف", "Count / Bin")}</span>
                          </button>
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

      {/* =================================================================== */}
      {/* TAB 2: VISUAL BULK SPARE-PARTS IMPORTER (PHOTOS + 3 CHANNELS)       */}
      {/* =================================================================== */}
      {panelTab === "bulk_import" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "استوديو الاستيراد الجماعي لقطع الغيار بالصور وخيارات النشر المعزولة الثلاثة",
                  "Visual Bulk Spare-Parts Importer with Part Photos & 3 Isolated Publishing Choices"
                )}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {tr(
                  lang,
                  "ارفع ملف CSV/Excel أو ارفع مجموعة صور للقطع دفعة واحدة (يرتبط اسم الصورة برقم SKU تلقائياً)، وحدد القنوات المعزولة الاختيارية قبل الاعتماد.",
                  "Upload a CSV/Excel sheet or batch-select multiple part photos (filenames auto-match SKUs), then choose any combination of the 3 optional isolated publishing targets."
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {import.meta.env.DEV && isDemoDataEnabled() && (
                <button
                  type="button"
                  onClick={loadSampleShipmentBatch}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-600/50 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 font-semibold whitespace-nowrap shrink-0"
                >
                  <PackagePlus className="w-3.5 h-3.5" />
                  <span>{tr(lang, "تحميل دفعة نموذجية (4 قطع)", "Load Sample 4-Part Batch")}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleDownloadBulkCsvTemplate}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{tr(lang, "تنزيل قالب CSV القياسي", "Download CSV Template")}</span>
              </button>
            </div>
          </div>

          {/* STEP 1: THREE OPTIONAL ISOLATED BULK PUBLISHING CHOICES + TARGET WAREHOUSE */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "1. المستودع المستلم وخيارات النشر الجماعي المعزولة الثلاثة (اختيارية ومستقلة):",
                  "1. Receiving Warehouse & Three Optional Isolated Bulk Publishing Choices:"
                )}
              </span>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">
                    {tr(lang, "المستودع المستلم:", "Target Warehouse:")}
                  </span>
                  <select
                    value={bulkWhId || activeWarehouses[0]?.id || storeWarehouses[0]?.id || ""}
                    onChange={(e) => setBulkWhId(e.target.value)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] font-mono font-semibold"
                  >
                    {storeWarehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} — {tr(lang, w.nameAr, w.nameEn)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bulkUpdateExisting}
                    onChange={(e) => setBulkUpdateExisting(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span className="text-slate-600 dark:text-slate-300">
                    {tr(lang, "تحديث الرصيد والسعر للأكواد المكررة", "Merge & update existing SKUs")}
                  </span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-xs">
              {/* Isolated Choice 1: Store Client Portal */}
              <label
                className={`rounded-xl border p-4 cursor-pointer transition-colors flex items-start gap-3 select-none ${
                  bulkChannels.clientPortal
                    ? "border-emerald-600 bg-emerald-50/60 dark:bg-emerald-950/25"
                    : "border-slate-200 dark:border-[#214237] bg-slate-50/60 dark:bg-[#0e221c]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={bulkChannels.clientPortal}
                  onChange={(e) =>
                    setBulkChannels((prev) => ({ ...prev, clientPortal: e.target.checked }))
                  }
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                />
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-emerald-50">
                    <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>
                      {tr(
                        lang,
                        "1. نشر لبوابة العملاء (اختياري)",
                        "1. Publish to Client Portal (Optional)"
                      )}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {tr(
                      lang,
                      `معزول لعملاء وورش المتجر المسجلين فقط في بوابة الحسابات وكشوف الحساب (#/portal/${activeStore.slug}).`,
                      `Isolated strictly to your store's B2B workshops & credit account buyers (#/portal/${activeStore.slug}).`
                    )}
                  </p>
                </div>
              </label>

              {/* Isolated Choice 2: Isolated Store Marketplace */}
              <label
                className={`rounded-xl border p-4 cursor-pointer transition-colors flex items-start gap-3 select-none ${
                  bulkChannels.storeMarketplace
                    ? "border-sky-600 bg-sky-50/60 dark:bg-sky-950/25"
                    : "border-slate-200 dark:border-[#214237] bg-slate-50/60 dark:bg-[#0e221c]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={bulkChannels.storeMarketplace}
                  onChange={(e) =>
                    setBulkChannels((prev) => ({ ...prev, storeMarketplace: e.target.checked }))
                  }
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500 shrink-0"
                />
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-emerald-50">
                    <Store className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                    <span>
                      {tr(
                        lang,
                        "2. نشر لسوق المتجر (اختياري)",
                        "2. Publish to Store Marketplace (Optional)"
                      )}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {tr(
                      lang,
                      `معزول لواجهة متجرك المستقلة فقط (${activeStore.slug}.spareparts-ye.online) دون خلطه مع المتاجر الأخرى.`,
                      `Isolated strictly to your store's own public storefront (#/store/${activeStore.slug}) without cross-store mixing.`
                    )}
                  </p>
                </div>
              </label>

              {/* Isolated Choice 3: Unified Platform Marketplace */}
              <label
                className={`rounded-xl border p-4 cursor-pointer transition-colors flex items-start gap-3 select-none ${
                  bulkChannels.platformMarketplace
                    ? "border-amber-600 bg-amber-50/60 dark:bg-amber-950/25"
                    : "border-slate-200 dark:border-[#214237] bg-slate-50/60 dark:bg-[#0e221c]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={bulkChannels.platformMarketplace}
                  onChange={(e) =>
                    setBulkChannels((prev) => ({
                      ...prev,
                      platformMarketplace: e.target.checked,
                    }))
                  }
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500 shrink-0"
                />
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-emerald-50">
                    <Globe className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>
                      {tr(
                        lang,
                        "3. نشر لسوق المنصة العام (اختياري)",
                        "3. Publish to Platform Marketplace (Optional)"
                      )}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {tr(
                      lang,
                      "يعرض الأصناف في السوق الموحد للمنصة (spareparts-ye.online) للوصول إلى المشترين من كافة المحافظات.",
                      "Lists these parts in the cross-store SPMP Platform Marketplace (#/marketplace) for nationwide buyers."
                    )}
                  </p>
                </div>
              </label>
            </div>
          </div>

          {/* STEP 2: BATCH PHOTO UPLOADER & CSV / EXCEL PASTE */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            {/* Multi-Image Drop / Picker */}
            <div className="rounded-xl border border-dashed border-emerald-600/50 bg-slate-50 dark:bg-[#0e221c] p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-emerald-50">
                  <ImagePlus className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    {tr(
                      lang,
                      "رفع صور قطع الغيار دفعة واحدة (ربط ذكي برقم SKU / OEM)",
                      "Batch Upload Spare-Part Photos (Smart SKU / OEM Filename Match)"
                    )}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {tr(
                    lang,
                    "اختر صوراً أو فيديوهات (≤15ث) بأسماء مثل CODE_1.jpg ، CODE_2.jpg ، CODE_video.mp4. تتطابق تلقائياً مع SKU/OEM. كما يدعم CSV أعمدة اختيارية: gallery_urls (مفصولة بـ |) و short_video_url.",
                    "Pick images & short videos (<=15s) named CODE_1.jpg, CODE_2.jpg, CODE_video.mp4 for auto SKU matching. CSV also supports optional columns: gallery_urls (pipe-separated) & short_video_url."
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer whitespace-nowrap shrink-0">
                  <Camera className="w-3.5 h-3.5" />
                  <span>{tr(lang, "اختيار صور القطع (متعدد)", "Select Part Photos (Multiple)")}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
                    multiple
                    onChange={(ev) => void handleBatchPhotosUpload(ev)}
                    className="hidden"
                  />
                </label>
                <span className="text-[11px] font-mono text-slate-500">
                  {tr(
                    lang,
                    `${bulkSummary.withPhotos} من ${bulkSummary.totalSkus} صنف يحتوي صورة مخصصة`,
                    `${bulkSummary.withPhotos} of ${bulkSummary.totalSkus} staged rows have custom photos`
                  )}
                </span>
              </div>
            </div>

            {/* CSV / Excel Upload & Paste */}
            <div className="rounded-xl border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-900 dark:text-emerald-50 inline-flex items-center gap-1.5">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    {tr(
                      lang,
                      "لصق من Excel أو رفع ملف CSV إلى جدول المعاينة",
                      "Paste from Excel or Upload CSV File to Staging Grid"
                    )}
                  </span>
                </span>
                <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] hover:border-emerald-600 font-semibold cursor-pointer">
                  <Upload className="w-3 h-3 text-emerald-600" />
                  <span>{tr(lang, "ملف .CSV", "Upload .CSV")}</span>
                  <input
                    type="file"
                    accept=".csv,.txt,.tsv"
                    onChange={handleCsvFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
              <textarea
                rows={2}
                dir="ltr"
                value={rawCsvPaste}
                onChange={(e) => setRawCsvPaste(e.target.value)}
                placeholder="SAN-TOY-771,04465-0K380,تيل فرامل هايلكس,Hilux Brake Pads,Toyota,oem,auto_vehicle,28500,26000,24,A-02-R1"
                className="w-full px-3 py-2 font-mono text-[11px] rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={!rawCsvPaste.trim()}
                  onClick={() => parseCsvIntoStagedRows(rawCsvPaste)}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-700 disabled:opacity-40 text-white font-semibold"
                >
                  {tr(lang, "تحليل وإضافة لجدول المعاينة", "Parse Rows into Grid")}
                </button>
              </div>
            </div>
          </div>

          {/* STEP 3: INTERACTIVE STAGING TABLE WITH PER-ROW PHOTO & FIELDS */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  `2. جدول تدقيق ومعاينة الدفعة قبل الاعتماد (${stagedRows.length} صنف):`,
                  `2. Interactive Visual Staging Table (${stagedRows.length} rows):`
                )}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={addBlankStagedRow}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold"
                >
                  <PackagePlus className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{tr(lang, "+ إضافة سطر يدوي", "+ Add Blank Row")}</span>
                </button>
                {stagedRows.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setStagedRows([])}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-rose-600 dark:text-rose-400 font-semibold"
                  >
                    {tr(lang, "تفريغ الجدول", "Clear All")}
                  </button>
                )}
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-2.5 px-3 text-start font-semibold">
                      {tr(lang, "صورة القطعة / الرسم", "Part Photo / SVG")}
                    </th>
                    <th className="py-2.5 px-2.5 text-start font-semibold">SKU & OEM *</th>
                    <th className="py-2.5 px-2.5 text-start font-semibold">
                      {tr(lang, "اسم القطعة (عربي / EN) والعلامة", "Arabic/EN Name & Brand")}
                    </th>
                    <th className="py-2.5 px-2.5 text-start font-semibold">
                      {tr(lang, "الحالة والقطاع", "Grade & Vertical")}
                    </th>
                    <th className="py-2.5 px-2.5 text-end font-semibold">
                      {tr(
                        lang,
                        `تجزئة / جملة (${activeStore.defaultCurrency})`,
                        `Retail / WS (${activeStore.defaultCurrency})`
                      )}
                    </th>
                    <th className="py-2.5 px-2.5 text-end font-semibold">
                      {tr(lang, "الكمية والرف", "Qty & Bin")}
                    </th>
                    <th className="py-2.5 px-2.5 text-center font-semibold w-10">
                      {tr(lang, "حذف", "Del")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  {stagedRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">
                        {tr(
                          lang,
                          "جدول المعاينة فارغ حالياً — ارفع صوراً أو الصق بيانات CSV أو اضغط (+ إضافة سطر يدوي).",
                          "Staging table is empty — upload part photos, paste CSV rows, or click + Add Blank Row."
                        )}
                      </td>
                    </tr>
                  ) : (
                    stagedRows.map((row) => (
                      <tr key={row.localId} className="align-top">
                        {/* Photo Preview + Upload / Schematic Selector */}
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2.5">
                            <PartSchematicSvg
                              kind={row.schematic}
                              customImageUrl={row.customImageUrl}
                              className="w-14 h-12 rounded-lg border border-slate-200 dark:border-[#214237] shrink-0 object-cover"
                            />
                            <div className="space-y-1">
                              <div className="flex items-center gap-1">
                                <label className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap">
                                  <Camera className="w-3 h-3" />
                                  <span>{tr(lang, "صورة", "Photo")}</span>
                                  <input
                                    type="file"
                                    accept="image/*"
                                    onChange={(ev) => handleSingleRowPhotoUpload(row.localId, ev)}
                                    className="hidden"
                                  />
                                </label>
                                {row.customImageUrl && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateStagedRow(row.localId, { customImageUrl: undefined })
                                    }
                                    className="px-1.5 py-1 rounded border border-slate-300 dark:border-[#214237] text-[10px]"
                                    title={tr(lang, "إزالة الصورة", "Remove custom photo")}
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                              <select
                                value={row.schematic}
                                onChange={(e) =>
                                  updateStagedRow(row.localId, {
                                    schematic: e.target.value as SchematicKind,
                                  })
                                }
                                className="w-28 px-1.5 py-1 rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-[10px]"
                              >
                                {SCHEMATIC_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {(row.mediaGallery || []).filter((m) => m.type === "image").length > 1 && (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-white text-[9px] font-bold">
                                    +{(row.mediaGallery || []).filter((m) => m.type === "image").length - 1}
                                  </span>
                                )}
                                {row.shortVideoUrl && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-bold">
                                    ▶ {formatPartDuration(row.videoDurationSec)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* SKU & OEM */}
                        <td className="py-2.5 px-2.5 space-y-1.5 min-w-[140px]">
                          <input
                            type="text"
                            dir="ltr"
                            value={row.sku}
                            onChange={(e) => updateStagedRow(row.localId, { sku: e.target.value })}
                            placeholder="SKU *"
                            className="w-full px-2 py-1 font-mono rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          />
                          <input
                            type="text"
                            dir="ltr"
                            value={row.oemNumber}
                            onChange={(e) =>
                              updateStagedRow(row.localId, { oemNumber: e.target.value })
                            }
                            placeholder="OEM Number"
                            className="w-full px-2 py-1 font-mono text-[11px] rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          />
                        </td>

                        {/* Name AR / EN & Brand */}
                        <td className="py-2.5 px-2.5 space-y-1.5 min-w-[210px]">
                          <input
                            type="text"
                            value={row.nameAr}
                            onChange={(e) =>
                              updateStagedRow(row.localId, { nameAr: e.target.value })
                            }
                            placeholder={tr(lang, "اسم القطعة عربي *", "Part Name (AR) *")}
                            className="w-full px-2 py-1 rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          />
                          <div className="grid grid-cols-2 gap-1">
                            <input
                              type="text"
                              value={row.nameEn}
                              onChange={(e) =>
                                updateStagedRow(row.localId, { nameEn: e.target.value })
                              }
                              placeholder="English Name"
                              className="px-2 py-1 text-[11px] rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                            />
                            <input
                              type="text"
                              value={row.brand}
                              onChange={(e) =>
                                updateStagedRow(row.localId, { brand: e.target.value })
                              }
                              placeholder={tr(lang, "العلامة", "Brand")}
                              className="px-2 py-1 text-[11px] rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                            />
                          </div>
                        </td>

                        {/* Condition & Vertical */}
                        <td className="py-2.5 px-2.5 space-y-1.5 min-w-[140px]">
                          <select
                            value={row.condition}
                            onChange={(e) =>
                              updateStagedRow(row.localId, {
                                condition: e.target.value as ConditionGrade,
                              })
                            }
                            className="w-full px-2 py-1 rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          >
                            <option value="oem">{labelCondition(lang, "oem")}</option>
                            <option value="aftermarket">{labelCondition(lang, "aftermarket")}</option>
                            <option value="refurbished">{labelCondition(lang, "refurbished")}</option>
                            <option value="used">{labelCondition(lang, "used")}</option>
                          </select>
                          <select
                            value={row.vertical}
                            onChange={(e) =>
                              updateStagedRow(row.localId, {
                                vertical: e.target.value as PartVertical,
                              })
                            }
                            className="w-full px-2 py-1 text-[11px] rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          >
                            <option value="auto_vehicle">
                              {tr(lang, "سيارات ومركبات", "Automotive")}
                            </option>
                            <option value="industrial_generator_machinery">
                              {tr(lang, "مولدات ومعدات", "Generators")}
                            </option>
                          </select>
                        </td>

                        {/* Retail & Wholesale Price */}
                        <td className="py-2.5 px-2.5 space-y-1.5 min-w-[115px]">
                          <input
                            type="number"
                            min={1}
                            value={row.unitPrice}
                            onChange={(e) =>
                              updateStagedRow(row.localId, { unitPrice: Number(e.target.value) })
                            }
                            title={tr(lang, "سعر التجزئة", "Retail Price")}
                            className="w-full px-2 py-1 text-end font-mono tabular-nums rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          />
                          <input
                            type="number"
                            min={1}
                            value={row.wholesalePrice ?? Math.round(row.unitPrice * 0.9)}
                            onChange={(e) =>
                              updateStagedRow(row.localId, {
                                wholesalePrice: Number(e.target.value),
                              })
                            }
                            title={tr(lang, "سعر الجملة للورش", "Wholesale Price")}
                            className="w-full px-2 py-1 text-end font-mono tabular-nums text-[11px] rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          />
                        </td>

                        {/* Opening Qty & Shelf Bin */}
                        <td className="py-2.5 px-2.5 space-y-1.5 min-w-[105px]">
                          <input
                            type="number"
                            min={0}
                            value={row.initialOnHand}
                            onChange={(e) =>
                              updateStagedRow(row.localId, {
                                initialOnHand: Number(e.target.value),
                              })
                            }
                            title={tr(lang, "الرصيد الافتتاحي الفعلي", "Opening On-Hand Qty")}
                            className="w-full px-2 py-1 text-end font-mono tabular-nums font-bold rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          />
                          <input
                            type="text"
                            dir="ltr"
                            value={row.binLocation || ""}
                            onChange={(e) =>
                              updateStagedRow(row.localId, { binLocation: e.target.value })
                            }
                            placeholder="A-01-R1"
                            title={tr(lang, "موقع الرف بالمستودع", "Shelf Bin Code")}
                            className="w-full px-2 py-1 text-end font-mono text-[11px] rounded border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          />
                        </td>

                        <td className="py-2.5 px-2.5 text-center pt-4">
                          <button
                            type="button"
                            onClick={() =>
                              setStagedRows((prev) => prev.filter((r) => r.localId !== row.localId))
                            }
                            className="p-1.5 rounded text-slate-400 hover:text-rose-600"
                            title={tr(lang, "حذف السطر", "Remove row")}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Commit Bulk Import Footer Bar */}
            <div className="rounded-xl border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="space-y-1">
                <p className="font-semibold text-slate-900 dark:text-emerald-50 font-mono tabular-nums">
                  {tr(lang, "ملخص الدفعة:", "Batch Summary:")} {bulkSummary.totalSkus} SKU ·{" "}
                  {bulkSummary.totalUnits} {tr(lang, "قطعة افتتاحية", "opening units")} ·{" "}
                  {formatMoney(bulkSummary.totalRetail, activeStore.defaultCurrency)}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr(lang, "قنوات النشر المختارة لهذه الدفعة:", "Selected Isolated Channels:")}{" "}
                  <strong className="text-emerald-700 dark:text-emerald-400">
                    {[
                      bulkChannels.clientPortal
                        ? tr(lang, "بوابة العملاء", "Client Portal")
                        : null,
                      bulkChannels.storeMarketplace
                        ? tr(lang, "سوق المتجر", "Store Marketplace")
                        : null,
                      bulkChannels.platformMarketplace
                        ? tr(lang, "سوق المنصة", "Platform Marketplace")
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" + ") ||
                      tr(lang, "المستودع الداخلي فقط (بدون نشر خارجي)", "Internal Warehouse Only")}
                  </strong>
                </p>
              </div>

              <button
                type="button"
                disabled={!canEditInventory || bulkSummary.totalSkus === 0}
                onClick={handleCommitBulkImport}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-bold transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-4 h-4" />
                <span>
                  {tr(
                    lang,
                    `اعتماد واستيراد ${bulkSummary.totalSkus} صنف للمستودع`,
                    `Commit & Import ${bulkSummary.totalSkus} SKUs to Warehouse`
                  )}
                </span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* =================================================================== */}
      {/* TAB 3: INTER-WAREHOUSE TRANSFERS & STOCK ADJUSTMENTS                */}
      {/* =================================================================== */}
      {panelTab === "transfers_count" && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {tr(
                    lang,
                    "محرك التحويل بين المستودعات والتسويات الجردية",
                    "Inter-Warehouse Stock Transfer & Adjustment Engine"
                  )}
                </span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {tr(
                  lang,
                  "نفّذ مناقلة مخزنية فورية بين الفروع أو تسوية رصيد مع خيار التوجيه لطابور اعتمادات الحوكمة.",
                  "Execute instant stock transfers across branch warehouses or stock adjustments with optional Governance approval routing."
                )}
              </p>
            </div>

            <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] text-xs">
              <button
                type="button"
                onClick={() => setSimMode("transfer")}
                className={`px-3 py-1.5 rounded-md font-semibold whitespace-nowrap ${
                  simMode === "transfer" ? "bg-emerald-600 text-white" : ""
                }`}
              >
                {tr(lang, "تحويل بين مستودعين", "Inter-Warehouse Transfer")}
              </button>
              <button
                type="button"
                onClick={() => setSimMode("adjust")}
                className={`px-3 py-1.5 rounded-md font-semibold whitespace-nowrap ${
                  simMode === "adjust" ? "bg-emerald-600 text-white" : ""
                }`}
              >
                {tr(lang, "تسوية جردية (+/-)", "Stock Adjustment (+/-)")}
              </button>
            </div>
          </div>

          <form
            onSubmit={handleStockSimSubmit}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs"
          >
            <div className="sm:col-span-2 lg:col-span-4">
              <UniversalFormOpsBar
                compact
                enableDraftsAndApprovals
                scope="store"
                storeSlug={activeStore.slug}
                module="warehouse"
                formKey={`stock_${simMode}_${activeStore.slug}`}
                titleAr={
                  simMode === "transfer"
                    ? "سند تحويل مخزني بين المستودعات وترحيل دفتر حركة المخزون"
                    : "سند تسوية جردية وتعديل قيمة المخزون الدفترية"
                }
                titleEn={
                  simMode === "transfer"
                    ? "Inter-Warehouse Stock Transfer & Stock Ledger Posting"
                    : "Stock Valuation Adjustment & Inventory Ledger Posting"
                }
                approvalActionType="stock_adjustment"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {simMode === "transfer"
                  ? tr(lang, "من المستودع المصدّر", "Source Warehouse")
                  : tr(lang, "المستودع", "Target Warehouse")}
              </label>
              <select
                value={simSourceWh || storeWarehouses[0]?.id || ""}
                onChange={(e) => setSimSourceWh(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              >
                {storeWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {tr(lang, w.nameAr, w.nameEn)}
                  </option>
                ))}
              </select>
            </div>

            {simMode === "transfer" && (
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "إلى المستودع المستلم", "Destination Warehouse")}
                </label>
                <select
                  value={
                    simTargetWh ||
                    storeWarehouses.find(
                      (w) => w.id !== (simSourceWh || storeWarehouses[0]?.id)
                    )?.id ||
                    ""
                  }
                  onChange={(e) => setSimTargetWh(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  {storeWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {tr(lang, w.nameAr, w.nameEn)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block font-semibold mb-1">
                {tr(lang, "الصنف (SKU)", "Spare Part SKU")}
              </label>
              <select
                value={simPartId || storeParts[0]?.id || ""}
                onChange={(e) => setSimPartId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              >
                {storeParts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {tr(lang, p.nameAr, p.nameEn)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-semibold mb-1">
                {simMode === "adjust"
                  ? tr(lang, "فرق الكمية (موجب أو سالب)", "Delta Quantity (+/-)")
                  : tr(lang, "الكمية المحولة", "Transfer Quantity")}
              </label>
              <input
                type="number"
                value={simQty}
                onChange={(e) => setSimQty(Number(e.target.value))}
                className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">
                {tr(lang, "المرجع / سبب العملية", "Reference / Operational Reason")}
              </label>
              <input
                type="text"
                value={simReason}
                onChange={(e) => setSimReason(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              />
            </div>

            {simMode === "adjust" && (
              <div className="flex items-center pt-5">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={simRequireApproval}
                    onChange={(e) => setSimRequireApproval(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                  />
                  <span>
                    {tr(
                      lang,
                      "توجيه التسوية لطابور اعتمادات الحوكمة",
                      "Route through Governance Approval"
                    )}
                  </span>
                </label>
              </div>
            )}

            <div className="flex items-end">
              <button
                type="submit"
                disabled={!canWarehouse}
                className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                {!canWarehouse && <Lock className="w-3.5 h-3.5" />}
                <span>{tr(lang, "تنفيذ العملية المخزنية", "Execute Stock Operation")}</span>
              </button>
            </div>
          </form>

          {/* Low-Stock & Reorder Alert Table */}
          {kpis.lowOrOutCount > 0 && (
            <div className="pt-4 border-t border-slate-200 dark:border-[#1c382f] space-y-2.5">
              <h3 className="text-xs font-bold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                <span>
                  {tr(
                    lang,
                    `تنبيهات إعادة الطلب التلقائية (${kpis.lowOrOutCount} صنف بحاجة للتعزيز)`,
                    `Automated Reorder Alerts (${kpis.lowOrOutCount} SKUs need replenishment)`
                  )}
                </span>
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                {inventoryRows
                  .filter((r) => r.available <= r.minReorder)
                  .map((r) => (
                    <div
                      key={r.part.id}
                      className="rounded-lg border border-amber-500/35 bg-amber-50/40 dark:bg-amber-950/15 p-3 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-mono font-bold text-slate-900 dark:text-white truncate">
                          {r.part.sku}
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                          {tr(lang, r.part.nameAr, r.part.nameEn)}
                        </p>
                        <p className="text-[11px] font-mono text-amber-700 dark:text-amber-400">
                          {tr(lang, "المتاح:", "Avail:")} {r.available} / Min {r.minReorder}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!canWarehouse}
                        onClick={() => openCycleCountModal(r)}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold whitespace-nowrap shrink-0"
                      >
                        {tr(lang, "تعزيز / جرد", "Adjust")}
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* =================================================================== */}
      {/* TAB 4: BRANCH WAREHOUSE REGISTRY & MOVEMENT AUDIT LEDGER            */}
      {/* =================================================================== */}
      {panelTab === "branches_ledger" && (
        <div className="space-y-6">
          {/* Branch Cards */}
          <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "سجل الفروع والمستودعات المعتمدة للمنشأة",
                  "Registered Store Branches & Warehouses"
                )}
              </h2>
              <button
                type="button"
                disabled={!canWarehouse}
                onClick={() => setNewWhOpen(true)}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
              >
                {tr(lang, "+ إضافة مستودع جديد", "+ New Warehouse")}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              {storeWarehouses.map((wh) => {
                const whBuckets = storeBuckets.filter((b) => b.warehouseId === wh.id);
                const whUnits = whBuckets.reduce((s, b) => s + b.onHand, 0);
                return (
                  <div
                    key={wh.id}
                    className="rounded-xl border border-slate-200 dark:border-[#214237] bg-slate-50/70 dark:bg-[#0e221c] p-4 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono font-bold text-sm text-slate-900 dark:text-white">
                          {wh.code}
                        </p>
                        <p className="font-semibold text-slate-700 dark:text-emerald-100">
                          {tr(lang, wh.nameAr, wh.nameEn)}
                        </p>
                      </div>
                      <span
                        className={`text-[11px] font-semibold ${
                          wh.isActive
                            ? "text-emerald-700 dark:text-emerald-400"
                            : "text-rose-600 dark:text-rose-400"
                        }`}
                      >
                        {wh.isActive ? tr(lang, "نشط", "Active") : tr(lang, "موقوف", "Paused")}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr(lang, wh.cityAr, wh.cityEn)}
                      {wh.keeperName ? ` · ${wh.keeperName}` : ""} ·{" "}
                      <span className="font-mono tabular-nums">
                        {whBuckets.length} SKU / {whUnits} {tr(lang, "وحدة", "units")}
                      </span>
                    </p>
                    <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-[#1c382f]">
                      <button
                        type="button"
                        onClick={() => {
                          onChangeWarehouseFilter(wh.id);
                          setPanelTab("inventory_grid");
                        }}
                        className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline inline-flex items-center gap-1"
                      >
                        <span>{tr(lang, "استعراض جرد الفرع", "Inspect Stock")}</span>
                        <ExternalLink className="w-3 h-3" />
                      </button>
                      {canWarehouse && (
                        <button
                          type="button"
                          onClick={() => toggleWarehouseActive(wh.id)}
                          className="text-slate-500 hover:text-slate-900 dark:hover:text-white font-semibold"
                        >
                          {wh.isActive
                            ? tr(lang, "إيقاف مؤقت", "Pause")
                            : tr(lang, "تنشيط", "Activate")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Stock Movement Audit Ledger */}
          <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "دفتر حركات المخزون الشامل (استيراد، GRN، تحويلات، جرد، وتحضير POD)",
                  "Complete Stock Movement Audit Ledger"
                )}
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="text"
                  value={ledgerSearch}
                  onChange={(e) => setLedgerSearch(e.target.value)}
                  placeholder={tr(lang, "بحث برقم SKU أو المرجع...", "Filter SKU or reference...")}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
                <select
                  value={ledgerTypeFilter}
                  onChange={(e) => setLedgerTypeFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] font-mono"
                >
                  <option value="all">{tr(lang, "كل الحركات", "All Types")}</option>
                  <option value="grn_receipt">grn_receipt</option>
                  <option value="adjustment">adjustment</option>
                  <option value="transfer_out">transfer_out</option>
                  <option value="transfer_in">transfer_in</option>
                  <option value="reserve">reserve</option>
                  <option value="stage">stage</option>
                  <option value="fulfill">fulfill</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                  <tr>
                    <th className="py-2.5 px-3.5 text-start font-semibold">
                      {tr(lang, "التاريخ", "Date")}
                    </th>
                    <th className="py-2.5 px-3.5 text-start font-semibold">
                      {tr(lang, "المستودع / الصنف", "WH / SKU")}
                    </th>
                    <th className="py-2.5 px-3.5 text-start font-semibold">
                      {tr(lang, "نوع الحركة", "Movement")}
                    </th>
                    <th className="py-2.5 px-3 text-end font-mono font-semibold">Δ Hand</th>
                    <th className="py-2.5 px-3 text-end font-mono font-semibold">Δ Res</th>
                    <th className="py-2.5 px-3 text-end font-mono font-semibold">Δ Stg</th>
                    <th className="py-2.5 px-3 text-end font-mono font-semibold">Avail After</th>
                    <th className="py-2.5 px-3.5 text-start font-semibold">
                      {tr(lang, "المرجع والمنفذ", "Reference & Actor")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                  {filteredMovements.slice(0, 30).map((mv) => (
                    <tr key={mv.id}>
                      <td className="py-2.5 px-3.5 font-mono text-[11px] text-slate-500 tabular-nums">
                        {formatDateDdMmYyyy(mv.createdAt)}
                      </td>
                      <td className="py-2.5 px-3.5 font-mono">
                        {mv.warehouseCode} · <strong>{mv.partSku}</strong>
                      </td>
                      <td className="py-2.5 px-3.5 font-mono">{mv.movementType}</td>
                      <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                        {mv.deltaOnHand > 0 ? `+${mv.deltaOnHand}` : mv.deltaOnHand}
                      </td>
                      <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                        {mv.deltaReserved > 0 ? `+${mv.deltaReserved}` : mv.deltaReserved}
                      </td>
                      <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                        {mv.deltaStaged > 0 ? `+${mv.deltaStaged}` : mv.deltaStaged}
                      </td>
                      <td className="py-2.5 px-3 text-end font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {mv.availableAfter}
                      </td>
                      <td className="py-2.5 px-3.5 text-slate-600 dark:text-slate-300">
                        {mv.reference} · <span className="text-slate-400">{mv.actor}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* PHYSICAL CYCLE-COUNT & SHELF BIN RECONCILIATION MODAL */}
      {countingTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "الجرد الفعلي وتحديث موقع الرف", "Physical Cycle Count & Shelf Bin")}
              </h3>
              <button
                type="button"
                onClick={() => setCountingTarget(null)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] p-3 space-y-1">
              <p className="font-mono font-bold text-slate-900 dark:text-white">
                {countingTarget.part.sku} · OEM {countingTarget.part.oemNumber}
              </p>
              <p className="text-slate-600 dark:text-slate-300">
                {tr(lang, countingTarget.part.nameAr, countingTarget.part.nameEn)}
              </p>
              <p className="text-[11px] font-mono text-slate-500">
                {tr(lang, "الرصيد الدفتري الحالي:", "Current System On-Hand:")}{" "}
                <strong>{countingTarget.currentOnHand}</strong> ·{" "}
                {tr(lang, "الفرق (Δ):", "Variance (Δ):")}{" "}
                <strong className="text-emerald-700 dark:text-emerald-400">
                  {countPhysicalQty - countingTarget.currentOnHand >= 0
                    ? `+${countPhysicalQty - countingTarget.currentOnHand}`
                    : countPhysicalQty - countingTarget.currentOnHand}
                </strong>
              </p>
            </div>

            <form onSubmit={handleCommitCycleCount} className="space-y-3">
              <UniversalFormOpsBar
                compact
                enableDraftsAndApprovals
                scope="store"
                storeSlug={activeStore.slug}
                module="warehouse"
                formKey={`cycle_count_${activeStore.slug}`}
                titleAr="ترحيل محضر الجرد الفعلي وتسوية الفروقات المخزنية"
                titleEn="Physical Cycle-Count Variance Commit & Stock Ledger Posting"
                approvalActionType="stock_adjustment"
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "العدد الفعلي بالمستودع *", "Counted Physical On-Hand *")}
                  </label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={countPhysicalQty}
                    onChange={(e) => setCountPhysicalQty(Number(e.target.value))}
                    className="w-full px-3 py-2 font-mono font-bold rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "وحدات تالفة / حجر فحص", "Damaged / Quarantine")}
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={countDamagedQty}
                    onChange={(e) => setCountDamagedQty(Number(e.target.value))}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "رمز موقع الرف / الممر", "Shelf / Aisle Bin Code")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={countBinCode}
                    onChange={(e) => setCountBinCode(e.target.value)}
                    placeholder="A-02-R3"
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "مرجع الجرد", "Count Reference")}
                  </label>
                  <input
                    type="text"
                    value={countReason}
                    onChange={(e) => setCountReason(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={countRouteGov}
                  onChange={(e) => setCountRouteGov(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>
                  {tr(
                    lang,
                    "إرسال فرق الجرد لطابور اعتمادات الحوكمة قبل الترحيل",
                    "Route variance through Maker-Checker Governance approval"
                  )}
                </span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCountingTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "اعتماد الجرد وتحديث الرصيد", "Reconcile Count")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Item Media Manager Modal (Up to 8 images + 15s short video + Public/Internal toggle) */}
      {mediaModalPartId && (() => {
        const targetPart = storeParts.find((p) => p.id === mediaModalPartId);
        if (!targetPart) return null;
        return (
          <div
            className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setMediaModalPartId(null)}
          >
            <div
              className="w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 space-y-3 shadow-2xl max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-[#1c382f] pb-2.5">
                <div className="min-w-0">
                  <h3 className="font-bold text-sm text-slate-900 dark:text-emerald-50 truncate">
                    {tr(lang, targetPart.nameAr, targetPart.nameEn)}
                  </h3>
                  <p className="text-[11px] font-mono text-slate-500">
                    SKU {targetPart.sku} · OEM {targetPart.oemNumber}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMediaModalPartId(null)}
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-[#214237] text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ItemMediaManager
                partId={targetPart.id}
                storeSlug={activeStore.slug}
                customImageUrl={targetPart.customImageUrl}
                mediaGallery={targetPart.mediaGallery || []}
                shortVideoUrl={targetPart.shortVideoUrl}
                videoPosterUrl={targetPart.videoPosterUrl}
                videoDurationSec={targetPart.videoDurationSec}
                onChange={(next) => {
                  updatePartInline(targetPart.id, {
                    customImageUrl: next.customImageUrl,
                    mediaGallery: next.mediaGallery,
                    shortVideoUrl: next.shortVideoUrl,
                    videoPosterUrl: next.videoPosterUrl,
                    videoDurationSec: next.videoDurationSec,
                  });
                }}
              />
            </div>
          </div>
        );
      })()}
    </div>
  );
};
