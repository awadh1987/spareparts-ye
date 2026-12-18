import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  clearAuthToken,
  getAuthToken,
  getAuthTokenKind,
  setAuthToken,
  subscribeAuthToken,
} from "../utils/authSession.ts";
import {
  extractStoreSlugFromLocation,
  normalizeStoreSlug,
  storeBrandAssetUrl,
} from "../utils/brandUrls.ts";
import {
  DEFAULT_PLATFORM_STUDIO_CONFIG,
  createInitialSpmpState,
  isDemoDataEnabled,
  type SpmpSeedState,
} from "../data/mockSpmpData.ts";
import {
  asCoa6Node,
  asJournalEntry,
  isStaffOrAdminSurface,
  loadLiveState,
  persistLiveAction,
  requestLiveJson,
} from "../api/liveState.ts";
import { buildDocumentQrCode } from "../utils/qrVerify.tsx";
import { createStoreCoa6Nodes } from "../utils/coa6Engine.ts";
import {
  clearSyncedOutboxHistory,
  enqueueOfflineOutboxMutation,
  flushOfflineOutboxToServer,
  getInitialSimulatedOffline,
  getStandaloneDeviceId,
  listOfflineOutboxMutations,
  loadSnapshotFromIndexedDb,
  persistSimulatedOffline,
  saveSnapshotToIndexedDb,
  type LocalDbTelemetry,
  type LocalOutboxMutation,
} from "../utils/localDbSyncEngine.ts";
import {
  IDENTITY_THEME_CATALOG,
  getIdentityThemeMeta,
  isAccentThemeId,
  normalizeIdentityTheme,
} from "../utils/identityThemes.ts";
import {
  acquireSingleFlightLock,
  fastFingerprintHash,
} from "../utils/concurrencyGuard.ts";
import type {
  AccentThemeId,
  AppNotification,
  ApprovalActionType,
  BackupSnapshotMeta,
  BulkPartImportRow,
  CartItem,
  Coa6AccountNode,
  ConditionGrade,
  Currency,
  DispatchTripStatus,
  GlAccountCategory,
  GlowIntensityId,
  IsolatedPublishChannels,
  JournalEntry,
  Language,
  OperationalApprovalRecord,
  OperationalDraftRecord,
  OperationalModuleId,
  OrderLineItem,
  OrderRecord,
  OrderStatus,
  PackagingUnitCode,
  PartRecord,
  PartVertical,
  PaymentMethod,
  PlanTierId,
  PlatformStudioConfig,
  PurchaseOrderStatus,
  RbacPermissionKey,
  SaasPlanDefinition,
  SchematicKind,
  ShellId,
  StaffRoleId,
  StoreRecord,
  ThemeMode,
  WorkshopClientAccount,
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

// v5: discards caches that may contain demo stores/parts from earlier builds.
const STORAGE_STATE_KEY = "spmp_prototype_state_v5";
const STORAGE_PREFS_KEY = "spmp_prototype_prefs_v4";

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
  mediaGallery?: PartRecord["mediaGallery"];
  shortVideoUrl?: string;
  videoPosterUrl?: string;
  videoDurationSec?: number;
  make?: string;
  model?: string;
  yearFrom?: number;
  yearTo?: number;
  specNote?: string;
  kvaRating?: number;
  initialOnHand: number;
  warehouseId: string;
  binLocation?: string;
  publishInClientPortal?: boolean;
  publishInStoreMarketplace?: boolean;
  publishInPlatformMarketplace?: boolean;
}

export interface AddWarehouseInput {
  storeSlug: string;
  code: string;
  nameAr: string;
  nameEn: string;
  cityAr: string;
  cityEn: string;
  keeperName?: string;
  phone?: string;
  zoneCount?: number;
  addressNote?: string;
}

export interface ReconcilePhysicalCountInput {
  storeSlug: string;
  warehouseId: string;
  partId: string;
  physicalOnHand: number;
  damagedQty?: number;
  binLocation?: string;
  reason?: string;
  routeGovernance?: boolean;
}

export interface BulkStructuredImportInput {
  storeSlug: string;
  warehouseId: string;
  rows: BulkPartImportRow[];
  channels: IsolatedPublishChannels;
  updateExistingSkus?: boolean;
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
  accentTheme?: AccentThemeId;
  primaryColor?: string;
  secondaryColor?: string;
}

export interface InstantProvisionStoreInput {
  brandNameAr: string;
  brandNameEn?: string;
  slug?: string;
  ownerName: string;
  phone: string;
  whatsapp?: string;
  email: string;
  username: string;
  cityAr?: string;
  marketplaceOptIn?: boolean;
  registrationMode?: "trial_30d" | "paid_permanent";
  planTier?: PlanTierId;
  billingCycle?: "free" | "monthly" | "yearly" | "annual";
  currency?: Currency;
  amount?: number;
  passwordMode?: "auto" | "custom";
  customPassword?: string;
  paymentChannel?: "bank_transfer" | "ewallet";
  paymentMethod?: PaymentMethod | "none";
  paymentReference?: string;
  transferReference?: string;
  primaryVertical?: PartVertical;
}

export interface InstantProvisionResult {
  ok: boolean;
  errorAr?: string;
  errorEn?: string;
  slug?: string;
  storeNameAr?: string;
  storeNameEn?: string;
  ownerName?: string;
  city?: string;
  phone?: string;
  whatsapp?: string;
  marketplaceOptIn?: boolean;
  workspaceUrl?: string;
  storefrontUrl?: string;
  portalUrl?: string;
  subdomainUrl?: string;
  adminEmail?: string;
  adminUsername?: string;
  accessToken?: string;
  status?: string;
  registrationMode?: "trial_30d" | "paid_permanent";
  planTier?: string;
  billingCycle?: string;
  billingStatus?: string;
  paymentMethod?: string;
  paymentStatus?: string;
  paymentReference?: string | null;
  trialEndsAt?: string | null;
  licenseSignature?: string;
  receiptCode?: string;
}

export interface DirectGrnInput {
  storeSlug: string;
  warehouseId: string;
  vendorId: string;
  partId: string;
  unitCode: PackagingUnitCode;
  quantity: number;
  unitCost: number;
  invoiceRef: string;
  notes?: string;
}

export interface RegisterWorkshopClientInput {
  storeSlug: string;
  nameAr: string;
  nameEn?: string;
  contactPerson: string;
  phone: string;
  email?: string;
  cityAr: string;
  taxOrCrNumber?: string;
  pinCode: string;
  creditLimit?: number;
  openingBalance?: number;
  autoActivate?: boolean;
  skipServerPersist?: boolean;
  silent?: boolean;
  remoteId?: string;
  remoteCode?: string;
  remoteCoaCode?: string;
}

export interface ClientStatementRow {
  id: string;
  date: string;
  reference: string;
  kind: "opening" | "invoice" | "payment";
  descriptionAr: string;
  descriptionEn: string;
  debit: number;
  credit: number;
  runningBalance: number;
  itemsSummary?: string;
}

export interface ClientStatementSummary {
  openingBalance: number;
  totalDebits: number;
  totalCredits: number;
  balanceDue: number;
  creditLimit: number;
  availableCredit: number;
  rows: ClientStatementRow[];
}

export interface WorkshopPortalOrderLineInput {
  partId?: string;
  customPartName?: string;
  customOemOrSpec?: string;
  unitCode: PackagingUnitCode;
  quantity: number;
  note?: string;
}

export interface WorkshopPortalOrderInput {
  storeSlug: string;
  clientId?: string;
  customerName: string;
  customerPhone: string;
  customerCity: string;
  mode: "catalog" | "custom_rfq";
  categoryVertical: PartVertical;
  warehouseId: string;
  deliveryMode: "pickup" | "delivery";
  preferredWindow: string;
  notes: string;
  lines: WorkshopPortalOrderLineInput[];
  saveToRepeatBasket?: boolean;
}

export interface AddCoa6AccountInput {
  storeSlug: string;
  code: string;
  parentCode: string | null;
  generation: 1 | 2 | 3 | 4 | 5 | 6;
  nameAr: string;
  nameEn: string;
  category: GlAccountCategory;
  nature: "debit" | "credit";
  isPostable: boolean;
}

export interface CurrentAuthenticatedUser {
  userId: string;
  username?: string;
  email?: string;
  fullName?: string;
  actorId: string;
}

export interface CreateManualJournalInput {
  storeSlug: string;
  entryDate: string;
  currency: Currency;
  description: string;
  counterpartyType?: "client" | "vendor";
  counterpartyRef?: string;
  lines: Array<{
    accountId?: string;
    accountCode: string;
    debit: number;
    credit: number;
    description?: string;
  }>;
  mode: "draft" | "submit";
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
  currentUser: CurrentAuthenticatedUser | null;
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
  updatePartInline: (partId: string, patch: Partial<PartRecord>) => void;
  bulkImportPartsCsv: (storeSlug: string, warehouseId: string, rawCsv: string) => number;
  bulkImportStructuredParts: (input: BulkStructuredImportInput) => number;
  bulkSetPartPublishChannels: (
    storeSlug: string,
    partIds: string[],
    patch: Partial<IsolatedPublishChannels>
  ) => void;
  addWarehouse: (input: AddWarehouseInput) => void;
  toggleWarehouseActive: (warehouseId: string) => void;
  reconcileBucketPhysicalCount: (input: ReconcilePhysicalCountInput) => void;
  postDirectGrnReceipt: (input: DirectGrnInput) => void;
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
  markStoreNotificationRead: (storeSlug: string, notificationId: string) => void;
  archiveReadStoreNotifications: (storeSlug: string) => void;
  replaceStoreNotifications: (storeSlug: string, items: AppNotification[]) => void;
  createStore: (input: CreateStoreInput) => boolean;
  instantProvisionStore: (input: InstantProvisionStoreInput) => Promise<InstantProvisionResult>;
  toggleStoreActive: (storeSlug: string) => void;
  updatePlanDefinition: (planId: PlanTierId, patch: Partial<SaasPlanDefinition>) => void;
  activeClientByStore: Record<string, string | null>;
  getActiveWorkshopClient: (storeSlug?: string) => WorkshopClientAccount | null;
  loginWorkshopClient: (
    storeSlug: string,
    identifier: string,
    pinCode: string
  ) => WorkshopClientAccount | null;
  loginWorkshopClientDemo: (
    storeSlug: string,
    clientId: string
  ) => WorkshopClientAccount | null;
  logoutWorkshopClient: (storeSlug: string) => void;
  registerWorkshopClient: (input: RegisterWorkshopClientInput) => WorkshopClientAccount | null;
  updateWorkshopClient: (clientId: string, patch: Partial<WorkshopClientAccount>) => void;
  toggleClientRepeatPart: (clientId: string, partId: string) => void;
  computeClientStatement: (clientId: string) => ClientStatementSummary;
  placeWorkshopPortalOrder: (input: WorkshopPortalOrderInput) => OrderRecord | null;
  addCoa6Account: (input: AddCoa6AccountInput) => Promise<boolean>;
  createManualJournal: (input: CreateManualJournalInput) => Promise<JournalEntry>;
  submitManualJournal: (storeSlug: string, entryId: string) => Promise<JournalEntry>;
  approveManualJournal: (storeSlug: string, entryId: string) => Promise<JournalEntry>;
  rejectManualJournal: (storeSlug: string, entryId: string, reason: string) => Promise<JournalEntry>;
  reverseManualJournal: (
    storeSlug: string,
    entryId: string,
    entryDate: string,
    description?: string
  ) => Promise<JournalEntry>;
  createStoreBackupSnapshot: (
    storeSlug: string,
    kind?: "manual" | "pre_reset_safety"
  ) => BackupSnapshotMeta;
  controlledResetStore: (
    storeSlug: string,
    mode: "transactions_only" | "full_factory_reset"
  ) => void;
  exportSnapshotJson: () => string;
  importSnapshotJson: (rawJson: string) => boolean;
  resetSampleData: () => void;
  showToast: (msgAr: string, msgEn: string) => void;
  toasts: ToastMessage[];
  // Next-Gen Accent Themes & Lighten-Line Glow Controls (Surface-Scoped)
  accentTheme: AccentThemeId;
  setAccentTheme: (theme: AccentThemeId) => void;
  adminAccentTheme: AccentThemeId;
  setAdminAccentTheme: (theme: AccentThemeId) => void;
  platformAccentTheme: AccentThemeId;
  setPlatformAccentTheme: (theme: AccentThemeId) => void;
  setStoreAccentTheme: (
    storeSlug: string,
    theme: AccentThemeId,
    primaryColorHex?: string,
    secondaryColorHex?: string
  ) => void;
  cycleAccentTheme: () => void;
  glowIntensity: GlowIntensityId;
  setGlowIntensity: (level: GlowIntensityId) => void;
  // Platform Landing Studio & Global Config
  updatePlatformStudioConfig: (patch: Partial<PlatformStudioConfig>) => void;
  resetPlatformStudioConfig: () => void;
  // Universal Operational Drafts & Approvals Engine
  saveOperationalDraft: (input: {
    id?: string;
    scope: "platform" | "store";
    storeSlug?: string;
    module: OperationalModuleId;
    formKey: string;
    titleAr: string;
    titleEn: string;
    summary: string;
    formData: Record<string, unknown>;
  }) => OperationalDraftRecord;
  deleteOperationalDraft: (draftId: string) => void;
  submitOperationalApproval: (input: {
    draftId?: string;
    scope: "platform" | "store";
    storeSlug?: string;
    module: OperationalModuleId;
    titleAr: string;
    titleEn: string;
    impactSummary: string;
    actionType?: ApprovalActionType;
    actionPayload?: Record<string, unknown>;
  }) => OperationalApprovalRecord;
  decideOperationalApproval: (
    approvalId: string,
    decision: "approved" | "rejected" | "returned_to_draft",
    reviewerNote?: string
  ) => void;
  // Standalone Local IndexedDB & Offline Sync Engine
  localDbTelemetry: LocalDbTelemetry;
  setSimulatedOffline: (offline: boolean) => void;
  syncOfflineOutboxNow: () => Promise<void>;
  clearSyncedOutbox: () => Promise<void>;
  recordLocalOfflineOperation: (input: {
    operationType: string;
    module: string;
    storeSlug?: string;
    summaryAr: string;
    summaryEn: string;
    payload?: Record<string, unknown>;
  }) => Promise<void>;
  offlineArchModalOpen: boolean;
  setOfflineArchModalOpen: (open: boolean) => void;
  // Global Branded 12-Spoke Identity Processing Feedback Window
  globalProcessing: {
    open: boolean;
    status: "idle" | "loading" | "success" | "error";
    title: string;
    subtitle?: string;
    brandDomain?: string;
    brandName?: string;
    brandLogoUrl?: string;
    accentHex?: string;
    step?: number;
    totalSteps?: number;
  };
  triggerProcessingFeedback: (opts: {
    titleAr: string;
    titleEn: string;
    subtitle?: string;
    shellTarget?: ShellId;
    storeSlug?: string;
    durationMs?: number;
  }) => void;
  dismissProcessingFeedback: () => void;
  resolveLoginDestination: (
    payload: {
      access_token?: string;
      user?: Record<string, unknown> | null;
      memberships?: Array<Record<string, unknown>>;
    },
    preferredSlug?: string
  ) => { targetShell: "admin" | "workspace" | null; targetSlug: string };
}

const SpmpContext = createContext<SpmpContextValue | null>(null);

function parseHashToRoute(hash: string, validSlugs: string[]): { shell: ShellId; slug?: string } {
  const clean = hash.replace(/^#/, "").trim() || "/";
  const pickSlug = (raw: string | undefined) => normalizeStoreSlug(raw) || validSlugs[0];
  if (clean === "/" || clean === "") return { shell: "landing" };
  if (clean === "/login" || clean === "/signin") return { shell: "global_login" };
  if (clean.startsWith("/marketplace")) return { shell: "marketplace" };
  if (clean.startsWith("/hub/")) {
    return { shell: "hub", slug: pickSlug(clean.slice("/hub/".length).split("/")[0]) };
  }
  if (clean.startsWith("/login/")) {
    return { shell: "store_login", slug: pickSlug(clean.slice("/login/".length).split("/")[0]) };
  }
  if (clean.startsWith("/store/")) {
    return { shell: "storefront", slug: pickSlug(clean.slice("/store/".length).split("/")[0]) };
  }
  if (clean.startsWith("/s/")) {
    return { shell: "storefront", slug: pickSlug(clean.slice("/s/".length).split("/")[0]) };
  }
  if (clean.startsWith("/portal/")) {
    return { shell: "portal", slug: pickSlug(clean.slice("/portal/".length).split("/")[0]) };
  }
  if (clean.startsWith("/app/")) {
    return { shell: "workspace", slug: pickSlug(clean.slice("/app/".length).split("/")[0]) };
  }
  if (clean.startsWith("/app")) return { shell: "workspace" };
  if (clean.startsWith("/admin")) return { shell: "admin" };
  return { shell: "landing" };
}

function buildHashForRoute(shell: ShellId, slug: string): string {
  switch (shell) {
    case "landing":
      return "#/";
    case "global_login":
      return "#/login";
    case "marketplace":
      return "#/marketplace";
    case "hub":
      return `#/hub/${slug}`;
    case "store_login":
      return `#/login/${slug}`;
    case "storefront":
      return `#/store/${slug}`;
    case "portal":
      return `#/portal/${slug}`;
    case "workspace":
      return `#/app/${slug}`;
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

/**
 * Neutral stand-in returned as `activeStore` while no live store exists, so store-scoped screens
 * never dereference `undefined`. It is never added to `state.stores` and is inactive.
 */
const NO_STORE_PLACEHOLDER = {
  id: "",
  slug: "",
  nameAr: "",
  nameEn: "",
  taglineAr: "",
  taglineEn: "",
  cityAr: "",
  cityEn: "",
  phone: "",
  whatsapp: "",
  defaultCurrency: "YER",
  planTier: "starter",
  billingCycle: "monthly",
  billingStatus: "active",
  marketplaceOptIn: false,
  isActive: false,
  verifiedYear: new Date().getFullYear(),
  primaryVertical: "auto_vehicle",
} as unknown as StoreRecord;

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
          const fallback = createInitialSpmpState();
          const upgradedStores = parsed.stores.map((st) => {
            const seedMatch = fallback.stores.find((f) => f.slug === st.slug);
            const resolvedTheme = st.accentTheme
              ? normalizeIdentityTheme(st.accentTheme, seedMatch?.accentTheme || "emerald", st.primaryColor)
              : seedMatch?.accentTheme || normalizeIdentityTheme(undefined, "emerald", st.primaryColor);
            const themeMeta = getIdentityThemeMeta(resolvedTheme);
            return {
              ...st,
              accentTheme: resolvedTheme,
              primaryColor: st.primaryColor || seedMatch?.primaryColor || themeMeta.primaryHex,
              secondaryColor: st.secondaryColor || seedMatch?.secondaryColor || themeMeta.secondaryHex,
              logoUrl:
                st.logoUrl && st.logoUrl !== "/static/logo.png"
                  ? st.logoUrl
                  : storeBrandAssetUrl(st.slug, "logo.svg"),
              faviconUrl: st.faviconUrl || storeBrandAssetUrl(st.slug, "favicon.svg"),
            };
          });
          return {
            ...fallback,
            ...parsed,
            stores: upgradedStores,
            workshopClients: Array.isArray(parsed.workshopClients)
              ? parsed.workshopClients
              : fallback.workshopClients,
            coa6Nodes: Array.isArray(parsed.coa6Nodes) ? parsed.coa6Nodes : fallback.coa6Nodes,
            backupSnapshots: Array.isArray(parsed.backupSnapshots)
              ? parsed.backupSnapshots
              : fallback.backupSnapshots,
            platformConfig: parsed.platformConfig
              ? { ...DEFAULT_PLATFORM_STUDIO_CONFIG, ...parsed.platformConfig }
              : { ...DEFAULT_PLATFORM_STUDIO_CONFIG },
            operationalDrafts: Array.isArray(parsed.operationalDrafts)
              ? parsed.operationalDrafts
              : fallback.operationalDrafts,
            operationalApprovals: Array.isArray(parsed.operationalApprovals)
              ? parsed.operationalApprovals
              : fallback.operationalApprovals,
          };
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
    return "dark";
  });

  const [platformAccentTheme, setAccentThemeState] = useState<AccentThemeId>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_PREFS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (isAccentThemeId(p.accentTheme)) {
          return p.accentTheme;
        }
      }
    } catch {
      // ignore
    }
    return normalizeIdentityTheme(state.platformConfig?.defaultAccentTheme, "emerald");
  });

  const [glowIntensity, setGlowIntensityState] = useState<GlowIntensityId>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_PREFS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (["subtle", "balanced", "dynamic", "off"].includes(p.glowIntensity)) {
          return p.glowIntensity as GlowIntensityId;
        }
      }
    } catch {
      // ignore
    }
    return state.platformConfig?.defaultGlowIntensity || "balanced";
  });

  const [highContrast, setHighContrastState] = useState<boolean>(false);
  const [offlineArchModalOpen, setOfflineArchModalOpen] = useState<boolean>(false);

  // Local IndexedDB & Offline Outbox Sync State
  const [isBrowserOnline, setIsBrowserOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [simulatedOffline, setSimulatedOfflineState] = useState<boolean>(() =>
    getInitialSimulatedOffline()
  );
  const [isSyncingLocalDb, setIsSyncingLocalDb] = useState<boolean>(false);
  const [outboxList, setOutboxList] = useState<LocalOutboxMutation[]>([]);
  const [snapshotMeta, setSnapshotMeta] = useState<{ bytes: number; savedAt: string | null }>({
    bytes: 0,
    savedAt: null,
  });
  const [serverSyncMeta, setServerSyncMeta] = useState<{
    lastSyncedAt: string | null;
    vectorClock: number;
  }>({ lastSyncedAt: null, vectorClock: 1 });

  const validSlugs = useMemo(() => state.stores.map((s) => s.slug), [state.stores]);

  const routeFromLocation = (slugs: string[]) => {
    const hash = window.location.hash;
    if (hash.startsWith("#/")) return parseHashToRoute(hash.slice(1), slugs);
    if (hash === "#landing" || hash === "#/") return { shell: "landing" as ShellId };
    const params = new URLSearchParams(window.location.search || "");
    const queryStore = (params.get("store") || "").trim().toLowerCase();
    if (queryStore && slugs.includes(queryStore) && window.location.pathname === "/") {
      return { shell: "hub" as ShellId, slug: queryStore };
    }
    if (window.location.pathname === "/") {
      const subSlug = extractStoreSlugFromLocation();
      const surface = document.documentElement.dataset.initialSection || document.body.dataset.surface;
      if (
        [
          "landing",
          "marketplace",
          "hub",
          "store_login",
          "storefront",
          "portal",
          "workspace",
          "admin",
        ].includes(surface || "")
      ) {
        return {
          shell: surface as ShellId,
          slug: normalizeStoreSlug(document.documentElement.dataset.initialTenant) || subSlug || undefined,
        };
      }
      if (subSlug) {
        return { shell: "storefront" as ShellId, slug: subSlug };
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
    initialRoute.slug || state.stores[0]?.slug || ""
  );

  const [workspaceLocked, setWorkspaceLocked] = useState<boolean>(
    initialRoute.shell === "workspace" && !getAuthToken()
  );
  const [activeStaffRole, setActiveStaffRole] = useState<StaffRoleId>("store_admin");
  const [currentUser, setCurrentUser] = useState<CurrentAuthenticatedUser | null>(null);
  const [adminLocked, setAdminLocked] = useState<boolean>(
    initialRoute.shell === "admin" && !getAuthToken()
  );

  const [activeClientByStore, setActiveClientByStore] = useState<Record<string, string | null>>(
    () => ({})
  );

  const stateRef = React.useRef(state);
  stateRef.current = state;
  const activeShellRef = React.useRef(activeShell);
  activeShellRef.current = activeShell;
  const activeStoreSlugRef = React.useRef(activeStoreSlug);
  activeStoreSlugRef.current = activeStoreSlug;

  // Sync current authenticated user, reload live state on token change, and surface API errors.
  useEffect(() => {
    let active = true;
    const syncAuthProfile = async () => {
      const tok = getAuthToken();
      if (!tok || tok.startsWith("spmp_portal_")) {
        if (active) setCurrentUser(null);
        return;
      }
      try {
        const res = await fetch("/api/v1/auth/me", {
          headers: { Authorization: `Bearer ${tok}`, "X-API-Key": tok },
        });
        if (!res.ok) return;
        const me = (await res.json()) as Record<string, unknown>;
        if (!active) return;
        if (me.authenticated && me.user_id) {
          const username = typeof me.username === "string" && me.username ? me.username : undefined;
          const email = typeof me.email === "string" && me.email ? me.email : undefined;
          const fullName = typeof me.full_name === "string" && me.full_name ? me.full_name : undefined;
          const userId = String(me.user_id);
          setCurrentUser({
            userId,
            username,
            email,
            fullName,
            actorId: username || email || userId,
          });
        } else {
          setCurrentUser(null);
          if (getAuthTokenKind() === "session") {
            clearAuthToken();
          }
        }
      } catch {
        // Ignore transient network errors during session probe
      }
    };

    void syncAuthProfile();
    const onApiError = (ev: Event) => {
      const detail = (ev as CustomEvent<{ status?: number; message?: string }>).detail;
      const msg = detail?.message || "Server rejected financial operation";
      showToast(`تعذر تنفيذ العملية: ${msg}`, msg);
    };
    window.addEventListener("spmp-api-error", onApiError);

    const unsub = subscribeAuthToken(() => {
      const nextTok = getAuthToken();
      if (!nextTok) {
        setWorkspaceLocked(true);
        setAdminLocked(true);
        setCurrentUser(null);
      } else if (!nextTok.startsWith("spmp_portal_")) {
        void syncAuthProfile();
        const shellNow = activeShellRef.current;
        const onStaffSurface =
          shellNow === "workspace" || shellNow === "admin" || isStaffOrAdminSurface();
        if (onStaffSurface) {
          const slugNow = normalizeStoreSlug(activeStoreSlugRef.current) || extractStoreSlugFromLocation();
          void loadLiveState(stateRef.current, {
            allowStaffEndpoints: true,
            targetStoreSlug: shellNow === "workspace" ? slugNow || undefined : undefined,
          }).then((liveState) => {
            if (!active) return;
            setState((prev) => {
              const currentSlug = normalizeStoreSlug(activeStoreSlugRef.current) || extractStoreSlugFromLocation();
              const prevActive = currentSlug ? prev.stores.find((s) => s.slug === currentSlug) : undefined;
              if (prevActive && !liveState.stores.some((s) => s.slug === currentSlug)) {
                return { ...liveState, stores: [prevActive, ...liveState.stores] };
              }
              return liveState;
            });
          }).catch(() => undefined);
        }
      }
    });

    return () => {
      active = false;
      window.removeEventListener("spmp-api-error", onApiError);
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [cart, setCart] = useState<CartItem[]>(() =>
    isDemoDataEnabled() ? [{ partId: "pt-toy-pad", storeSlug: "sanaa-auto-parts", quantity: 1 }] : []
  );
  const [cartDrawerOpen, setCartDrawerOpen] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [globalProcessing, setGlobalProcessing] = useState<SpmpContextValue["globalProcessing"]>({
    open: false,
    status: "idle",
    title: "",
  });
  const processingTimerRef = React.useRef<number | null>(null);
  const staffSyncKeyRef = React.useRef<string>("");

  useEffect(() => {
    let active = true;
    const staffSurfaceOnBoot =
      initialRoute.shell === "workspace" || initialRoute.shell === "admin" || isStaffOrAdminSurface();
    const bootSlug = normalizeStoreSlug(initialRoute.slug) || extractStoreSlugFromLocation();
    if (staffSurfaceOnBoot && getAuthToken()) {
      staffSyncKeyRef.current = `${initialRoute.shell}:${bootSlug}`;
    }
    void loadLiveState(state, {
      allowStaffEndpoints: staffSurfaceOnBoot,
      targetStoreSlug: initialRoute.shell === "workspace" ? bootSlug || undefined : undefined,
    }).then((liveState) => {
      if (!active) return;
      setState((prev) => {
        const currentSlug = normalizeStoreSlug(activeStoreSlugRef.current) || extractStoreSlugFromLocation();
        const prevActive = currentSlug ? prev.stores.find((s) => s.slug === currentSlug) : undefined;
        if (prevActive && !liveState.stores.some((s) => s.slug === currentSlug)) {
          return { ...liveState, stores: [prevActive, ...liveState.stores] };
        }
        return liveState;
      });
      const route = routeFromLocation(liveState.stores.map((store) => store.slug));
      setActiveShell(route.shell);
      if (route.slug) setActiveStoreSlugState(route.slug);
    });
    return () => { active = false; };
    // Load server state once; later user edits remain optimistic local UI state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reload store staff telemetry only when entering a staff workspace or admin surface with a staff token.
  useEffect(() => {
    const tok = getAuthToken();
    if (!tok || tok.startsWith("spmp_portal_")) return;
    if (activeShell !== "workspace" && activeShell !== "admin") return;
    const cleanSlug = normalizeStoreSlug(activeStoreSlug) || extractStoreSlugFromLocation();
    const key = `${activeShell}:${cleanSlug}`;
    if (staffSyncKeyRef.current === key) return;
    staffSyncKeyRef.current = key;
    let active = true;
    void loadLiveState(stateRef.current, {
      allowStaffEndpoints: true,
      targetStoreSlug: activeShell === "workspace" ? cleanSlug || undefined : undefined,
    }).then((liveState) => {
      if (!active) return;
      setState((prev) => {
        const prevActive = cleanSlug ? prev.stores.find((s) => s.slug === cleanSlug) : undefined;
        if (prevActive && !liveState.stores.some((s) => s.slug === cleanSlug)) {
          return { ...liveState, stores: [prevActive, ...liveState.stores] };
        }
        return liveState;
      });
    }).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeShell, activeStoreSlug]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
    void saveSnapshotToIndexedDb(state).then((res) => {
      setSnapshotMeta({ bytes: res.bytes, savedAt: res.savedAt });
    });
  }, [state]);

  // Hydrate IndexedDB outbox + browser online/offline listeners
  useEffect(() => {
    void listOfflineOutboxMutations().then((rows) => setOutboxList(rows));
    // If localStorage had nothing on cold boot, also check IndexedDB snapshot
    if (isDemoDataEnabled() && !localStorage.getItem(STORAGE_STATE_KEY)) {
      void loadSnapshotFromIndexedDb<SpmpSeedState>().then((snap) => {
        if (snap && Array.isArray(snap.stores) && Array.isArray(snap.parts)) {
          const fallback = createInitialSpmpState();
          setState({
            ...fallback,
            ...snap,
            platformConfig: snap.platformConfig
              ? { ...DEFAULT_PLATFORM_STUDIO_CONFIG, ...snap.platformConfig }
              : fallback.platformConfig,
            operationalDrafts: Array.isArray(snap.operationalDrafts)
              ? snap.operationalDrafts
              : fallback.operationalDrafts,
            operationalApprovals: Array.isArray(snap.operationalApprovals)
              ? snap.operationalApprovals
              : fallback.operationalApprovals,
          });
        }
      });
    }
    const onUp = () => setIsBrowserOnline(true);
    const onDown = () => setIsBrowserOnline(false);
    window.addEventListener("online", onUp);
    window.addEventListener("offline", onDown);
    return () => {
      window.removeEventListener("online", onUp);
      window.removeEventListener("offline", onDown);
    };
  }, []);

  const adminAccentTheme: AccentThemeId = normalizeIdentityTheme(
    state.platformConfig?.adminAccentTheme,
    "amber"
  );

  const isStoreSurfaceShell =
    activeShell === "hub" ||
    activeShell === "storefront" ||
    activeShell === "portal" ||
    activeShell === "store_login" ||
    activeShell === "workspace";

  const currentStoreForTheme = useMemo(
    () => state.stores.find((s) => s.slug === activeStoreSlug) || state.stores[0],
    [state.stores, activeStoreSlug]
  );

  const accentTheme: AccentThemeId = useMemo(() => {
    if (activeShell === "admin") {
      return adminAccentTheme;
    }
    if (isStoreSurfaceShell && currentStoreForTheme) {
      return normalizeIdentityTheme(
        currentStoreForTheme.accentTheme,
        "emerald",
        currentStoreForTheme.primaryColor
      );
    }
    return platformAccentTheme;
  }, [activeShell, adminAccentTheme, isStoreSurfaceShell, currentStoreForTheme, platformAccentTheme]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_PREFS_KEY,
        JSON.stringify({ lang, theme, accentTheme: platformAccentTheme, glowIntensity })
      );
    } catch {
      // ignore
    }
    const root = document.documentElement;
    const scopeAttr =
      activeShell === "admin" ? "admin" : isStoreSurfaceShell ? "store" : "platform";
    root.setAttribute("lang", lang);
    root.setAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    root.setAttribute("data-surface-scope", scopeAttr);
    root.setAttribute("data-accent", accentTheme);
    root.setAttribute("data-glow", glowIntensity);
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
  }, [
    lang,
    theme,
    accentTheme,
    platformAccentTheme,
    activeShell,
    isStoreSurfaceShell,
    glowIntensity,
    highContrast,
  ]);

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

  const guardStoreMutation = (storeSlug: string, effectiveDateIso?: string): boolean => {
    const store = state.stores.find((s) => s.slug === storeSlug);
    if (store && (!store.isActive || store.billingStatus === "suspended")) {
      showToast(
        "المتجر مقفول حالياً أو اشتراكه موقوف — العمليات المالية والمخزنية للقراءة فقط",
        "Store is write-locked or suspended — mutations are disabled"
      );
      return false;
    }
    const txDate = (effectiveDateIso || new Date().toISOString()).slice(0, 10);
    if (store?.fiscalLockDate && txDate <= store.fiscalLockDate) {
      showToast(
        `الفترة المحاسبية مغلقة حتى تاريخ ${store.fiscalLockDate}`,
        `Fiscal accounting period is locked through ${store.fiscalLockDate}`
      );
      return false;
    }
    return true;
  };

  const currentActorLabel = () => labelStaffRole("ar", activeStaffRole);

  const dismissProcessingFeedback = () => {
    if (processingTimerRef.current) {
      window.clearInterval(processingTimerRef.current);
      processingTimerRef.current = null;
    }
    setGlobalProcessing((prev) => ({ ...prev, open: false, status: "idle" }));
  };

  const triggerProcessingFeedback = (opts: {
    titleAr: string;
    titleEn: string;
    subtitle?: string;
    shellTarget?: ShellId;
    storeSlug?: string;
    durationMs?: number;
  }) => {
    if (typeof window === "undefined") return;
    if (processingTimerRef.current) {
      window.clearInterval(processingTimerRef.current);
      processingTimerRef.current = null;
    }
    const targetShell = opts.shellTarget || activeShell;
    const isTargetStore =
      targetShell === "hub" ||
      targetShell === "storefront" ||
      targetShell === "portal" ||
      targetShell === "store_login" ||
      targetShell === "workspace";
    const targetStoreObj = opts.storeSlug
      ? state.stores.find((s) => s.slug === opts.storeSlug)
      : isTargetStore
        ? state.stores.find((s) => s.slug === activeStoreSlug)
        : undefined;

    const resolvedThemeId =
      targetShell === "admin"
        ? adminAccentTheme
        : targetStoreObj
          ? normalizeIdentityTheme(
            targetStoreObj.accentTheme,
            "emerald",
            targetStoreObj.primaryColor
          )
          : platformAccentTheme;
    const themeMeta = getIdentityThemeMeta(resolvedThemeId);

    const brandDomain =
      targetShell === "admin"
        ? "admin.spareparts-ye.online"
        : targetStoreObj
          ? `${targetStoreObj.slug}.spareparts-ye.online`
          : "spareparts-ye.online";
    const brandLogoUrl = targetStoreObj
      ? targetStoreObj.faviconDataUrl ||
      targetStoreObj.logoDataUrl ||
      targetStoreObj.faviconUrl ||
      targetStoreObj.logoUrl ||
      storeBrandAssetUrl(targetStoreObj.slug, "favicon.svg")
      : state.platformConfig?.platformFaviconUrl ||
      state.platformConfig?.platformLogoUrl ||
      "/api/v1/brand/platform/favicon.svg";
    const brandName = targetStoreObj
      ? tr(lang, targetStoreObj.nameAr, targetStoreObj.nameEn)
      : tr(
        lang,
        state.platformConfig?.platformBrandAr || "SPMP",
        state.platformConfig?.platformBrandEn || "SPMP"
      );

    const totalSteps = 12;
    const totalDuration = Math.max(220, Math.min(900, opts.durationMs ?? 380));
    const stepInterval = Math.max(18, Math.round(totalDuration / totalSteps));
    const displayTitle = lang === "ar" ? opts.titleAr : opts.titleEn;
    const displaySub =
      opts.subtitle ?? (lang === "ar" ? opts.titleEn : "Loading...");

    let currentStep = 2;
    setGlobalProcessing({
      open: true,
      status: "loading",
      title: displayTitle,
      subtitle: displaySub,
      brandDomain,
      brandName,
      brandLogoUrl,
      accentHex: targetStoreObj?.primaryColor || themeMeta.accentHex,
      step: currentStep,
      totalSteps,
    });

    processingTimerRef.current = window.setInterval(() => {
      currentStep += 2;
      if (currentStep >= totalSteps) {
        if (processingTimerRef.current) {
          window.clearInterval(processingTimerRef.current);
          processingTimerRef.current = null;
        }
        setGlobalProcessing((prev) => ({ ...prev, step: totalSteps }));
        window.setTimeout(() => {
          setGlobalProcessing((prev) => ({ ...prev, open: false, status: "idle" }));
        }, 85);
      } else {
        setGlobalProcessing((prev) => ({ ...prev, step: currentStep }));
      }
    }, stepInterval);
  };

  const navigateTo = (shell: ShellId, storeSlug?: string) => {
    const targetSlug = storeSlug || activeStoreSlug;
    if (shell === activeShell && targetSlug === activeStoreSlug) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    if (!acquireSingleFlightLock(`nav:${shell}:${targetSlug}`, 280)) {
      return;
    }
    triggerProcessingFeedback({
      titleAr: "جارٍ الانتقال...",
      titleEn: "Loading...",
      subtitle: "Loading...",
      shellTarget: shell,
      storeSlug: targetSlug,
      durationMs: 360,
    });
    if (storeSlug) {
      setActiveStoreSlugState(storeSlug);
    }
    setActiveShell(shell);
    if (shell === "workspace") setWorkspaceLocked(!getAuthToken());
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
    if (
      activeShell === "storefront" ||
      activeShell === "portal" ||
      activeShell === "hub" ||
      activeShell === "store_login" ||
      activeShell === "workspace"
    ) {
      const targetHash = buildHashForRoute(activeShell, slug);
      if (window.location.hash.startsWith("#/")) {
        if (window.location.hash !== targetHash) window.history.replaceState(null, "", targetHash);
      } else {
        const targetPath = targetHash.slice(1);
        if (window.location.pathname !== targetPath) window.history.replaceState(null, "", targetPath);
      }
    }
  };

  const resolveLoginDestination = (
    payload: {
      access_token?: string;
      user?: Record<string, unknown> | null;
      memberships?: Array<Record<string, unknown>>;
    },
    preferredSlug?: string
  ): { targetShell: "admin" | "workspace" | null; targetSlug: string } => {
    const activeMemberships = (Array.isArray(payload.memberships) ? payload.memberships : []).filter(
      (m) => m && m.is_active !== false && typeof m.slug === "string" && String(m.slug).trim()
    );

    if (activeMemberships.length > 0) {
      setState((prev) => {
        const missing: StoreRecord[] = [];
        for (const m of activeMemberships) {
          const slug = normalizeStoreSlug(String(m.slug || ""));
          if (!slug || prev.stores.some((s) => s.slug === slug) || missing.some((s) => s.slug === slug)) {
            continue;
          }
          const storeName = String(m.name || slug).trim() || slug;
          const storeNameEn = String(m.name_en || storeName).trim() || slug;
          missing.push({
            id: String(m.store_id || m.tenant_id || `st-${slug}`),
            slug,
            nameAr: storeName,
            nameEn: storeNameEn,
            taglineAr: "",
            taglineEn: "",
            cityAr: "صنعاء",
            cityEn: "Sana'a",
            phone: "",
            whatsapp: "",
            logoUrl: storeBrandAssetUrl(slug, "logo.svg"),
            faviconUrl: storeBrandAssetUrl(slug, "favicon.svg"),
            defaultCurrency: "YER",
            planTier: "free",
            billingCycle: "free",
            billingStatus: "active",
            marketplaceOptIn: true,
            isActive: true,
            verifiedYear: new Date().getFullYear(),
            primaryVertical: "auto_vehicle",
          });
        }
        return missing.length ? { ...prev, stores: [...missing, ...prev.stores] } : prev;
      });
    }

    const platformRole = String((payload.user || {})?.platform_role || "").toUpperCase();
    const isPlatformAdmin = ["SUPER_ADMIN", "PLATFORM_ADMIN", "OPS_SUPPORT"].includes(platformRole);
    const cleanPreferred = normalizeStoreSlug(preferredSlug);
    const memberSlugs = activeMemberships
      .map((m) => normalizeStoreSlug(String(m.slug || "")))
      .filter(Boolean);

    if (!cleanPreferred && isPlatformAdmin && memberSlugs.length === 0) {
      setAdminLocked(false);
      navigateTo("admin");
      return { targetShell: "admin", targetSlug: "" };
    }

    let targetSlug = "";
    if (cleanPreferred && (memberSlugs.includes(cleanPreferred) || isPlatformAdmin)) {
      targetSlug = cleanPreferred;
    } else if (memberSlugs.length > 0) {
      targetSlug = memberSlugs[0];
    } else if (isPlatformAdmin) {
      setAdminLocked(false);
      navigateTo("admin");
      return { targetShell: "admin", targetSlug: "" };
    } else {
      return { targetShell: null, targetSlug: "" };
    }

    const matchedMembership = activeMemberships.find(
      (m) => normalizeStoreSlug(String(m.slug || "")) === targetSlug
    );
    const roleCode = String(matchedMembership?.role_code || "").toUpperCase();
    const roleMap: Record<string, StaffRoleId> = {
      STORE_OWNER: "store_admin",
      STORE_MANAGER: "store_admin",
      ACCOUNTANT: "accountant",
      WAREHOUSE_KEEPER: "warehouse_operator",
      DISPATCH_COORDINATOR: "dispatch_coordinator",
      PROCUREMENT_OFFICER: "purchasing_officer",
      SALES_AGENT: "sales_reviewer",
      AUDITOR: "auditor_readonly",
      READ_ONLY: "auditor_readonly",
    };
    if (roleCode && roleMap[roleCode]) {
      setActiveStaffRole(roleMap[roleCode]);
    } else if (isPlatformAdmin) {
      setActiveStaffRole("store_admin");
    }

    setActiveStoreSlugState(targetSlug);
    setWorkspaceLocked(false);
    navigateTo("workspace", targetSlug);
    return { targetShell: "workspace", targetSlug };
  };

  const activeStore = useMemo(() => {
    const requestedSlug = normalizeStoreSlug(activeStoreSlug);
    if (requestedSlug) {
      const matched = state.stores.find((s) => s.slug === requestedSlug);
      if (matched) return matched;
      return {
        ...NO_STORE_PLACEHOLDER,
        id: requestedSlug,
        slug: requestedSlug,
        nameAr: requestedSlug,
        nameEn: requestedSlug,
        isActive: true,
      };
    }
    const firstStore = state.stores[0];
    if (firstStore) return firstStore;
    const fallbackSlug = extractStoreSlugFromLocation();
    return fallbackSlug ? { ...NO_STORE_PLACEHOLDER, slug: fallbackSlug } : NO_STORE_PLACEHOLDER;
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

    const orderSig = fastFingerprintHash(
      `${input.storeSlug}|${input.customerPhone}|${storeCart.map((c) => `${c.partId}:${c.quantity}`).join(",")}`
    );
    if (!acquireSingleFlightLock(`order:cart:${orderSig}`, 1500)) {
      return null;
    }

    // Atomic concurrent stock availability check (prevents overselling when 1,000 buyers race on scarce SKUs)
    for (const item of storeCart) {
      const totals = getPartStockTotals(item.partId);
      const part = state.parts.find((p) => p.id === item.partId);
      if (part && totals.onHand > 0 && item.quantity > totals.available) {
        showToast(
          `الكمية المطلوبة للصنف ${part.sku} تتجاوز المتاح حالياً (${totals.available}) بسبب طلبات متزامنة`,
          `Requested quantity for ${part.sku} exceeds real-time available stock (${totals.available})`
        );
        return null;
      }
    }

    triggerProcessingFeedback({
      titleAr: "جارٍ تثبيت وحجز الطلب...",
      titleEn: "Reserving Stock & Placing Order...",
      storeSlug: input.storeSlug,
      durationMs: 420,
    });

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
      qrVerifyCode: buildDocumentQrCode("INV", input.storeSlug, orderNumber),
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
      items: storeCart.map((item) => {
        const part = state.parts.find((p) => p.id === item.partId);
        return {
          part_id: item.partId,
          quantity: item.quantity,
          unit_label: part?.unitLabelEn || undefined,
        };
      }),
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
    }).catch((err) => {
      showToast(
        `تعذر تثبيت الطلب على الخادم: ${err instanceof Error ? err.message : "خطأ"}`,
        `Order persistence failed: ${err instanceof Error ? err.message : "error"}`
      );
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
    const estCost = input.unitCost ?? 0;
    const wholesalePrice = Math.round(input.unitPrice * 0.9 * 100) / 100;
    const packFactor = Math.max(2, input.packSize || 4);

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
          packSize: packFactor,
          currency: input.currency,
          unitPrice: input.unitPrice,
          wholesalePrice,
          unitCost: estCost,
          minReorderQty: 8,
          maxStockQty: 60,
          unitOptions: [
            {
              code: "piece",
              labelAr: input.unitLabelAr.trim() || "حبة / قطعة",
              labelEn: input.unitLabelEn.trim() || "Piece",
              factor: 1,
              unitPrice: input.unitPrice,
            },
            {
              code: "set",
              labelAr: `طقم (${packFactor})`,
              labelEn: `Set (${packFactor})`,
              factor: packFactor,
              unitPrice: Math.round(wholesalePrice * packFactor * 100) / 100,
            },
            {
              code: "box",
              labelAr: `كرتون جملة (${packFactor * 3})`,
              labelEn: `Box (${packFactor * 3})`,
              factor: packFactor * 3,
              unitPrice: Math.round(input.unitPrice * 0.85 * packFactor * 3 * 100) / 100,
            },
          ],
          warrantyAr: input.warrantyAr.trim() || "ضمان مطابقة المواصفات",
          warrantyEn: input.warrantyEn.trim() || "Standard fitment warranty",
          schematic: input.schematic,
          customImageUrl: input.customImageUrl,
          mediaGallery: input.mediaGallery,
          shortVideoUrl: input.shortVideoUrl,
          videoPosterUrl: input.videoPosterUrl,
          videoDurationSec: input.videoDurationSec,
          fitments,
          kvaMin: input.kvaRating,
          kvaMax: input.kvaRating,
          binLocation: input.binLocation?.trim() || "A-01-R1",
          portalPublishStatus:
            input.publishInClientPortal === false ? "hidden" : "published",
          isPublished: Boolean(
            (input.publishInClientPortal ?? true) ||
            (input.publishInStoreMarketplace ?? true) ||
            Boolean(input.publishInPlatformMarketplace)
          ),
          publishInClientPortal: input.publishInClientPortal ?? true,
          publishInStoreMarketplace: input.publishInStoreMarketplace ?? true,
          publishInPlatformMarketplace: Boolean(input.publishInPlatformMarketplace),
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
          binLocation: input.binLocation?.trim() || "A-01-R1",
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
          notes: `Initial stock: ${input.initialOnHand} in ${wh?.code || "WH"} · Platform Marketplace: ${input.publishInPlatformMarketplace ? "Yes" : "Store Only"
            }`,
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
      image_url: input.customImageUrl && !input.customImageUrl.startsWith("data:") ? input.customImageUrl : undefined,
      media_gallery: input.mediaGallery?.filter((m) => !m.url.startsWith("data:") && !m.url.startsWith("blob:")),
      short_video_url: input.shortVideoUrl && !input.shortVideoUrl.startsWith("blob:") ? input.shortVideoUrl : undefined,
      video_poster_url: input.videoPosterUrl,
      video_duration_sec: input.videoDurationSec,
      publish_in_platform_marketplace: Boolean(input.publishInPlatformMarketplace),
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
    }).catch(() => undefined);

    showToast(
      input.publishInPlatformMarketplace
        ? `تم حفظ الصنف ${input.sku.toUpperCase()} ونشره في المتجر وسوق المنصة`
        : `تم حفظ الصنف ${input.sku.toUpperCase()} في كتالوج المتجر`,
      input.publishInPlatformMarketplace
        ? `Saved ${input.sku.toUpperCase()} to store catalog & platform marketplace`
        : `Saved ${input.sku.toUpperCase()} to store catalog`
    );
  };

  const submitRfq = (input: SubmitRfqInput) => {
    const rfqSig = fastFingerprintHash(
      `${input.storeSlug}|${input.customerPhone}|${input.partName}|${input.skuOrOem}|${input.quantity}`
    );
    if (!acquireSingleFlightLock(`rfq:submit:${rfqSig}`, 1500)) {
      return;
    }
    triggerProcessingFeedback({
      titleAr: "جارٍ إرسال طلب التسعير...",
      titleEn: "Submitting RFQ...",
      storeSlug: input.storeSlug,
      durationMs: 380,
    });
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
          qrVerifyCode: buildDocumentQrCode("QTE", input.storeSlug, rfqNumber),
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
          detailAr: `${input.customerName} يطلب تسعير ${input.partName} (${input.skuOrOem || "بدون رقم"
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
    }).catch(() => undefined);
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
    }, targetRfq.storeSlug).catch(() => undefined);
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
    }, orderForMessage.storeSlug).catch(() => undefined);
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
    if (!guardStoreMutation(order.storeSlug)) return;

    const ts = nowFormatted();
    const wh = state.warehouses.find((w) => w.id === order.warehouseId);

    if (nextStatus !== "staged") {
      void persistLiveAction(`/api/v1/orders/${encodeURIComponent(orderId)}/status`, "PATCH", { status: nextStatus }, order.storeSlug).catch(() => undefined);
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
        const unitCost = partObj?.unitCost ?? 0;
        const unitFactor = Math.max(1, item.unitFactor ?? 1);
        const baseOrderQty = item.quantity * unitFactor;
        const basePickedQty = (item.pickedQuantity ?? item.quantity) * unitFactor;

        let dHand = 0;
        let dRes = 0;
        let dStg = 0;
        let mvType: "reserve" | "stage" | "fulfill" | "release" = "reserve";

        if (order.status === "submitted" && nextStatus === "confirmed") {
          dRes = baseOrderQty;
          bucket.reserved += baseOrderQty;
          mvType = "reserve";
        } else if (order.status === "confirmed" && nextStatus === "staged") {
          const moveQty = Math.min(bucket.reserved, baseOrderQty);
          dRes = -moveQty;
          dStg = baseOrderQty;
          bucket.reserved = Math.max(0, bucket.reserved - moveQty);
          bucket.staged += baseOrderQty;
          mvType = "stage";
        } else if (
          (order.status === "staged" || order.status === "confirmed") &&
          nextStatus === "fulfilled"
        ) {
          const effQty = basePickedQty;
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
            const resRel = Math.min(bucket.reserved, baseOrderQty);
            dRes = -resRel;
            bucket.reserved = Math.max(0, bucket.reserved - resRel);
          } else if (order.status === "staged") {
            const stgRel = Math.min(bucket.staged, basePickedQty);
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
              accountCode: "112100",
              accountNameAr: "حساب مراقبة ذمم العملاء (AR Control)",
              accountNameEn: "Accounts receivable control",
              debit: order.totalAmount,
              credit: 0,
            },
            {
              accountCode: "411111",
              accountNameAr: "إيرادات مبيعات قطع الغيار",
              accountNameEn: "Spare parts sales revenue",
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
              accountCode: "511111",
              accountNameAr: "تكلفة البضاعة المباعة (COGS)",
              accountNameEn: "Cost of goods sold",
              debit: totalCogs,
              credit: 0,
            },
            {
              accountCode: "114100",
              accountNameAr: "حساب مراقبة المخزون السلعي (Inventory Control)",
              accountNameEn: "Merchandise inventory control",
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
    const paySig = fastFingerprintHash(
      `${input.storeSlug}|${input.scope}|${input.transferReference}|${input.amount}`
    );
    if (!acquireSingleFlightLock(`pay:proof:${paySig}`, 1800)) {
      return;
    }
    triggerProcessingFeedback({
      titleAr: "جارٍ توثيق إشعار السداد...",
      titleEn: "Verifying Payment Proof...",
      storeSlug: input.storeSlug,
      durationMs: 400,
    });
    const ts = nowFormatted();
    const prefix = input.scope === "buyer_order" ? "PAY-ORD" : "SUB-SAAS";
    const referenceCode = `${prefix}-${Math.floor(500 + Math.random() * 490)}`;

    setState((prev) => ({
      ...prev,
      paymentProofs: [
        {
          id: `pp-${Date.now()}`,
          referenceCode,
          qrVerifyCode: buildDocumentQrCode("RCP", input.storeSlug, referenceCode),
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
          detailEn: `${input.payerName} submitted transfer ref ${input.transferReference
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
      }, input.storeSlug).catch(() => undefined);
    } else {
      const linkedOrder = state.orders.find((order) => order.orderNumber === input.orderNumber);
      const portalToken = linkedOrder ? sessionStorage.getItem(`spmp_order_token_${linkedOrder.id}`) : null;
      if (linkedOrder && portalToken) {
        void persistLiveAction(`/api/v1/public/portal/orders/${encodeURIComponent(linkedOrder.id)}/payments`, "POST", {
          amount: input.amount, currency: input.currency, payment_method: input.method,
          transaction_ref: input.transferReference.trim(), notes: input.notes.trim(),
        }, input.storeSlug, { "X-Portal-Access-Token": portalToken }).catch(() => undefined);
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
    if (proof.scope === "buyer_order" && !guardStoreMutation(proof.storeSlug)) return;

    const ts = nowFormatted();
    const treasuryGl = paymentMethodToGlAccount(proof.method);

    if (!isDemoDataEnabled() && proof.scope === "buyer_order" && decision === "approved") {
      void persistLiveAction(`/api/v1/payments/${encodeURIComponent(proofId)}/settle`, "POST", {
        notes: reviewerNote.trim() || undefined,
      }, proof.storeSlug)
        .then(async () => {
          const freshJournals = await requestLiveJson<Array<Record<string, unknown>>>(
            "/api/v1/accounting/journals",
            "GET",
            undefined,
            proof.storeSlug
          );
          const hydrated = freshJournals.map((row) =>
            asJournalEntry(row, proof.storeSlug, proof.currency)
          );
          setState((prev) => ({
            ...prev,
            journals: [...hydrated, ...prev.journals.filter((j) => j.storeSlug !== proof.storeSlug)],
            paymentProofs: prev.paymentProofs.map((p) =>
              p.id === proofId
                ? {
                  ...p,
                  status: "approved",
                  reviewerNote: reviewerNote.trim() || "Verified",
                }
                : p
            ),
            auditLogs: [
              {
                id: `aud-${Date.now()}`,
                scope: "store",
                storeSlug: proof.storeSlug,
                actor: currentActorLabel(),
                actionAr: `اعتماد إشعار السداد ${proof.referenceCode}`,
                actionEn: `Approved payment proof ${proof.referenceCode}`,
                target: proof.referenceCode,
                notes: reviewerNote.trim() || proof.transferReference,
                timestamp: ts,
              },
              ...prev.auditLogs,
            ],
          }));
          showToast(
            `تم اعتماد إشعار السداد ${proof.referenceCode} وترحيل الأثر المالي`,
            `Approved ${proof.referenceCode} and posted accounting entry`
          );
        })
        .catch((err) => {
          showToast(
            "تعذر تسوية الدفعة محاسبياً",
            `Payment settlement failed: ${err instanceof Error ? err.message : "error"}`
          );
        });
      return;
    }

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
      if (isDemoDataEnabled() && decision === "approved" && proof.scope === "buyer_order") {
        nextJournals.unshift({
          id: `jrn-${Date.now()}`,
          entryNumber: `JRN-2026-${Math.floor(110 + Math.random() * 880)}`,
          storeSlug: proof.storeSlug,
          date: ts.slice(0, 10),
          reference: `${proof.referenceCode}${proof.orderNumber ? ` / ${proof.orderNumber}` : ""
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
              accountCode: "112100",
              accountNameAr: "حساب مراقبة ذمم العملاء (AR Control)",
              accountNameEn: "Accounts receivable control",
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
      }, proof.storeSlug).catch((err) => {
        showToast("فشل ترحيل مراجعة الدفع", `Payment review failed: ${err instanceof Error ? err.message : "error"}`);
      });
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
    const tempVendorId = `vnd-${Date.now()}`;
    setState((prev) => ({
      ...prev,
      vendors: [
        {
          id: tempVendorId,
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
    void persistLiveAction("/api/v1/procurement/vendors", "POST", {
      code: input.code.trim().toUpperCase(),
      name_ar: input.nameAr.trim(),
      name_en: input.nameEn.trim() || input.nameAr.trim(),
      city_ar: input.cityAr.trim() || "صنعاء",
      city_en: input.cityEn.trim() || "Sana'a",
      phone: input.phone.trim() || undefined,
      currency: input.currency,
      payment_terms_ar: input.paymentTermsAr.trim() || undefined,
      payment_terms_en: input.paymentTermsEn.trim() || undefined,
      specialty_vertical: input.specialtyVertical,
    }, input.storeSlug).then((remote) => {
      if (!remote?.id) return;
      const remoteId = String(remote.id);
      setState((prev) => ({
        ...prev,
        vendors: prev.vendors.map((v) => (v.id === tempVendorId ? { ...v, id: remoteId } : v)),
      }));
    }).catch((err) => {
      showToast("تعذر حفظ المورد في قاعدة البيانات", `Vendor save failed: ${err instanceof Error ? err.message : "error"}`);
    });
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

    const tempPoId = `po-${Date.now()}`;
    setState((prev) => ({
      ...prev,
      purchaseOrders: [
        {
          id: tempPoId,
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
    void persistLiveAction("/api/v1/procurement/purchase-orders", "POST", {
      vendor_id: vendor.id,
      warehouse_id: input.warehouseId,
      currency: vendor.currency,
      expected_date: (input.expectedDate || ts.slice(0, 10)).slice(0, 10),
      notes: input.notes.trim() || undefined,
      lines: [{ part_id: part.id, unit_label: part.unitLabelEn || undefined, ordered_qty: qty, unit_cost: cost }],
    }, input.storeSlug).then((remote) => {
      if (!remote?.id) return;
      const remoteId = String(remote.id);
      const remoteNo = String(remote.po_number || poNumber);
      setState((prev) => ({
        ...prev,
        purchaseOrders: prev.purchaseOrders.map((p) =>
          p.id === tempPoId ? { ...p, id: remoteId, poNumber: remoteNo } : p
        ),
      }));
    }).catch((err) => {
      showToast("تعذر إنشاء أمر الشراء على الخادم", `PO save failed: ${err instanceof Error ? err.message : "error"}`);
    });
    showToast(`تم إنشاء أمر الشراء ${poNumber} (مسودة)`, `Created Purchase Order ${poNumber}`);
  };

  const advancePurchaseOrderStatus = (poId: string, nextStatus: PurchaseOrderStatus) => {
    if (!canCurrentRole("manage_procurement")) return;
    const po = state.purchaseOrders.find((p) => p.id === poId);
    if (!po) return;
    const ts = nowFormatted();
    const backendStatus = nextStatus;
    if (["po_draft", "po_sent", "grn_receiving", "grn_posted", "cancelled"].includes(backendStatus)) {
      void persistLiveAction(`/api/v1/procurement/purchase-orders/${encodeURIComponent(poId)}/status`, "PATCH", {
        status: backendStatus,
      }, po.storeSlug).catch(() => undefined);
    }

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
    if (!guardStoreMutation(po.storeSlug)) return;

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

    void persistLiveAction("/api/v1/procurement/grns", "POST", {
      po_id: po.id,
      vendor_id: po.vendorId,
      warehouse_id: po.warehouseId,
      variance_note: input.varianceNote.trim() || undefined,
      lines: [
        {
          part_id: firstLine.partId,
          received_qty: received,
          rejected_qc_qty: rejected,
          unit_cost: firstLine.unitCost,
        },
      ],
    }, po.storeSlug).catch((err) => {
      showToast("تعذر ترحيل سند الاستلام على الخادم", `GRN post failed: ${err instanceof Error ? err.message : "error"}`);
    });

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
            descriptionEn: `Posted GRN receipt (+${accepted} ${firstLine.sku}) & Vendor Bill — ${vendor?.nameEn || "Vendor"
              }`,
            currency: po.currency,
            status: "posted",
            partnerType: "vendor",
            partnerName,
            lines: [
              {
                accountCode: "114100",
                accountNameAr: "حساب مراقبة المخزون السلعي (Inventory Control)",
                accountNameEn: "Merchandise inventory control",
                debit: acceptedValue,
                credit: 0,
              },
              {
                accountCode: "211100",
                accountNameAr: "حساب مراقبة ذمم الموردين (AP Control)",
                accountNameEn: "Accounts payable control",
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
    if (!guardStoreMutation(bill.storeSlug)) return;

    const vendor = state.vendors.find((v) => v.id === bill.vendorId);
    const treasuryGl = paymentMethodToGlAccount(method);
    const outstanding = Math.max(0, bill.totalAmount - bill.paidAmount);
    const ts = nowFormatted();
    const partnerName = vendor ? vendor.nameAr : "مورد معتمد";
    void persistLiveAction("/api/v1/procurement/bills/" + encodeURIComponent(billId) + "/payments", "POST", {
      amount: outstanding,
      payment_method: method,
      reference: note.trim() || `PAY-${bill.billNumber}`,
    }, bill.storeSlug).catch((err) => {
      showToast("تعذر ترحيل سداد فاتورة المورد", `Vendor payment failed: ${err instanceof Error ? err.message : "error"}`);
    });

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
              accountCode: "211100",
              accountNameAr: "حساب مراقبة ذمم الموردين (AP Control)",
              accountNameEn: "Accounts payable control",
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
    void persistLiveAction(`/api/v1/orders/${encodeURIComponent(order.id)}/stage-pick`, "POST", {
      warehouse_id: order.warehouseId || undefined,
      pack_box_count: input.packBoxCount,
      short_pick_note: input.shortPickNote?.trim() || undefined,
      lines: updatedItems.map((it) => ({
        part_id: it.partId,
        picked_qty: (it.pickedQuantity ?? it.quantity) * (it.unitFactor ?? 1),
      })),
    }, order.storeSlug).catch((err) => {
      showToast("تعذر تحديث التحضير على الخادم", `Stage-pick sync failed: ${err instanceof Error ? err.message : "error"}`);
    });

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
          impactSummary: `${shortSummaries.join(", ")} — ${input.shortPickNote || "عجز فعلي عند التحضير في الرف"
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
            0,
            Math.round(((sourcePart.unitCost ?? 0) / ratio) * 100) / 100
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

    for (const ordId of trip.orderIds) {
      const ord = state.orders.find((o) => o.id === ordId);
      if (!ord) continue;
      void persistLiveAction(`/api/v1/orders/${encodeURIComponent(ord.id)}/pod`, "POST", {
        pod_status: isPartialReturn ? "partial_return" : "delivered",
        receiver_name: input.podReceiverName?.trim() || ord.customerName || "Receiver",
        note: input.podNote?.trim() || undefined,
        warehouse_id: trip.warehouseId || ord.warehouseId || undefined,
        returned_items: isPartialReturn && ord.items[0]
          ? [{ part_id: ord.items[0].partId, returned_qty: returnQty, restock_sellable: true }]
          : [],
      }, ord.storeSlug).catch(() => undefined);
    }

    setState((prev) => {
      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      const nextMovements = [...prev.stockMovements];
      const nextJournals = [...prev.journals];

      const nextOrders = prev.orders.map((ord) => {
        if (!trip.orderIds.includes(ord.id)) return ord;

        let orderCogs = 0;
        let remainingReturnToApply = returnQty;

        const nextItems = ord.items.map((item) => {
          const unitFactor = Math.max(1, item.unitFactor ?? 1);
          const stagedQty = (item.pickedQuantity ?? item.quantity) * unitFactor;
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
          const unitCost = partObj?.unitCost ?? 0;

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
                accountCode: "511111",
                accountNameAr: "تكلفة البضاعة المباعة (COGS)",
                accountNameEn: "Cost of goods sold",
                debit: orderCogs,
                credit: 0,
              },
              {
                accountCode: "114100",
                accountNameAr: "حساب مراقبة المخزون السلعي (Inventory Control)",
                accountNameEn: "Merchandise inventory control",
                debit: 0,
                credit: orderCogs,
              },
            ],
          });
        }

        const receiverLabel = input.podReceiverName?.trim() || ord.customerName;
        const summaryNote = isPartialReturn
          ? `تسليم جزئي مع إرجاع ${returnQty} وحدة للمستودع — المستلم: ${receiverLabel}${input.podNote ? ` (${input.podNote})` : ""
          }`
          : `تم التسليم الكامل وتوقيع POD — المستلم: ${receiverLabel}${input.podNote ? ` (${input.podNote})` : ""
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
    if (!guardStoreMutation(input.storeSlug)) return;
    if (input.fromMethod === input.toMethod || input.amount <= 0) return;

    const store = state.stores.find((s) => s.slug === input.storeSlug);
    const currency = store?.defaultCurrency || "YER";
    const fromGl = paymentMethodToGlAccount(input.fromMethod);
    const toGl = paymentMethodToGlAccount(input.toMethod);
    const ts = nowFormatted();
    const postedSourceBalance = state.journals
      .filter((j) => j.storeSlug === input.storeSlug && j.status === "posted")
      .flatMap((j) => j.lines)
      .filter((ln) => ln.accountCode === fromGl.code)
      .reduce((acc, ln) => acc + (Number(ln.debit) || 0) - (Number(ln.credit) || 0), 0);

    if (!isDemoDataEnabled()) {
      if (postedSourceBalance + 1e-6 < input.amount) {
        showToast(
          "الرصيد المتاح في الحساب المصدر غير كافٍ لتنفيذ التحويل",
          "Insufficient balance in source cash/wallet account"
        );
        return;
      }
      void requestLiveJson<Record<string, unknown>>(
        "/api/v1/accounting/treasury-transfers",
        "POST",
        {
          from_account_code: fromGl.code,
          to_account_code: toGl.code,
          amount: input.amount,
          currency,
          entry_date: new Date().toISOString().slice(0, 10),
          description: input.reference.trim() || `Treasury transfer: ${fromGl.code} -> ${toGl.code}`,
        },
        input.storeSlug
      )
        .then((row) => {
          const entry = asJournalEntry(row, input.storeSlug, currency);
          setState((prev) => ({
            ...prev,
            journals: [entry, ...prev.journals.filter((j) => j.id !== entry.id)],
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
        })
        .catch((err) => {
          showToast(
            "تعذر تنفيذ التحويل من الخادم",
            `Treasury transfer rejected: ${err instanceof Error ? err.message : "error"}`
          );
        });
      return;
    }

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
    if (!guardStoreMutation(input.storeSlug)) return;
    const part = state.parts.find((p) => p.id === input.partId);
    const sourceWh = state.warehouses.find((w) => w.id === input.sourceWarehouseId);
    if (!part || !sourceWh || input.quantity === 0) return;

    const ts = nowFormatted();

    if (input.requireApproval && input.mode === "adjust") {
      const code = `GOV-${input.storeSlug.slice(0, 3).toUpperCase()}-${Math.floor(
        310 + Math.random() * 600
      )}`;
      void persistLiveAction(
        "/api/v1/governance/requests",
        "POST",
        {
          entity_type: "stock_adjustment",
          entity_id: part.id,
          requested_action: "adjust",
          payload: {
            warehouse_id: sourceWh.id,
            part_id: part.id,
            delta_qty: input.quantity,
            reason: input.reason.trim() || "manual_adjustment",
          },
        },
        input.storeSlug
      ).catch(() => undefined);
      setState((prev) => ({
        ...prev,
        governanceItems: [
          {
            id: `gov-${Date.now()}`,
            code,
            storeSlug: input.storeSlug,
            category: "stock_writeoff",
            titleAr: `طلب اعتماد تسوية مخزون (${input.quantity > 0 ? `+${input.quantity}` : input.quantity
              }) للصنف ${part.sku}`,
            titleEn: `Stock Adjustment Approval (${input.quantity > 0 ? `+${input.quantity}` : input.quantity
              }) for ${part.sku}`,
            requestedBy: currentActorLabel(),
            impactSummary: `${input.quantity > 0 ? `+${input.quantity}` : input.quantity} ${part.sku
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
      void persistLiveAction("/api/v1/stock/adjust", "POST", {
        warehouse_id: input.sourceWarehouseId, part_id: input.partId,
        delta_qty: input.quantity, reason: input.reason.trim() || "manual_adjustment",
      }, input.storeSlug).catch(() => undefined);
    } else if (input.targetWarehouseId) {
      void persistLiveAction("/api/v1/stock/transfers", "POST", {
        part_id: input.partId, source_warehouse_id: input.sourceWarehouseId,
        destination_warehouse_id: input.targetWarehouseId, quantity: Math.abs(input.quantity),
        reference: input.reason.trim() || undefined,
      }, input.storeSlug).catch(() => undefined);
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
        const unitCost = part.unitCost ?? 0;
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
                accountCode: "611111",
                accountNameAr: "المصروفات التشغيلية وتسويات المخزون",
                accountNameEn: "Operating & stock variance expenses",
                debit: absVal,
                credit: 0,
              },
              {
                accountCode: "114100",
                accountNameAr: "حساب مراقبة المخزون السلعي (Inventory Control)",
                accountNameEn: "Merchandise inventory control",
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
    if (!guardStoreMutation(item.storeSlug)) return;

    if (
      decision === "approved" &&
      item.payload?.warehouseId &&
      item.payload?.partId &&
      item.payload?.deltaOnHand
    ) {
      void persistLiveAction(
        "/api/v1/stock/adjust",
        "POST",
        {
          warehouse_id: item.payload.warehouseId,
          part_id: item.payload.partId,
          delta_qty: item.payload.deltaOnHand,
          reason: reviewerNote.trim() || item.code,
        },
        item.storeSlug
      ).catch(() => undefined);
    }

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
            const unitCost = part.unitCost ?? 0;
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
                    accountCode: "611111",
                    accountNameAr: "المصروفات التشغيلية وتسويات المخزون",
                    accountNameEn: "Operating & stock variance expenses",
                    debit: lossVal,
                    credit: 0,
                  },
                  {
                    accountCode: "114100",
                    accountNameAr: "حساب مراقبة المخزون السلعي (Inventory Control)",
                    accountNameEn: "Merchandise inventory control",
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
          notes: patch.accentTheme ? `${patch.nameEn || storeSlug} · theme=${patch.accentTheme}` : patch.nameEn || storeSlug,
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
      accent_theme: patch.accentTheme || updatedStore.accentTheme,
      primary_color: patch.primaryColor || updatedStore.primaryColor,
      secondary_color: patch.secondaryColor || updatedStore.secondaryColor,
    }, storeSlug).catch(() => undefined);
    if ("fiscalLockDate" in patch) {
      void persistLiveAction(
        "/api/v1/accounting/settings",
        "PUT",
        { period_lock_date: patch.fiscalLockDate || null },
        storeSlug
      ).catch((err) => {
        showToast(
          "تعذر حفظ تاريخ الإقفال المحاسبي",
          `Failed to save fiscal lock date: ${err instanceof Error ? err.message : "error"}`
        );
      });
    }
    showToast("تم حفظ هوية وإعدادات المتجر", "Store branding & settings saved");
  };

  const replaceStoreNotifications = (storeSlug: string, items: AppNotification[]) => {
    setState((prev) => ({
      ...prev,
      notifications: [
        ...items,
        ...prev.notifications.filter((n) => n.storeSlug !== storeSlug),
      ],
    }));
  };

  const markStoreNotificationRead = (storeSlug: string, notificationId: string) => {
    const previous = state.notifications.find(
      (n) => n.storeSlug === storeSlug && n.id === notificationId
    );
    if (!previous || previous.isRead) return;
    setState((prev) => ({
      ...prev,
      notifications: prev.notifications.map((n) =>
        n.storeSlug === storeSlug && n.id === notificationId ? { ...n, isRead: true } : n
      ),
    }));
    if (/^[0-9a-f-]{36}$/i.test(notificationId)) {
      void persistLiveAction(
        `/api/v1/notifications/${encodeURIComponent(notificationId)}/read`,
        "PATCH",
        {},
        storeSlug
      ).catch((err) => {
        setState((prev) => ({
          ...prev,
          notifications: prev.notifications.map((n) =>
            n.storeSlug === storeSlug && n.id === notificationId ? { ...n, isRead: false } : n
          ),
        }));
        showToast(
          "تعذر حفظ حالة قراءة التنبيه",
          `Failed to mark notification read: ${err instanceof Error ? err.message : "error"}`
        );
      });
    }
  };

  const markStoreNotificationsRead = (storeSlug: string) => {
    const unreadIds = new Set(
      state.notifications
        .filter((n) => n.storeSlug === storeSlug && !n.isRead)
        .map((n) => n.id)
    );
    if (unreadIds.size === 0) return;
    setState((prev) => ({
      ...prev,
      notifications: prev.notifications.map((n) =>
        n.storeSlug === storeSlug ? { ...n, isRead: true } : n
      ),
    }));
    void persistLiveAction("/api/v1/notifications/read-all", "POST", {}, storeSlug).catch((err) => {
      setState((prev) => ({
        ...prev,
        notifications: prev.notifications.map((n) =>
          n.storeSlug === storeSlug && unreadIds.has(n.id) ? { ...n, isRead: false } : n
        ),
      }));
      showToast(
        "تعذر تحديد جميع التنبيهات كمقروءة",
        `Failed to mark notifications read: ${err instanceof Error ? err.message : "error"}`
      );
    });
  };

  const archiveReadStoreNotifications = (storeSlug: string) => {
    const readItems = state.notifications.filter((n) => n.storeSlug === storeSlug && n.isRead);
    if (readItems.length === 0) return;
    setState((prev) => ({
      ...prev,
      notifications: prev.notifications.filter((n) => !(n.storeSlug === storeSlug && n.isRead)),
    }));
    void persistLiveAction("/api/v1/notifications/archive-read", "POST", {}, storeSlug).catch(
      (err) => {
        setState((prev) => ({
          ...prev,
          notifications: [...readItems, ...prev.notifications],
        }));
        showToast(
          "تعذر أرشفة التنبيهات المقروءة",
          `Failed to archive read notifications: ${err instanceof Error ? err.message : "error"}`
        );
      }
    );
  };

  const createStore = (input: CreateStoreInput): boolean => {
    const cleanSlug = input.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!acquireSingleFlightLock(`store:create:${cleanSlug}`, 2000)) {
      return false;
    }
    triggerProcessingFeedback({
      titleAr: "جارٍ تأسيس المتجر المعزول...",
      titleEn: "Provisioning Isolated Store...",
      storeSlug: cleanSlug,
      durationMs: 450,
    });
    if (!cleanSlug || state.stores.some((s) => s.slug === cleanSlug)) {
      showToast(
        "معرّف المتجر مستخدم مسبقاً أو غير صالح",
        "Store slug already exists or is invalid"
      );
      return false;
    }

    const ts = nowFormatted();
    const whCode = `WH-${cleanSlug.slice(0, 3).toUpperCase()}-01`;
    const chosenTheme = normalizeIdentityTheme(input.accentTheme, "emerald", input.primaryColor);
    const chosenThemeMeta = getIdentityThemeMeta(chosenTheme);
    const primaryColor = input.primaryColor || chosenThemeMeta.primaryHex;
    const secondaryColor = input.secondaryColor || chosenThemeMeta.secondaryHex;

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
          logoUrl: storeBrandAssetUrl(cleanSlug, "logo.svg"),
          faviconUrl: storeBrandAssetUrl(cleanSlug, "favicon.svg"),
          accentTheme: chosenTheme,
          primaryColor,
          secondaryColor,
          defaultCurrency: input.defaultCurrency,
          planTier: input.planTier,
          billingCycle: "monthly",
          billingStatus: "active",
          marketplaceOptIn: input.marketplaceOptIn,
          isActive: true,
          verifiedYear: 2026,
          primaryVertical: input.primaryVertical,
          publicQrVerifyEnabled: true,
          licenseSignature: `Ed25519-SPMP-${cleanSlug.slice(0, 6).toUpperCase()}-2026`,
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
      coa6Nodes: [
        ...prev.coa6Nodes,
        ...createStoreCoa6Nodes(cleanSlug, [], []),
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
          notes: `Plan: ${input.planTier.toUpperCase()} · Currency: ${input.defaultCurrency} · Theme: ${chosenTheme}`,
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
      accent_theme: chosenTheme,
      primary_color: primaryColor,
      secondary_color: secondaryColor,
    }, undefined).catch(() => undefined);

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

  // =========================================================================
  // INSTANT FREE STORE PROVISIONING (Main Landing)
  // =========================================================================
  const instantProvisionStore = async (
    input: InstantProvisionStoreInput
  ): Promise<InstantProvisionResult> => {
    const rawBrand = input.brandNameAr.trim() || input.brandNameEn?.trim() || "";
    if (!rawBrand) {
      return {
        ok: false,
        errorAr: "يرجى إدخال اسم المنشأة / المتجر التجاري",
        errorEn: "Please enter the commercial store name",
      };
    }
    if (!input.email.trim() || !input.email.includes("@")) {
      return {
        ok: false,
        errorAr: "يرجى إدخال بريد إلكتروني صحيح لمدير المتجر",
        errorEn: "Please enter a valid admin email address",
      };
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(input.username.trim())) {
      return {
        ok: false,
        errorAr: "اسم المستخدم يجب أن يتكون من 3 إلى 32 حرفاً (أحرف إنجليزية وأرقام و . _ -)",
        errorEn: "Username must be 3-32 characters (letters, digits, . _ -)",
      };
    }
    const chosenPassword = input.customPassword || "";
    if (chosenPassword.length < 8 || !/[A-Za-z]/.test(chosenPassword) || !/\d/.test(chosenPassword)) {
      return {
        ok: false,
        errorAr: "كلمة المرور يجب ألا تقل عن 8 أحرف وتحتوي على حروف وأرقام",
        errorEn: "Password must be at least 8 characters with letters and digits",
      };
    }

    const baseSlug = (
      input.slug?.trim() ||
      input.brandNameEn?.trim() ||
      input.email.split("@")[0] ||
      `store-${Date.now().toString().slice(-4)}`
    )
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");

    const cleanSlug = baseSlug.length >= 3 ? baseSlug : `store-${Math.floor(1000 + Math.random() * 8999)}`;
    if (state.stores.some((s) => s.slug === cleanSlug)) {
      return {
        ok: false,
        errorAr: `عنوان مساحة العمل (${cleanSlug}) محجوز مسبقاً — اختر عنواناً آخر`,
        errorEn: `Workspace subdomain (${cleanSlug}) is already taken`,
      };
    }

    const brandAr = input.brandNameAr.trim() || input.brandNameEn?.trim() || cleanSlug;
    const brandEn = input.brandNameEn?.trim() || brandAr || cleanSlug;
    const phone = input.phone.trim() || "+967 770 000 000";
    const whatsapp = (input.whatsapp || "").trim() || phone;
    const city = input.cityAr?.trim() || "صنعاء";
    const marketplaceOptIn = input.marketplaceOptIn ?? true;
    const currency: Currency = input.currency || "YER";
    const requestedMode: "trial_30d" | "paid_permanent" =
      input.registrationMode === "paid_permanent" ? "paid_permanent" : "trial_30d";
    const requestedPlanTier: PlanTierId =
      input.planTier || (requestedMode === "paid_permanent" ? "pro" : "starter");
    const requestedCycle =
      input.billingCycle === "annual" || input.billingCycle === "yearly"
        ? "yearly"
        : "monthly";
    const requestedPaymentMethod =
      requestedMode === "paid_permanent" ? input.paymentMethod || "kuraimi" : "none";
    const requestedPaymentRef =
      (input.paymentReference ?? input.transferReference ?? "").trim() || undefined;

    let resolvedSlug = cleanSlug;
    let adminUsername = input.username.trim().toLowerCase();
    let adminEmail = input.email.trim().toLowerCase();
    let resolvedStoreNameAr = brandAr;
    let resolvedStoreNameEn = brandEn;
    let resolvedOwnerName = input.ownerName.trim() || adminUsername;
    let workspaceUrl = `/app/${cleanSlug}`;
    let storefrontUrl = `https://${cleanSlug}.spareparts-ye.online`;
    let portalUrl = `/portal/${cleanSlug}`;
    let accessToken = "";
    let resolvedMode: "trial_30d" | "paid_permanent" = requestedMode;
    let resolvedPlanTier: string = requestedPlanTier;
    let resolvedBillingCycle: string = requestedCycle;
    let resolvedBillingStatus = requestedMode === "trial_30d" ? "trial" : "active";
    let resolvedPaymentMethod: string = requestedPaymentMethod;
    let resolvedPaymentStatus = requestedMode === "trial_30d" ? "not_required" : "paid";
    let resolvedPaymentReference: string | null = requestedPaymentRef ?? null;
    let resolvedTrialEndsAt: string | null = null;

    try {
      const resp = await fetch("/api/v1/public/stores/instant-provision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: cleanSlug,
          brand_name_ar: brandAr,
          brand_name_en: brandEn,
          owner_name: resolvedOwnerName,
          phone,
          whatsapp,
          email: adminEmail,
          city,
          marketplace_opt_in: marketplaceOptIn,
          default_currency: currency,
          registration_mode: requestedMode,
          plan_tier: requestedPlanTier,
          billing_cycle: requestedCycle,
          payment_method: requestedPaymentMethod,
          ...(requestedPaymentRef ? { payment_reference: requestedPaymentRef } : {}),
          ...(typeof input.amount === "number" && input.amount > 0 ? { payment_amount: input.amount } : {}),
          username: adminUsername,
          password: chosenPassword,
        }),
      });
      if (resp.ok) {
        const body = (await resp.json()) as Record<string, unknown>;
        if (typeof body.slug === "string" && body.slug) resolvedSlug = body.slug;
        if (typeof body.admin_username === "string" && body.admin_username) adminUsername = body.admin_username;
        if (typeof body.admin_email === "string" && body.admin_email) adminEmail = body.admin_email;
        if (typeof body.store_name_ar === "string" && body.store_name_ar) resolvedStoreNameAr = body.store_name_ar;
        if (typeof body.store_name_en === "string" && body.store_name_en) resolvedStoreNameEn = body.store_name_en;
        if (typeof body.owner_name === "string" && body.owner_name) resolvedOwnerName = body.owner_name;
        if (typeof body.workspace_url === "string" && body.workspace_url) workspaceUrl = body.workspace_url;
        if (typeof body.storefront_url === "string" && body.storefront_url) storefrontUrl = body.storefront_url;
        if (typeof body.portal_url === "string" && body.portal_url) portalUrl = body.portal_url;
        if (typeof body.access_token === "string" && body.access_token) accessToken = body.access_token;
        if (body.registration_mode === "trial_30d" || body.registration_mode === "paid_permanent") {
          resolvedMode = body.registration_mode;
        }
        if (typeof body.plan_tier === "string" && body.plan_tier) resolvedPlanTier = body.plan_tier;
        if (typeof body.billing_cycle === "string" && body.billing_cycle) resolvedBillingCycle = body.billing_cycle;
        if (typeof body.billing_status === "string" && body.billing_status) resolvedBillingStatus = body.billing_status;
        if (typeof body.payment_method === "string" && body.payment_method) resolvedPaymentMethod = body.payment_method;
        if (typeof body.payment_status === "string" && body.payment_status) resolvedPaymentStatus = body.payment_status;
        if (typeof body.payment_reference === "string" || body.payment_reference === null) {
          resolvedPaymentReference = body.payment_reference ?? null;
        }
        if (typeof body.trial_ends_at === "string" || body.trial_ends_at === null) {
          resolvedTrialEndsAt = body.trial_ends_at ?? null;
        }
      } else {
        let detail = "";
        try {
          const err = (await resp.json()) as { detail?: unknown };
          detail = typeof err.detail === "string" ? err.detail : "";
        } catch {
          // non-JSON error body
        }
        return {
          ok: false,
          errorAr:
            resp.status === 409
              ? "اسم المستخدم أو عنوان المتجر أو البريد الإلكتروني مستخدم مسبقاً"
              : `تعذر تسجيل المتجر${detail ? ` — ${detail}` : ""}`,
          errorEn: detail || "Unable to register the store",
        };
      }
    } catch {
      return {
        ok: false,
        errorAr: "تعذر الاتصال بالخادم — حاول مرة أخرى",
        errorEn: "Could not reach the server — please try again",
      };
    }

    const ts = nowFormatted();
    const whId = `wh-${resolvedSlug}-01`;
    const whCode = "WH-MAIN";
    const demoClient: WorkshopClientAccount | null = isDemoDataEnabled()
      ? {
          id: `cli-${resolvedSlug}-01`,
          code: `CUS-${resolvedSlug.slice(0, 3).toUpperCase()}-01`,
          storeSlug: resolvedSlug,
          coaSubAccountCode: "112111",
          nameAr: `ورشة عملاء ${resolvedStoreNameAr} المعتمدة`,
          nameEn: `${resolvedStoreNameEn} Verified Workshop`,
          contactPerson: resolvedOwnerName,
          phone,
          email: `client@${resolvedSlug}.ye`,
          cityAr: city,
          cityEn: city,
          pinCode: "1234",
          status: "active",
          currency,
          creditLimit: currency === "YER" ? 1500000 : 3000,
          openingBalance: 0,
          repeatPartIds: [],
          fleetAssets: [],
          createdAt: ts,
        }
      : null;

    const newStore: StoreRecord = {
      id: `st-${resolvedSlug}`,
      slug: resolvedSlug,
      nameAr: resolvedStoreNameAr,
      nameEn: resolvedStoreNameEn,
      taglineAr: "وكالة ومتجر قطع غيار ومعدات معتمدة — منظومة مالية ومستودعية متكاملة",
      taglineEn: "Verified Spare Parts & Fleet Supply — Enterprise ERP & Client Portal",
      cityAr: city,
      cityEn: city,
      phone,
      whatsapp,
      logoUrl: storeBrandAssetUrl(resolvedSlug, "logo.svg"),
      faviconUrl: storeBrandAssetUrl(resolvedSlug, "favicon.svg"),
      defaultCurrency: currency,
      planTier: (["free", "starter", "pro", "enterprise"].includes(resolvedPlanTier)
        ? resolvedPlanTier
        : "starter") as PlanTierId,
      billingCycle: resolvedBillingCycle === "yearly" ? "yearly" : resolvedBillingCycle === "free" ? "free" : "monthly",
      billingStatus: "active",
      marketplaceOptIn,
      isActive: true,
      verifiedYear: new Date().getFullYear(),
      primaryVertical: input.primaryVertical || "auto_vehicle",
      publicQrVerifyEnabled: true,
      portalPriceListDate: ts.slice(0, 10),
    };

    const coaNodes = createStoreCoa6Nodes(resolvedSlug, demoClient ? [demoClient] : [], []);

    setState((prev) => ({
      ...prev,
      stores: [newStore, ...prev.stores.filter((s) => s.slug !== resolvedSlug)],
      warehouses: [
        {
          id: whId,
          storeSlug: resolvedSlug,
          code: whCode,
          nameAr: `المستودع الرئيسي — ${newStore.nameAr}`,
          nameEn: `Main Warehouse — ${newStore.nameEn}`,
          cityAr: newStore.cityAr,
          cityEn: newStore.cityEn,
          isActive: true,
        },
        ...prev.warehouses,
      ],
      workshopClients: demoClient ? [demoClient, ...prev.workshopClients] : prev.workshopClients,
      coa6Nodes: [...coaNodes, ...prev.coa6Nodes],
      auditLogs: [
        {
          id: `aud-prov-${Date.now()}`,
          scope: "platform",
          storeSlug: resolvedSlug,
          actor: adminUsername,
          actionAr:
            resolvedMode === "trial_30d"
              ? `إطلاق متجر بتجربة مجانية 30 يوماً (${resolvedSlug})`
              : `تسجيل متجر دائم ودفع مباشر (${resolvedSlug})`,
          actionEn:
            resolvedMode === "trial_30d"
              ? `30-day free trial store activation (${resolvedSlug})`
              : `Permanent paid store activation (${resolvedSlug})`,
          target: `${resolvedSlug}.spareparts-ye.online`,
          notes:
            resolvedMode === "trial_30d"
              ? `TRIAL_30D · ${resolvedPlanTier.toUpperCase()}`
              : `PERMANENT · ${resolvedPlanTier.toUpperCase()} · ${resolvedBillingCycle.toUpperCase()} · ${resolvedPaymentMethod.toUpperCase()}`,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    setActiveStoreSlugState(resolvedSlug);
    setActiveStaffRole("store_admin");
    if (accessToken) {
      setAuthToken(accessToken, "session");
      setWorkspaceLocked(false);
    }

    showToast(
      resolvedMode === "trial_30d"
        ? `تم تفعيل مساحة العمل ${resolvedSlug}.spareparts-ye.online بتجربة مجانية 30 يوماً`
        : `تم تسجيل وتفعيل المتجر الدائم ${resolvedSlug}.spareparts-ye.online بنجاح`,
      resolvedMode === "trial_30d"
        ? `Workspace ${resolvedSlug}.spareparts-ye.online activated on 30-day free trial`
        : `Permanent workspace ${resolvedSlug}.spareparts-ye.online activated`
    );

    return {
      ok: true,
      slug: resolvedSlug,
      storeNameAr: resolvedStoreNameAr,
      storeNameEn: resolvedStoreNameEn,
      ownerName: resolvedOwnerName,
      city,
      phone,
      whatsapp,
      marketplaceOptIn,
      workspaceUrl,
      storefrontUrl,
      portalUrl,
      subdomainUrl: storefrontUrl,
      adminEmail,
      adminUsername,
      accessToken: accessToken || undefined,
      status: "active",
      registrationMode: resolvedMode,
      planTier: resolvedPlanTier,
      billingCycle: resolvedBillingCycle,
      billingStatus: resolvedBillingStatus,
      paymentMethod: resolvedPaymentMethod,
      paymentStatus: resolvedPaymentStatus,
      paymentReference: resolvedPaymentReference,
      trialEndsAt: resolvedTrialEndsAt,
    };
  };

  // =========================================================================
  // INLINE CATALOG CONTROL GRID, CSV IMPORT & DIRECT GRN
  // =========================================================================
  const updatePartInline = (partId: string, patch: Partial<PartRecord>) => {
    if (!canCurrentRole("manage_catalog")) {
      showToast("الدور الحالي للقراءة فقط على الكتالوج", "Current role has read-only catalog access");
      return;
    }
    const target = state.parts.find((p) => p.id === partId);
    if (!target) return;
    const ts = nowFormatted();

    setState((prev) => ({
      ...prev,
      parts: prev.parts.map((p) => {
        if (p.id !== partId) return p;
        const nextPrice = patch.unitPrice ?? p.unitPrice;
        const nextWholesale =
          patch.wholesalePrice ?? p.wholesalePrice ?? Math.round(nextPrice * 0.9 * 100) / 100;
        const nextPublishStatus =
          patch.portalPublishStatus ??
          (patch.publishInClientPortal !== undefined
            ? patch.publishInClientPortal
              ? "published"
              : "hidden"
            : patch.isPublished !== undefined
              ? patch.isPublished
                ? "published"
                : "hidden"
              : p.portalPublishStatus || "published");
        const nextClientPortal =
          patch.publishInClientPortal !== undefined
            ? patch.publishInClientPortal
            : patch.portalPublishStatus !== undefined
              ? patch.portalPublishStatus === "published"
              : p.publishInClientPortal ?? (p.isPublished && p.portalPublishStatus !== "hidden" && p.portalPublishStatus !== "draft");
        const nextStoreMkt =
          patch.publishInStoreMarketplace !== undefined
            ? patch.publishInStoreMarketplace
            : p.publishInStoreMarketplace ?? p.isPublished;
        const nextPlatformMkt =
          patch.publishInPlatformMarketplace !== undefined
            ? patch.publishInPlatformMarketplace
            : p.publishInPlatformMarketplace ?? p.isPublished;
        const nextIsPublished = Boolean(nextClientPortal || nextStoreMkt || nextPlatformMkt);
        const nextUnitOptions = patch.unitOptions
          ? patch.unitOptions
          : (p.unitOptions || []).map((opt) =>
            opt.code === "piece"
              ? { ...opt, unitPrice: nextPrice }
              : opt.code === "set"
                ? { ...opt, unitPrice: Math.round(nextWholesale * opt.factor * 100) / 100 }
                : { ...opt, unitPrice: Math.round(nextPrice * 0.85 * opt.factor * 100) / 100 }
          );
        return {
          ...p,
          ...patch,
          unitPrice: nextPrice,
          wholesalePrice: nextWholesale,
          portalPublishStatus: nextPublishStatus,
          publishInClientPortal: nextClientPortal,
          publishInStoreMarketplace: nextStoreMkt,
          publishInPlatformMarketplace: nextPlatformMkt,
          isPublished: nextIsPublished,
          unitOptions: nextUnitOptions,
        };
      }),
      auditLogs: [
        {
          id: `aud-inl-${Date.now()}`,
          scope: "store",
          storeSlug: target.storeSlug,
          actor: currentActorLabel(),
          actionAr: `تعديل مباشر لبيانات الصنف (${target.sku})`,
          actionEn: `Inline catalog update for ${target.sku}`,
          target: target.sku,
          notes:
            patch.unitPrice !== undefined
              ? `Retail: ${patch.unitPrice}`
              : patch.portalPublishStatus || "Updated fields",
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    showToast(`تم حفظ تعديل الصنف ${target.sku}`, `Saved inline changes for ${target.sku}`);
  };

  const bulkSetPartPublishChannels = (
    storeSlug: string,
    partIds: string[],
    patch: Partial<IsolatedPublishChannels>
  ) => {
    if (!canCurrentRole("manage_catalog") && !canCurrentRole("manage_warehouse_stock")) {
      showToast(
        "تعديل قنوات النشر يتطلب صلاحية الكتالوج أو المستودعات",
        "Updating publish channels requires Catalog or Warehouse permission"
      );
      return;
    }
    const idSet = new Set(partIds);
    if (idSet.size === 0) return;
    const ts = nowFormatted();

    setState((prev) => ({
      ...prev,
      parts: prev.parts.map((p) => {
        if (p.storeSlug !== storeSlug || !idSet.has(p.id)) return p;
        const nextClientPortal =
          patch.clientPortal !== undefined
            ? patch.clientPortal
            : p.publishInClientPortal ??
            (p.isPublished && p.portalPublishStatus !== "hidden" && p.portalPublishStatus !== "draft");
        const nextStoreMkt =
          patch.storeMarketplace !== undefined
            ? patch.storeMarketplace
            : p.publishInStoreMarketplace ?? p.isPublished;
        const nextPlatformMkt =
          patch.platformMarketplace !== undefined
            ? patch.platformMarketplace
            : p.publishInPlatformMarketplace ?? p.isPublished;
        const nextIsPublished = Boolean(nextClientPortal || nextStoreMkt || nextPlatformMkt);
        return {
          ...p,
          publishInClientPortal: nextClientPortal,
          publishInStoreMarketplace: nextStoreMkt,
          publishInPlatformMarketplace: nextPlatformMkt,
          portalPublishStatus: nextClientPortal ? "published" : "hidden",
          isPublished: nextIsPublished,
        };
      }),
      auditLogs: [
        {
          id: `aud-bpub-${Date.now()}`,
          scope: "store",
          storeSlug,
          actor: currentActorLabel(),
          actionAr: `تحديث جماعي لقنوات النشر المعزولة (${idSet.size} صنف)`,
          actionEn: `Bulk updated isolated publish channels (${idSet.size} SKUs)`,
          target: `${idSet.size} SKUs`,
          notes: JSON.stringify(patch),
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    showToast(
      `تم تحديث قنوات النشر لعدد ${idSet.size} صنف`,
      `Updated isolated publishing channels for ${idSet.size} parts`
    );
  };

  const addWarehouse = (input: AddWarehouseInput) => {
    if (!canCurrentRole("manage_warehouse_stock") && !canCurrentRole("manage_settings_backup")) {
      showToast(
        "إنشاء مستودع جديد يتطلب صلاحية إدارة المستودعات",
        "Creating a warehouse requires Warehouse or Settings permission"
      );
      return;
    }
    const cleanCode = input.code.trim().toUpperCase();
    if (!cleanCode || !input.nameAr.trim()) return;
    if (state.warehouses.some((w) => w.storeSlug === input.storeSlug && w.code.toUpperCase() === cleanCode)) {
      showToast("رمز المستودع مستخدم بالفعل في هذه المنشأة", "Warehouse code already exists for this store");
      return;
    }
    const ts = nowFormatted();
    const whId = `wh-${input.storeSlug.slice(0, 4)}-${Date.now().toString().slice(-4)}`;

    setState((prev) => ({
      ...prev,
      warehouses: [
        ...prev.warehouses,
        {
          id: whId,
          storeSlug: input.storeSlug,
          code: cleanCode,
          nameAr: input.nameAr.trim(),
          nameEn: input.nameEn.trim() || input.nameAr.trim(),
          cityAr: input.cityAr.trim() || "صنعاء",
          cityEn: input.cityEn.trim() || input.cityAr.trim() || "Sana'a",
          isActive: true,
          keeperName: input.keeperName?.trim() || undefined,
          phone: input.phone?.trim() || undefined,
          zoneCount: input.zoneCount || 4,
          addressNote: input.addressNote?.trim() || undefined,
        },
      ],
      auditLogs: [
        {
          id: `aud-wh-${Date.now()}`,
          scope: "store",
          storeSlug: input.storeSlug,
          actor: currentActorLabel(),
          actionAr: `إضافة فرع / مستودع جديد (${cleanCode})`,
          actionEn: `Created branch warehouse ${cleanCode}`,
          target: cleanCode,
          notes: `${input.nameAr.trim()} — ${input.cityAr.trim()}`,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    showToast(`تم تفعيل المستودع الجديد ${cleanCode}`, `Activated new warehouse ${cleanCode}`);
  };

  const toggleWarehouseActive = (warehouseId: string) => {
    if (!canCurrentRole("manage_warehouse_stock") && !canCurrentRole("manage_settings_backup")) {
      showToast("يتطلب صلاحية إدارة المستودعات", "Requires Warehouse permission");
      return;
    }
    const target = state.warehouses.find((w) => w.id === warehouseId);
    if (!target) return;
    const activeSiblings = state.warehouses.filter(
      (w) => w.storeSlug === target.storeSlug && w.isActive
    );
    if (target.isActive && activeSiblings.length <= 1) {
      showToast(
        "يجب الإبقاء على مستودع نشط واحد على الأقل للمنشأة",
        "At least one active warehouse must remain enabled"
      );
      return;
    }
    setState((prev) => ({
      ...prev,
      warehouses: prev.warehouses.map((w) =>
        w.id === warehouseId ? { ...w, isActive: !w.isActive } : w
      ),
    }));
    showToast(
      target.isActive ? `تم إيقاف المستودع ${target.code} مؤقتاً` : `تم تنشيط المستودع ${target.code}`,
      target.isActive ? `Paused warehouse ${target.code}` : `Reactivated warehouse ${target.code}`
    );
  };

  const reconcileBucketPhysicalCount = (input: ReconcilePhysicalCountInput) => {
    if (!canCurrentRole("manage_warehouse_stock")) {
      showToast("جرد المخزون يتطلب صلاحية إدارة المستودعات", "Cycle count requires Warehouse permission");
      return;
    }
    const wh = state.warehouses.find((w) => w.id === input.warehouseId);
    const pt = state.parts.find((p) => p.id === input.partId);
    if (!wh || !pt) return;

    const existingBucket = state.stockBuckets.find(
      (b) => b.warehouseId === wh.id && b.partId === pt.id
    );
    const currentOnHand = existingBucket?.onHand ?? 0;
    const minAllowed = (existingBucket?.reserved ?? 0) + (existingBucket?.staged ?? 0);
    const nextOnHand = Math.max(minAllowed, Math.round(input.physicalOnHand));
    const delta = nextOnHand - currentOnHand;
    const ts = nowFormatted();

    if (input.routeGovernance && delta !== 0) {
      const govCode = `GOV-CNT-${Math.floor(400 + Math.random() * 590)}`;
      setState((prev) => ({
        ...prev,
        governanceItems: [
          {
            id: `gov-${Date.now()}`,
            code: govCode,
            storeSlug: input.storeSlug,
            category: "stock_writeoff",
            titleAr: `مطابقة جرد فعلي للصنف ${pt.sku} (${wh.code})`,
            titleEn: `Physical cycle-count variance for ${pt.sku} (${wh.code})`,
            requestedBy: currentActorLabel(),
            impactSummary: `On-Hand ${currentOnHand} → ${nextOnHand} (Δ ${delta > 0 ? `+${delta}` : delta})`,
            status: "pending_approval",
            createdAt: ts,
            payload: {
              warehouseId: wh.id,
              partId: pt.id,
              deltaOnHand: delta,
            },
          },
          ...prev.governanceItems,
        ],
      }));
      showToast(
        `تم إرسال فرق الجرد (${govCode}) لطابور الحوكمة والاعتمادات`,
        `Routed cycle-count variance (${govCode}) to Governance`
      );
      return;
    }

    setState((prev) => {
      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      let bucket = nextBuckets.find((b) => b.warehouseId === wh.id && b.partId === pt.id);
      if (!bucket) {
        bucket = {
          id: `sb-cnt-${Date.now()}`,
          storeSlug: input.storeSlug,
          warehouseId: wh.id,
          partId: pt.id,
          onHand: nextOnHand,
          reserved: 0,
          staged: 0,
          damaged: Math.max(0, input.damagedQty ?? 0),
          binLocation: input.binLocation?.trim() || pt.binLocation || "A-01-R1",
          lastCountedAt: ts,
          updatedAt: ts,
        };
        nextBuckets.unshift(bucket);
      } else {
        bucket.onHand = nextOnHand;
        if (input.damagedQty !== undefined) {
          bucket.damaged = Math.max(0, input.damagedQty);
        }
        if (input.binLocation !== undefined && input.binLocation.trim()) {
          bucket.binLocation = input.binLocation.trim();
        }
        bucket.lastCountedAt = ts;
        bucket.updatedAt = ts;
      }

      const availAfter = computeAvailableBucket(bucket);

      return {
        ...prev,
        parts:
          input.binLocation && input.binLocation.trim()
            ? prev.parts.map((p) =>
              p.id === pt.id ? { ...p, binLocation: input.binLocation!.trim() } : p
            )
            : prev.parts,
        stockBuckets: nextBuckets,
        stockMovements:
          delta !== 0
            ? [
              {
                id: `mv-cnt-${Date.now()}`,
                storeSlug: input.storeSlug,
                warehouseCode: wh.code,
                partSku: pt.sku,
                movementType: "adjustment",
                deltaOnHand: delta,
                deltaReserved: 0,
                deltaStaged: 0,
                availableAfter: availAfter,
                reference: input.reason?.trim() || "CYCLE-COUNT",
                actor: currentActorLabel(),
                createdAt: ts,
              },
              ...prev.stockMovements,
            ]
            : prev.stockMovements,
        auditLogs: [
          {
            id: `aud-cnt-${Date.now()}`,
            scope: "store",
            storeSlug: input.storeSlug,
            actor: currentActorLabel(),
            actionAr: `اعتماد جرد مخزني للصنف ${pt.sku} في ${wh.code}`,
            actionEn: `Reconciled physical count for ${pt.sku} in ${wh.code}`,
            target: `${wh.code}/${pt.sku}`,
            notes: `On-Hand: ${currentOnHand} → ${nextOnHand} · Bin: ${bucket.binLocation || "-"}`,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    showToast(
      `تم تحديث الجرد الفعلي للصنف ${pt.sku} (${nextOnHand} وحدة)`,
      `Updated physical count for ${pt.sku} (${nextOnHand} units)`
    );
  };

  const bulkImportStructuredParts = (input: BulkStructuredImportInput): number => {
    if (!canCurrentRole("manage_catalog") && !canCurrentRole("manage_warehouse_stock")) {
      showToast(
        "الاستيراد الجماعي يتطلب صلاحية إدارة الكتالوج أو المستودعات",
        "Bulk import requires Catalog or Warehouse permission"
      );
      return 0;
    }
    const store = state.stores.find((s) => s.slug === input.storeSlug);
    const wh =
      state.warehouses.find((w) => w.id === input.warehouseId) ||
      state.warehouses.find((w) => w.storeSlug === input.storeSlug);
    if (!store || !wh || input.rows.length === 0) return 0;

    const ts = nowFormatted();
    const addedParts: PartRecord[] = [];
    const updatedBySku = new Map<string, BulkPartImportRow>();
    const newBuckets: SpmpSeedState["stockBuckets"] = [];
    const newMovements: SpmpSeedState["stockMovements"] = [];
    let importedCount = 0;

    input.rows.forEach((row, idx) => {
      const cleanSku = row.sku.trim().toUpperCase();
      if (!cleanSku) return;
      const existingPart = state.parts.find(
        (p) => p.storeSlug === input.storeSlug && p.sku.toUpperCase() === cleanSku
      );

      const chClient = row.channelsOverride?.clientPortal ?? input.channels.clientPortal;
      const chStoreMkt = row.channelsOverride?.storeMarketplace ?? input.channels.storeMarketplace;
      const chPlatformMkt =
        row.channelsOverride?.platformMarketplace ?? input.channels.platformMarketplace;
      const anyPublished = Boolean(chClient || chStoreMkt || chPlatformMkt);

      if (existingPart && input.updateExistingSkus !== false) {
        updatedBySku.set(existingPart.id, {
          ...row,
          sku: cleanSku,
          channelsOverride: {
            clientPortal: chClient,
            storeMarketplace: chStoreMkt,
            platformMarketplace: chPlatformMkt,
          },
        });
        importedCount += 1;
        return;
      }

      const partId = `pt-blk-${Date.now()}-${idx}`;
      const retail = Math.max(1, Number(row.unitPrice) || 100);
      const wholesale = Math.max(1, Number(row.wholesalePrice) || Math.round(retail * 0.9));
      const cost = Math.max(0, Number(row.unitCost) || 0);
      const packFactor = Math.max(2, Number(row.packSize) || 4);
      const qty = Math.max(0, Math.round(Number(row.initialOnHand) || 0));
      const oem = (row.oemNumber || cleanSku).trim().toUpperCase();
      const interchanges = (row.interchangeRaw || oem)
        .split(/[,،;\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const fitments =
        row.make || row.model || row.kvaRating
          ? [
            {
              make: row.make?.trim() || row.brand.trim() || "OEM",
              model: row.model?.trim() || "Standard",
              yearFrom: row.yearFrom || 2016,
              yearTo: row.yearTo || 2026,
              specNote: row.kvaRating
                ? `${row.kvaRating} kVA Industrial Generator`
                : "Verified OEM Fitment",
              kvaRating: row.kvaRating,
            },
          ]
          : [];

      addedParts.push({
        id: partId,
        storeSlug: input.storeSlug,
        sku: cleanSku,
        oemNumber: oem,
        interchangeNumbers: interchanges.length > 0 ? interchanges : [oem],
        brand: row.brand.trim() || "OEM",
        nameAr: row.nameAr.trim() || cleanSku,
        nameEn: row.nameEn.trim() || row.nameAr.trim() || cleanSku,
        vertical: row.vertical || store.primaryVertical,
        condition: row.condition || "oem",
        unitLabelAr: "حبة / قطعة",
        unitLabelEn: "Piece",
        packSize: packFactor,
        currency: store.defaultCurrency,
        unitPrice: retail,
        wholesalePrice: wholesale,
        unitCost: cost,
        minReorderQty: Math.max(1, row.minReorderQty ?? 5),
        maxStockQty: Math.max(20, qty * 3),
        binLocation: row.binLocation?.trim() || `A-0${(idx % 6) + 1}-R${(idx % 4) + 1}`,
        portalPublishStatus: chClient ? "published" : "hidden",
        publishInClientPortal: chClient,
        publishInStoreMarketplace: chStoreMkt,
        publishInPlatformMarketplace: chPlatformMkt,
        isPublished: anyPublished,
        unitOptions: [
          { code: "piece", labelAr: "حبة / قطعة", labelEn: "Piece", factor: 1, unitPrice: retail },
          {
            code: "set",
            labelAr: `طقم (${packFactor})`,
            labelEn: `Set (${packFactor})`,
            factor: packFactor,
            unitPrice: Math.round(wholesale * packFactor * 100) / 100,
          },
          {
            code: "box",
            labelAr: `كرتون جملة (${packFactor * 3})`,
            labelEn: `Box (${packFactor * 3})`,
            factor: packFactor * 3,
            unitPrice: Math.round(retail * 0.85 * packFactor * 3 * 100) / 100,
          },
        ],
        warrantyAr: "ضمان مطابقة رقم القطعة OEM والمواصفات الفنية",
        warrantyEn: "Verified OEM & technical specification warranty",
        schematic: row.schematic || "gear",
        customImageUrl: row.customImageUrl,
        mediaGallery: row.mediaGallery,
        shortVideoUrl: row.shortVideoUrl,
        videoPosterUrl: row.videoPosterUrl,
        videoDurationSec: row.videoDurationSec,
        fitments,
        kvaMin: row.kvaRating,
        kvaMax: row.kvaRating,
      });

      newBuckets.push({
        id: `sb-blk-${Date.now()}-${idx}`,
        storeSlug: input.storeSlug,
        warehouseId: wh.id,
        partId,
        onHand: qty,
        reserved: 0,
        staged: 0,
        binLocation: row.binLocation?.trim() || `A-0${(idx % 6) + 1}-R${(idx % 4) + 1}`,
        lastCountedAt: ts,
        updatedAt: ts,
      });

      if (qty > 0) {
        newMovements.push({
          id: `mv-blk-${Date.now()}-${idx}`,
          storeSlug: input.storeSlug,
          warehouseCode: wh.code,
          partSku: cleanSku,
          movementType: "grn_receipt",
          deltaOnHand: qty,
          deltaReserved: 0,
          deltaStaged: 0,
          availableAfter: qty,
          reference: "BULK-IMPORT",
          actor: currentActorLabel(),
          createdAt: ts,
        });
      }

      importedCount += 1;
    });

    if (importedCount === 0) return 0;

    setState((prev) => {
      const updatedExistingParts = prev.parts.map((p): PartRecord => {
        const upd = updatedBySku.get(p.id);
        if (!upd) return p;
        const ch = upd.channelsOverride!;
        const retail = Math.max(1, Number(upd.unitPrice) || p.unitPrice);
        const wholesale = Math.max(1, Number(upd.wholesalePrice) || Math.round(retail * 0.9));
        return {
          ...p,
          oemNumber: (upd.oemNumber || p.oemNumber).trim().toUpperCase(),
          brand: upd.brand.trim() || p.brand,
          nameAr: upd.nameAr.trim() || p.nameAr,
          nameEn: upd.nameEn.trim() || p.nameEn,
          unitPrice: retail,
          wholesalePrice: wholesale,
          customImageUrl: upd.customImageUrl || p.customImageUrl,
          mediaGallery: upd.mediaGallery && upd.mediaGallery.length > 0 ? upd.mediaGallery : p.mediaGallery,
          shortVideoUrl: upd.shortVideoUrl || p.shortVideoUrl,
          videoPosterUrl: upd.videoPosterUrl || p.videoPosterUrl,
          videoDurationSec: upd.videoDurationSec ?? p.videoDurationSec,
          schematic: upd.schematic || p.schematic,
          binLocation: upd.binLocation?.trim() || p.binLocation,
          publishInClientPortal: Boolean(ch.clientPortal),
          publishInStoreMarketplace: Boolean(ch.storeMarketplace),
          publishInPlatformMarketplace: Boolean(ch.platformMarketplace),
          portalPublishStatus: ch.clientPortal ? "published" : "hidden",
          isPublished: Boolean(ch.clientPortal || ch.storeMarketplace || ch.platformMarketplace),
        };
      });

      const updatedBuckets = prev.stockBuckets.map((b) => {
        const upd = updatedBySku.get(b.partId);
        if (!upd || b.warehouseId !== wh.id) return b;
        const addQty = Math.max(0, Math.round(Number(upd.initialOnHand) || 0));
        return {
          ...b,
          onHand: b.onHand + addQty,
          binLocation: upd.binLocation?.trim() || b.binLocation,
          updatedAt: ts,
        };
      });

      // If an updated part did not have a bucket in wh.id yet, create one
      for (const [existingId, upd] of updatedBySku.entries()) {
        const hasBucketInWh = updatedBuckets.some(
          (b) => b.partId === existingId && b.warehouseId === wh.id
        );
        if (!hasBucketInWh) {
          updatedBuckets.unshift({
            id: `sb-updblk-${Date.now()}-${existingId}`,
            storeSlug: input.storeSlug,
            warehouseId: wh.id,
            partId: existingId,
            onHand: Math.max(0, Math.round(Number(upd.initialOnHand) || 0)),
            reserved: 0,
            staged: 0,
            binLocation: upd.binLocation?.trim() || "A-01-R1",
            updatedAt: ts,
          });
        }
      }

      const activeChannelLabels = [
        input.channels.clientPortal ? "Client Portal" : null,
        input.channels.storeMarketplace ? "Store Marketplace" : null,
        input.channels.platformMarketplace ? "Platform Marketplace" : null,
      ]
        .filter(Boolean)
        .join(" + ") || "Internal Warehouse Only";

      return {
        ...prev,
        parts: [...addedParts, ...updatedExistingParts],
        stockBuckets: [...newBuckets, ...updatedBuckets],
        stockMovements: [...newMovements, ...prev.stockMovements],
        auditLogs: [
          {
            id: `aud-sblk-${Date.now()}`,
            scope: "store",
            storeSlug: input.storeSlug,
            actor: currentActorLabel(),
            actionAr: `استيراد جماعي للأصناف والصور (${importedCount} صنف) إلى ${wh.code}`,
            actionEn: `Visual bulk imported ${importedCount} spare parts into ${wh.code}`,
            target: wh.code,
            notes: `Channels: ${activeChannelLabels}`,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    showToast(
      `تم استيراد واعتماد ${importedCount} صنف بنجاح في المستودع ${wh.code}`,
      `Successfully bulk-imported ${importedCount} spare parts into ${wh.code}`
    );
    return importedCount;
  };

  const bulkImportPartsCsv = (storeSlug: string, warehouseId: string, rawCsv: string): number => {
    if (!canCurrentRole("manage_catalog")) {
      showToast("استيراد الأصناف يتطلب صلاحية إدارة الكتالوج", "CSV import requires catalog permission");
      return 0;
    }
    const store = state.stores.find((s) => s.slug === storeSlug);
    const wh =
      state.warehouses.find((w) => w.id === warehouseId) ||
      state.warehouses.find((w) => w.storeSlug === storeSlug);
    if (!store || !wh) return 0;

    const lines = rawCsv
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return 0;

    const ts = nowFormatted();
    const addedParts: PartRecord[] = [];
    const addedBuckets: SpmpSeedState["stockBuckets"] = [];
    let count = 0;

    for (const line of lines) {
      const cols = line.split(/[,;\t]+/).map((c) => c.trim());
      if (cols.length < 3) continue;
      if (cols[0].toLowerCase() === "sku" || cols[0].includes("رمز")) continue;
      const [skuRaw, oemRaw, nameArRaw, nameEnRaw, brandRaw, priceRaw, wholesaleRaw, qtyRaw] = cols;
      const sku = (skuRaw || `SKU-${Date.now()}-${count}`).toUpperCase();
      const oemNumber = (oemRaw || sku).toUpperCase();
      const retailPrice = Math.max(1, Number(priceRaw) || 100);
      const wholesalePrice = Math.max(1, Number(wholesaleRaw) || Math.round(retailPrice * 0.9));
      const initialQty = Math.max(0, Number(qtyRaw) || 10);
      const partId = `pt-csv-${Date.now()}-${count}`;

      addedParts.push({
        id: partId,
        storeSlug,
        sku,
        oemNumber,
        interchangeNumbers: [oemNumber],
        brand: brandRaw || "OEM",
        nameAr: nameArRaw || sku,
        nameEn: nameEnRaw || nameArRaw || sku,
        vertical: store.primaryVertical,
        condition: "oem",
        unitLabelAr: "حبة / قطعة",
        unitLabelEn: "Piece",
        packSize: 4,
        currency: store.defaultCurrency,
        unitPrice: retailPrice,
        wholesalePrice,
        unitCost: 0,
        minReorderQty: 6,
        maxStockQty: 60,
        portalPublishStatus: "published",
        unitOptions: [
          { code: "piece", labelAr: "حبة / قطعة", labelEn: "Piece", factor: 1, unitPrice: retailPrice },
          { code: "set", labelAr: "طقم (4)", labelEn: "Set (4)", factor: 4, unitPrice: wholesalePrice * 4 },
          {
            code: "box",
            labelAr: "كرتون جملة (12)",
            labelEn: "Box (12)",
            factor: 12,
            unitPrice: Math.round(retailPrice * 0.85 * 12 * 100) / 100,
          },
        ],
        warrantyAr: "ضمان مطابقة رقم القطعة OEM",
        warrantyEn: "OEM fitment warranty",
        schematic: "gear",
        fitments: [],
        isPublished: true,
      });

      addedBuckets.push({
        id: `sb-csv-${Date.now()}-${count}`,
        storeSlug,
        warehouseId: wh.id,
        partId,
        onHand: initialQty,
        reserved: 0,
        staged: 0,
        updatedAt: ts,
      });
      count += 1;
    }

    if (count === 0) return 0;

    setState((prev) => ({
      ...prev,
      parts: [...addedParts, ...prev.parts],
      stockBuckets: [...addedBuckets, ...prev.stockBuckets],
      auditLogs: [
        {
          id: `aud-csv-${Date.now()}`,
          scope: "store",
          storeSlug,
          actor: currentActorLabel(),
          actionAr: `استيراد دفعة أصناف CSV/Excel (${count} صنف)`,
          actionEn: `Bulk imported ${count} parts via CSV/Excel`,
          target: wh.code,
          notes: `${count} SKUs imported`,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    showToast(`تم استيراد ${count} صنف إلى الكتالوج والمستودع`, `Imported ${count} parts into catalog`);
    return count;
  };

  const postDirectGrnReceipt = (input: DirectGrnInput) => {
    if (!canCurrentRole("manage_procurement") && !canCurrentRole("manage_warehouse_stock")) {
      showToast("قيد الاستلام الوارد يتطلب صلاحية المشتريات أو المستودعات", "Direct GRN requires Procurement or Warehouse permission");
      return;
    }
    const part = state.parts.find((p) => p.id === input.partId);
    const wh = state.warehouses.find((w) => w.id === input.warehouseId);
    const vendor = state.vendors.find((v) => v.id === input.vendorId);
    if (!part || !wh || input.quantity <= 0) return;
    if (!guardStoreMutation(input.storeSlug)) return;

    const unitOption = (part.unitOptions || []).find((u) => u.code === input.unitCode);
    const factor = unitOption?.factor || 1;
    const baseUnitsReceived = Math.max(1, Math.round(input.quantity * factor));
    const totalValue = Math.round(input.quantity * Math.max(0.5, input.unitCost) * 100) / 100;
    const effectiveBaseCost = Math.round((totalValue / baseUnitsReceived) * 100) / 100;
    const ts = nowFormatted();
    const prefix = input.storeSlug.slice(0, 3).toUpperCase();
    const grnNumber = `GRN-${prefix}-${Math.floor(520 + Math.random() * 470)}`;
    const billNumber = `BILL-${prefix}-${Math.floor(620 + Math.random() * 370)}`;
    const partnerName = vendor?.nameAr || "توريد مباشر للمستودع";

    void persistLiveAction("/api/v1/procurement/grns", "POST", {
      vendor_id: vendor?.id,
      warehouse_id: wh.id,
      supplier_invoice_number: input.invoiceRef.trim() || undefined,
      variance_note: input.notes?.trim() || undefined,
      lines: [
        {
          part_id: part.id,
          unit_label: input.unitCode || undefined,
          received_qty: input.quantity,
          rejected_qc_qty: 0,
          unit_cost: Math.max(0.01, input.unitCost),
        },
      ],
    }, input.storeSlug).catch((err) => {
      showToast("تعذر ترحيل سند الاستلام الوارد على الخادم", `Direct GRN failed: ${err instanceof Error ? err.message : "error"}`);
    });

    setState((prev) => {
      const nextBuckets = prev.stockBuckets.map((b) => ({ ...b }));
      let bucket = nextBuckets.find(
        (b) => b.warehouseId === wh.id && b.partId === part.id
      );
      if (!bucket) {
        bucket = {
          id: `sb-dgrn-${Date.now()}`,
          storeSlug: input.storeSlug,
          warehouseId: wh.id,
          partId: part.id,
          onHand: 0,
          reserved: 0,
          staged: 0,
          updatedAt: ts,
        };
        nextBuckets.push(bucket);
      }
      bucket.onHand += baseUnitsReceived;
      bucket.updatedAt = ts;

      return {
        ...prev,
        parts: prev.parts.map((p) =>
          p.id === part.id ? { ...p, unitCost: effectiveBaseCost } : p
        ),
        stockBuckets: nextBuckets,
        stockMovements: [
          {
            id: `mv-dgrn-${Date.now()}`,
            storeSlug: input.storeSlug,
            warehouseCode: wh.code,
            partSku: part.sku,
            movementType: "grn_receipt",
            deltaOnHand: baseUnitsReceived,
            deltaReserved: 0,
            deltaStaged: 0,
            availableAfter: computeAvailableBucket(bucket),
            reference: `${grnNumber} (${input.quantity}× ${unitOption?.labelEn || input.unitCode})`,
            actor: currentActorLabel(),
            createdAt: ts,
          },
          ...prev.stockMovements,
        ],
        grns: [
          {
            id: `grn-${Date.now()}`,
            grnNumber,
            poNumber: input.invoiceRef.trim() || "DIRECT-GRN",
            storeSlug: input.storeSlug,
            vendorId: vendor?.id || "vnd-direct",
            warehouseId: wh.id,
            receivedAcceptedQty: baseUnitsReceived,
            rejectedQcQty: 0,
            qcStatus: "passed",
            varianceNote:
              input.notes?.trim() ||
              `استلام وارد مباشر (${input.quantity} ${unitOption?.labelAr || "وحدة"} = +${baseUnitsReceived} رصيد أساسي)`,
            receivedBy: currentActorLabel(),
            createdAt: ts,
          },
          ...prev.grns,
        ],
        vendorBills: vendor
          ? [
            {
              id: `bill-${Date.now()}`,
              billNumber,
              poNumber: input.invoiceRef.trim() || "DIRECT-GRN",
              grnNumber,
              storeSlug: input.storeSlug,
              vendorId: vendor.id,
              currency: part.currency,
              totalAmount: totalValue,
              paidAmount: 0,
              status: "unpaid",
              dueDate: ts.slice(0, 10),
              createdAt: ts,
            },
            ...prev.vendorBills,
          ]
          : prev.vendorBills,
        journals: [
          {
            id: `jrn-dgrn-${Date.now()}`,
            entryNumber: `JRN-2026-${Math.floor(130 + Math.random() * 860)}`,
            storeSlug: input.storeSlug,
            date: ts.slice(0, 10),
            reference: `${grnNumber}${input.invoiceRef ? ` / ${input.invoiceRef.trim()}` : ""}`,
            descriptionAr: `قيد استلام وارد مباشر (+${baseUnitsReceived} ${part.sku}) — ${partnerName}`,
            descriptionEn: `Direct GRN stock receipt (+${baseUnitsReceived} ${part.sku}) — ${vendor?.nameEn || "Direct Supplier"
              }`,
            currency: part.currency,
            status: "posted",
            partnerType: "vendor",
            partnerName,
            lines: [
              {
                accountCode: "114100",
                accountNameAr: "حساب مراقبة المخزون السلعي (Inventory Control)",
                accountNameEn: "Merchandise inventory control",
                debit: totalValue,
                credit: 0,
              },
              {
                accountCode: "211100",
                accountNameAr: "حساب مراقبة ذمم الموردين (AP Control)",
                accountNameEn: "Accounts payable control",
                debit: 0,
                credit: totalValue,
              },
            ],
          },
          ...prev.journals,
        ],
        auditLogs: [
          {
            id: `aud-dgrn-${Date.now()}`,
            scope: "store",
            storeSlug: input.storeSlug,
            actor: currentActorLabel(),
            actionAr: `ترحيل قيد استلام وارد ${grnNumber} (+${baseUnitsReceived} ${part.sku})`,
            actionEn: `Posted Direct GRN ${grnNumber} (+${baseUnitsReceived} ${part.sku})`,
            target: grnNumber,
            notes: formatMoney(totalValue, part.currency),
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    showToast(
      `تم ترحيل قيد الاستلام الوارد ${grnNumber} (+${baseUnitsReceived} وحدة) والقيد المزدوج`,
      `Posted Direct GRN ${grnNumber} (+${baseUnitsReceived} base units) & balanced GL entry`
    );
  };

  // =========================================================================
  // WORKSHOP CLIENT PORTAL AUTH, CUSTOMER SUB-LEDGERS & MULTI-UNIT ORDERING
  // =========================================================================
  const getActiveWorkshopClient = (storeSlug?: string): WorkshopClientAccount | null => {
    const slug = storeSlug || activeStoreSlug;
    const clientId = activeClientByStore[slug];
    if (!clientId) return null;
    return (
      state.workshopClients.find((c) => c.id === clientId && c.storeSlug === slug) || null
    );
  };

  const loginWorkshopClient = (
    storeSlug: string,
    identifier: string,
    pinCode: string
  ): WorkshopClientAccount | null => {
    const needle = identifier.trim().toLowerCase();
    const needleDigits = identifier.replace(/\D/g, "");
    const pin = pinCode.trim();
    if (!needle || !pin) return null;

    const matched = state.workshopClients.find((c) => {
      if (c.storeSlug !== storeSlug) return false;
      const phoneDigits = c.phone.replace(/\D/g, "");
      const idMatch =
        c.email.toLowerCase() === needle ||
        c.code.toLowerCase() === needle ||
        (needleDigits.length >= 6 && phoneDigits.endsWith(needleDigits));
      return idMatch && c.pinCode === pin;
    });

    if (!matched) {
      showToast("بيانات دخول العميل أو رمز PIN غير صحيح", "Invalid client phone/email or PIN");
      return null;
    }
    if (matched.status === "suspended") {
      showToast("حساب العميل موقوف مؤقتاً — راجع إدارة المتجر", "Client account is suspended");
      return null;
    }

    setActiveClientByStore((prev) => ({ ...prev, [storeSlug]: matched.id }));
    showToast(`مرحباً بك في بوابة العملاء: ${matched.nameAr}`, `Signed in as ${matched.nameEn}`);
    return matched;
  };

  const loginWorkshopClientDemo = (
    storeSlug: string,
    clientId: string
  ): WorkshopClientAccount | null => {
    if (!import.meta.env.DEV || !isDemoDataEnabled()) {
      showToast(
        "الدخول السريع معطّل في بيئة الإنتاج — يرجى تسجيل الدخول برقم العميل ورمز PIN",
        "Quick demo login is disabled in production — sign in with client credentials and PIN"
      );
      return null;
    }
    const matched = state.workshopClients.find(
      (c) => c.storeSlug === storeSlug && c.id === clientId
    );
    if (!matched) return null;
    setActiveClientByStore((prev) => ({ ...prev, [storeSlug]: matched.id }));
    showToast(`تم الدخول السريع بحساب العميل: ${matched.nameAr}`, `Signed in to ${matched.nameEn}`);
    return matched;
  };

  const logoutWorkshopClient = (storeSlug: string) => {
    setActiveClientByStore((prev) => ({ ...prev, [storeSlug]: null }));
    showToast("تم تسجيل الخروج من بوابة العملاء", "Signed out of Client Portal");
  };

  const registerWorkshopClient = (
    input: RegisterWorkshopClientInput
  ): WorkshopClientAccount | null => {
    const store =
      state.stores.find((s) => s.slug === input.storeSlug) ||
      (activeStore.slug === input.storeSlug ? activeStore : null);
    if (!store || !input.nameAr.trim() || (!input.phone.trim() && !input.email?.trim())) {
      return null;
    }

    const existingStoreClients = state.workshopClients.filter(
      (c) => c.storeSlug === input.storeSlug
    );
    const nextIdx = existingStoreClients.length + 11;
    const coaSubAccountCode =
      input.remoteCoaCode?.trim() || `1121${String(Math.min(98, nextIdx)).padStart(2, "0")}`;
    const clientCode =
      input.remoteCode?.trim() ||
      `CUS-${input.storeSlug.slice(0, 3).toUpperCase()}-${String(
        existingStoreClients.length + 1
      ).padStart(2, "0")}`;
    const ts = nowFormatted();
    const clientId = input.remoteId?.trim() || `cli-${Date.now()}`;

    const newClient: WorkshopClientAccount = {
      id: clientId,
      code: clientCode,
      storeSlug: input.storeSlug,
      coaSubAccountCode,
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn?.trim() || input.nameAr.trim(),
      contactPerson: input.contactPerson.trim() || input.nameAr.trim(),
      phone: input.phone.trim(),
      email:
        input.email?.trim() ||
        `${clientCode.toLowerCase()}@${input.storeSlug}.ye`,
      cityAr: input.cityAr.trim() || store.cityAr,
      cityEn: input.cityAr.trim() || store.cityEn,
      taxOrCrNumber: input.taxOrCrNumber?.trim() || undefined,
      pinCode: input.pinCode.trim() || "1234",
      status: input.autoActivate === false ? "pending" : "active",
      currency: store.defaultCurrency,
      creditLimit:
        input.creditLimit ??
        (store.defaultCurrency === "YER" ? 800000 : 2000),
      openingBalance: Math.max(0, input.openingBalance || 0),
      repeatPartIds: [],
      fleetAssets: [],
      createdAt: ts,
    };

    const newCoaNode: Coa6AccountNode = {
      id: `coa-${input.storeSlug}-${coaSubAccountCode}-${Date.now()}`,
      storeSlug: input.storeSlug,
      code: coaSubAccountCode,
      parentCode: "112110",
      generation: 6,
      nameAr: `ذمة العميل: ${newClient.nameAr}`,
      nameEn: `Customer AR: ${newClient.nameEn}`,
      category: "asset",
      nature: "debit",
      isPostable: true,
      linkedPartnerId: clientId,
    };

    const staffTok = getAuthToken();
    const shouldPersistAsStaff =
      !input.skipServerPersist &&
      Boolean(staffTok) &&
      !staffTok.startsWith("spmp_portal_") &&
      (activeShellRef.current === "workspace" ||
        activeShellRef.current === "admin" ||
        isStaffOrAdminSurface());

    if (shouldPersistAsStaff) {
      void persistLiveAction("/api/v1/portal-clients", "POST", {
        workshop_name: newClient.nameAr,
        contact_name: newClient.contactPerson,
        phone: newClient.phone,
        email: newClient.email,
        password: newClient.pinCode,
        credit_status: newClient.status === "active" ? "APPROVED" : "PENDING",
        credit_limit: newClient.creditLimit,
        currency: newClient.currency,
        opening_balance: newClient.openingBalance,
      }, input.storeSlug).then((remote) => {
        if (!remote?.id) return;
        const remoteId = String(remote.id);
        const remoteCode = String(remote.client_code || newClient.code);
        const remoteAcc = String(remote.coa_account_code || coaSubAccountCode);
        setState((prev) => ({
          ...prev,
          workshopClients: prev.workshopClients.map((c) =>
            c.id === clientId ? { ...c, id: remoteId, code: remoteCode, coaSubAccountCode: remoteAcc } : c
          ),
        }));
      }).catch(() => undefined);
    }

    setState((prev) => {
      const existingIdx = prev.workshopClients.findIndex(
        (c) =>
          c.id === newClient.id ||
          (c.storeSlug === input.storeSlug && c.code === newClient.code)
      );
      const nextClients =
        existingIdx >= 0
          ? prev.workshopClients.map((c, idx) =>
              idx === existingIdx ? { ...c, ...newClient } : c
            )
          : [newClient, ...prev.workshopClients];

      return {
        ...prev,
        workshopClients: nextClients,
        coa6Nodes: prev.coa6Nodes.some(
          (n) => n.storeSlug === input.storeSlug && n.code === coaSubAccountCode
        )
          ? prev.coa6Nodes
          : [...prev.coa6Nodes, newCoaNode],
        notifications: input.silent
          ? prev.notifications
          : [
              {
                id: `ntf-cli-${Date.now()}`,
                storeSlug: input.storeSlug,
                titleAr: `تسجيل حساب عميل جديد (${newClient.nameAr})`,
                titleEn: `New Workshop Client Registered (${newClient.nameEn})`,
                detailAr: `تم فتح حساب فرعي رقم ${coaSubAccountCode} للعميل ${newClient.nameAr}.`,
                detailEn: `Sub-ledger ${coaSubAccountCode} assigned to ${newClient.nameEn}.`,
                category: "order",
                isRead: false,
                createdAt: ts,
              },
              ...prev.notifications,
            ],
        auditLogs: input.silent
          ? prev.auditLogs
          : [
              {
                id: `aud-cli-${Date.now()}`,
                scope: "store",
                storeSlug: input.storeSlug,
                actor: newClient.nameAr,
                actionAr: `تسجيل عميل بوابة وربطه بالحساب الفرعي (${coaSubAccountCode})`,
                actionEn: `Registered workshop client linked to COA-6 (${coaSubAccountCode})`,
                target: clientCode,
                notes: newClient.phone,
                timestamp: ts,
              },
              ...prev.auditLogs,
            ],
      };
    });

    if (newClient.status === "active") {
      setActiveClientByStore((prev) => ({ ...prev, [input.storeSlug]: newClient.id }));
    }
    if (!input.silent) {
      showToast(
        `تم إنشاء حساب العميل ${newClient.nameAr} وربطه بدفتر الذمم (${coaSubAccountCode})`,
        `Created client ${newClient.nameEn} with sub-ledger ${coaSubAccountCode}`
      );
    }
    return newClient;
  };

  const updateWorkshopClient = (clientId: string, patch: Partial<WorkshopClientAccount>) => {
    setState((prev) => ({
      ...prev,
      workshopClients: prev.workshopClients.map((c) =>
        c.id === clientId ? { ...c, ...patch } : c
      ),
    }));
    showToast("تم تحديث ملف العميل والحد الائتماني", "Updated workshop client account");
  };

  const toggleClientRepeatPart = (clientId: string, partId: string) => {
    setState((prev) => ({
      ...prev,
      workshopClients: prev.workshopClients.map((c) => {
        if (c.id !== clientId) return c;
        const exists = c.repeatPartIds.includes(partId);
        return {
          ...c,
          repeatPartIds: exists
            ? c.repeatPartIds.filter((id) => id !== partId)
            : [...c.repeatPartIds, partId],
        };
      }),
    }));
  };

  const computeClientStatement = (clientId: string): ClientStatementSummary => {
    const client = state.workshopClients.find((c) => c.id === clientId);
    if (!client) {
      return {
        openingBalance: 0,
        totalDebits: 0,
        totalCredits: 0,
        balanceDue: 0,
        creditLimit: 0,
        availableCredit: 0,
        rows: [],
      };
    }

    // In production/live mode, compute strictly from posted PostgreSQL journal entries
    // matching this client's AR sub-account (1121xxxx) rather than billing unposted/submitted orders.
    if (!isDemoDataEnabled()) {
      const subCode = client.coaSubAccountCode;
      const postedJournals = state.journals
        .filter((j) => j.storeSlug === client.storeSlug && j.status === "posted")
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date));

      const rows: ClientStatementRow[] = [];
      let running = client.openingBalance;
      let totalDebits = client.openingBalance;
      let totalCredits = 0;

      if (client.openingBalance > 0) {
        rows.push({
          id: `stm-open-${client.id}`,
          date: client.createdAt.slice(0, 10) || "2026-01-01",
          reference: `OPEN-${subCode}`,
          kind: "opening",
          descriptionAr: `رصيد افتتاحي مقيد على الحساب الفرعي (${subCode})`,
          descriptionEn: `Opening sub-ledger balance (${subCode})`,
          debit: client.openingBalance,
          credit: 0,
          runningBalance: running,
        });
      }

      for (const jrn of postedJournals) {
        const matchingLines = jrn.lines.filter((ln) => ln.accountCode === subCode);
        if (matchingLines.length === 0) continue;
        const dr = Math.round(matchingLines.reduce((s, ln) => s + (ln.baseDebit ?? ln.debit), 0) * 100) / 100;
        const cr = Math.round(matchingLines.reduce((s, ln) => s + (ln.baseCredit ?? ln.credit), 0) * 100) / 100;
        if (dr === 0 && cr === 0) continue;
        running = Math.round((running + dr - cr) * 100) / 100;
        totalDebits = Math.round((totalDebits + dr) * 100) / 100;
        totalCredits = Math.round((totalCredits + cr) * 100) / 100;
        rows.push({
          id: `stm-jrn-${jrn.id}`,
          date: jrn.date.slice(0, 10),
          reference: jrn.entryNumber || jrn.reference || jrn.id.slice(0, 8),
          kind: dr >= cr ? "invoice" : "payment",
          descriptionAr: jrn.descriptionAr,
          descriptionEn: jrn.descriptionEn,
          debit: dr,
          credit: cr,
          runningBalance: running,
        });
      }

      return {
        openingBalance: client.openingBalance,
        totalDebits,
        totalCredits,
        balanceDue: running,
        creditLimit: client.creditLimit,
        availableCredit: Math.max(0, Math.round((client.creditLimit - running) * 100) / 100),
        rows,
      };
    }

    const matchName = (name?: string) => {
      if (!name) return false;
      const n = name.toLowerCase();
      return (
        n.includes(client.nameAr.toLowerCase()) ||
        n.includes(client.nameEn.toLowerCase()) ||
        client.nameAr.toLowerCase().includes(n)
      );
    };

    const events: Array<{
      id: string;
      date: string;
      reference: string;
      kind: "invoice" | "payment";
      descriptionAr: string;
      descriptionEn: string;
      debit: number;
      credit: number;
      itemsSummary?: string;
    }> = [];

    for (const ord of state.orders) {
      if (ord.storeSlug !== client.storeSlug) continue;
      if (ord.status === "cancelled") continue;
      if (ord.customerAccountId === client.id || matchName(ord.customerName)) {
        if (ord.isEstimatedTotal && ord.status === "submitted") continue;
        events.push({
          id: `stm-ord-${ord.id}`,
          date: ord.createdAt.slice(0, 10),
          reference: ord.orderNumber,
          kind: "invoice",
          descriptionAr: `فاتورة / طلب توريد قطع غيار (${ord.items.length} بنود)`,
          descriptionEn: `Spare parts sales order / invoice (${ord.items.length} lines)`,
          debit: ord.totalAmount,
          credit: 0,
          itemsSummary: ord.items
            .map((it) => `${it.quantity}× ${it.sku} (${it.unitLabel || "قطعة"})`)
            .join(" · "),
        });
      }
    }

    for (const proof of state.paymentProofs) {
      if (proof.storeSlug !== client.storeSlug || proof.scope !== "buyer_order") continue;
      if (proof.status !== "approved") continue;
      if (proof.customerAccountId === client.id || matchName(proof.payerName)) {
        events.push({
          id: `stm-pay-${proof.id}`,
          date: proof.createdAt.slice(0, 10),
          reference: proof.referenceCode,
          kind: "payment",
          descriptionAr: `سند قبض معتمد (${labelPaymentMethod("ar", proof.method)})`,
          descriptionEn: `Approved payment receipt (${labelPaymentMethod("en", proof.method)})`,
          debit: 0,
          credit: proof.amount,
          itemsSummary: proof.transferReference,
        });
      }
    }

    events.sort((a, b) => a.date.localeCompare(b.date));

    const rows: ClientStatementRow[] = [];
    let running = client.openingBalance;
    let totalDebits = client.openingBalance;
    let totalCredits = 0;

    if (client.openingBalance > 0) {
      rows.push({
        id: `stm-open-${client.id}`,
        date: client.createdAt.slice(0, 10) || "2026-01-01",
        reference: `OPEN-${client.coaSubAccountCode}`,
        kind: "opening",
        descriptionAr: `رصيد افتتاحي مقيد على الحساب الفرعي (${client.coaSubAccountCode})`,
        descriptionEn: `Opening sub-ledger balance (${client.coaSubAccountCode})`,
        debit: client.openingBalance,
        credit: 0,
        runningBalance: running,
      });
    }

    for (const ev of events) {
      running = Math.round((running + ev.debit - ev.credit) * 100) / 100;
      totalDebits = Math.round((totalDebits + ev.debit) * 100) / 100;
      totalCredits = Math.round((totalCredits + ev.credit) * 100) / 100;
      rows.push({
        ...ev,
        runningBalance: running,
      });
    }

    return {
      openingBalance: client.openingBalance,
      totalDebits,
      totalCredits,
      balanceDue: running,
      creditLimit: client.creditLimit,
      availableCredit: Math.max(0, Math.round((client.creditLimit - running) * 100) / 100),
      rows,
    };
  };

  const placeWorkshopPortalOrder = (input: WorkshopPortalOrderInput): OrderRecord | null => {
    const store = state.stores.find((s) => s.slug === input.storeSlug);
    if (!store || input.lines.length === 0) return null;

    const wsOrderSig = fastFingerprintHash(
      `${input.storeSlug}|${input.customerPhone}|${input.mode}|${JSON.stringify(input.lines)}`
    );
    if (!acquireSingleFlightLock(`order:workshop:${wsOrderSig}`, 1500)) {
      return null;
    }
    triggerProcessingFeedback({
      titleAr: "جارٍ إرسال طلب الورشة...",
      titleEn: "Submitting Workshop Order...",
      storeSlug: input.storeSlug,
      durationMs: 420,
    });

    const ts = nowFormatted();
    const prefix = input.storeSlug.slice(0, 3).toUpperCase();
    const orderNumber = `ORD-${prefix}-${Math.floor(1100 + Math.random() * 8800)}`;
    const qrVerifyCode = buildDocumentQrCode("INV", input.storeSlug, orderNumber);
    const primaryWh =
      state.warehouses.find((w) => w.id === input.warehouseId) ||
      state.warehouses.find((w) => w.storeSlug === input.storeSlug);

    let isEstimatedTotal = input.mode === "custom_rfq";
    const builtItems: OrderLineItem[] = [];
    const repeatIdsToAdd: string[] = [];

    for (let idx = 0; idx < input.lines.length; idx += 1) {
      const ln = input.lines[idx];
      const qty = Math.max(1, Number(ln.quantity) || 1);
      if (input.mode === "catalog" && ln.partId) {
        const part = state.parts.find((p) => p.id === ln.partId);
        if (!part) continue;
        const opt = (part.unitOptions || []).find((u) => u.code === ln.unitCode);
        const factor = opt?.factor || 1;
        const unitLabel = opt
          ? tr(lang, opt.labelAr, opt.labelEn)
          : tr(lang, part.unitLabelAr, part.unitLabelEn);
        const unitPrice =
          opt?.unitPrice ??
          Math.round((ln.unitCode === "piece" ? part.unitPrice : (part.wholesalePrice || part.unitPrice) * factor) * 100) /
          100;
        const lineTotal = Math.round(unitPrice * qty * 100) / 100;
        builtItems.push({
          partId: part.id,
          sku: part.sku,
          oemNumber: part.oemNumber,
          nameAr: part.nameAr,
          nameEn: part.nameEn,
          quantity: qty,
          unitPrice,
          lineTotal,
          unitCode: ln.unitCode,
          unitLabel,
          unitFactor: factor,
        });
        repeatIdsToAdd.push(part.id);
      } else {
        isEstimatedTotal = true;
        const label = ln.customPartName?.trim() || `صنف قطع غيار خاص #${idx + 1}`;
        const oemSpec = ln.customOemOrSpec?.trim() || "CUSTOM-OEM";
        const unitLabel =
          ln.unitCode === "box"
            ? "كرتون"
            : ln.unitCode === "set"
              ? "طقم"
              : "حبة / قطعة";
        builtItems.push({
          partId: `custom-${Date.now()}-${idx}`,
          sku: `CUSTOM-${idx + 1}`,
          oemNumber: oemSpec,
          nameAr: label,
          nameEn: label,
          quantity: qty,
          unitPrice: 0,
          lineTotal: 0,
          unitCode: ln.unitCode,
          unitLabel,
          unitFactor: 1,
          isEstimatedCustom: true,
        });
      }
    }

    if (builtItems.length === 0) return null;
    const totalAmount = builtItems.reduce((s, it) => s + it.lineTotal, 0);

    const newOrder: OrderRecord = {
      id: `ord-${Date.now()}`,
      orderNumber,
      storeSlug: input.storeSlug,
      customerAccountId: input.clientId,
      customerName: input.customerName.trim() || "ورشة عميل البوابة",
      customerPhone: input.customerPhone.trim() || "+967 770 000 000",
      customerCity: input.customerCity.trim() || store.cityAr,
      status: "submitted",
      currency: store.defaultCurrency,
      totalAmount,
      isEstimatedTotal,
      deliveryMode: input.deliveryMode,
      preferredWindow: input.preferredWindow.trim() || undefined,
      qrVerifyCode,
      warehouseId: primaryWh?.id || "wh-san-01",
      notes: [
        input.deliveryMode === "pickup" ? "استلام من المستودع" : "توصيل لموقع العميل",
        input.preferredWindow.trim(),
        input.notes.trim(),
      ]
        .filter(Boolean)
        .join(" · "),
      createdAt: ts,
      items: builtItems,
      messages: [
        {
          id: `om-prt-${Date.now()}`,
          senderRole: "buyer",
          senderName: input.customerName.trim(),
          body: isEstimatedTotal
            ? `تم إرسال طلب قطع غيار خاص (تقديري يعتمد عند المراجعة) بعدد ${builtItems.length} بنود.`
            : `تم إرسال طلب شراء من كتالوج البوابة (${builtItems.length} بنود) بقيمة ${formatMoney(
              totalAmount,
              store.defaultCurrency
            )}.`,
          createdAt: ts,
        },
      ],
    };

    setState((prev) => ({
      ...prev,
      orders: [newOrder, ...prev.orders],
      workshopClients:
        input.saveToRepeatBasket && input.clientId && repeatIdsToAdd.length > 0
          ? prev.workshopClients.map((c) =>
            c.id === input.clientId
              ? {
                ...c,
                repeatPartIds: Array.from(new Set([...c.repeatPartIds, ...repeatIdsToAdd])),
              }
              : c
          )
          : prev.workshopClients,
      notifications: [
        {
          id: `ntf-pord-${Date.now()}`,
          storeSlug: input.storeSlug,
          titleAr: `طلب بوابة عملاء وارد (${orderNumber})`,
          titleEn: `Inbound Client Portal Order (${orderNumber})`,
          detailAr: `${newOrder.customerName} أرسل طلباً (${builtItems.length} بنود).`,
          detailEn: `${newOrder.customerName} submitted a ${builtItems.length}-line portal order.`,
          category: "order",
          isRead: false,
          createdAt: ts,
        },
        ...prev.notifications,
      ],
    }));

    showToast(
      `تم تسجيل وإرسال طلب البوابة ${orderNumber} بنجاح`,
      `Portal order ${orderNumber} submitted to store`
    );
    return newOrder;
  };

  // =========================================================================
  // 6-GENERATION CHART OF ACCOUNTS (COA-6) & .SPMPBAK SNAPSHOT BACKUPS
  // =========================================================================
  const addCoa6Account = async (input: AddCoa6AccountInput): Promise<boolean> => {
    if (!canCurrentRole("manage_treasury_accounting")) {
      showToast("إدارة الدليل المحاسبي تتطلب صلاحية المحاسب أو مدير المتجر", "COA-6 changes require Accountant or Store Admin");
      return false;
    }
    if (!guardStoreMutation(input.storeSlug)) return false;
    const cleanCode = input.code.trim();
    if (!cleanCode || !input.nameAr.trim()) return false;
    if (
      state.coa6Nodes.some(
        (n) => n.storeSlug === input.storeSlug && n.code === cleanCode
      )
    ) {
      showToast("رمز الحساب موجود مسبقاً في شجرة حسابات المتجر", "Account code already exists in store COA-6");
      return false;
    }

    const row = await requestLiveJson<Record<string, unknown>>(
      "/api/v1/accounting/accounts",
      "POST",
      {
        code: cleanCode,
        parent_code: input.parentCode,
        level: input.generation,
        name_en: input.nameEn.trim() || input.nameAr.trim(),
        name_ar: input.nameAr.trim(),
        category: input.category,
        normal_balance: input.nature,
        is_postable: input.isPostable,
        is_control_account: false,
      },
      input.storeSlug
    );
    const node = asCoa6Node(row, input.storeSlug);
    const ts = nowFormatted();
    setState((prev) => ({
      ...prev,
      coa6Nodes: [...prev.coa6Nodes.filter((n) => n.id !== node.id), node].sort((a, b) =>
        a.code.localeCompare(b.code)
      ),
      auditLogs: [
        {
          id: `aud-coa-${Date.now()}`,
          scope: "store",
          storeSlug: input.storeSlug,
          actor: currentUser?.actorId || currentActorLabel(),
          actionAr: `إضافة حساب في الدليل الشجري ج${input.generation} (${cleanCode} — ${node.nameAr})`,
          actionEn: `Added G${input.generation} COA-6 account (${cleanCode} — ${node.nameEn})`,
          target: cleanCode,
          notes: input.parentCode ? `Parent: ${input.parentCode}` : "Root generation",
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    showToast(`تمت إضافة الحساب ${cleanCode} إلى الدليل المحاسبي`, `Added COA-6 account ${cleanCode}`);
    return true;
  };

  const upsertStoreJournal = (storeSlug: string, entry: JournalEntry) => {
    setState((prev) => ({
      ...prev,
      journals: [
        entry,
        ...prev.journals.filter((j) => j.id !== entry.id),
      ],
    }));
  };

  const createManualJournal = async (input: CreateManualJournalInput): Promise<JournalEntry> => {
    if (!canCurrentRole("manage_treasury_accounting")) {
      throw new Error("Manual journal creation requires Accountant or Store Admin role");
    }
    if (!guardStoreMutation(input.storeSlug, input.entryDate)) {
      throw new Error("Store or fiscal period is locked");
    }
    const store = state.stores.find((s) => s.slug === input.storeSlug);
    const fallbackCurrency = store?.defaultCurrency || input.currency;
    const raw = await requestLiveJson<Record<string, unknown>>(
      "/api/v1/accounting/journals",
      "POST",
      {
        entry_date: input.entryDate,
        currency: input.currency,
        description: input.description.trim(),
        counterparty_type: input.counterpartyType || null,
        counterparty_ref: input.counterpartyRef?.trim() || null,
        mode: input.mode,
        lines: input.lines.map((ln) => ({
          ...(ln.accountId && /^[0-9a-f-]{36}$/i.test(ln.accountId) ? { account_id: ln.accountId } : {}),
          account_code: ln.accountCode,
          debit: ln.debit.toFixed(2),
          credit: ln.credit.toFixed(2),
          description: ln.description?.trim() || null,
        })),
      },
      input.storeSlug
    );
    const mapped = asJournalEntry(raw, input.storeSlug, fallbackCurrency);
    upsertStoreJournal(input.storeSlug, mapped);
    showToast(
      input.mode === "draft"
        ? `تم حفظ مسودة القيد ${mapped.entryNumber}`
        : `تم تقديم القيد ${mapped.entryNumber} للاعتماد`,
      input.mode === "draft"
        ? `Saved draft journal ${mapped.entryNumber}`
        : `Submitted journal ${mapped.entryNumber} for approval`
    );
    return mapped;
  };

  const submitManualJournal = async (storeSlug: string, entryId: string): Promise<JournalEntry> => {
    const store = state.stores.find((s) => s.slug === storeSlug);
    const raw = await requestLiveJson<Record<string, unknown>>(
      `/api/v1/accounting/journals/${encodeURIComponent(entryId)}/submit`,
      "POST",
      {},
      storeSlug
    );
    const mapped = asJournalEntry(raw, storeSlug, store?.defaultCurrency || "YER");
    upsertStoreJournal(storeSlug, mapped);
    showToast(`تم تقديم القيد ${mapped.entryNumber} للاعتماد`, `Submitted ${mapped.entryNumber} for approval`);
    return mapped;
  };

  const approveManualJournal = async (storeSlug: string, entryId: string): Promise<JournalEntry> => {
    const store = state.stores.find((s) => s.slug === storeSlug);
    const raw = await requestLiveJson<Record<string, unknown>>(
      `/api/v1/accounting/journals/${encodeURIComponent(entryId)}/approve`,
      "POST",
      {},
      storeSlug
    );
    const mapped = asJournalEntry(raw, storeSlug, store?.defaultCurrency || "YER");
    upsertStoreJournal(storeSlug, mapped);
    showToast(`تم اعتماد وترحيل القيد ${mapped.entryNumber}`, `Approved & posted ${mapped.entryNumber}`);
    return mapped;
  };

  const rejectManualJournal = async (
    storeSlug: string,
    entryId: string,
    reason: string
  ): Promise<JournalEntry> => {
    const store = state.stores.find((s) => s.slug === storeSlug);
    const raw = await requestLiveJson<Record<string, unknown>>(
      `/api/v1/accounting/journals/${encodeURIComponent(entryId)}/reject`,
      "POST",
      { reason: reason.trim() },
      storeSlug
    );
    const mapped = asJournalEntry(raw, storeSlug, store?.defaultCurrency || "YER");
    upsertStoreJournal(storeSlug, mapped);
    showToast(`تم رفض القيد ${mapped.entryNumber}`, `Rejected journal ${mapped.entryNumber}`);
    return mapped;
  };

  const reverseManualJournal = async (
    storeSlug: string,
    entryId: string,
    entryDate: string,
    description?: string
  ): Promise<JournalEntry> => {
    const store = state.stores.find((s) => s.slug === storeSlug);
    const raw = await requestLiveJson<Record<string, unknown>>(
      `/api/v1/accounting/journals/${encodeURIComponent(entryId)}/reverse`,
      "POST",
      { entry_date: entryDate, ...(description?.trim() ? { description: description.trim() } : {}) },
      storeSlug
    );
    const reversal = asJournalEntry(raw, storeSlug, store?.defaultCurrency || "YER");
    setState((prev) => ({
      ...prev,
      journals: [
        reversal,
        ...prev.journals.map((j) => (j.id === entryId ? { ...j, isReversed: true } : j)),
      ],
    }));
    showToast(`تم ترحيل قيد العكس ${reversal.entryNumber}`, `Posted reversal ${reversal.entryNumber}`);
    return reversal;
  };

  const createStoreBackupSnapshot = (
    storeSlug: string,
    kind: "manual" | "pre_reset_safety" = "manual"
  ): BackupSnapshotMeta => {
    const ts = nowFormatted();
    const stamp = ts.replace(/[^0-9]/g, "").slice(0, 12);
    const filename = `${storeSlug}-${kind === "pre_reset_safety" ? "safety" : "backup"}-${stamp}.spmpbak`;
    const storeParts = state.parts.filter((p) => p.storeSlug === storeSlug);
    const storeOrders = state.orders.filter((o) => o.storeSlug === storeSlug);
    const storeJournals = state.journals.filter((j) => j.storeSlug === storeSlug);

    const payloadJson = JSON.stringify(
      {
        schemaVersion: "spmpbak-v4",
        exportedAt: ts,
        storeSlug,
        kind,
        data: {
          ...state,
          backupSnapshots: [],
        },
      },
      null,
      2
    );

    const snapshot: BackupSnapshotMeta = {
      id: `bak-${Date.now()}`,
      storeSlug,
      filename,
      createdAt: ts,
      actor: currentActorLabel(),
      kind,
      partsCount: storeParts.length,
      ordersCount: storeOrders.length,
      journalsCount: storeJournals.length,
      sizeBytes: payloadJson.length,
      rawJson: payloadJson,
    };

    setState((prev) => ({
      ...prev,
      backupSnapshots: [snapshot, ...(prev.backupSnapshots || []).slice(0, 14)],
      auditLogs: [
        {
          id: `aud-bak-${Date.now()}`,
          scope: "store",
          storeSlug,
          actor: currentActorLabel(),
          actionAr:
            kind === "pre_reset_safety"
              ? `حفظ نسخة أمان تلقائية قبل التهيئة (${filename})`
              : `إنشاء نسخة احتياطية كاملة للمتجر (${filename})`,
          actionEn:
            kind === "pre_reset_safety"
              ? `Auto-saved pre-reset safety backup (${filename})`
              : `Created store backup snapshot (${filename})`,
          target: filename,
          notes: `${storeParts.length} SKUs · ${storeOrders.length} orders · ${storeJournals.length} GL entries`,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    void persistLiveAction(
      `/api/v1/stores/${encodeURIComponent(storeSlug)}/backups`,
      "POST",
      {
        filename,
        kind,
        parts_count: storeParts.length,
        orders_count: storeOrders.length,
        journals_count: storeJournals.length,
        size_bytes: payloadJson.length,
      },
      storeSlug
    ).catch(() => undefined);

    if (kind === "manual") {
      showToast(`تم حفظ النسخة الاحتياطية ${filename}`, `Created backup snapshot ${filename}`);
    }
    return snapshot;
  };

  const controlledResetStore = (
    storeSlug: string,
    mode: "transactions_only" | "full_factory_reset"
  ) => {
    if (!canCurrentRole("manage_settings_backup")) {
      showToast("تهيئة البيانات تتطلب صلاحية مدير المتجر", "Controlled reset requires Store Admin");
      return;
    }
    if (!import.meta.env.DEV && !isDemoDataEnabled()) {
      showToast(
        "التصفير المدمّر معطّل في بيئة الإنتاج لحماية السجل المحاسبي",
        "Destructive store reset is disabled in production to protect financial ledger integrity"
      );
      return;
    }
    const storeJournalCount = state.journals.filter((j) => j.storeSlug === storeSlug).length;
    if (storeJournalCount > 0 && mode === "transactions_only") {
      showToast(
        `التصفير مرفوض: توجد ${storeJournalCount} قيود محاسبية مرحّلة لا يجوز يتمها`,
        `Reset blocked: ${storeJournalCount} posted ledger entries exist and cannot be orphaned`
      );
      return;
    }
    const safetySnap = createStoreBackupSnapshot(storeSlug, "pre_reset_safety");
    const ts = nowFormatted();

    if (mode === "transactions_only") {
      setState((prev) => ({
        ...prev,
        backupSnapshots: [
          safetySnap,
          ...(prev.backupSnapshots || []).filter((b) => b.id !== safetySnap.id),
        ],
        orders: prev.orders.filter((o) => o.storeSlug !== storeSlug),
        rfqs: prev.rfqs.filter((r) => r.storeSlug !== storeSlug),
        purchaseOrders: prev.purchaseOrders.filter((p) => p.storeSlug !== storeSlug),
        grns: prev.grns.filter((g) => g.storeSlug !== storeSlug),
        vendorBills: prev.vendorBills.filter((b) => b.storeSlug !== storeSlug),
        dispatchTrips: prev.dispatchTrips.filter((t) => t.storeSlug !== storeSlug),
        journals: prev.journals.filter((j) => j.storeSlug !== storeSlug),
        paymentProofs: prev.paymentProofs.filter(
          (p) => !(p.storeSlug === storeSlug && p.scope === "buyer_order")
        ),
        stockMovements: prev.stockMovements.filter((m) => m.storeSlug !== storeSlug),
        stockBuckets: prev.stockBuckets.map((b) =>
          b.storeSlug === storeSlug ? { ...b, reserved: 0, staged: 0, updatedAt: ts } : b
        ),
        auditLogs: [
          {
            id: `aud-rst-${Date.now()}`,
            scope: "store",
            storeSlug,
            actor: currentActorLabel(),
            actionAr: `تهيئة الحركات التشغيلية والمحاسبية مع الإبقاء على الكتالوج والدليل (نسخة أمان: ${safetySnap.filename})`,
            actionEn: `Cleared store transactions while preserving catalog & COA-6 (Safety: ${safetySnap.filename})`,
            target: storeSlug,
            notes: mode,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      }));
      showToast(
        "تم تصفير الحركات التشغيلية والقيود مع حفظ نسخة أمان تلقائية",
        "Cleared transactions while keeping catalog & COA-6 (safety backup saved)"
      );
      return;
    }

    const fresh = createInitialSpmpState();
    setState((prev) => ({
      ...fresh,
      backupSnapshots: [
        safetySnap,
        ...(prev.backupSnapshots || []).filter((b) => b.id !== safetySnap.id),
      ],
    }));
    showToast(
      "تمت إعادة ضبط المصنع للمتجر مع الاحتفاظ بنسخة الأمان قبل التهيئة",
      "Factory reset completed with automatic pre-reset safety backup preserved"
    );
  };

  const exportSnapshotJson = (): string => {
    return JSON.stringify(
      {
        schemaVersion: "spmpbak-v4",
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
        showToast("ملف النسخة الاحتياطية غير صالح أو لا يطابق بنية SPMP", "Invalid SPMP backup snapshot schema");
        return false;
      }
      const fallback = createInitialSpmpState();
      setState((prev) => ({
        ...fallback,
        ...candidate,
        workshopClients: Array.isArray(candidate.workshopClients)
          ? candidate.workshopClients
          : fallback.workshopClients,
        coa6Nodes: Array.isArray(candidate.coa6Nodes)
          ? candidate.coa6Nodes
          : fallback.coa6Nodes,
        backupSnapshots: prev.backupSnapshots || [],
      }));
      showToast(
        "تم استيراد واستعادة النسخة الاحتياطية للمتجر بنجاح",
        "Store backup snapshot imported and restored"
      );
      return true;
    } catch {
      showToast("تعذر قراءة ملف النسخة الاحتياطية — تحقق من الصياغة", "Failed to parse backup file");
      return false;
    }
  };

  const resetSampleData = () => {
    const fresh = createInitialSpmpState();
    setState(fresh);
    setActiveStoreSlugState(fresh.stores[0]?.slug || "");
    if (!isDemoDataEnabled()) {
      setCart([]);
      showToast("تمت إعادة ضبط الذاكرة المحلية", "Local state cache cleared");
      return;
    }
    setCart([{ partId: "pt-toy-pad", storeSlug: "sanaa-auto-parts", quantity: 1 }]);
    showToast(
      "تمت استعادة البيانات النموذجية الافتراضية لمنصة SPMP",
      "Restored built-in SPMP sample dataset"
    );
  };

  const setPlatformAccentTheme = (next: AccentThemeId) => {
    setAccentThemeState(next);
  };

  const setAdminAccentTheme = (next: AccentThemeId) => {
    const ts = nowFormatted();
    setState((prev) => ({
      ...prev,
      platformConfig: {
        ...(prev.platformConfig || DEFAULT_PLATFORM_STUDIO_CONFIG),
        adminAccentTheme: next,
        updatedAt: ts,
      },
    }));
  };

  const setStoreAccentTheme = (
    storeSlug: string,
    next: AccentThemeId,
    primaryColorHex?: string,
    secondaryColorHex?: string
  ) => {
    const meta = getIdentityThemeMeta(next);
    const resolvedPrimary =
      primaryColorHex && /^#[0-9a-f]{6}$/i.test(primaryColorHex) ? primaryColorHex : meta.primaryHex;
    const resolvedSecondary =
      secondaryColorHex && /^#[0-9a-f]{6}$/i.test(secondaryColorHex)
        ? secondaryColorHex
        : meta.secondaryHex;
    const ts = nowFormatted();
    setState((prev) => ({
      ...prev,
      stores: prev.stores.map((s) =>
        s.slug === storeSlug
          ? {
            ...s,
            accentTheme: next,
            primaryColor: resolvedPrimary,
            secondaryColor: resolvedSecondary,
          }
          : s
      ),
      auditLogs: [
        {
          id: `aud-theme-${Date.now()}`,
          scope: "store",
          storeSlug,
          actor: currentActorLabel(),
          actionAr: `تحديث سمة الهوية اللونية للمتجر (${meta.labelAr})`,
          actionEn: `Updated store identity color theme (${meta.labelEn})`,
          target: storeSlug,
          notes: `${next} · ${resolvedPrimary}`,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));
    void persistLiveAction(
      `/api/v1/tenants/${encodeURIComponent(storeSlug)}/branding`,
      "PATCH",
      {
        accent_theme: next,
        primary_color: resolvedPrimary,
        secondary_color: resolvedSecondary,
      },
      storeSlug
    ).catch(() => undefined);
  };

  const setAccentTheme = (next: AccentThemeId) => {
    if (activeShell === "admin") {
      setAdminAccentTheme(next);
      return;
    }
    if (isStoreSurfaceShell && currentStoreForTheme) {
      setStoreAccentTheme(currentStoreForTheme.slug, next);
      return;
    }
    setPlatformAccentTheme(next);
  };

  const cycleAccentTheme = () => {
    const order = IDENTITY_THEME_CATALOG.map((t) => t.id);
    const next = order[(order.indexOf(accentTheme) + 1) % order.length];
    setAccentTheme(next);
    const meta = getIdentityThemeMeta(next);
    showToast(meta.labelAr, `${meta.labelEn} Theme`);
  };

  const setGlowIntensity = (level: GlowIntensityId) => setGlowIntensityState(level);

  const recordLocalOfflineOperation = async (input: {
    operationType: string;
    module: string;
    storeSlug?: string;
    summaryAr: string;
    summaryEn: string;
    payload?: Record<string, unknown>;
  }) => {
    await enqueueOfflineOutboxMutation({
      operationType: input.operationType,
      module: input.module,
      storeSlug: input.storeSlug || activeStoreSlug,
      summaryAr: input.summaryAr,
      summaryEn: input.summaryEn,
      payload: input.payload || {},
    });
    const rows = await listOfflineOutboxMutations();
    setOutboxList(rows);
  };

  const setSimulatedOffline = (offline: boolean) => {
    setSimulatedOfflineState(offline);
    persistSimulatedOffline(offline);
    if (offline) {
      showToast(
        "تم تفعيل وضع العمل المحلي بدون إنترنت — تُحفظ العمليات في قاعدة IndexedDB المحلية",
        "Offline Local DB mode active — operations are queued in IndexedDB"
      );
    } else {
      showToast(
        "تمت استعادة الاتصال — جاري مزامنة طابور العمليات المحلي مع الخادم",
        "Online mode restored — syncing local IndexedDB outbox with server"
      );
      void syncOfflineOutboxNow();
    }
  };

  const syncOfflineOutboxNow = async () => {
    if (!isBrowserOnline || simulatedOffline) {
      showToast(
        "أوقف وضع عدم الاتصال أولاً لتنفيذ المزامنة مع الخادم السحابي",
        "Disable Offline Mode first to flush local sync queue to server"
      );
      return;
    }
    setIsSyncingLocalDb(true);
    try {
      const res = await flushOfflineOutboxToServer();
      const rows = await listOfflineOutboxMutations();
      setOutboxList(rows);
      if (res.ok) {
        setServerSyncMeta({
          lastSyncedAt: res.syncedAt,
          vectorClock: res.vectorClock,
        });
        showToast(
          `تمت مزامنة قاعدة البيانات المحلية بنجاح (${res.flushedCount} عملية · Vector v${res.vectorClock})`,
          `Local IndexedDB synced (${res.flushedCount} operations · Vector v${res.vectorClock})`
        );
      } else {
        showToast(
          "تعذر الوصول لنقطة المزامنة — العمليات محفوظة بأمان في قاعدة البيانات المحلية",
          "Sync endpoint unreachable — mutations remain safely persisted in IndexedDB"
        );
      }
    } finally {
      setIsSyncingLocalDb(false);
    }
  };

  const clearSyncedOutbox = async () => {
    await clearSyncedOutboxHistory();
    const rows = await listOfflineOutboxMutations();
    setOutboxList(rows);
    showToast("تم تنظيف سجل العمليات المتزامنة المكتملة", "Cleared completed sync history");
  };

  const localDbTelemetry: LocalDbTelemetry = useMemo(() => {
    const effectiveOnline = isBrowserOnline && !simulatedOffline;
    const queuedCount = outboxList.filter((m) => m.syncStatus !== "synced").length;
    const syncedCount = outboxList.filter((m) => m.syncStatus === "synced").length;
    return {
      dbName: "spmp_enterprise_local_db_v1",
      schemaVersion: 1,
      isBrowserOnline,
      simulatedOffline,
      effectiveOnline,
      isSyncing: isSyncingLocalDb,
      queuedCount,
      syncedCount,
      snapshotBytes: snapshotMeta.bytes,
      lastSnapshotAt: snapshotMeta.savedAt,
      lastServerSyncAt: serverSyncMeta.lastSyncedAt,
      serverVectorClock: serverSyncMeta.vectorClock,
      deviceId: getStandaloneDeviceId(),
      outbox: outboxList,
    };
  }, [
    isBrowserOnline,
    simulatedOffline,
    isSyncingLocalDb,
    outboxList,
    snapshotMeta,
    serverSyncMeta,
  ]);

  const updatePlatformStudioConfig = (patch: Partial<PlatformStudioConfig>) => {
    const ts = nowFormatted();
    if (patch.defaultAccentTheme) {
      setAccentThemeState(patch.defaultAccentTheme);
    }
    if (patch.defaultGlowIntensity) {
      setGlowIntensityState(patch.defaultGlowIntensity);
    }
    setState((prev) => ({
      ...prev,
      platformConfig: {
        ...(prev.platformConfig || DEFAULT_PLATFORM_STUDIO_CONFIG),
        ...patch,
        updatedAt: ts,
      },
      auditLogs: [
        {
          id: `aud-studio-${Date.now()}`,
          scope: "platform",
          actor: "Super-Admin",
          actionAr: "تحديث إعدادات استوديو الواجهة العامة والسمات لمنصة SPMP",
          actionEn: "Updated SPMP Landing Page Studio & Global Theme settings",
          target: "platform-landing-studio",
          notes: Object.keys(patch).join(", "),
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));
    void recordLocalOfflineOperation({
      operationType: "UPDATE_PLATFORM_STUDIO",
      module: "landing_studio",
      storeSlug: "platform",
      summaryAr: "تحديث استوديو الواجهة العامة للمنصة",
      summaryEn: "Updated Platform Landing Studio settings",
      payload: patch as Record<string, unknown>,
    });
    const token = getAuthToken();
    if (token && isBrowserOnline && !simulatedOffline) {
      void fetch("/api/v1/platform/config", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Admin-Token": token,
        },
        body: JSON.stringify(patch),
      }).catch(() => { });
    }
    showToast(
      "تم حفظ ونشر إعدادات استوديو المنصة والسمات بنجاح",
      "Saved and published Platform Studio & Theme configuration"
    );
  };

  const resetPlatformStudioConfig = () => {
    setAccentThemeState("emerald");
    setGlowIntensityState("balanced");
    setState((prev) => ({
      ...prev,
      platformConfig: {
        ...DEFAULT_PLATFORM_STUDIO_CONFIG,
        updatedAt: nowFormatted(),
      },
    }));
    showToast(
      "تمت استعادة الإعدادات الافتراضية لاستوديو الواجهة العامة",
      "Restored default Platform Landing Studio settings"
    );
  };

  const saveOperationalDraft = (input: {
    id?: string;
    scope: "platform" | "store";
    storeSlug?: string;
    module: OperationalModuleId;
    formKey: string;
    titleAr: string;
    titleEn: string;
    summary: string;
    formData: Record<string, unknown>;
  }): OperationalDraftRecord => {
    const ts = nowFormatted();
    const draftId = input.id || `drf-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const code = `DRF-${new Date().getFullYear()}-${String(
      (state.operationalDrafts?.length || 0) + 105
    )}`;
    const record: OperationalDraftRecord = {
      id: draftId,
      code,
      scope: input.scope,
      storeSlug: input.storeSlug,
      module: input.module,
      formKey: input.formKey,
      titleAr: input.titleAr,
      titleEn: input.titleEn,
      summary: input.summary,
      author: input.scope === "platform" ? "Super-Admin" : currentActorLabel(),
      formData: input.formData,
      updatedAt: ts,
    };

    setState((prev) => {
      const list = prev.operationalDrafts || [];
      const exists = list.some((d) => d.id === draftId);
      return {
        ...prev,
        operationalDrafts: exists
          ? list.map((d) => (d.id === draftId ? { ...record, code: d.code } : d))
          : [record, ...list],
        auditLogs: [
          {
            id: `aud-drf-${Date.now()}`,
            scope: input.scope,
            storeSlug: input.storeSlug,
            actor: record.author,
            actionAr: `حفظ مسودة تشغيلية (${record.code}): ${input.titleAr}`,
            actionEn: `Saved operational draft (${record.code}): ${input.titleEn}`,
            target: record.code,
            notes: input.summary,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    void recordLocalOfflineOperation({
      operationType: "SAVE_DRAFT",
      module: input.module,
      storeSlug: input.storeSlug || "platform",
      summaryAr: `مسودة: ${input.titleAr}`,
      summaryEn: `Draft: ${input.titleEn}`,
      payload: { code, formKey: input.formKey },
    });

    showToast(
      `تم حفظ العملية كمسودة (${code}) — يمكنك استكمالها أو إرسالها للاعتماد`,
      `Saved operation as Draft (${code}) — resume or submit for approval anytime`
    );
    return record;
  };

  const deleteOperationalDraft = (draftId: string) => {
    setState((prev) => ({
      ...prev,
      operationalDrafts: (prev.operationalDrafts || []).filter((d) => d.id !== draftId),
    }));
    showToast("تم حذف المسودة", "Draft deleted");
  };

  const submitOperationalApproval = (input: {
    draftId?: string;
    scope: "platform" | "store";
    storeSlug?: string;
    module: OperationalModuleId;
    titleAr: string;
    titleEn: string;
    impactSummary: string;
    actionType?: ApprovalActionType;
    actionPayload?: Record<string, unknown>;
  }): OperationalApprovalRecord => {
    const ts = nowFormatted();
    const code = `APR-${input.scope === "platform" ? "PLT" : "STR"}-${String(
      (state.operationalApprovals?.length || 0) + 401
    )}`;
    const record: OperationalApprovalRecord = {
      id: `apr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      code,
      scope: input.scope,
      storeSlug: input.storeSlug,
      module: input.module,
      titleAr: input.titleAr,
      titleEn: input.titleEn,
      impactSummary: input.impactSummary,
      requestedBy: input.scope === "platform" ? "Platform Operator" : currentActorLabel(),
      status: "pending_approval",
      stage: 2,
      actionType: input.actionType || "none",
      actionPayload: input.actionPayload,
      createdAt: ts,
      updatedAt: ts,
    };

    setState((prev) => ({
      ...prev,
      operationalDrafts: input.draftId
        ? (prev.operationalDrafts || []).filter((d) => d.id !== input.draftId)
        : prev.operationalDrafts || [],
      operationalApprovals: [record, ...(prev.operationalApprovals || [])],
      auditLogs: [
        {
          id: `aud-apr-sub-${Date.now()}`,
          scope: input.scope,
          storeSlug: input.storeSlug,
          actor: record.requestedBy,
          actionAr: `إرسال طلب اعتماد تشغيلي (${code}): ${input.titleAr}`,
          actionEn: `Submitted operational approval (${code}): ${input.titleEn}`,
          target: code,
          notes: input.impactSummary,
          timestamp: ts,
        },
        ...prev.auditLogs,
      ],
    }));

    void recordLocalOfflineOperation({
      operationType: "SUBMIT_APPROVAL",
      module: input.module,
      storeSlug: input.storeSlug || "platform",
      summaryAr: `طلب اعتماد (${code}): ${input.titleAr}`,
      summaryEn: `Approval Request (${code}): ${input.titleEn}`,
      payload: { code, actionType: input.actionType },
    });

    showToast(
      `تم رفع العملية لطابور الاعتمادات التشغيلية (${code})`,
      `Submitted operation to Operational Approvals queue (${code})`
    );
    return record;
  };

  const decideOperationalApproval = (
    approvalId: string,
    decision: "approved" | "rejected" | "returned_to_draft",
    reviewerNote = ""
  ) => {
    const target = (state.operationalApprovals || []).find((a) => a.id === approvalId);
    if (!target) return;
    const ts = nowFormatted();
    const reviewer = target.scope === "platform" ? "Super-Admin" : currentActorLabel();

    // Execute underlying atomic action when approved!
    if (decision === "approved" && target.actionType && target.actionPayload) {
      const p = target.actionPayload;
      if (target.actionType === "create_store" && typeof p.slug === "string") {
        const exists = state.stores.some((s) => s.slug === p.slug);
        if (!exists) {
          createStore({
            slug: String(p.slug),
            nameAr: String(p.nameAr || p.slug),
            nameEn: String(p.nameEn || p.nameAr || p.slug),
            taglineAr: String(p.taglineAr || "متجر معتمد على منصة SPMP"),
            taglineEn: String(p.taglineEn || "Verified SPMP store"),
            cityAr: String(p.cityAr || "صنعاء"),
            cityEn: String(p.cityEn || "Sana'a"),
            phone: String(p.phone || "+967 770 000 000"),
            defaultCurrency: (p.defaultCurrency as Currency) || "YER",
            planTier: (p.planTier as PlanTierId) || "pro",
            primaryVertical: (p.primaryVertical as PartVertical) || "auto_vehicle",
            marketplaceOptIn: p.marketplaceOptIn !== false,
          });
        }
      } else if (target.actionType === "toggle_store_status" && typeof p.storeSlug === "string") {
        toggleStoreActive(p.storeSlug);
      } else if (target.actionType === "update_landing_studio") {
        updatePlatformStudioConfig(p as Partial<PlatformStudioConfig>);
      } else if (
        target.actionType === "update_plan_pricing" &&
        typeof p.planId === "string" &&
        p.patch
      ) {
        updatePlanDefinition(p.planId as PlanTierId, p.patch as Partial<SaasPlanDefinition>);
      } else if (target.actionType === "create_part" && typeof p.sku === "string") {
        addPart(p as unknown as AddPartInput);
      } else if (
        target.actionType === "stock_adjustment" &&
        typeof p.storeSlug === "string" &&
        typeof p.warehouseId === "string" &&
        typeof p.partId === "string"
      ) {
        simulateStockOperation({
          mode: "adjust",
          storeSlug: p.storeSlug,
          sourceWarehouseId: p.warehouseId,
          partId: p.partId,
          quantity: Number(p.deltaOnHand || 0),
          reason: String(p.reason || `Approved ${target.code}`),
          requireApproval: false,
        });
      } else if (
        target.actionType === "update_client_credit" &&
        typeof p.clientId === "string"
      ) {
        updateWorkshopClient(p.clientId, {
          creditLimit: Number(p.creditLimit || 0),
        });
      }
    }

    setState((prev) => {
      let nextDrafts = prev.operationalDrafts || [];
      if (decision === "returned_to_draft") {
        nextDrafts = [
          {
            id: `drf-ret-${Date.now()}`,
            code: `DRF-RET-${target.code.slice(-3)}`,
            scope: target.scope,
            storeSlug: target.storeSlug,
            module: target.module,
            formKey: target.actionType || "returned_approval",
            titleAr: `[معادة للمسودة] ${target.titleAr}`,
            titleEn: `[Returned Draft] ${target.titleEn}`,
            summary: reviewerNote || target.impactSummary,
            author: target.requestedBy,
            formData: target.actionPayload || {},
            updatedAt: ts,
          },
          ...nextDrafts,
        ];
      }

      return {
        ...prev,
        operationalDrafts: nextDrafts,
        operationalApprovals: (prev.operationalApprovals || []).map((a) =>
          a.id === approvalId
            ? {
              ...a,
              status: decision,
              stage: decision === "approved" ? 3 : decision === "returned_to_draft" ? 1 : 3,
              reviewerNote:
                reviewerNote.trim() ||
                (decision === "approved"
                  ? "تم الاعتماد والتنفيذ الفوري"
                  : decision === "returned_to_draft"
                    ? "أعيدت كمسودة لاستكمال الملاحظات"
                    : "مرفوض"),
              reviewedBy: reviewer,
              updatedAt: ts,
            }
            : a
        ),
        auditLogs: [
          {
            id: `aud-apr-dec-${Date.now()}`,
            scope: target.scope,
            storeSlug: target.storeSlug,
            actor: reviewer,
            actionAr:
              decision === "approved"
                ? `اعتماد وتنفيذ الطلب التشغيلي (${target.code}): ${target.titleAr}`
                : decision === "returned_to_draft"
                  ? `إعادة الطلب التشغيلي (${target.code}) إلى المسودات`
                  : `رفض الطلب التشغيلي (${target.code}): ${target.titleAr}`,
            actionEn:
              decision === "approved"
                ? `Approved & executed (${target.code}): ${target.titleEn}`
                : decision === "returned_to_draft"
                  ? `Returned (${target.code}) to Drafts`
                  : `Rejected (${target.code}): ${target.titleEn}`,
            target: target.code,
            notes: reviewerNote || target.impactSummary,
            timestamp: ts,
          },
          ...prev.auditLogs,
        ],
      };
    });

    void recordLocalOfflineOperation({
      operationType: `APPROVAL_${decision.toUpperCase()}`,
      module: target.module,
      storeSlug: target.storeSlug || "platform",
      summaryAr: `قرار اعتماد (${target.code}): ${decision}`,
      summaryEn: `Approval decision (${target.code}): ${decision}`,
      payload: { approvalId, decision },
    });

    showToast(
      decision === "approved"
        ? `تم اعتماد وتنفيذ العملية (${target.code}) بنجاح`
        : decision === "returned_to_draft"
          ? `تمت إعادة العملية (${target.code}) لقائمة المسودات`
          : `تم رفض طلب الاعتماد (${target.code})`,
      decision === "approved"
        ? `Approved and executed operation (${target.code})`
        : decision === "returned_to_draft"
          ? `Returned operation (${target.code}) to Drafts`
          : `Rejected approval request (${target.code})`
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
        currentUser,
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
        updatePartInline,
        bulkImportPartsCsv,
        bulkImportStructuredParts,
        bulkSetPartPublishChannels,
        addWarehouse,
        toggleWarehouseActive,
        reconcileBucketPhysicalCount,
        postDirectGrnReceipt,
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
        markStoreNotificationRead,
        archiveReadStoreNotifications,
        replaceStoreNotifications,
        createStore,
        instantProvisionStore,
        toggleStoreActive,
        updatePlanDefinition,
        activeClientByStore,
        getActiveWorkshopClient,
        loginWorkshopClient,
        loginWorkshopClientDemo,
        logoutWorkshopClient,
        registerWorkshopClient,
        updateWorkshopClient,
        toggleClientRepeatPart,
        computeClientStatement,
        placeWorkshopPortalOrder,
        addCoa6Account,
        createManualJournal,
        submitManualJournal,
        approveManualJournal,
        rejectManualJournal,
        reverseManualJournal,
        createStoreBackupSnapshot,
        controlledResetStore,
        exportSnapshotJson,
        importSnapshotJson,
        resetSampleData,
        showToast,
        toasts,
        accentTheme,
        setAccentTheme,
        adminAccentTheme,
        setAdminAccentTheme,
        platformAccentTheme,
        setPlatformAccentTheme,
        setStoreAccentTheme,
        cycleAccentTheme,
        glowIntensity,
        setGlowIntensity,
        updatePlatformStudioConfig,
        resetPlatformStudioConfig,
        saveOperationalDraft,
        deleteOperationalDraft,
        submitOperationalApproval,
        decideOperationalApproval,
        localDbTelemetry,
        setSimulatedOffline,
        syncOfflineOutboxNow,
        clearSyncedOutbox,
        recordLocalOfflineOperation,
        offlineArchModalOpen,
        setOfflineArchModalOpen,
        globalProcessing,
        triggerProcessingFeedback,
        dismissProcessingFeedback,
        resolveLoginDestination,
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
