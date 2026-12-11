import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { getAuthToken, subscribeAuthToken } from "../utils/authSession.ts";
import { createInitialSpmpState, type SpmpSeedState } from "../data/mockSpmpData.ts";
import { loadLiveState } from "../api/liveState.ts";
import { persistLiveAction } from "../api/liveState.ts";
import type {
  CartItem,
  ConditionGrade,
  Currency,
  DispatchTripStatus,
  Language,
  OrderRecord,
  OrderStatus,
  PartVertical,
  PaymentMethod,
  PlanTierId,
  PurchaseOrderStatus,
  RbacPermissionKey,
  SaasPlanDefinition,
  SchematicKind,
  ShellId,
  StaffRoleId,
  StoreRecord,
  ThemeMode,
} from "../types/spmp.ts";
import {
  canStaffRole,
  computeAvailableBucket,
  formatDateTimeDdMmYyyy,
  formatMoney,
  labelPaymentMethod,
  labelStaffRole,
  paymentMethodToGlAccount,
  tr,
} from "../utils/formatters.ts";

const STORAGE_STATE_KEY = "spmp_prototype_state_v3";
const STORAGE_PREFS_KEY = "spmp_prototype_prefs_v3";

interface ToastMessage {
  id: number;
  text: string;
}

interface AddPartInput {
  storeSlug: string;
  sku: string;
  oemNumber: string;
  interchangeRaw: string;
  brand: string;
  nameAr: string;
  nameEn: string;
  vertical: PartVertical;
  condition: ConditionGrade;
  unitLabelAr: string;
  unitLabelEn: string;
  packSize?: number;
  currency: Currency;
  unitPrice: number;
  unitCost?: number;
  warrantyAr: string;
  warrantyEn: string;
  schematic: SchematicKind;
  customImageUrl?: string;
  make?: string;
  model?: string;
  yearFrom?: number;
  yearTo?: number;
  specNote?: string;
  kvaRating?: number;
  initialOnHand: number;
  warehouseId: string;
}

interface PlaceOrderInput {
  storeSlug: string;
  customerName: string;
  customerPhone: string;
  customerCity: string;
  notes: string;
}

interface SubmitRfqInput {
  storeSlug: string;
  customerName: string;
  customerPhone: string;
  partName: string;
  skuOrOem: string;
  generatorKva?: string;
  vinOrNotes: string;
  quantity: number;
}

interface SubmitPaymentProofInput {
  scope: "buyer_order" | "store_subscription";
  storeSlug: string;
  orderNumber?: string;
  planTier?: PlanTierId;
  payerName: string;
  method: PaymentMethod;
  amount: number;
  currency: Currency;
  transferReference: string;
  notes: string;
}

interface StockSimInput {
  mode: "adjust" | "transfer";
  storeSlug: string;
  sourceWarehouseId: string;
  targetWarehouseId?: string;
  partId: string;
  quantity: number;
  reason: string;
  requireApproval?: boolean;
}

interface AddVendorInput {
  storeSlug: string;
  code: string;
  nameAr: string;
  nameEn: string;
  cityAr: string;
  cityEn: string;
  phone: string;
  currency: Currency;
  paymentTermsAr: string;
  paymentTermsEn: string;
  specialtyVertical: PartVertical;
}

interface CreatePurchaseOrderInput {
  storeSlug: string;
  vendorId: string;
  warehouseId: string;
  partId: string;
  orderedQty: number;
  unitCost: number;
  expectedDate: string;
  notes: string;
}

interface PostGrnInput {
  poId: string;
  receivedQty: number;
  rejectedQcQty: number;
  varianceNote: string;
}

interface StagePickPackInput {
  orderId: string;
  pickedByPartId: Record<string, number>;
  packBoxCount: number;
  shortPickNote: string;
}

interface BulkUnitSplitInput {
  storeSlug: string;
  warehouseId: string;
  partId: string;
  packsToSplit: number;
  subUnitsPerPack: number;
}

interface CreateDispatchTripInput {
  storeSlug: string;
  warehouseId: string;
  orderIds: string[];
  driverName: string;
  driverPhone: string;
  vehiclePlate: string;
  routeCity: string;
}

interface UpdateDispatchPodInput {
  tripId: string;
  nextStatus: DispatchTripStatus;
  podReceiverName?: string;
  podNote?: string;
  returnedUnits?: number;
}

interface TreasuryTransferInput {
  storeSlug: string;
  fromMethod: PaymentMethod;
  toMethod: PaymentMethod;
  amount: number;
  reference: string;
}

interface CreateStoreInput {
  slug: string;
  nameAr: string;
  nameEn: string;
  taglineAr: string;
  taglineEn: string;
  cityAr: string;
  cityEn: string;
  phone: string;
  defaultCurrency: Currency;
  planTier: PlanTierId;
  primaryVertical: PartVertical;
  marketplaceOptIn: boolean;
}

interface SpmpContextValue {
  state: SpmpSeedState;
  lang: Language;
  setLang: (lang: Language) => void;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  highContrast: boolean;
  setHighContrast: (enabled: boolean) => void;
  activeShell: ShellId;
  activeStoreSlug: string;
  activeStore: StoreRecord;
  navigateTo: (shell: ShellId, storeSlug?: string) => void;
  setActiveStoreSlug: (slug: string) => void;
  workspaceLocked: boolean;
  setWorkspaceLocked: (locked: boolean) => void;
  activeStaffRole: StaffRoleId;
  setActiveStaffRole: (role: StaffRoleId) => void;
  canCurrentRole: (perm: RbacPermissionKey) => boolean;
  adminLocked: boolean;
  setAdminLocked: (locked: boolean) => void;
  cart: CartItem[];
  cartDrawerOpen: boolean;
  setCartDrawerOpen: (open: boolean) => void;
  addToCart: (partId: string, quantity?: number) => void;
  updateCartQty: (partId: string, quantity: number) => void;
  clearStoreCart: (storeSlug: string) => void;
  placeOrderFromCart: (input: PlaceOrderInput) => OrderRecord | null;
  getPartStockTotals: (partId: string) => {
    onHand: number;
    reserved: number;
    staged: number;
    available: number;
  };
  addPart: (input: AddPartInput) => void;
  submitRfq: (input: SubmitRfqInput) => void;
  respondToRfq: (
    rfqId: string,
    quotedPrice: number,
    quotedCurrency: Currency,
    sellerNote: string
  ) => void;
  sendOrderMessage: (
    orderId: string,
    senderRole: "buyer" | "store",
    senderName: string,
    body: string,
    attachmentSchematic?: SchematicKind,
    attachmentLabel?: string
  ) => void;
  transitionOrderStatus: (orderId: string, nextStatus: OrderStatus) => void;
  submitPaymentProof: (input: SubmitPaymentProofInput) => void;
  reviewPaymentProof: (
    proofId: string,
    decision: "approved" | "rejected",
    reviewerNote: string
  ) => void;
  simulateStockOperation: (input: StockSimInput) => void;
  addVendor: (input: AddVendorInput) => void;
  createPurchaseOrder: (input: CreatePurchaseOrderInput) => void;
  advancePurchaseOrderStatus: (poId: string, nextStatus: PurchaseOrderStatus) => void;
  postGrnReceipt: (input: PostGrnInput) => void;
  settleVendorBill: (billId: string, method: PaymentMethod, note: string) => void;
  stageOrderWithPickPack: (input: StagePickPackInput) => void;
  splitBulkPartUnits: (input: BulkUnitSplitInput) => void;
  createDispatchTrip: (input: CreateDispatchTripInput) => void;
  updateDispatchTripPod: (input: UpdateDispatchPodInput) => void;
  transferBetweenTreasury: (input: TreasuryTransferInput) => void;
  submitGovernanceDraft: (govId: string) => void;
  reviewGovernanceItem: (
    govId: string,
    decision: "approved" | "rejected",
    reviewerNote: string
  ) => void;
  updateStoreBranding: (storeSlug: string, patch: Partial<StoreRecord>) => void;
  markStoreNotificationsRead: (storeSlug: string) => void;
  createStore: (input: CreateStoreInput) => boolean;
  toggleStoreActive: (storeSlug: string) => void;
  updatePlanDefinition: (planId: PlanTierId, patch: Partial<SaasPlanDefinition>) => void;
  exportSnapshotJson: () => string;
  importSnapshotJson: (rawJson: string) => boolean;
  resetSampleData: () => void;
  showToast: (msgAr: string, msgEn: string) => void;
  toasts: ToastMessage[];
}

const SpmpContext = createContext<SpmpContextValue | null>(null);

function parseHashToRoute(hash: string, validSlugs: string[]): { shell: ShellId; slug?: string } {
  const clean = hash.replace(/^#/, "").trim() || "/";
  if (clean === "/" || clean === "") return { shell: "landing" };
  if (clean.startsWith("/marketplace")) return { shell: "marketplace" };
  if (clean.startsWith("/store/")) {
    const slug = clean.slice("/store/".length).split("/")[0];
    return { shell: "storefront", slug: validSlugs.includes(slug) ? slug : validSlugs[0] };
  }
  if (clean.startsWith("/portal/")) {
    const slug = clean.slice("/portal/".length).split("/")[0];
    return { shell: "portal", slug: validSlugs.includes(slug) ? slug : validSlugs[0] };
  }
  if (clean.startsWith("/app/")) return { shell: "workspace", slug: clean.slice("/app/".length).split("/")[0] };
  if (clean.startsWith("/app")) return { shell: "workspace" };
  if (clean.startsWith("/admin")) return { shell: "admin" };
  return { shell: "landing" };
}

function buildHashForRoute(shell: ShellId, slug: string): string {
  switch (shell) {
    case "landing":
      return "#/";
    case "marketplace":
      return "#/marketplace";
    case "storefront":
      return `#/store/${slug}`;
    case "portal":
      return `#/portal/${slug}`;
    case "workspace":
      return "#/app";
    case "admin":
      return "#/admin";
  }
}

function nowFormatted(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export const SpmpProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<SpmpSeedState>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_STATE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as SpmpSeedState;
        if (
          parsed &&
          Array.isArray(parsed.stores) &&
          Array.isArray(parsed.parts) &&
          Array.isArray(parsed.vendors) &&
          Array.isArray(parsed.purchaseOrders) &&
          Array.isArray(parsed.dispatchTrips)
        ) {
          return parsed;
        }
      }
    } catch {
      // Fallback to built-in seed state
    }
    return createInitialSpmpState();
  });

  const [lang, setLangState] = useState<Language>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_PREFS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p.lang === "ar" || p.lang === "en") return p.lang;
      }
    } catch {
      // ignore
    }
    return "ar";
  });

  const [theme, setThemeState] = useState<ThemeMode>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_PREFS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p.theme === "light" || p.theme === "dark") return p.theme;
      }
    } catch {
      // ignore
    }
    return "light";
  });

  const [highContrast, setHighContrastState] = useState<boolean>(false);

  const validSlugs = useMemo(() => state.stores.map((s) => s.slug), [state.stores]);

  const routeFromLocation = (slugs: string[]) => {
    const hash = window.location.hash;
    if (hash.startsWith("#/")) return parseHashToRoute(hash.slice(1), slugs);
    if (hash === "#landing" || hash === "#/") return { shell: "landing" as ShellId };
    if (window.location.pathname === "/") {
      const surface = document.documentElement.dataset.initialSection || document.body.dataset.surface;
      if (["landing", "marketplace", "storefront", "portal", "workspace", "admin"].includes(surface || "")) {
        return { shell: surface as ShellId, slug: document.documentElement.dataset.initialTenant || undefined };
      }
    }
    return parseHashToRoute(window.location.pathname, slugs);
  };

  const initialRoute = useMemo(
    () =>
      typeof window !== "undefined" ? routeFromLocation(validSlugs) : { shell: "landing" as ShellId },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [activeShell, setActiveShell] = useState<ShellId>(initialRoute.shell);
  const [activeStoreSlug, setActiveStoreSlugState] = useState<string>(
    initialRoute.slug || state.stores[0]?.slug || "sanaa-auto-parts"
  );

  const [workspaceLocked, setWorkspaceLocked] = useState<boolean>(
    initialRoute.shell === "workspace" && !getAuthToken()
  );
  const [activeStaffRole, setActiveStaffRole] = useState<StaffRoleId>("store_admin");
  const [adminLocked, setAdminLocked] = useState<boolean>(
    initialRoute.shell === "admin" && !getAuthToken()
  );

  // Re-lock both shells when the auth token is cleared (logout here or in another tab).
  useEffect(
    () =>
      subscribeAuthToken(() => {
        if (!getAuthToken()) {
          setWorkspaceLocked(true);
          setAdminLocked(true);
        }
      }),
    []
  );

  const [cart, setCart] = useState<CartItem[]>([
    { partId: "pt-toy-pad", storeSlug: "sanaa-auto-parts", quantity: 1 },
  ]);
  const [cartDrawerOpen, setCartDrawerOpen] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  useEffect(() => {
    let active = true;
    void loadLiveState(state).then((liveState) => {
      if (!active) return;
      setState(liveState);
      const route = routeFromLocation(liveState.stores.map((store) => store.slug));
      setActiveShell(route.shell);
      if (route.slug) setActiveStoreSlugState(route.slug);
    });
    return () => { active = false; };
    // Load server state once; later user edits remain optimistic local UI state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }, [state]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify({ lang, theme }));
    } catch {
      // ignore
    }
    const root = document.documentElement;
    root.setAttribute("lang", lang);
    root.setAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    if (highContrast) {
      root.setAttribute("data-contrast", "high");
    } else {
      root.removeAttribute("data-contrast");
    }
  }, [lang, theme, highContrast]);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = routeFromLocation(state.stores.map((s) => s.slug));
      setActiveShell(parsed.shell);
      if (parsed.slug) {
        setActiveStoreSlugState(parsed.slug);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("popstate", onHashChange);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("popstate", onHashChange);
    };
  }, [state.stores]);

  const showToast = (msgAr: string, msgEn: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    const text = lang === "ar" ? msgAr : msgEn;
    setToasts((prev) => [...prev.slice(-3), { id, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3200);
  };

  const setLang = (next: Language) => setLangState(next);
  const setTheme = (next: ThemeMode) => setThemeState(next);
  const setHighContrast = (enabled: boolean) => setHighContrastState(enabled);

  const canCurrentRole = (perm: RbacPermissionKey): boolean =>
    canStaffRole(activeStaffRole, perm);

  const currentActorLabel = () => labelStaffRole("ar", activeStaffRole);

  const navigateTo = (shell: ShellId, storeSlug?: string) => {
    const targetSlug = storeSlug || activeStoreSlug;
    if (storeSlug) {
      setActiveStoreSlugState(storeSlug);
    }
    setActiveShell(shell);
    if (shell === "workspace" && !getAuthToken()) setWorkspaceLocked(true);
    if (shell === "admin" && !getAuthToken()) setAdminLocked(true);
    const targetHash = buildHashForRoute(shell, targetSlug);
    if (window.location.hash.startsWith("#/")) {
      if (window.location.hash !== targetHash) window.history.pushState(null, "", targetHash);
    } else {
      const targetPath = targetHash === "#/" ? "/" : targetHash.slice(1);
      if (window.location.pathname !== targetPath || window.location.hash) {
        window.history.pushState(null, "", targetPath);
      }
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const setActiveStoreSlug = (slug: string) => {
    setActiveStoreSlugState(slug);
    if (activeShell === "storefront" || activeShell === "portal") {
      const targetHash = buildHashForRoute(activeShell, slug);
      if (window.location.hash.startsWith("#/")) {
        if (window.location.hash !== targetHash) window.history.replaceState(null, "", targetHash);
      } else {
        const targetPath = targetHash.slice(1);
        if (window.location.pathname !== targetPath) window.history.replaceState(null, "", targetPath);
      }
    }
  };

  const activeStore = useMemo(() => {
    return state.stores.find((s) => s.slug === activeStoreSlug) || state.stores[0];
  }, [state.stores, activeStoreSlug]);

  const getPartStockTotals = (partId: string) => {
    let onHand = 0;
    let reserved = 0;
    let staged = 0;
    for (const b of state.stockBuckets) {
      if (b.partId === partId) {
        onHand += b.onHand;
        reserved += b.reserved;
        staged += b.staged;
      }
    }
    return {
      onHand,
      reserved,
      staged,
      available: Math.max(0, onHand - reserved - staged),
    };
  };

  const addToCart = (partId: string, quantity = 1) => {
    const part = state.parts.find((p) => p.id === partId);
    if (!part) return;
    setCart((prev) => {
      const existing = prev.find((item) => item.partId === partId);
      if (existing) {
        return prev.map((item) =>
          item.partId === partId
            ? { ...item, quantity: Math.max(1, item.quantity + quantity) }
            : item
        );
      }
      return [
        ...prev,
        { partId, storeSlug: part.storeSlug, quantity: Math.max(1, quantity) },
      ];
    });
    showToast(`تمت إضافة ${part.sku} إلى سلة المتجر`, `Added ${part.sku} to store cart`);
  };

  const updateCartQty = (partId: string, quantity: number) => {
    if (quantity <= 0) {
      setCart((prev) => prev.filter((item) => item.partId !== partId));
      return;
    }
    setCart((prev) =>
      prev.map((item) => (item.partId === partId ? { ...item, quantity } : item))
    );
  };

  const clearStoreCart = (storeSlug: string) => {
    setCart((prev) => prev.filter((item) => item.storeSlug !== storeSlug));
  };

  const placeOrderFromCart = (input: PlaceOrderInput): OrderRecord | null => {
    const storeCart = cart.filter((c) => c.storeSlug === input.storeSlug);
    if (storeCart.length === 0) return null;

    const store = state.stores.find((s) => s.slug === input.storeSlug);
    const primaryWh = state.warehouses.find((w) => w.storeSlug === input.storeSlug);
    const currency = store?.defaultCurrency || "YER";

    const lines = storeCart
      .map((item) => {
        const part = state.parts.find((p) => p.id === item.partId);
        if (!part) return null;
        const lineTotal = Math.round(part.unitPrice * item.quantity * 100) / 100;
        return {
          partId: part.id,
          sku: part.sku,
          oemNumber: part.oemNumber,
          nameAr: part.nameAr,
          nameEn: part.nameEn,
          quantity: item.quantity,
          unitPrice: part.unitPrice,
          lineTotal,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (lines.length === 0) return null;

    const totalAmount = lines.reduce((sum, l) => sum + l.lineTotal, 0);
    const shortCode = String(Math.floor(1000 + Math.random() * 9000));
    const prefix = input.storeSlug.slice(0, 3).toUpperCase();
    const orderNumber = `ORD-${prefix}-${shortCode}`;
    const ts = nowFormatted();

    const newOrder: OrderRecord = {
      id: `ord-${Date.now()}`,
      orderNumber,
      storeSlug: input.storeSlug,
      customerName:
        input.customerName.trim() || tr(lang, "عميل بوابة المتجر", "Store Portal Buyer"),
      customerPhone: input.customerPhone.trim() || "+967 770 000 000",
      customerCity:
        input.customerCity.trim() ||
        (store ? tr(lang, store.cityAr, store.cityEn) : "Sana'a"),
      status: "submitted",
      currency,
      totalAmount,
      warehouseId: primaryWh?.id || "wh-san-01",
      notes: input.notes.trim(),
      createdAt: ts,
      items: lines,
      messages: [
        {
          id: `om-${Date.now()}`,
          senderRole: "buyer",
          senderName: input.customerName.trim() || tr(lang, "العميل", "Buyer"),
          body: input.notes.trim()
            ? `${tr(lang, "تم إرسال الطلب:", "Order submitted:")} ${input.notes.trim()}`
            : tr(
                lang,
                "تم إرسال الطلب وبانتظار تأكيد حجز المخزون.",
                "Order submitted; awaiting stock reservation confirmation."
              ),
          createdAt: ts,
        },
      ],
    };

    setState((prev) => ({
      ...prev,
      orders: [newOrder, ...prev.orders],
      notifications: [
        {
          id: `ntf-${Date.now()}`,
          storeSlug: input.storeSlug,
          titleAr: `طلب شراء جديد (${orderNumber})`,
          titleEn: `New Customer Order (${orderNumber})`,
          detailAr: `${newOrder.customerName} أرسل طلباً بقيمة ${formatMoney(
            totalAmount,
            currency
          )}.`,
          detailEn: `${newOrder.customerName} placed an order for ${formatMoney(
            totalAmount,
            currency
          )}.`,
          category: "order",
          isRead: false,
          createdAt: ts,
        },
        ...prev.notifications,
      ],
    }));

    void persistLiveAction("/api/v1/orders", "POST", {
      currency,
      customer_name: newOrder.customerName,
      customer_phone: newOrder.customerPhone,
      customer_city: newOrder.customerCity,
      notes: input.notes.trim(),
      reserved_warehouse_id: primaryWh?.id,
      items: storeCart.map((item) => ({ part_id: item.partId, quantity: item.quantity })),
    }, input.storeSlug).then((remote) => {
      if (!remote?.id) return;
      const localId = newOrder.id;
      const remoteId = String(remote.id);
      const remoteNumber = String(remote.order_number || newOrder.orderNumber);
      if (typeof remote.buyer_access_token === "string") {
        sessionStorage.setItem(`spmp_order_token_${remoteId}`, remote.buyer_access_token);
      }
      setState((previous) => ({
        ...previous,
        orders: previous.orders.map((order) => order.id === localId
          ? { ...order, id: remoteId, orderNumber: remoteNumber, status: String(remote.status || order.status) as OrderStatus }
          : order),
      }));
    });

    clearStoreCart(input.storeSlug);
    setCartDrawerOpen(false);
    showToast(
      `تم اعتماد وإرسال الطلب رقم ${orderNumber}`,
      `Order ${orderNumber} submitted successfully`
    );
    return newOrder;
  };

  const addPart = (input: AddPartInput) => {
    if (!canCurrentRole("manage_catalog")) {
      showToast("الدور الحالي للقراءة فقط على الكتالوج", "Current role has read-only catalog access");
      return;
    }
    const ts = nowFormatted();
    const partId = `pt-${Date.now()}`;
    const interchanges = input.interchangeRaw
      .split(/[,،\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const fitments =
      input.make || input.model || input.specNote || input.kvaRating
        ? [
            {
              make: input.make?.trim() || input.brand.trim() || "OEM",
              model: input.model?.trim() || "Standard",
              yearFrom: input.yearFrom || 2015,
              yearTo: input.yearTo || 2026,
              specNote:
                input.specNote?.trim() ||
                (input.kvaRating
                  ? `${input.kvaRating} kVA Diesel Generator`
                  : "Verified Fitment"),
              kvaRating: input.kvaRating,
            },
          ]
        : [];

    const wh = state.warehouses.find((w) => w.id === input.warehouseId);
    const estCost = input.unitCost || Math.round(input.unitPrice * 0.72 * 100) / 100;

    setState((prev) => ({
      ...prev,
      parts: [
        {
          id: partId,
          storeSlug: input.storeSlug,
          sku: input.sku.trim().toUpperCase(),
          oemNumber: input.oemNumber.trim().toUpperCase(),
          interchangeNumbers: interchanges,
          brand: input.brand.trim() || "OEM",
          nameAr: input.nameAr.trim(),
          nameEn: input.nameEn.trim() || input.nameAr.trim(),
          vertical: input.vertical,
          condition: input.condition,
          unitLabelAr: input.unitLabelAr.trim() || "قطعة",
          unitLabelEn: input.unitLabelEn.trim() || "piece",
          packSize: input.packSize || 4,
          currency: input.currency,
          unitPrice: input.unitPrice,
          unitCost: estCost,
          warrantyAr: input.warrantyAr.trim() || "ضمان مطابقة المواصفات",
          warrantyEn: input.warrantyEn.trim() || "Standard fitment warranty",
          schematic: input.schematic,
          customImageUrl: input.customImageUrl,
          fitments,
          kvaMin: input.kvaRating,
          kvaMax: input.kvaRating,
          isPublished: true,
        },
        ...prev.parts,
      ],
      stockBuckets: [
        {
          id: `sb-${Date.now()}`,
          storeSlug: input.storeSlug,
          warehouseId: input.warehouseId,
          partId,
          onHand: Math.max(0, input.initialOnHand),
          reserved: 0,
          staged: 0,
          updatedAt: ts,
        },
        ...prev.stockBuckets,
      ],
      stockMovements: [
        {
          id: `mv-${Date.now()}`,
          storeSlug: input.storeSlug,
          warehouseCode: wh?.code || "WH-MAIN",
          partSku: input.sku.trim().toUpperCase(),
          movementType: "adjustment",
          deltaOnHand: Math.max(0, input.initialOnHand),
          deltaReserved: 0,
          deltaStaged: 0,
          availableAfter: Math.max(0, input.initialOnHand),
          reference: "INITIAL-SKU",
          actor: currentActorLabel(),
          createdAt: ts,
        },
        ...prev.stockMovements,
      ],
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "store",
          storeSlug: input.storeSlug,
          actor: currentActorLabel(),
          actionAr: `إضافة صنف جديد للكتالوج (${input.sku.trim().toUpperCase()})`,
          actionEn: `Added new spare part (${input.sku.trim().toUpperCase()})`,
          target: input.sku.trim().toUpperCase(),
          notes: `Initial stock: ${input.initialOnHand} in ${wh?.code || "WH"}`,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    void persistLiveAction("/api/v1/parts", "POST", {
      sku: input.sku.trim().toUpperCase(), oem_part_number: input.oemNumber.trim().toUpperCase(),
      brand: input.brand.trim() || "OEM", name: input.nameEn.trim() || input.nameAr.trim(),
      vertical: input.vertical, condition_grade: input.condition,
      unit_label: input.unitLabelEn.trim() || "piece", currency: input.currency,
      unit_price: input.unitPrice, warranty_notes: input.warrantyEn.trim(), is_published: true,
    }, input.storeSlug).then(async (remote) => {
      if (!remote?.id) return;
      const remoteId = String(remote.id);
      await Promise.all([
        ...interchanges.map((reference_number) => persistLiveAction(
          `/api/v1/parts/${encodeURIComponent(remoteId)}/cross-references`, "POST",
          { reference_number, source_brand: input.brand }, input.storeSlug,
        )),
        ...fitments.map((fitment) => persistLiveAction(
          `/api/v1/parts/${encodeURIComponent(remoteId)}/fitments`, "POST",
          { make: fitment.make, model: fitment.model, year_from: fitment.yearFrom, year_to: fitment.yearTo, equipment_spec: fitment.specNote }, input.storeSlug,
        )),
        input.initialOnHand > 0 ? persistLiveAction("/api/v1/stock/adjust", "POST", {
          warehouse_id: input.warehouseId, part_id: remoteId, delta_qty: input.initialOnHand,
          reason: "initial_stock", unit_label: input.unitLabelEn || "piece",
        }, input.storeSlug) : Promise.resolve(undefined),
      ]);
      setState((previous) => ({
        ...previous,
        parts: previous.parts.map((part) => part.id === partId ? { ...part, id: remoteId } : part),
        stockBuckets: previous.stockBuckets.map((bucket) => bucket.partId === partId ? { ...bucket, partId: remoteId } : bucket),
      }));
    });

    showToast(
      `تمت إضافة الصنف ${input.sku.toUpperCase()} بنجاح`,
      `Added spare part ${input.sku.toUpperCase()}`
    );
  };

  const submitRfq = (input: SubmitRfqInput) => {
    const ts = nowFormatted();
    const rfqNumber = `RFQ-2026-${Math.floor(710 + Math.random() * 280)}`;
    const localRfqId = `rfq-${Date.now()}`;
    setState((prev) => ({
      ...prev,
      rfqs: [
        {
          id: localRfqId,
          rfqNumber,
          storeSlug: input.storeSlug,
          customerName: input.customerName.trim(),
          customerPhone: input.customerPhone.trim(),
          partName: input.partName.trim(),
          skuOrOem: input.skuOrOem.trim(),
          generatorKva: input.generatorKva?.trim() || "",
          vinOrNotes: input.vinOrNotes.trim(),
          quantity: Math.max(1, input.quantity),
          status: "open",
          createdAt: ts,
        },
        ...prev.rfqs,
      ],
      notifications: [
        {
          id: `ntf-${Date.now()}`,
          storeSlug: input.storeSlug,
          titleAr: `طلب عرض سعر جديد (${rfqNumber})`,
          titleEn: `New RFQ Received (${rfqNumber})`,
          detailAr: `${input.customerName} يطلب تسعير ${input.partName} (${
            input.skuOrOem || "بدون رقم"
          }).`,
          detailEn: `${input.customerName} requested pricing for ${input.partName}.`,
          category: "rfq",
          isRead: false,
          createdAt: ts,
        },
        ...prev.notifications,
      ],
    }));
    const [requestedSku, requestedOem] = input.skuOrOem.split(/[\s,]+/, 2);
    void persistLiveAction(`/api/v1/public/tenants/${encodeURIComponent(input.storeSlug)}/rfq`, "POST", {
      customer_name: input.customerName.trim(), customer_phone: input.customerPhone.trim(),
      part_name: input.partName.trim(), requested_qty: Math.max(1, input.quantity),
      requested_sku: requestedSku || null, requested_oem: requestedOem || requestedSku || null,
      generator_kva: input.generatorKva?.trim() ? Number(input.generatorKva) : null,
      vin: input.vinOrNotes.trim() || null,
    }, input.storeSlug).then((remote) => {
      if (!remote?.id) return;
      const remoteId = String(remote.id);
      if (typeof remote.access_token === "string") sessionStorage.setItem(`spmp_rfq_token_${remoteId}`, remote.access_token);
      setState((previous) => ({
        ...previous,
        rfqs: previous.rfqs.map((rfq) => rfq.id === localRfqId
          ? { ...rfq, id: remoteId, rfqNumber: String(remote.request_number || rfq.rfqNumber) }
          : rfq),
      }));
    });
    showToast(
      `تم إرسال طلب التسعير ${rfqNumber} إلى المتجر`,
      `RFQ ${rfqNumber} submitted to store`
    );
  };

  const respondToRfq = (
    rfqId: string,
    quotedPrice: number,
    quotedCurrency: Currency,
    sellerNote: string
  ) => {
    if (!canCurrentRole("manage_sales_rfqs")) {
      showToast("الدور الحالي لا يملك صلاحية تسعير RFQ", "Role lacks Sales/RFQ permission");
      return;
    }
    const ts = nowFormatted();
    const targetRfq = state.rfqs.find((rfq) => rfq.id === rfqId);
    if (targetRfq) void persistLiveAction(`/api/v1/rfqs/${encodeURIComponent(rfqId)}`, "PATCH", {
      status: "quoted", quote_amount: quotedPrice, quote_currency: quotedCurrency, quote_notes: sellerNote.trim(),
    }, targetRfq.storeSlug);
    setState((prev) => {
      const target = prev.rfqs.find((r) => r.id === rfqId);
      return {
        ...prev,
        rfqs: prev.rfqs.map((r) =>
          r.id === rfqId
            ? {
                ...r,
                status: "quoted",
                quotedPrice,
                quotedCurrency,
                sellerNote: sellerNote.trim(),
              }
            : r
        ),
        auditLogs: target
          ? [
              {
                id: `aud-${Date.now()}`,
                scope: "store",
                storeSlug: target.storeSlug,
                actor: currentActorLabel(),
                actionAr: `إرسال عرض سعر للطلب ${target.rfqNumber}`,
                actionEn: `Sent quote response for ${target.rfqNumber}`,
                target: target.rfqNumber,
                notes: formatMoney(quotedPrice, quotedCurrency),
                timestamp: ts,
              },
              ...prev.auditLogs,
            ]
          : prev.auditLogs,
      };
    });
    showToast("تم إرسال عرض السعر للعميل", "Quote sent to customer portal");
  };

  const sendOrderMessage = (
    orderId: string,
    senderRole: "buyer" | "store",
    senderName: string,
    body: string,
    attachmentSchematic?: SchematicKind,
    attachmentLabel?: string
  ) => {
    const ts = nowFormatted();
    const orderForMessage = state.orders.find((order) => order.id === orderId);
    if (orderForMessage) void persistLiveAction(`/api/v1/orders/${encodeURIComponent(orderId)}/threads`, "POST", {
      sender_role: senderRole === "buyer" ? "buyer" : "seller", body: body.trim(),
      attachment_url: attachmentLabel || undefined,
    }, orderForMessage.storeSlug);
    setState((prev) => ({
      ...prev,
      orders: prev.orders.map((ord) =>
        ord.id === orderId
          ? {
              ...ord,
              messages: [
                ...ord.messages,
                {
                  id: `om-${Date.now()}`,
                  senderRole,
                  senderName,
                  body: body.trim(),
                  attachmentSchematic,
                  attachmentLabel,
                  createdAt: ts,
                },
              ],
            }
          : ord
      ),
    }));
    showToast("تم إرسال الرسالة في محادثة الطلب", "Message posted to order thread");
  };

  const transitionOrderStatus = (orderId: string, nextStatus: OrderStatus) => {
    const order = state.orders.find((o) => o.id === orderId);
    if (!order || order.status === nextStatus) return;

    const ts = nowFormatted();
    const wh = state.warehouses.find((w) => w.id === order.warehouseId);

    if (nextStatus !== "staged") {
      void persistLiveAction(`/api/v1/orders/${encodeURIComponent(orderId)}/status`, "PATCH", { status: nextStatus }, order.storeSlug);
    }

    setState((prev) => {
      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      const newMovements = [...prev.stockMovements];
      let totalCogs = 0;

      for (const item of order.items) {
        let bucket = nextBuckets.find(
          (b) => b.partId === item.partId && b.warehouseId === order.warehouseId
        );
        if (!bucket) {
          bucket = nextBuckets.find((b) => b.partId === item.partId);
        }
        if (!bucket) continue;

        const partObj = prev.parts.find((p) => p.id === item.partId);
        const unitCost = partObj?.unitCost || Math.round(item.unitPrice * 0.7 * 100) / 100;

        let dHand = 0;
        let dRes = 0;
        let dStg = 0;
        let mvType: "reserve" | "stage" | "fulfill" | "release" = "reserve";

        if (order.status === "submitted" && nextStatus === "confirmed") {
          dRes = item.quantity;
          bucket.reserved += item.quantity;
          mvType = "reserve";
        } else if (order.status === "confirmed" && nextStatus === "staged") {
          const moveQty = Math.min(bucket.reserved, item.quantity);
          dRes = -moveQty;
          dStg = item.quantity;
          bucket.reserved = Math.max(0, bucket.reserved - moveQty);
          bucket.staged += item.quantity;
          mvType = "stage";
        } else if (
          (order.status === "staged" || order.status === "confirmed") &&
          nextStatus === "fulfilled"
        ) {
          const effQty = item.pickedQuantity ?? item.quantity;
          if (order.status === "staged") {
            const stgRel = Math.min(bucket.staged, effQty);
            dStg = -stgRel;
            bucket.staged = Math.max(0, bucket.staged - stgRel);
          } else {
            const resRel = Math.min(bucket.reserved, effQty);
            dRes = -resRel;
            bucket.reserved = Math.max(0, bucket.reserved - resRel);
          }
          dHand = -effQty;
          bucket.onHand = Math.max(0, bucket.onHand - effQty);
          totalCogs += Math.round(effQty * unitCost * 100) / 100;
          mvType = "fulfill";
        } else if (nextStatus === "cancelled") {
          if (order.status === "confirmed") {
            const resRel = Math.min(bucket.reserved, item.quantity);
            dRes = -resRel;
            bucket.reserved = Math.max(0, bucket.reserved - resRel);
          } else if (order.status === "staged") {
            const stgRel = Math.min(bucket.staged, item.pickedQuantity ?? item.quantity);
            dStg = -stgRel;
            bucket.staged = Math.max(0, bucket.staged - stgRel);
          }
          mvType = "release";
        }

        bucket.updatedAt = ts;

        if (dHand !== 0 || dRes !== 0 || dStg !== 0) {
          newMovements.unshift({
            id: `mv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            storeSlug: order.storeSlug,
            warehouseCode: wh?.code || "WH-MAIN",
            partSku: item.sku,
            movementType: mvType,
            deltaOnHand: dHand,
            deltaReserved: dRes,
            deltaStaged: dStg,
            availableAfter: computeAvailableBucket(bucket),
            reference: order.orderNumber,
            actor: currentActorLabel(),
            createdAt: ts,
          });
        }
      }

      const nextJournals = [...prev.journals];
      if (
        nextStatus === "confirmed" &&
        !nextJournals.some((j) => j.reference === order.orderNumber)
      ) {
        nextJournals.unshift({
          id: `jrn-${Date.now()}`,
          entryNumber: `JRN-2026-${Math.floor(110 + Math.random() * 880)}`,
          storeSlug: order.storeSlug,
          date: ts.slice(0, 10),
          reference: order.orderNumber,
          descriptionAr: `إثبات فاتورة مبيعات وحجز مخزون — ${order.customerName}`,
          descriptionEn: `Sales invoice accrual & stock reservation — ${order.customerName}`,
          currency: order.currency,
          status: "posted",
          partnerType: "client",
          partnerName: order.customerName,
          lines: [
            {
              accountCode: "1120",
              accountNameAr: "ذمم العملاء التجارية (Accounts Receivable)",
              accountNameEn: "Client Accounts Receivable",
              debit: order.totalAmount,
              credit: 0,
            },
            {
              accountCode: "4110",
              accountNameAr: "إيرادات مبيعات قطع الغيار والمولدات",
              accountNameEn: "Spare Parts & Genset Sales Revenue",
              debit: 0,
              credit: order.totalAmount,
            },
          ],
        });
      }

      if (nextStatus === "fulfilled" && totalCogs > 0) {
        nextJournals.unshift({
          id: `jrn-cogs-${Date.now()}`,
          entryNumber: `JRN-2026-${Math.floor(110 + Math.random() * 880)}`,
          storeSlug: order.storeSlug,
          date: ts.slice(0, 10),
          reference: `COGS-${order.orderNumber}`,
          descriptionAr: `إثبات تكلفة البضاعة المباعة والمنصرفة — ${order.orderNumber}`,
          descriptionEn: `Cost of goods sold on fulfillment — ${order.orderNumber}`,
          currency: order.currency,
          status: "posted",
          lines: [
            {
              accountCode: "5110",
              accountNameAr: "تكلفة البضاعة المباعة (COGS)",
              accountNameEn: "Cost of Goods Sold (COGS)",
              debit: totalCogs,
              credit: 0,
            },
            {
              accountCode: "1130",
              accountNameAr: "مخزون قطع الغيار والمولدات (Inventory)",
              accountNameEn: "Spare Parts Merchandise Inventory",
              debit: 0,
              credit: totalCogs,
            },
          ],
        });
      }

      return {
        ...prev,
        stockBuckets: nextBuckets,
        stockMovements: newMovements,
        journals: nextJournals,
        orders: prev.orders.map((o) =>
          o.id === orderId ? { ...o, status: nextStatus } : o
        ),
        auditLogs: [
          {
            id: `aud-${Date.now()}`,
            scope: "store",
            storeSlug: order.storeSlug,
            actor: currentActorLabel(),
            actionAr: `تحديث حالة الطلب ${order.orderNumber} إلى (${nextStatus})`,
            actionEn: `Transitioned order ${order.orderNumber} to ${nextStatus}`,
            target: order.orderNumber,
            notes: `Stock buckets synchronized in ${wh?.code || "warehouse"}`,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    showToast(
      `تم تحديث حالة الطلب ${order.orderNumber} ومزامنة أرصدة المستودع`,
      `Order ${order.orderNumber} updated and stock buckets synced`
    );
  };

  const submitPaymentProof = (input: SubmitPaymentProofInput) => {
    const ts = nowFormatted();
    const prefix = input.scope === "buyer_order" ? "PAY-ORD" : "SUB-SAAS";
    const referenceCode = `${prefix}-${Math.floor(500 + Math.random() * 490)}`;

    setState((prev) => ({
      ...prev,
      paymentProofs: [
        {
          id: `pp-${Date.now()}`,
          referenceCode,
          scope: input.scope,
          storeSlug: input.storeSlug,
          orderNumber: input.orderNumber,
          planTier: input.planTier,
          payerName: input.payerName.trim(),
          method: input.method,
          amount: input.amount,
          currency: input.currency,
          transferReference: input.transferReference.trim(),
          notes: input.notes.trim(),
          status: "pending",
          createdAt: ts,
        },
        ...prev.paymentProofs,
      ],
      notifications: [
        {
          id: `ntf-${Date.now()}`,
          storeSlug: input.storeSlug,
          titleAr: `إشعار سداد جديد (${referenceCode})`,
          titleEn: `New Payment Proof Submitted (${referenceCode})`,
          detailAr: `${input.payerName} أرسل مرجع ${input.transferReference} بمبلغ ${formatMoney(
            input.amount,
            input.currency
          )}.`,
          detailEn: `${input.payerName} submitted transfer ref ${
            input.transferReference
          } (${formatMoney(input.amount, input.currency)}).`,
          category: "payment",
          isRead: false,
          createdAt: ts,
        },
        ...prev.notifications,
      ],
    }));

    if (input.scope === "store_subscription") {
      void persistLiveAction("/api/v1/saas/payments", "POST", {
        tenant_slug: input.storeSlug, plan_tier: input.planTier || "pro", billing_cycle: "monthly",
        amount: input.amount, currency: input.currency, payment_method: input.method,
        reference_no: input.transferReference.trim(), payer_name: input.payerName.trim(), notes: input.notes.trim(),
      }, input.storeSlug);
    } else {
      const linkedOrder = state.orders.find((order) => order.orderNumber === input.orderNumber);
      const portalToken = linkedOrder ? sessionStorage.getItem(`spmp_order_token_${linkedOrder.id}`) : null;
      if (linkedOrder && portalToken) {
        void persistLiveAction(`/api/v1/public/portal/orders/${encodeURIComponent(linkedOrder.id)}/payments`, "POST", {
          amount: input.amount, currency: input.currency, payment_method: input.method,
          transaction_ref: input.transferReference.trim(), notes: input.notes.trim(),
        }, input.storeSlug, { "X-Portal-Access-Token": portalToken });
      }
    }

    showToast(
      `تم إرسال إشعار السداد ${referenceCode} للمراجعة`,
      `Payment proof ${referenceCode} submitted for review`
    );
  };

  const reviewPaymentProof = (
    proofId: string,
    decision: "approved" | "rejected",
    reviewerNote: string
  ) => {
    const proof = state.paymentProofs.find((p) => p.id === proofId);
    if (!proof || proof.status !== "pending") return;

    if (proof.scope === "buyer_order" && !canCurrentRole("manage_treasury_accounting")) {
      showToast("الدور الحالي للقراءة فقط على المحاسبة", "Current role has read-only accounting access");
      return;
    }

    const ts = nowFormatted();
    const treasuryGl = paymentMethodToGlAccount(proof.method);

    setState((prev) => {
      const nextStores = prev.stores.map((st) => {
        if (
          decision === "approved" &&
          proof.scope === "store_subscription" &&
          st.slug === proof.storeSlug
        ) {
          return {
            ...st,
            planTier: proof.planTier || st.planTier,
            billingStatus: "active" as const,
            isActive: true,
          };
        }
        return st;
      });

      const nextJournals = [...prev.journals];
      if (decision === "approved" && proof.scope === "buyer_order") {
        nextJournals.unshift({
          id: `jrn-${Date.now()}`,
          entryNumber: `JRN-2026-${Math.floor(110 + Math.random() * 880)}`,
          storeSlug: proof.storeSlug,
          date: ts.slice(0, 10),
          reference: `${proof.referenceCode}${
            proof.orderNumber ? ` / ${proof.orderNumber}` : ""
          }`,
          descriptionAr: `سند قبض معتمد (${labelPaymentMethod(
            "ar",
            proof.method
          )}) — ${proof.payerName}`,
          descriptionEn: `Verified payment settlement (${labelPaymentMethod(
            "en",
            proof.method
          )}) — ${proof.payerName}`,
          currency: proof.currency,
          status: "posted",
          partnerType: "client",
          partnerName: proof.payerName,
          lines: [
            {
              accountCode: treasuryGl.code,
              accountNameAr: treasuryGl.nameAr,
              accountNameEn: treasuryGl.nameEn,
              debit: proof.amount,
              credit: 0,
            },
            {
              accountCode: "1120",
              accountNameAr: "ذمم العملاء التجارية (Accounts Receivable)",
              accountNameEn: "Client Accounts Receivable",
              debit: 0,
              credit: proof.amount,
            },
          ],
        });
      }

      return {
        ...prev,
        stores: nextStores,
        journals: nextJournals,
        paymentProofs: prev.paymentProofs.map((p) =>
          p.id === proofId
            ? {
                ...p,
                status: decision,
                reviewerNote:
                  reviewerNote.trim() ||
                  (decision === "approved" ? "Verified" : "Rejected"),
              }
            : p
        ),
        auditLogs: [
          {
            id: `aud-${Date.now()}`,
            scope: proof.scope === "store_subscription" ? "platform" : "store",
            storeSlug: proof.storeSlug,
            actor:
              proof.scope === "store_subscription"
                ? "Platform Super-Admin"
                : currentActorLabel(),
            actionAr:
              decision === "approved"
                ? `اعتماد إشعار السداد ${proof.referenceCode}`
                : `رفض إشعار السداد ${proof.referenceCode}`,
            actionEn:
              decision === "approved"
                ? `Approved payment proof ${proof.referenceCode}`
                : `Rejected payment proof ${proof.referenceCode}`,
            target: proof.referenceCode,
            notes: reviewerNote.trim() || proof.transferReference,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    if (proof.scope === "store_subscription") {
      void persistLiveAction(`/api/v1/saas/payments/${encodeURIComponent(proofId)}/review`, "POST", {
        status: decision, notes: reviewerNote.trim() || undefined,
      }, proof.storeSlug);
    }

    showToast(
      decision === "approved"
        ? `تم اعتماد إشعار السداد ${proof.referenceCode} وترحيل الأثر المالي`
        : `تم رفض إشعار السداد ${proof.referenceCode}`,
      decision === "approved"
        ? `Approved ${proof.referenceCode} and posted accounting entry`
        : `Rejected payment proof ${proof.referenceCode}`
    );
  };

  // =========================================================================
  // INBOUND PROCUREMENT: Vendors -> PO -> GRN -> Vendor Bills
  // =========================================================================
  const addVendor = (input: AddVendorInput) => {
    if (!canCurrentRole("manage_procurement")) return;
    const ts = nowFormatted();
    setState((prev) => ({
      ...prev,
      vendors: [
        {
          id: `vnd-${Date.now()}`,
          code: input.code.trim().toUpperCase(),
          storeSlug: input.storeSlug,
          nameAr: input.nameAr.trim(),
          nameEn: input.nameEn.trim() || input.nameAr.trim(),
          cityAr: input.cityAr.trim() || "صنعاء",
          cityEn: input.cityEn.trim() || "Sana'a",
          phone: input.phone.trim(),
          currency: input.currency,
          paymentTermsAr: input.paymentTermsAr.trim() || "آجل 15 يوماً",
          paymentTermsEn: input.paymentTermsEn.trim() || "Net 15 Days",
          specialtyVertical: input.specialtyVertical,
        },
        ...prev.vendors,
      ],
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "store",
          storeSlug: input.storeSlug,
          actor: currentActorLabel(),
          actionAr: `إضافة مورد جديد (${input.nameAr.trim()})`,
          actionEn: `Registered new vendor (${input.nameEn.trim() || input.nameAr.trim()})`,
          target: input.code.trim().toUpperCase(),
          notes: input.currency,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));
    showToast("تم تسجيل المورد في دليل مشتريات المتجر", "Vendor added to supplier directory");
  };

  const createPurchaseOrder = (input: CreatePurchaseOrderInput) => {
    if (!canCurrentRole("manage_procurement")) return;
    const part = state.parts.find((p) => p.id === input.partId);
    const vendor = state.vendors.find((v) => v.id === input.vendorId);
    if (!part || !vendor) return;

    const ts = nowFormatted();
    const poNumber = `PO-${input.storeSlug.slice(0, 3).toUpperCase()}-${Math.floor(
      830 + Math.random() * 160
    )}`;
    const qty = Math.max(1, input.orderedQty);
    const cost = Math.max(0.5, input.unitCost);
    const totalAmount = Math.round(qty * cost * 100) / 100;

    setState((prev) => ({
      ...prev,
      purchaseOrders: [
        {
          id: `po-${Date.now()}`,
          poNumber,
          storeSlug: input.storeSlug,
          vendorId: vendor.id,
          warehouseId: input.warehouseId,
          status: "po_draft",
          currency: vendor.currency,
          totalAmount,
          expectedDate: input.expectedDate || ts.slice(0, 10),
          notes: input.notes.trim(),
          createdAt: ts,
          lines: [
            {
              partId: part.id,
              sku: part.sku,
              nameAr: part.nameAr,
              nameEn: part.nameEn,
              orderedQty: qty,
              receivedQty: 0,
              rejectedQcQty: 0,
              unitCost: cost,
            },
          ],
        },
        ...prev.purchaseOrders,
      ],
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "store",
          storeSlug: input.storeSlug,
          actor: currentActorLabel(),
          actionAr: `إنشاء مسودة أمر شراء ${poNumber}`,
          actionEn: `Created draft Purchase Order ${poNumber}`,
          target: poNumber,
          notes: `${qty}× ${part.sku} @ ${formatMoney(cost, vendor.currency)}`,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));
    showToast(`تم إنشاء أمر الشراء ${poNumber} (مسودة)`, `Created Purchase Order ${poNumber}`);
  };

  const advancePurchaseOrderStatus = (poId: string, nextStatus: PurchaseOrderStatus) => {
    if (!canCurrentRole("manage_procurement")) return;
    const po = state.purchaseOrders.find((p) => p.id === poId);
    if (!po) return;
    const ts = nowFormatted();

    setState((prev) => ({
      ...prev,
      purchaseOrders: prev.purchaseOrders.map((p) =>
        p.id === poId ? { ...p, status: nextStatus } : p
      ),
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "store",
          storeSlug: po.storeSlug,
          actor: currentActorLabel(),
          actionAr: `تحديث حالة أمر الشراء ${po.poNumber} إلى ${nextStatus}`,
          actionEn: `Updated PO ${po.poNumber} to ${nextStatus}`,
          target: po.poNumber,
          notes: nextStatus,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));
    showToast(
      `تم انتقال ${po.poNumber} إلى مرحلة ${nextStatus}`,
      `PO ${po.poNumber} moved to ${nextStatus}`
    );
  };

  const postGrnReceipt = (input: PostGrnInput) => {
    if (!canCurrentRole("manage_procurement") && !canCurrentRole("manage_warehouse_stock")) {
      return;
    }
    const po = state.purchaseOrders.find((p) => p.id === input.poId);
    if (!po || po.status === "grn_posted") return;

    const vendor = state.vendors.find((v) => v.id === po.vendorId);
    const wh = state.warehouses.find((w) => w.id === po.warehouseId);
    const firstLine = po.lines[0];
    if (!firstLine) return;

    const received = Math.max(0, input.receivedQty);
    const rejected = Math.min(received, Math.max(0, input.rejectedQcQty));
    const accepted = Math.max(0, received - rejected);
    if (accepted <= 0) {
      showToast(
        "يجب أن تكون الكمية المقبولة بعد الفحص أكبر من صفر",
        "Accepted QC quantity must be greater than zero"
      );
      return;
    }

    const ts = nowFormatted();
    const prefix = po.storeSlug.slice(0, 3).toUpperCase();
    const grnNumber = `GRN-${prefix}-${Math.floor(510 + Math.random() * 480)}`;
    const billNumber = `BILL-${prefix}-${Math.floor(610 + Math.random() * 380)}`;
    const acceptedValue = Math.round(accepted * firstLine.unitCost * 100) / 100;
    const hasVariance = rejected > 0 || received !== firstLine.orderedQty;

    setState((prev) => {
      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      let bucket = nextBuckets.find(
        (b) => b.warehouseId === po.warehouseId && b.partId === firstLine.partId
      );
      if (!bucket) {
        bucket = {
          id: `sb-${Date.now()}`,
          storeSlug: po.storeSlug,
          warehouseId: po.warehouseId,
          partId: firstLine.partId,
          onHand: 0,
          reserved: 0,
          staged: 0,
          updatedAt: ts,
        };
        nextBuckets.push(bucket);
      }
      bucket.onHand += accepted;
      bucket.updatedAt = ts;

      const partnerName = vendor ? vendor.nameAr : "مورد معتمد";

      return {
        ...prev,
        stockBuckets: nextBuckets,
        stockMovements: [
          {
            id: `mv-grn-${Date.now()}`,
            storeSlug: po.storeSlug,
            warehouseCode: wh?.code || "WH",
            partSku: firstLine.sku,
            movementType: "grn_receipt",
            deltaOnHand: accepted,
            deltaReserved: 0,
            deltaStaged: 0,
            availableAfter: computeAvailableBucket(bucket),
            reference: `${grnNumber} / ${po.poNumber}`,
            actor: currentActorLabel(),
            createdAt: ts,
          },
          ...prev.stockMovements,
        ],
        purchaseOrders: prev.purchaseOrders.map((p) =>
          p.id === po.id
            ? {
                ...p,
                status: "grn_posted",
                lines: p.lines.map((ln, idx) =>
                  idx === 0
                    ? { ...ln, receivedQty: received, rejectedQcQty: rejected }
                    : ln
                ),
              }
            : p
        ),
        grns: [
          {
            id: `grn-${Date.now()}`,
            grnNumber,
            poNumber: po.poNumber,
            storeSlug: po.storeSlug,
            vendorId: po.vendorId,
            warehouseId: po.warehouseId,
            receivedAcceptedQty: accepted,
            rejectedQcQty: rejected,
            qcStatus: hasVariance ? "variance_noted" : "passed",
            varianceNote:
              input.varianceNote.trim() ||
              (hasVariance
                ? `فحص الجودة: مقبول ${accepted} / مرفوض ${rejected}`
                : "مطابق لمواصفات الفحص الفني 100%"),
            receivedBy: currentActorLabel(),
            createdAt: ts,
          },
          ...prev.grns,
        ],
        vendorBills: [
          {
            id: `bill-${Date.now()}`,
            billNumber,
            poNumber: po.poNumber,
            grnNumber,
            storeSlug: po.storeSlug,
            vendorId: po.vendorId,
            currency: po.currency,
            totalAmount: acceptedValue,
            paidAmount: 0,
            status: "unpaid",
            dueDate: ts.slice(0, 10),
            createdAt: ts,
          },
          ...prev.vendorBills,
        ],
        journals: [
          {
            id: `jrn-grn-${Date.now()}`,
            entryNumber: `JRN-2026-${Math.floor(120 + Math.random() * 870)}`,
            storeSlug: po.storeSlug,
            date: ts.slice(0, 10),
            reference: `${grnNumber} / ${billNumber}`,
            descriptionAr: `استلام مخزون توريد (${accepted}× ${firstLine.sku}) وإثبات فاتورة مورد — ${partnerName}`,
            descriptionEn: `Posted GRN receipt (+${accepted} ${firstLine.sku}) & Vendor Bill — ${
              vendor?.nameEn || "Vendor"
            }`,
            currency: po.currency,
            status: "posted",
            partnerType: "vendor",
            partnerName,
            lines: [
              {
                accountCode: "1130",
                accountNameAr: "مخزون قطع الغيار والمولدات (Inventory)",
                accountNameEn: "Spare Parts Merchandise Inventory",
                debit: acceptedValue,
                credit: 0,
              },
              {
                accountCode: "2110",
                accountNameAr: "ذمم الموردين التجارية (Accounts Payable)",
                accountNameEn: "Vendor Accounts Payable",
                debit: 0,
                credit: acceptedValue,
              },
            ],
          },
          ...prev.journals,
        ],
        auditLogs: [
          {
            id: `aud-${Date.now()}`,
            scope: "store",
            storeSlug: po.storeSlug,
            actor: currentActorLabel(),
            actionAr: `ترحيل سند استلام ${grnNumber} (+${accepted} للرصيد الفعلي) وإصدار ${billNumber}`,
            actionEn: `Posted ${grnNumber} (+${accepted} on_hand) and vendor bill ${billNumber}`,
            target: po.poNumber,
            notes: `QC rejected: ${rejected} · Value: ${formatMoney(acceptedValue, po.currency)}`,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    showToast(
      `تم ترحيل الاستلام ${grnNumber} وتحديث المخزون واليومية`,
      `Posted ${grnNumber}, incremented stock & generated Vendor Bill ${billNumber}`
    );
  };

  const settleVendorBill = (billId: string, method: PaymentMethod, note: string) => {
    if (!canCurrentRole("manage_treasury_accounting")) {
      showToast("سداد فواتير الموردين يتطلب صلاحية المحاسب أو مدير المتجر", "Settling vendor bills requires Accountant or Store Admin");
      return;
    }
    const bill = state.vendorBills.find((b) => b.id === billId);
    if (!bill || bill.status === "paid") return;

    const vendor = state.vendors.find((v) => v.id === bill.vendorId);
    const treasuryGl = paymentMethodToGlAccount(method);
    const outstanding = Math.max(0, bill.totalAmount - bill.paidAmount);
    const ts = nowFormatted();
    const partnerName = vendor ? vendor.nameAr : "مورد معتمد";

    setState((prev) => ({
      ...prev,
      vendorBills: prev.vendorBills.map((b) =>
        b.id === billId
          ? { ...b, paidAmount: b.totalAmount, status: "paid" }
          : b
      ),
      journals: [
        {
          id: `jrn-vpay-${Date.now()}`,
          entryNumber: `JRN-2026-${Math.floor(120 + Math.random() * 870)}`,
          storeSlug: bill.storeSlug,
          date: ts.slice(0, 10),
          reference: `PAY-${bill.billNumber}`,
          descriptionAr: `سداد فاتورة مورد (${bill.billNumber}) عبر ${labelPaymentMethod(
            "ar",
            method
          )} — ${partnerName}`,
          descriptionEn: `Vendor bill settlement (${bill.billNumber}) via ${labelPaymentMethod(
            "en",
            method
          )} — ${vendor?.nameEn || "Vendor"}`,
          currency: bill.currency,
          status: "posted",
          partnerType: "vendor",
          partnerName,
          lines: [
            {
              accountCode: "2110",
              accountNameAr: "ذمم الموردين التجارية (Accounts Payable)",
              accountNameEn: "Vendor Accounts Payable",
              debit: outstanding,
              credit: 0,
            },
            {
              accountCode: treasuryGl.code,
              accountNameAr: treasuryGl.nameAr,
              accountNameEn: treasuryGl.nameEn,
              debit: 0,
              credit: outstanding,
            },
          ],
        },
        ...prev.journals,
      ],
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "store",
          storeSlug: bill.storeSlug,
          actor: currentActorLabel(),
          actionAr: `سداد فاتورة المورد ${bill.billNumber} من ${treasuryGl.nameAr}`,
          actionEn: `Settled vendor bill ${bill.billNumber} from ${treasuryGl.nameEn}`,
          target: bill.billNumber,
          notes: note.trim() || formatMoney(outstanding, bill.currency),
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    showToast(
      `تم سداد فاتورة المورد ${bill.billNumber} وترحيل القيد المحاسبي`,
      `Settled Vendor Bill ${bill.billNumber} and posted GL entry`
    );
  };

  // =========================================================================
  // OUTBOUND PICK/PACK/SPLIT & DISPATCH TRIPS (POD)
  // =========================================================================
  const stageOrderWithPickPack = (input: StagePickPackInput) => {
    if (!canCurrentRole("manage_warehouse_stock")) return;
    const order = state.orders.find((o) => o.id === input.orderId);
    if (!order || order.status !== "confirmed") return;

    const wh = state.warehouses.find((w) => w.id === order.warehouseId);
    const ts = nowFormatted();

    let anyShortPick = false;
    const shortSummaries: string[] = [];

    const updatedItems = order.items.map((item) => {
      const requested = item.quantity;
      const rawPicked = input.pickedByPartId[item.partId] ?? requested;
      const picked = Math.max(0, Math.min(requested, rawPicked));
      if (picked < requested) {
        anyShortPick = true;
        shortSummaries.push(`${item.sku}: ${picked}/${requested}`);
      }
      return {
        ...item,
        pickedQuantity: picked,
        lineTotal: Math.round(picked * item.unitPrice * 100) / 100,
      };
    });

    const newTotal = updatedItems.reduce((s, it) => s + it.lineTotal, 0);

    setState((prev) => {
      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      const nextMovements = [...prev.stockMovements];

      for (const item of updatedItems) {
        const origQty = item.quantity;
        const pickedQty = item.pickedQuantity ?? origQty;
        let bucket = nextBuckets.find(
          (b) => b.warehouseId === order.warehouseId && b.partId === item.partId
        );
        if (!bucket) {
          bucket = nextBuckets.find((b) => b.partId === item.partId);
        }
        if (!bucket) continue;

        const releaseFromRes = Math.min(bucket.reserved, origQty);
        bucket.reserved = Math.max(0, bucket.reserved - releaseFromRes);
        bucket.staged += pickedQty;
        bucket.updatedAt = ts;

        nextMovements.unshift({
          id: `mv-pick-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          storeSlug: order.storeSlug,
          warehouseCode: wh?.code || "WH",
          partSku: item.sku,
          movementType: "stage",
          deltaOnHand: 0,
          deltaReserved: -releaseFromRes,
          deltaStaged: pickedQty,
          availableAfter: computeAvailableBucket(bucket),
          reference: `${order.orderNumber}${pickedQty < origQty ? " (SHORT-PICK)" : ""}`,
          actor: currentActorLabel(),
          createdAt: ts,
        });
      }

      const nextGov = [...prev.governanceItems];
      if (anyShortPick) {
        nextGov.unshift({
          id: `gov-sp-${Date.now()}`,
          code: `GOV-${order.storeSlug.slice(0, 3).toUpperCase()}-${Math.floor(
            350 + Math.random() * 500
          )}`,
          storeSlug: order.storeSlug,
          category: "short_pick_variance",
          titleAr: `مراجعة نقص تحضير (Short-Pick) في الطلب ${order.orderNumber}`,
          titleEn: `Short-Pick Variance Review on Order ${order.orderNumber}`,
          requestedBy: currentActorLabel(),
          impactSummary: `${shortSummaries.join(", ")} — ${
            input.shortPickNote || "عجز فعلي عند التحضير في الرف"
          }`,
          status: "pending_approval",
          createdAt: ts,
        });
      }

      return {
        ...prev,
        stockBuckets: nextBuckets,
        stockMovements: nextMovements,
        governanceItems: nextGov,
        orders: prev.orders.map((o) =>
          o.id === order.id
            ? {
                ...o,
                status: "staged",
                items: updatedItems,
                totalAmount: newTotal,
                packBoxCount: Math.max(1, input.packBoxCount),
                shortPickFlag: anyShortPick,
                shortPickNote: anyShortPick
                  ? input.shortPickNote.trim() || shortSummaries.join(" · ")
                  : undefined,
                messages: [
                  ...o.messages,
                  {
                    id: `om-stg-${Date.now()}`,
                    senderRole: "store",
                    senderName: "قسم التحضير والتغليف (Pick & Pack)",
                    body: anyShortPick
                      ? `تم تحضير وتغليف الطلب (${input.packBoxCount} طرد) مع تسجيل نقص تحضير جزئي (${shortSummaries.join(
                          ", "
                        )}).`
                      : `تم فحص وتحضير وتغليف الطلب بالكامل (${input.packBoxCount} طرد) في منطقة التسليم (Staged).`,
                    createdAt: ts,
                  },
                ],
              }
            : o
        ),
        auditLogs: [
          {
            id: `aud-${Date.now()}`,
            scope: "store",
            storeSlug: order.storeSlug,
            actor: currentActorLabel(),
            actionAr: `تحضير وتعبئة الطلب ${order.orderNumber} (Reserved -> Staged)`,
            actionEn: `Picked & staged order ${order.orderNumber} (${input.packBoxCount} boxes)`,
            target: order.orderNumber,
            notes: anyShortPick ? `Short-Pick: ${shortSummaries.join(", ")}` : "Full pick",
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    showToast(
      anyShortPick
        ? `تم تجهيز الطلب ${order.orderNumber} مع تسجيل علامة نقص تحضير (Short-Pick)`
        : `تم تحضير وتغليف الطلب ${order.orderNumber} ونقله لرصيد Staged`,
      anyShortPick
        ? `Staged ${order.orderNumber} with Short-Pick flag queued to Governance`
        : `Picked, packed & staged order ${order.orderNumber}`
    );
  };

  const splitBulkPartUnits = (input: BulkUnitSplitInput) => {
    if (!canCurrentRole("manage_warehouse_stock")) return;
    const sourcePart = state.parts.find((p) => p.id === input.partId);
    const wh = state.warehouses.find((w) => w.id === input.warehouseId);
    if (!sourcePart || !wh) return;

    const packs = Math.max(1, input.packsToSplit);
    const ratio = Math.max(2, input.subUnitsPerPack);
    const sourceBucket = state.stockBuckets.find(
      (b) => b.warehouseId === wh.id && b.partId === sourcePart.id
    );
    const avail = sourceBucket ? computeAvailableBucket(sourceBucket) : 0;
    if (!sourceBucket || avail < packs) {
      showToast(
        `الرصيد المتاح غير كافٍ لتجزئة العبوات (المتاح: ${avail})`,
        `Insufficient available stock for bulk-to-partial split (Avail: ${avail})`
      );
      return;
    }

    const ts = nowFormatted();
    const yieldedUnits = packs * ratio;
    const partialSku = sourcePart.sku.endsWith("-UNIT")
      ? sourcePart.sku
      : `${sourcePart.sku}-UNIT`;

    setState((prev) => {
      const nextParts = [...prev.parts];
      let targetPart = nextParts.find(
        (p) => p.storeSlug === input.storeSlug && p.sku === partialSku
      );
      if (!targetPart) {
        targetPart = {
          ...sourcePart,
          id: `pt-split-${Date.now()}`,
          sku: partialSku,
          nameAr: `${sourcePart.nameAr} (وحدة مجزأة / مفردة)`,
          nameEn: `${sourcePart.nameEn} (Partial Single Unit)`,
          unitLabelAr: "وحدة مفردة",
          unitLabelEn: "single unit",
          packSize: 1,
          unitPrice: Math.max(
            1,
            Math.round((sourcePart.unitPrice / ratio) * 1.08 * 100) / 100
          ),
          unitCost: Math.max(
            0.5,
            Math.round(((sourcePart.unitCost || sourcePart.unitPrice * 0.7) / ratio) * 100) /
              100
          ),
        };
        nextParts.unshift(targetPart);
      }

      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      const srcB = nextBuckets.find(
        (b) => b.warehouseId === wh.id && b.partId === sourcePart.id
      )!;
      srcB.onHand = Math.max(0, srcB.onHand - packs);
      srcB.updatedAt = ts;

      let dstB = nextBuckets.find(
        (b) => b.warehouseId === wh.id && b.partId === targetPart!.id
      );
      if (!dstB) {
        dstB = {
          id: `sb-split-${Date.now()}`,
          storeSlug: input.storeSlug,
          warehouseId: wh.id,
          partId: targetPart.id,
          onHand: 0,
          reserved: 0,
          staged: 0,
          updatedAt: ts,
        };
        nextBuckets.push(dstB);
      }
      dstB.onHand += yieldedUnits;
      dstB.updatedAt = ts;

      const splitRef = `SPLIT-${Math.floor(200 + Math.random() * 790)}`;

      return {
        ...prev,
        parts: nextParts,
        stockBuckets: nextBuckets,
        stockMovements: [
          {
            id: `mv-sp-in-${Date.now()}`,
            storeSlug: input.storeSlug,
            warehouseCode: wh.code,
            partSku: targetPart.sku,
            movementType: "unit_split",
            deltaOnHand: yieldedUnits,
            deltaReserved: 0,
            deltaStaged: 0,
            availableAfter: computeAvailableBucket(dstB),
            reference: `${splitRef} (+${yieldedUnits} from ${packs}× ${sourcePart.sku})`,
            actor: currentActorLabel(),
            createdAt: ts,
          },
          {
            id: `mv-sp-out-${Date.now()}`,
            storeSlug: input.storeSlug,
            warehouseCode: wh.code,
            partSku: sourcePart.sku,
            movementType: "unit_split",
            deltaOnHand: -packs,
            deltaReserved: 0,
            deltaStaged: 0,
            availableAfter: computeAvailableBucket(srcB),
            reference: `${splitRef} (Bulk -> Partial x${ratio})`,
            actor: currentActorLabel(),
            createdAt: ts,
          },
          ...prev.stockMovements,
        ],
        auditLogs: [
          {
            id: `aud-${Date.now()}`,
            scope: "store",
            storeSlug: input.storeSlug,
            actor: currentActorLabel(),
            actionAr: `تجزئة عبوة جملة (${packs}× ${sourcePart.sku}) إلى ${yieldedUnits} وحدة مفردة (${targetPart.sku})`,
            actionEn: `Bulk-to-partial unit split: ${packs}× ${sourcePart.sku} -> +${yieldedUnits} ${targetPart.sku}`,
            target: splitRef,
            notes: wh.code,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    showToast(
      `تمت تجزئة ${packs} طقم/كرتون إلى +${yieldedUnits} وحدة جزئية (${partialSku})`,
      `Split ${packs} bulk pack(s) into +${yieldedUnits} partial units (${partialSku})`
    );
  };

  const createDispatchTrip = (input: CreateDispatchTripInput) => {
    if (!canCurrentRole("manage_dispatch_pod")) return;
    if (input.orderIds.length === 0) return;

    const ts = nowFormatted();
    const podTs = formatDateTimeDdMmYyyy();
    const tripNumber = `TRP-${input.storeSlug.slice(0, 3).toUpperCase()}-${Math.floor(
      910 + Math.random() * 88
    )}`;
    const tripId = `trp-${Date.now()}`;

    const linkedOrders = state.orders.filter((o) => input.orderIds.includes(o.id));
    const totalPackages = linkedOrders.reduce((s, o) => s + (o.packBoxCount || 1), 0);

    setState((prev) => ({
      ...prev,
      dispatchTrips: [
        {
          id: tripId,
          tripNumber,
          storeSlug: input.storeSlug,
          warehouseId: input.warehouseId,
          orderIds: input.orderIds,
          driverName: input.driverName.trim() || "مندوب التوصيل",
          driverPhone: input.driverPhone.trim() || "+967 770 111 222",
          vehiclePlate: input.vehiclePlate.trim() || "4-55120",
          routeCity: input.routeCity.trim() || "خط التوزيع الرئيسي",
          status: "trip_planned",
          totalPackages,
          podNote: `مجدول على بوليصة الشحن ${tripNumber}`,
          podTimestamp: podTs,
          createdAt: ts,
        },
        ...prev.dispatchTrips,
      ],
      orders: prev.orders.map((ord) =>
        input.orderIds.includes(ord.id)
          ? {
              ...ord,
              dispatchTripId: tripId,
              podStatus: "trip_planned",
              podNote: `مجدول للتوصيل عبر الرحلة ${tripNumber} (${input.driverName.trim()})`,
              podUpdatedAt: podTs,
              messages: [
                ...ord.messages,
                {
                  id: `om-trp-${Date.now()}-${ord.id}`,
                  senderRole: "store",
                  senderName: "منسق التوصيل والشحن",
                  body: `تم إدراج طلبكم في رحلة التوصيل ${tripNumber} — السائق: ${input.driverName.trim()} (${input.vehiclePlate.trim()}).`,
                  createdAt: ts,
                },
              ],
            }
          : ord
      ),
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "store",
          storeSlug: input.storeSlug,
          actor: currentActorLabel(),
          actionAr: `إنشاء رحلة توصيل ${tripNumber} لعدد ${input.orderIds.length} طلبات`,
          actionEn: `Created dispatch trip ${tripNumber} for ${input.orderIds.length} order(s)`,
          target: tripNumber,
          notes: `${input.driverName} · ${input.vehiclePlate}`,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    showToast(
      `تم إنشاء رحلة التوصيل ${tripNumber} ومزامنتها مع بوابة العميل`,
      `Created Dispatch Trip ${tripNumber} and synced status to Client Portal`
    );
  };

  const updateDispatchTripPod = (input: UpdateDispatchPodInput) => {
    if (!canCurrentRole("manage_dispatch_pod")) return;
    const trip = state.dispatchTrips.find((t) => t.id === input.tripId);
    if (!trip) return;

    const ts = nowFormatted();
    const podTs = formatDateTimeDdMmYyyy();
    const wh = state.warehouses.find((w) => w.id === trip.warehouseId);

    if (input.nextStatus === "in_transit") {
      setState((prev) => ({
        ...prev,
        dispatchTrips: prev.dispatchTrips.map((t) =>
          t.id === trip.id
            ? {
                ...t,
                status: "in_transit",
                podNote: input.podNote?.trim() || "المركبة في الطريق لموقع العميل",
                podTimestamp: podTs,
              }
            : t
        ),
        orders: prev.orders.map((ord) =>
          trip.orderIds.includes(ord.id)
            ? {
                ...ord,
                podStatus: "in_transit",
                podNote:
                  input.podNote?.trim() ||
                  `الرحلة ${trip.tripNumber} في الطريق — السائق ${trip.driverName} (${trip.driverPhone})`,
                podUpdatedAt: podTs,
                messages: [
                  ...ord.messages,
                  {
                    id: `om-trn-${Date.now()}-${ord.id}`,
                    senderRole: "store",
                    senderName: "تتبع التوصيل (POD)",
                    body: `انطلقت رحلة التوصيل ${trip.tripNumber} وهي الآن في الطريق إليكم (${podTs}).`,
                    createdAt: ts,
                  },
                ],
              }
            : ord
        ),
      }));
      showToast(
        `انطلقت الرحلة ${trip.tripNumber} وتم إشعار العميل في البوابة`,
        `Trip ${trip.tripNumber} marked In Transit & synced to Client Portal`
      );
      return;
    }

    // delivered OR partial_return
    const isPartialReturn = input.nextStatus === "partial_return";
    const returnQty = isPartialReturn ? Math.max(1, input.returnedUnits || 1) : 0;

    setState((prev) => {
      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      const nextMovements = [...prev.stockMovements];
      const nextJournals = [...prev.journals];

      const nextOrders = prev.orders.map((ord) => {
        if (!trip.orderIds.includes(ord.id)) return ord;

        let orderCogs = 0;
        let remainingReturnToApply = returnQty;

        const nextItems = ord.items.map((item) => {
          const stagedQty = item.pickedQuantity ?? item.quantity;
          const retForThisLine = Math.min(stagedQty, remainingReturnToApply);
          remainingReturnToApply = Math.max(0, remainingReturnToApply - retForThisLine);
          const deliveredQty = Math.max(0, stagedQty - retForThisLine);

          let bucket = nextBuckets.find(
            (b) => b.warehouseId === ord.warehouseId && b.partId === item.partId
          );
          if (!bucket) {
            bucket = nextBuckets.find((b) => b.partId === item.partId);
          }

          const partObj = prev.parts.find((p) => p.id === item.partId);
          const unitCost = partObj?.unitCost || Math.round(item.unitPrice * 0.7 * 100) / 100;

          if (bucket) {
            const stgRelease = Math.min(bucket.staged, stagedQty);
            bucket.staged = Math.max(0, bucket.staged - stgRelease);
            bucket.onHand = Math.max(0, bucket.onHand - deliveredQty);
            bucket.updatedAt = ts;

            if (deliveredQty > 0) {
              nextMovements.unshift({
                id: `mv-pod-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                storeSlug: ord.storeSlug,
                warehouseCode: wh?.code || "WH",
                partSku: item.sku,
                movementType: "fulfill",
                deltaOnHand: -deliveredQty,
                deltaReserved: 0,
                deltaStaged: -deliveredQty,
                availableAfter: computeAvailableBucket(bucket),
                reference: `${trip.tripNumber} / ${ord.orderNumber}`,
                actor: currentActorLabel(),
                createdAt: ts,
              });
            }

            if (retForThisLine > 0) {
              nextMovements.unshift({
                id: `mv-ret-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                storeSlug: ord.storeSlug,
                warehouseCode: wh?.code || "WH",
                partSku: item.sku,
                movementType: "pod_return",
                deltaOnHand: 0,
                deltaReserved: 0,
                deltaStaged: -retForThisLine,
                availableAfter: computeAvailableBucket(bucket),
                reference: `POD-RETURN ${trip.tripNumber}`,
                actor: currentActorLabel(),
                createdAt: ts,
              });
            }
          }

          orderCogs += Math.round(deliveredQty * unitCost * 100) / 100;

          return {
            ...item,
            deliveredQuantity: deliveredQty,
          };
        });

        if (orderCogs > 0) {
          nextJournals.unshift({
            id: `jrn-pod-cogs-${Date.now()}-${ord.id}`,
            entryNumber: `JRN-2026-${Math.floor(130 + Math.random() * 860)}`,
            storeSlug: ord.storeSlug,
            date: ts.slice(0, 10),
            reference: `${trip.tripNumber} / ${ord.orderNumber}`,
            descriptionAr: `تكلفة البضاعة المسلمة عبر إثبات التسليم POD — ${ord.customerName}`,
            descriptionEn: `COGS posted upon POD completion — ${ord.orderNumber}`,
            currency: ord.currency,
            status: "posted",
            lines: [
              {
                accountCode: "5110",
                accountNameAr: "تكلفة البضاعة المباعة (COGS)",
                accountNameEn: "Cost of Goods Sold (COGS)",
                debit: orderCogs,
                credit: 0,
              },
              {
                accountCode: "1130",
                accountNameAr: "مخزون قطع الغيار والمولدات (Inventory)",
                accountNameEn: "Spare Parts Merchandise Inventory",
                debit: 0,
                credit: orderCogs,
              },
            ],
          });
        }

        const receiverLabel = input.podReceiverName?.trim() || ord.customerName;
        const summaryNote = isPartialReturn
          ? `تسليم جزئي مع إرجاع ${returnQty} وحدة للمستودع — المستلم: ${receiverLabel}${
              input.podNote ? ` (${input.podNote})` : ""
            }`
          : `تم التسليم الكامل وتوقيع POD — المستلم: ${receiverLabel}${
              input.podNote ? ` (${input.podNote})` : ""
            }`;

        return {
          ...ord,
          status: "fulfilled" as const,
          items: nextItems,
          podStatus: input.nextStatus,
          podNote: summaryNote,
          podUpdatedAt: podTs,
          messages: [
            ...ord.messages,
            {
              id: `om-pod-${Date.now()}-${ord.id}`,
              senderRole: "store" as const,
              senderName: "إثبات التسليم الإلكتروني (POD)",
              body: `${summaryNote} — ${podTs}`,
              createdAt: ts,
            },
          ],
        };
      });

      return {
        ...prev,
        stockBuckets: nextBuckets,
        stockMovements: nextMovements,
        journals: nextJournals,
        orders: nextOrders,
        dispatchTrips: prev.dispatchTrips.map((t) =>
          t.id === trip.id
            ? {
                ...t,
                status: input.nextStatus,
                podReceiverName: input.podReceiverName?.trim() || "مستلم الورشة",
                podNote:
                  input.podNote?.trim() ||
                  (isPartialReturn ? `مرتجع جزئي (${returnQty})` : "تم التسليم بنجاح"),
                podTimestamp: podTs,
              }
            : t
        ),
        auditLogs: [
          {
            id: `aud-${Date.now()}`,
            scope: "store",
            storeSlug: trip.storeSlug,
            actor: currentActorLabel(),
            actionAr: `تأكيد إثبات التسليم POD (${input.nextStatus}) للرحلة ${trip.tripNumber}`,
            actionEn: `Recorded POD (${input.nextStatus}) for trip ${trip.tripNumber}`,
            target: trip.tripNumber,
            notes: input.podReceiverName?.trim() || podTs,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    showToast(
      `تم توثيق إثبات التسليم POD للرحلة ${trip.tripNumber} وتحديث بوابة العميل والقيد المحاسبي`,
      `POD recorded for ${trip.tripNumber}; Client Portal & COGS ledger updated`
    );
  };

  // =========================================================================
  // TREASURY INTERNAL TRANSFER
  // =========================================================================
  const transferBetweenTreasury = (input: TreasuryTransferInput) => {
    if (!canCurrentRole("manage_treasury_accounting")) return;
    if (input.fromMethod === input.toMethod || input.amount <= 0) return;

    const store = state.stores.find((s) => s.slug === input.storeSlug);
    const currency = store?.defaultCurrency || "YER";
    const fromGl = paymentMethodToGlAccount(input.fromMethod);
    const toGl = paymentMethodToGlAccount(input.toMethod);
    const ts = nowFormatted();

    setState((prev) => ({
      ...prev,
      journals: [
        {
          id: `jrn-trs-${Date.now()}`,
          entryNumber: `JRN-2026-${Math.floor(140 + Math.random() * 850)}`,
          storeSlug: input.storeSlug,
          date: ts.slice(0, 10),
          reference: input.reference.trim() || `TRS-${Math.floor(100 + Math.random() * 899)}`,
          descriptionAr: `تحويل سيولة داخلي من ${fromGl.nameAr} إلى ${toGl.nameAr}`,
          descriptionEn: `Internal treasury transfer: ${fromGl.nameEn} -> ${toGl.nameEn}`,
          currency,
          status: "posted",
          lines: [
            {
              accountCode: toGl.code,
              accountNameAr: toGl.nameAr,
              accountNameEn: toGl.nameEn,
              debit: input.amount,
              credit: 0,
            },
            {
              accountCode: fromGl.code,
              accountNameAr: fromGl.nameAr,
              accountNameEn: fromGl.nameEn,
              debit: 0,
              credit: input.amount,
            },
          ],
        },
        ...prev.journals,
      ],
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "store",
          storeSlug: input.storeSlug,
          actor: currentActorLabel(),
          actionAr: `تحويل خزينة داخلي بمبلغ ${formatMoney(input.amount, currency)}`,
          actionEn: `Treasury transfer of ${formatMoney(input.amount, currency)}`,
          target: `${fromGl.code} -> ${toGl.code}`,
          notes: input.reference || "Treasury liquidity transfer",
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    showToast(
      `تم ترحيل تحويل الخزينة (${formatMoney(input.amount, currency)}) بنجاح`,
      `Posted treasury transfer (${formatMoney(input.amount, currency)})`
    );
  };

  // =========================================================================
  // WAREHOUSE STOCK SIMULATOR & GOVERNANCE
  // =========================================================================
  const simulateStockOperation = (input: StockSimInput) => {
    if (!canCurrentRole("manage_warehouse_stock")) return;
    const part = state.parts.find((p) => p.id === input.partId);
    const sourceWh = state.warehouses.find((w) => w.id === input.sourceWarehouseId);
    if (!part || !sourceWh || input.quantity === 0) return;

    if (input.mode === "adjust") {
      void persistLiveAction("/api/v1/stock/adjust", "POST", {
        warehouse_id: input.sourceWarehouseId, part_id: input.partId,
        delta_qty: input.quantity, reason: input.reason.trim() || "manual_adjustment",
      }, input.storeSlug);
    } else if (input.targetWarehouseId) {
      void persistLiveAction("/api/v1/stock/transfers", "POST", {
        part_id: input.partId, source_warehouse_id: input.sourceWarehouseId,
        destination_warehouse_id: input.targetWarehouseId, quantity: Math.abs(input.quantity),
        reference: input.reason.trim() || undefined,
      }, input.storeSlug);
    }

    const ts = nowFormatted();

    if (input.requireApproval && input.mode === "adjust") {
      const code = `GOV-${input.storeSlug.slice(0, 3).toUpperCase()}-${Math.floor(
        310 + Math.random() * 600
      )}`;
      setState((prev) => ({
        ...prev,
        governanceItems: [
          {
            id: `gov-${Date.now()}`,
            code,
            storeSlug: input.storeSlug,
            category: "stock_writeoff",
            titleAr: `طلب اعتماد تسوية مخزون (${
              input.quantity > 0 ? `+${input.quantity}` : input.quantity
            }) للصنف ${part.sku}`,
            titleEn: `Stock Adjustment Approval (${
              input.quantity > 0 ? `+${input.quantity}` : input.quantity
            }) for ${part.sku}`,
            requestedBy: currentActorLabel(),
            impactSummary: `${input.quantity > 0 ? `+${input.quantity}` : input.quantity} ${
              part.sku
            } @ ${sourceWh.code} (${input.reason || "تسوية جردية"})`,
            status: "pending_approval",
            createdAt: ts,
            payload: {
              warehouseId: sourceWh.id,
              partId: part.id,
              deltaOnHand: input.quantity,
            },
          },
          ...prev.governanceItems,
        ],
      }));
      showToast(
        `تم إرسال التسوية إلى طابور الحوكمة والاعتمادات (${code})`,
        `Queued stock adjustment for governance approval (${code})`
      );
      return;
    }

    if (input.mode === "adjust") {
      setState((prev) => {
        const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
        let bucket = nextBuckets.find(
          (b) => b.warehouseId === sourceWh.id && b.partId === part.id
        );
        if (!bucket) {
          bucket = {
            id: `sb-${Date.now()}`,
            storeSlug: input.storeSlug,
            warehouseId: sourceWh.id,
            partId: part.id,
            onHand: 0,
            reserved: 0,
            staged: 0,
            updatedAt: ts,
          };
          nextBuckets.push(bucket);
        }
        bucket.onHand = Math.max(0, bucket.onHand + input.quantity);
        bucket.updatedAt = ts;

        const nextJournals = [...prev.journals];
        const unitCost = part.unitCost || Math.round(part.unitPrice * 0.7 * 100) / 100;
        const absVal = Math.round(Math.abs(input.quantity) * unitCost * 100) / 100;
        if (input.quantity < 0 && absVal > 0) {
          nextJournals.unshift({
            id: `jrn-adj-${Date.now()}`,
            entryNumber: `JRN-2026-${Math.floor(150 + Math.random() * 840)}`,
            storeSlug: input.storeSlug,
            date: ts.slice(0, 10),
            reference: input.reason.trim() || "STOCK-ADJ",
            descriptionAr: `مصروف تسوية نقص مخزون (${input.quantity} ${part.sku})`,
            descriptionEn: `Inventory write-off variance (${input.quantity} ${part.sku})`,
            currency: part.currency,
            status: "posted",
            lines: [
              {
                accountCode: "5210",
                accountNameAr: "مصروفات التشغيل وتسويات الفروقات",
                accountNameEn: "Operating & Stock Variance Expenses",
                debit: absVal,
                credit: 0,
              },
              {
                accountCode: "1130",
                accountNameAr: "مخزون قطع الغيار والمولدات (Inventory)",
                accountNameEn: "Spare Parts Merchandise Inventory",
                debit: 0,
                credit: absVal,
              },
            ],
          });
        }

        return {
          ...prev,
          stockBuckets: nextBuckets,
          journals: nextJournals,
          stockMovements: [
            {
              id: `mv-${Date.now()}`,
              storeSlug: input.storeSlug,
              warehouseCode: sourceWh.code,
              partSku: part.sku,
              movementType: "adjustment",
              deltaOnHand: input.quantity,
              deltaReserved: 0,
              deltaStaged: 0,
              availableAfter: computeAvailableBucket(bucket),
              reference: input.reason.trim() || "MANUAL-ADJ",
              actor: currentActorLabel(),
              createdAt: ts,
            },
            ...prev.stockMovements,
          ],
        };
      });
      showToast(
        `تم تنفيذ تسوية المخزون للصنف ${part.sku} في ${sourceWh.code}`,
        `Applied stock adjustment for ${part.sku} in ${sourceWh.code}`
      );
      return;
    }

    // Inter-warehouse transfer
    const targetWh = state.warehouses.find((w) => w.id === input.targetWarehouseId);
    if (!targetWh || targetWh.id === sourceWh.id || input.quantity <= 0) return;

    const sourceBucketCurrent = state.stockBuckets.find(
      (b) => b.warehouseId === sourceWh.id && b.partId === part.id
    );
    const sourceAvail = sourceBucketCurrent
      ? computeAvailableBucket(sourceBucketCurrent)
      : 0;
    if (sourceAvail < input.quantity) {
      showToast(
        `الرصيد المتاح غير كافٍ للتحويل (المتاح: ${sourceAvail})`,
        `Insufficient available stock to transfer (Available: ${sourceAvail})`
      );
      return;
    }

    setState((prev) => {
      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      const src = nextBuckets.find(
        (b) => b.warehouseId === sourceWh.id && b.partId === part.id
      )!;
      src.onHand = Math.max(0, src.onHand - input.quantity);
      src.updatedAt = ts;

      let dst = nextBuckets.find(
        (b) => b.warehouseId === targetWh.id && b.partId === part.id
      );
      if (!dst) {
        dst = {
          id: `sb-${Date.now()}`,
          storeSlug: input.storeSlug,
          warehouseId: targetWh.id,
          partId: part.id,
          onHand: 0,
          reserved: 0,
          staged: 0,
          updatedAt: ts,
        };
        nextBuckets.push(dst);
      }
      dst.onHand += input.quantity;
      dst.updatedAt = ts;

      const refCode = `TRF-${Math.floor(100 + Math.random() * 899)}`;

      return {
        ...prev,
        stockBuckets: nextBuckets,
        stockMovements: [
          {
            id: `mv-in-${Date.now()}`,
            storeSlug: input.storeSlug,
            warehouseCode: targetWh.code,
            partSku: part.sku,
            movementType: "transfer_in",
            deltaOnHand: input.quantity,
            deltaReserved: 0,
            deltaStaged: 0,
            availableAfter: computeAvailableBucket(dst),
            reference: `${refCode} (${sourceWh.code} -> ${targetWh.code})`,
            actor: currentActorLabel(),
            createdAt: ts,
          },
          {
            id: `mv-out-${Date.now()}`,
            storeSlug: input.storeSlug,
            warehouseCode: sourceWh.code,
            partSku: part.sku,
            movementType: "transfer_out",
            deltaOnHand: -input.quantity,
            deltaReserved: 0,
            deltaStaged: 0,
            availableAfter: computeAvailableBucket(src),
            reference: `${refCode} (${sourceWh.code} -> ${targetWh.code})`,
            actor: currentActorLabel(),
            createdAt: ts,
          },
          ...prev.stockMovements,
        ],
      };
    });

    showToast(
      `تم تحويل ${input.quantity} من ${sourceWh.code} إلى ${targetWh.code}`,
      `Transferred ${input.quantity} units from ${sourceWh.code} to ${targetWh.code}`
    );
  };

  const submitGovernanceDraft = (govId: string) => {
    setState((prev) => ({
      ...prev,
      governanceItems: prev.governanceItems.map((g) =>
        g.id === govId ? { ...g, status: "pending_approval" } : g
      ),
    }));
    showToast("تم رفع المسودة للاعتماد", "Submitted draft for approval");
  };

  const reviewGovernanceItem = (
    govId: string,
    decision: "approved" | "rejected",
    reviewerNote: string
  ) => {
    if (!canCurrentRole("manage_governance")) {
      showToast("اعتماد طلبات الحوكمة يتطلب صلاحية مدير المتجر", "Governance approval requires Store Admin role");
      return;
    }
    const item = state.governanceItems.find((g) => g.id === govId);
    if (!item || item.status !== "pending_approval") return;

    const ts = nowFormatted();

    setState((prev) => {
      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      const nextMovements = [...prev.stockMovements];
      const nextJournals = [...prev.journals];

      if (
        decision === "approved" &&
        item.payload?.warehouseId &&
        item.payload?.partId &&
        item.payload?.deltaOnHand
      ) {
        const wh = prev.warehouses.find((w) => w.id === item.payload?.warehouseId);
        const part = prev.parts.find((p) => p.id === item.payload?.partId);
        let bucket = nextBuckets.find(
          (b) =>
            b.warehouseId === item.payload?.warehouseId &&
            b.partId === item.payload?.partId
        );
        if (!bucket && part) {
          bucket = {
            id: `sb-${Date.now()}`,
            storeSlug: item.storeSlug,
            warehouseId: item.payload.warehouseId,
            partId: part.id,
            onHand: 0,
            reserved: 0,
            staged: 0,
            updatedAt: ts,
          };
          nextBuckets.push(bucket);
        }
        if (bucket && part) {
          bucket.onHand = Math.max(0, bucket.onHand + item.payload.deltaOnHand);
          bucket.updatedAt = ts;
          nextMovements.unshift({
            id: `mv-${Date.now()}`,
            storeSlug: item.storeSlug,
            warehouseCode: wh?.code || "WH",
            partSku: part.sku,
            movementType: "adjustment",
            deltaOnHand: item.payload.deltaOnHand,
            deltaReserved: 0,
            deltaStaged: 0,
            availableAfter: computeAvailableBucket(bucket),
            reference: item.code,
            actor: currentActorLabel(),
            createdAt: ts,
          });

          if (item.payload.deltaOnHand < 0) {
            const unitCost = part.unitCost || Math.round(part.unitPrice * 0.7 * 100) / 100;
            const lossVal =
              Math.round(Math.abs(item.payload.deltaOnHand) * unitCost * 100) / 100;
            if (lossVal > 0) {
              nextJournals.unshift({
                id: `jrn-gov-${Date.now()}`,
                entryNumber: `JRN-2026-${Math.floor(160 + Math.random() * 830)}`,
                storeSlug: item.storeSlug,
                date: ts.slice(0, 10),
                reference: item.code,
                descriptionAr: `اعتماد تسوية شطب مخزون (${item.code}) — ${part.sku}`,
                descriptionEn: `Approved stock write-off journal (${item.code}) — ${part.sku}`,
                currency: part.currency,
                status: "posted",
                lines: [
                  {
                    accountCode: "5210",
                    accountNameAr: "مصروفات التشغيل وتسويات الفروقات",
                    accountNameEn: "Operating & Stock Variance Expenses",
                    debit: lossVal,
                    credit: 0,
                  },
                  {
                    accountCode: "1130",
                    accountNameAr: "مخزون قطع الغيار والمولدات (Inventory)",
                    accountNameEn: "Spare Parts Merchandise Inventory",
                    debit: 0,
                    credit: lossVal,
                  },
                ],
              });
            }
          }
        }
      }

      return {
        ...prev,
        stockBuckets: nextBuckets,
        stockMovements: nextMovements,
        journals: nextJournals,
        governanceItems: prev.governanceItems.map((g) =>
          g.id === govId
            ? {
                ...g,
                status: decision,
                reviewerNote:
                  reviewerNote.trim() ||
                  (decision === "approved" ? "Approved" : "Rejected"),
              }
            : g
        ),
        auditLogs: [
          {
            id: `aud-${Date.now()}`,
            scope: "store",
            storeSlug: item.storeSlug,
            actor: currentActorLabel(),
            actionAr:
              decision === "approved"
                ? `اعتماد طلب الحوكمة ${item.code}`
                : `رفض طلب الحوكمة ${item.code}`,
            actionEn:
              decision === "approved"
                ? `Approved governance request ${item.code}`
                : `Rejected governance request ${item.code}`,
            target: item.code,
            notes: reviewerNote.trim() || item.impactSummary,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    showToast(
      decision === "approved"
        ? `تم اعتماد ${item.code} وتسجيله في سجل التدقيق`
        : `تم رفض ${item.code} وحفظ الملاحظة`,
      decision === "approved"
        ? `Approved ${item.code} and logged audit entry`
        : `Rejected ${item.code} with note`
    );
  };

  const updateStoreBranding = (storeSlug: string, patch: Partial<StoreRecord>) => {
    if (!canCurrentRole("manage_settings_backup")) return;
    const ts = nowFormatted();
    setState((prev) => ({
      ...prev,
      stores: prev.stores.map((s) => (s.slug === storeSlug ? { ...s, ...patch } : s)),
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "store",
          storeSlug,
          actor: currentActorLabel(),
          actionAr: "تحديث هوية وإعدادات المتجر",
          actionEn: "Updated store branding & configuration",
          target: storeSlug,
          notes: patch.nameEn || storeSlug,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));
    const updatedStore = state.stores.find((store) => store.slug === storeSlug);
    if (updatedStore) void persistLiveAction(`/api/v1/tenants/${encodeURIComponent(storeSlug)}/branding`, "PATCH", {
      brand_name_ar: patch.nameAr || updatedStore.nameAr, brand_name_en: patch.nameEn || updatedStore.nameEn,
      tagline_ar: patch.taglineAr ?? updatedStore.taglineAr, tagline_en: patch.taglineEn ?? updatedStore.taglineEn,
      city: patch.cityAr || updatedStore.cityAr, phone: patch.phone || updatedStore.phone,
      whatsapp: patch.whatsapp || updatedStore.whatsapp, default_currency: patch.defaultCurrency || updatedStore.defaultCurrency,
      plan_tier: patch.planTier || updatedStore.planTier, billing_cycle: patch.billingCycle || updatedStore.billingCycle,
      billing_status: patch.billingStatus || updatedStore.billingStatus, marketplace_opt_in: patch.marketplaceOptIn ?? updatedStore.marketplaceOptIn,
      is_active: patch.isActive ?? updatedStore.isActive,
    }, storeSlug);
    showToast("تم حفظ هوية وإعدادات المتجر", "Store branding & settings saved");
  };

  const markStoreNotificationsRead = (storeSlug: string) => {
    setState((prev) => ({
      ...prev,
      notifications: prev.notifications.map((n) =>
        n.storeSlug === storeSlug ? { ...n, isRead: true } : n
      ),
    }));
  };

  const createStore = (input: CreateStoreInput): boolean => {
    const cleanSlug = input.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!cleanSlug || state.stores.some((s) => s.slug === cleanSlug)) {
      showToast(
        "معرّف المتجر مستخدم مسبقاً أو غير صالح",
        "Store slug already exists or is invalid"
      );
      return false;
    }

    const ts = nowFormatted();
    const whCode = `WH-${cleanSlug.slice(0, 3).toUpperCase()}-01`;

    setState((prev) => ({
      ...prev,
      stores: [
        ...prev.stores,
        {
          id: `st-${Date.now()}`,
          slug: cleanSlug,
          nameAr: input.nameAr.trim(),
          nameEn: input.nameEn.trim() || cleanSlug,
          taglineAr: input.taglineAr.trim() || "متجر قطع غيار معتمد على منصة SPMP",
          taglineEn: input.taglineEn.trim() || "Verified SPMP Spare Parts Store",
          cityAr: input.cityAr.trim() || "صنعاء",
          cityEn: input.cityEn.trim() || "Sana'a",
          phone: input.phone.trim() || "+967 1 000 000",
          whatsapp: input.phone.trim() || "+967 770 000 000",
          defaultCurrency: input.defaultCurrency,
          planTier: input.planTier,
          billingCycle: "monthly",
          billingStatus: "active",
          marketplaceOptIn: input.marketplaceOptIn,
          isActive: true,
          verifiedYear: 2026,
          primaryVertical: input.primaryVertical,
        },
      ],
      warehouses: [
        ...prev.warehouses,
        {
          id: `wh-${Date.now()}`,
          storeSlug: cleanSlug,
          code: whCode,
          nameAr: `المستودع الرئيسي — ${input.nameAr.trim()}`,
          nameEn: `Main Warehouse — ${input.nameEn.trim() || cleanSlug}`,
          cityAr: input.cityAr.trim() || "صنعاء",
          cityEn: input.cityEn.trim() || "Sana'a",
          isActive: true,
        },
      ],
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "platform",
          storeSlug: cleanSlug,
          actor: "Platform Super-Admin",
          actionAr: `تأسيس وتفعيل متجر جديد (${cleanSlug})`,
          actionEn: `Provisioned new store (${cleanSlug})`,
          target: cleanSlug,
          notes: `Plan: ${input.planTier.toUpperCase()} · Currency: ${input.defaultCurrency}`,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    void persistLiveAction("/api/v1/tenants", "POST", {
      slug: cleanSlug, name: input.nameEn.trim() || input.nameAr.trim(),
      brand_name_ar: input.nameAr.trim(), brand_name_en: input.nameEn.trim() || cleanSlug,
      tagline_ar: input.taglineAr.trim(), tagline_en: input.taglineEn.trim(),
      city: input.cityAr.trim() || "صنعاء", phone: input.phone.trim(), whatsapp: input.phone.trim(),
      plan_tier: input.planTier, default_currency: input.defaultCurrency,
      marketplace_opt_in: input.marketplaceOptIn,
    }, undefined);

    showToast(`تم إنشاء المتجر ${cleanSlug} بنجاح`, `Store ${cleanSlug} provisioned`);
    return true;
  };

  const toggleStoreActive = (storeSlug: string) => {
    const ts = nowFormatted();
    const target = state.stores.find((s) => s.slug === storeSlug);
    if (!target) return;
    const nextActive = !target.isActive;

    setState((prev) => ({
      ...prev,
      stores: prev.stores.map((s) =>
        s.slug === storeSlug
          ? {
              ...s,
              isActive: nextActive,
              billingStatus: nextActive ? "active" : "suspended",
            }
          : s
      ),
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "platform",
          storeSlug,
          actor: "Platform Super-Admin",
          actionAr: nextActive
            ? `إعادة تفعيل المتجر (${storeSlug})`
            : `تعليق المتجر مؤقتاً (${storeSlug})`,
          actionEn: nextActive
            ? `Reactivated store (${storeSlug})`
            : `Suspended store (${storeSlug})`,
          target: storeSlug,
          notes: nextActive ? "Store active" : "Suspended by operator",
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    showToast(
      nextActive ? `تم تفعيل المتجر ${storeSlug}` : `تم تعليق المتجر ${storeSlug}`,
      nextActive ? `Store ${storeSlug} activated` : `Store ${storeSlug} suspended`
    );
  };

  const updatePlanDefinition = (
    planId: PlanTierId,
    patch: Partial<SaasPlanDefinition>
  ) => {
    const ts = nowFormatted();
    setState((prev) => ({
      ...prev,
      plans: prev.plans.map((pl) => (pl.id === planId ? { ...pl, ...patch } : pl)),
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          scope: "platform",
          actor: "Platform Super-Admin",
          actionAr: `تحديث حصص وأسعار باقة ${planId.toUpperCase()}`,
          actionEn: `Updated quotas & pricing for ${planId.toUpperCase()} SaaS plan`,
          target: planId.toUpperCase(),
          notes: "Platform catalog & store billing plans updated",
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));
    showToast(
      `تم تحديث إعدادات باقة ${planId.toUpperCase()}`,
      `Updated ${planId.toUpperCase()} plan configuration`
    );
  };

  const exportSnapshotJson = (): string => {
    return JSON.stringify(
      {
        schemaVersion: "spmp-snapshot-v3",
        exportedAt: formatDateTimeDdMmYyyy(),
        activeStoreSlug,
        data: state,
      },
      null,
      2
    );
  };

  const importSnapshotJson = (rawJson: string): boolean => {
    if (!canCurrentRole("manage_settings_backup")) {
      showToast("استيراد النسخة الاحتياطية يتطلب صلاحية مدير المتجر", "Snapshot import requires Store Admin role");
      return false;
    }
    try {
      const parsed = JSON.parse(rawJson);
      const candidate: SpmpSeedState = parsed?.data ? parsed.data : parsed;
      if (
        !candidate ||
        !Array.isArray(candidate.stores) ||
        !Array.isArray(candidate.parts) ||
        !Array.isArray(candidate.journals)
      ) {
        showToast("ملف JSON غير صالح أو لا يطابق بنية SPMP", "Invalid SPMP JSON snapshot schema");
        return false;
      }
      const fallback = createInitialSpmpState();
      setState({
        ...fallback,
        ...candidate,
      });
      showToast(
        "تم استيراد واستعادة النسخة الاحتياطية للمتجر بنجاح",
        "Store JSON snapshot imported and restored"
      );
      return true;
    } catch {
      showToast("تعذر قراءة ملف JSON — تحقق من الصياغة", "Failed to parse JSON snapshot");
      return false;
    }
  };

  const resetSampleData = () => {
    const fresh = createInitialSpmpState();
    setState(fresh);
    setActiveStoreSlugState("sanaa-auto-parts");
    setCart([{ partId: "pt-toy-pad", storeSlug: "sanaa-auto-parts", quantity: 1 }]);
    showToast(
      "تمت استعادة البيانات النموذجية الافتراضية لمنصة SPMP",
      "Restored built-in SPMP sample dataset"
    );
  };

  return (
    <SpmpContext.Provider
      value={{
        state,
        lang,
        setLang,
        theme,
        setTheme,
        highContrast,
        setHighContrast,
        activeShell,
        activeStoreSlug,
        activeStore,
        navigateTo,
        setActiveStoreSlug,
        workspaceLocked,
        setWorkspaceLocked,
        activeStaffRole,
        setActiveStaffRole,
        canCurrentRole,
        adminLocked,
        setAdminLocked,
        cart,
        cartDrawerOpen,
        setCartDrawerOpen,
        addToCart,
        updateCartQty,
        clearStoreCart,
        placeOrderFromCart,
        getPartStockTotals,
        addPart,
        submitRfq,
        respondToRfq,
        sendOrderMessage,
        transitionOrderStatus,
        submitPaymentProof,
        reviewPaymentProof,
        simulateStockOperation,
        addVendor,
        createPurchaseOrder,
        advancePurchaseOrderStatus,
        postGrnReceipt,
        settleVendorBill,
        stageOrderWithPickPack,
        splitBulkPartUnits,
        createDispatchTrip,
        updateDispatchTripPod,
        transferBetweenTreasury,
        submitGovernanceDraft,
        reviewGovernanceItem,
        updateStoreBranding,
        markStoreNotificationsRead,
        createStore,
        toggleStoreActive,
        updatePlanDefinition,
        exportSnapshotJson,
        importSnapshotJson,
        resetSampleData,
        showToast,
        toasts,
      }}
    >
      {children}
    </SpmpContext.Provider>
  );
};

export function useSpmp(): SpmpContextValue {
  const ctx = useContext(SpmpContext);
  if (!ctx) {
    throw new Error("useSpmp must be used inside SpmpProvider");
  }
  return ctx;
}
