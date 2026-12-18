export type Language = "ar" | "en";
export type ThemeMode = "light" | "dark";
export type Currency = "YER" | "USD" | "SAR";
export type PartVertical = "auto_vehicle" | "industrial_generator_machinery";
export type ConditionGrade = "oem" | "aftermarket" | "refurbished" | "used";
export type PaymentMethod =
  | "kuraimi"
  | "jawali"
  | "onecash"
  | "jeeb"
  | "bank_transfer"
  | "cash";

export type OrderStatus =
  | "submitted"
  | "confirmed"
  | "staged"
  | "fulfilled"
  | "cancelled";

export type PlanTierId = "free" | "starter" | "pro" | "enterprise";

export type SchematicKind =
  | "gear"
  | "brake_disc"
  | "spin_filter"
  | "fuel_separator"
  | "alternator"
  | "avr_module"
  | "diesel_injector"
  | "turbocharger";

export type ShellId =
  | "landing"
  | "global_login"
  | "marketplace"
  | "storefront"
  | "hub"
  | "store_login"
  | "portal"
  | "workspace"
  | "admin";

export type AccentThemeId =
  | "emerald"
  | "cobalt"
  | "amber"
  | "teal"
  | "indigo"
  | "violet"
  | "rose";
export type GlowIntensityId = "subtle" | "balanced" | "dynamic" | "off";

export type OperationalModuleId =
  | "catalog"
  | "sales_rfqs"
  | "procurement"
  | "warehouse"
  | "dispatch"
  | "coa6"
  | "treasury_gl"
  | "clients"
  | "rbac_settings"
  | "platform_stores"
  | "platform_plans"
  | "landing_studio"
  | "platform_users";

export interface PlatformStudioConfig {
  platformBrandAr: string;
  platformBrandEn: string;
  platformSubtitleAr: string;
  platformSubtitleEn: string;
  heroEyebrowAr: string;
  heroEyebrowEn: string;
  heroTitleAr: string;
  heroTitleEn: string;
  heroDescriptionAr: string;
  heroDescriptionEn: string;
  announcementEnabled: boolean;
  announcementAr: string;
  announcementEn: string;
  showQrVerifier: boolean;
  showOemQuickSearch: boolean;
  showActivePortals: boolean;
  showInstantProvisioning: boolean;
  showLiveKpis: boolean;
  showOfficialApps: boolean;
  kuraimiAccount: string;
  ewalletMerchantId: string;
  jeebWallet?: string;
  jawaliWallet?: string;
  onecashWallet?: string;
  bankIbanAccount?: string;
  supportPhone: string;
  supportWhatsapp: string;
  winExeVersion: string;
  androidApkVersion: string;
  defaultAccentTheme: AccentThemeId;
  adminAccentTheme?: AccentThemeId;
  defaultGlowIntensity: GlowIntensityId;
  platformLogoUrl?: string;
  platformFaviconUrl?: string;
  platformPreApprovalRequired: boolean;
  allowInstantAutoActivation: boolean;
  updatedAt: string;
}

export interface OperationalDraftRecord {
  id: string;
  code: string;
  scope: "platform" | "store";
  storeSlug?: string;
  module: OperationalModuleId;
  formKey: string;
  titleAr: string;
  titleEn: string;
  summary: string;
  author: string;
  formData: Record<string, unknown>;
  updatedAt: string;
}

export type ApprovalActionType =
  | "none"
  | "create_store"
  | "toggle_store_status"
  | "update_landing_studio"
  | "update_plan_pricing"
  | "create_part"
  | "stock_adjustment"
  | "create_purchase_order"
  | "post_manual_journal"
  | "update_client_credit";

export interface OperationalApprovalRecord {
  id: string;
  code: string;
  scope: "platform" | "store";
  storeSlug?: string;
  module: OperationalModuleId;
  titleAr: string;
  titleEn: string;
  impactSummary: string;
  requestedBy: string;
  status: "draft" | "pending_approval" | "approved" | "rejected" | "returned_to_draft";
  stage: 1 | 2 | 3;
  reviewerNote?: string;
  reviewedBy?: string;
  actionType?: ApprovalActionType;
  actionPayload?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type StaffRoleId =
  | "store_admin"
  | "sales_reviewer"
  | "warehouse_operator"
  | "dispatch_coordinator"
  | "purchasing_officer"
  | "accountant"
  | "auditor_readonly";

export type RbacPermissionKey =
  | "manage_catalog"
  | "manage_sales_rfqs"
  | "manage_procurement"
  | "manage_warehouse_stock"
  | "manage_dispatch_pod"
  | "manage_treasury_accounting"
  | "manage_governance"
  | "manage_settings_backup";

export type PurchaseOrderStatus =
  | "po_draft"
  | "po_sent"
  | "grn_receiving"
  | "grn_posted";

export type DispatchTripStatus =
  | "trip_planned"
  | "in_transit"
  | "delivered"
  | "partial_return";

export type GlAccountCategory =
  | "asset"
  | "liability"
  | "equity"
  | "revenue"
  | "cogs"
  | "expense";

export type PackagingUnitCode = "piece" | "set" | "box";

export interface PackagingUnitOption {
  code: PackagingUnitCode;
  labelAr: string;
  labelEn: string;
  factor: number;
  barcode?: string;
  unitPrice?: number;
}

export interface StoreRecord {
  id: string;
  slug: string;
  nameAr: string;
  nameEn: string;
  taglineAr: string;
  taglineEn: string;
  cityAr: string;
  cityEn: string;
  phone: string;
  whatsapp: string;
  logoUrl?: string;
  logoDataUrl?: string;
  faviconUrl?: string;
  faviconDataUrl?: string;
  primaryColor?: string;
  secondaryColor?: string;
  accentTheme?: AccentThemeId;
  ownerEmail?: string;
  defaultCurrency: Currency;
  planTier: PlanTierId;
  billingCycle: "free" | "monthly" | "quarterly" | "yearly";
  billingStatus: "active" | "trial" | "past_due" | "suspended";
  marketplaceOptIn: boolean;
  isActive: boolean;
  verifiedYear: number;
  primaryVertical: PartVertical;
  taxOrCrNumber?: string;
  addressAr?: string;
  addressEn?: string;
  invoiceFooterAr?: string;
  invoiceFooterEn?: string;
  fiscalLockDate?: string;
  preApprovalRequired?: boolean;
  publicQrVerifyEnabled?: boolean;
  portalWelcomeAr?: string;
  portalWelcomeEn?: string;
  portalPriceListDate?: string;
  portalPriceListNoteAr?: string;
  portalPriceListNoteEn?: string;
  settlementAccountsText?: string;
  licenseSignature?: string;
  customDomain?: string;
  cnameVerified?: boolean;
}

export interface SaasPlanDefinition {
  id: PlanTierId;
  nameAr: string;
  nameEn: string;
  audienceAr: string;
  audienceEn: string;
  prices: Record<Currency, number>;
  maxParts: number;
  maxWarehouses: number;
  maxStaffSeats: number;
  marketplaceIncluded: boolean;
  doubleEntryIncluded: boolean;
  governanceIncluded: boolean;
}

export interface WarehouseRecord {
  id: string;
  storeSlug: string;
  code: string;
  nameAr: string;
  nameEn: string;
  cityAr: string;
  cityEn: string;
  isActive: boolean;
  keeperName?: string;
  phone?: string;
  zoneCount?: number;
  addressNote?: string;
}

export interface FitmentSpec {
  make: string;
  model: string;
  yearFrom: number;
  yearTo: number;
  specNote: string;
  kvaRating?: number;
  vinPrefix?: string;
}

export interface PartMediaItem {
  id: string;
  url: string;
  type: "image" | "video";
  isPrimary: boolean;
  sortOrder: number;
  alt?: string;
  durationSec?: number;
  mimeType?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  originalSizeBytes?: number;
  compressionProfile?: string;
  isPublic?: boolean;
}

export interface PartRecord {
  id: string;
  storeSlug: string;
  sku: string;
  oemNumber: string;
  interchangeNumbers: string[];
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
  wholesalePrice?: number;
  unitCost?: number;
  coreDepositAmount?: number;
  minReorderQty?: number;
  maxStockQty?: number;
  portalPublishStatus?: "published" | "draft" | "hidden";
  unitOptions?: PackagingUnitOption[];
  warrantyAr: string;
  warrantyEn: string;
  schematic: SchematicKind;
  customImageUrl?: string;
  mediaGallery?: PartMediaItem[];
  shortVideoUrl?: string;
  videoPosterUrl?: string;
  videoDurationSec?: number;
  fitments: FitmentSpec[];
  kvaMin?: number;
  kvaMax?: number;
  isPublished: boolean;
  binLocation?: string;
  publishInClientPortal?: boolean;
  publishInStoreMarketplace?: boolean;
  publishInPlatformMarketplace?: boolean;
}

export interface IsolatedPublishChannels {
  clientPortal: boolean;
  storeMarketplace: boolean;
  platformMarketplace: boolean;
}

export interface BulkPartImportRow {
  sku: string;
  oemNumber: string;
  interchangeRaw?: string;
  brand: string;
  nameAr: string;
  nameEn: string;
  vertical: PartVertical;
  condition: ConditionGrade;
  unitPrice: number;
  wholesalePrice?: number;
  unitCost?: number;
  packSize?: number;
  minReorderQty?: number;
  initialOnHand: number;
  binLocation?: string;
  schematic: SchematicKind;
  customImageUrl?: string;
  mediaGallery?: PartMediaItem[];
  shortVideoUrl?: string;
  videoPosterUrl?: string;
  videoDurationSec?: number;
  galleryUrlsRaw?: string;
  make?: string;
  model?: string;
  yearFrom?: number;
  yearTo?: number;
  kvaRating?: number;
  channelsOverride?: Partial<IsolatedPublishChannels>;
}

export interface WarehouseStockBucket {
  id: string;
  storeSlug: string;
  warehouseId: string;
  partId: string;
  onHand: number;
  reserved: number;
  staged: number;
  damaged?: number;
  binLocation?: string;
  lastCountedAt?: string;
  updatedAt: string;
}

export interface StockMovementEntry {
  id: string;
  storeSlug: string;
  warehouseCode: string;
  partSku: string;
  movementType:
    | "adjustment"
    | "transfer_out"
    | "transfer_in"
    | "reserve"
    | "stage"
    | "fulfill"
    | "release"
    | "grn_receipt"
    | "unit_split"
    | "pod_return";
  deltaOnHand: number;
  deltaReserved: number;
  deltaStaged: number;
  availableAfter: number;
  reference: string;
  actor: string;
  createdAt: string;
}

export interface OrderLineItem {
  partId: string;
  sku: string;
  oemNumber: string;
  nameAr: string;
  nameEn: string;
  quantity: number;
  pickedQuantity?: number;
  deliveredQuantity?: number;
  unitPrice: number;
  lineTotal: number;
  unitCode?: PackagingUnitCode;
  unitLabel?: string;
  unitFactor?: number;
  isEstimatedCustom?: boolean;
}

export interface OrderMessage {
  id: string;
  senderRole: "buyer" | "store";
  senderName: string;
  body: string;
  attachmentSchematic?: SchematicKind;
  attachmentLabel?: string;
  createdAt: string;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  storeSlug: string;
  customerAccountId?: string;
  customerName: string;
  customerPhone: string;
  customerCity: string;
  status: OrderStatus;
  currency: Currency;
  baseCurrency?: Currency;
  fxRateToBase?: number;
  totalAmount: number;
  baseTotalAmount?: number;
  isEstimatedTotal?: boolean;
  deliveryMode?: "pickup" | "delivery";
  preferredWindow?: string;
  qrVerifyCode?: string;
  warehouseId: string;
  notes: string;
  createdAt: string;
  items: OrderLineItem[];
  messages: OrderMessage[];
  shortPickFlag?: boolean;
  shortPickNote?: string;
  packBoxCount?: number;
  dispatchTripId?: string;
  podStatus?: DispatchTripStatus;
  podNote?: string;
  podUpdatedAt?: string;
}

export interface RfqRecord {
  id: string;
  rfqNumber: string;
  storeSlug: string;
  customerAccountId?: string;
  customerName: string;
  customerPhone: string;
  partName: string;
  skuOrOem: string;
  generatorKva?: string;
  vinOrNotes: string;
  quantity: number;
  status: "open" | "quoted" | "converted";
  quotedPrice?: number;
  quotedCurrency?: Currency;
  sellerNote?: string;
  qrVerifyCode?: string;
  createdAt: string;
}

export interface PaymentProofRecord {
  id: string;
  referenceCode: string;
  scope: "buyer_order" | "store_subscription";
  storeSlug: string;
  customerAccountId?: string;
  orderNumber?: string;
  planTier?: PlanTierId;
  payerName: string;
  method: PaymentMethod;
  amount: number;
  currency: Currency;
  transferReference: string;
  notes: string;
  status: "pending" | "approved" | "rejected";
  reviewerNote?: string;
  qrVerifyCode?: string;
  createdAt: string;
}

export interface WorkshopFleetAsset {
  id: string;
  label: string;
  vinOrSerial: string;
  kvaOrEngine?: string;
  vertical?: PartVertical;
  makeModel?: string;
  year?: number;
  kvaRating?: number;
}

export interface WorkshopClientAccount {
  id: string;
  code: string;
  storeSlug: string;
  coaSubAccountCode: string;
  nameAr: string;
  nameEn: string;
  contactPerson: string;
  phone: string;
  email: string;
  cityAr: string;
  cityEn: string;
  taxOrCrNumber?: string;
  pinCode: string;
  status: "active" | "pending" | "suspended";
  currency: Currency;
  creditLimit: number;
  availableCredit?: number;
  usedCredit?: number;
  openingBalance: number;
  repeatPartIds: string[];
  fleetAssets: WorkshopFleetAsset[];
  createdAt: string;
}

export interface Coa6AccountNode {
  id: string;
  storeSlug: string;
  code: string;
  parentCode: string | null;
  generation: 1 | 2 | 3 | 4 | 5 | 6;
  nameAr: string;
  nameEn: string;
  category: GlAccountCategory;
  nature: "debit" | "credit";
  isPostable: boolean;
  isControlAccount?: boolean;
  subledgerType?: "customer" | "vendor" | null;
  linkedLegacyCode?: string;
  linkedPartnerId?: string;
}

export interface BackupSnapshotMeta {
  id: string;
  storeSlug: string;
  filename: string;
  createdAt: string;
  actor: string;
  kind: "manual" | "pre_reset_safety";
  partsCount: number;
  ordersCount: number;
  journalsCount: number;
  sizeBytes: number;
  rawJson: string;
}

export interface VendorRecord {
  id: string;
  code: string;
  storeSlug: string;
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

export interface PurchaseOrderLine {
  partId: string;
  sku: string;
  nameAr: string;
  nameEn: string;
  orderedQty: number;
  receivedQty: number;
  rejectedQcQty: number;
  unitCost: number;
}

export interface PurchaseOrderRecord {
  id: string;
  poNumber: string;
  storeSlug: string;
  vendorId: string;
  warehouseId: string;
  status: PurchaseOrderStatus;
  currency: Currency;
  totalAmount: number;
  expectedDate: string;
  notes: string;
  createdAt: string;
  lines: PurchaseOrderLine[];
}

export interface GrnRecord {
  id: string;
  grnNumber: string;
  poNumber: string;
  storeSlug: string;
  vendorId: string;
  warehouseId: string;
  receivedAcceptedQty: number;
  rejectedQcQty: number;
  qcStatus: "passed" | "variance_noted";
  varianceNote: string;
  receivedBy: string;
  createdAt: string;
}

export interface VendorBillRecord {
  id: string;
  billNumber: string;
  poNumber: string;
  grnNumber?: string;
  storeSlug: string;
  vendorId: string;
  currency: Currency;
  totalAmount: number;
  paidAmount: number;
  status: "unpaid" | "partial" | "paid";
  dueDate: string;
  createdAt: string;
}

export interface DispatchTripRecord {
  id: string;
  tripNumber: string;
  storeSlug: string;
  warehouseId: string;
  orderIds: string[];
  driverName: string;
  driverPhone: string;
  vehiclePlate: string;
  routeCity: string;
  status: DispatchTripStatus;
  totalPackages: number;
  podReceiverName?: string;
  podNote?: string;
  podTimestamp?: string;
  createdAt: string;
}

export interface JournalLine {
  accountId?: string;
  accountCode: string;
  accountNameAr: string;
  accountNameEn: string;
  description?: string;
  debit: number;
  credit: number;
  baseDebit?: number;
  baseCredit?: number;
}

export interface JournalEntry {
  id: string;
  entryNumber: string;
  storeSlug: string;
  date: string;
  reference: string;
  descriptionAr: string;
  descriptionEn: string;
  currency: Currency;
  baseCurrency?: Currency;
  fxRateToBase?: number;
  revaluedCurrency?: Currency;
  baseDebitTotal?: number;
  baseCreditTotal?: number;
  status: "draft" | "pending_approval" | "posted" | "rejected";
  partnerType?: "client" | "vendor";
  partnerName?: string;
  createdBy?: string;
  submittedBy?: string;
  submittedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectionReason?: string;
  postedBy?: string;
  reversesEntryId?: string;
  isReversed?: boolean;
  lines: JournalLine[];
}

export interface GovernanceItem {
  id: string;
  code: string;
  storeSlug: string;
  category:
    | "stock_writeoff"
    | "price_override"
    | "credit_limit"
    | "manual_journal"
    | "short_pick_variance";
  titleAr: string;
  titleEn: string;
  requestedBy: string;
  impactSummary: string;
  status: "draft" | "pending_approval" | "approved" | "rejected";
  reviewerNote?: string;
  createdAt: string;
  payload?: {
    warehouseId?: string;
    partId?: string;
    deltaOnHand?: number;
  };
}

export interface AuditLogEntry {
  id: string;
  scope: "store" | "platform";
  storeSlug?: string;
  actor: string;
  actionAr: string;
  actionEn: string;
  target: string;
  notes: string;
  timestamp: string;
}

export type NotificationSeverity = "info" | "warning" | "critical" | "success";

export interface AppNotification {
  id: string;
  storeSlug: string;
  titleAr: string;
  titleEn: string;
  detailAr: string;
  detailEn: string;
  category: "order" | "rfq" | "payment" | "stock" | "governance" | "procurement" | "dispatch" | "accounting";
  severity?: NotificationSeverity;
  targetRoute?: string;
  entityType?: string;
  entityId?: string;
  isRead: boolean;
  createdAt: string;
}

export interface CartItem {
  partId: string;
  storeSlug: string;
  quantity: number;
}

// --- Canonical Hardened Contract Types (Doc 02 / Doc 03 §5) ---
export type SubOrderStatus =
  | "AWAITING_STORE"
  | "STORE_REJECTED"
  | "PACKING_READY"
  | "PARTIALLY_DISPATCHED"
  | "IN_DISPATCH"
  | "DELIVERED"
  | "RETURNED_DISPUTED"
  | "PARTIALLY_CANCELLED"
  | "CANCELLED_REFUNDED"
  | "SETTLED";

export type ParentOrderCompositeStatus =
  | "PENDING_PAYMENT"
  | "PROCESSING"
  | "PARTIALLY_DISPATCHED"
  | "COMPLETED"
  | "PARTIALLY_CANCELLED"
  | "CANCELLED";

export type SyncStateStatus = "synced" | "syncing" | "offline_readonly" | "locked";

export interface WorkspaceSyncState {
  transport: "polling" | "sse";
  status: SyncStateStatus;
  outboxPendingCount: number;
  lastSyncedAt: string | null;
}

export type StorePermission =
  | "catalog:read"
  | "catalog:write"
  | "procurement:read"
  | "procurement:write"
  | "procurement:receive"
  | "dispatch:read"
  | "dispatch:ship"
  | "dispatch:override"
  | "treasury:read"
  | "treasury:post"
  | "rbac:manage"
  | "backup:manage";

export type LockKind = "PERMISSION" | "STORE_LOCKED" | "FISCAL_PERIOD";

export type ActionLockState =
  | { locked: false }
  | {
      locked: true;
      kind: LockKind;
      reason: string;
      requiredAction: string;
    };

export interface StoreWorkspaceContext {
  storeId: string;
  storeSlug: string;
  storeName: string;
  baseCurrencyCode: string;
  schemaVersion: string;
  supportedCapabilities: string[];
  permissions: StorePermission[];
  isWriteLocked: boolean;
  lockReason?: string | null;
  lockedAt?: string | null;
  lockedBy?: string | null;
  activePeriodCode: string;
  closedPeriodCodes: string[];
  syncState: WorkspaceSyncState;
}

export interface AdminStoreFleetItem {
  storeId: string;
  slug: string;
  displayName: string;
  dbName: string;
  dbHost: string;
  provisioningState: "PROVISIONING" | "MIGRATING" | "READY" | "FAILED";
  status: "PENDING" | "ACTIVE" | "READ_ONLY" | "SUSPENDED";
  schemaVersion: string;
  currencyCode: string;
}

export interface SubOrderRoutingSummary {
  subOrderId: string;
  storeId: string;
  storeName: string;
  status: SubOrderStatus;
  trackingCode: string | null;
  currencyCode: string;
  subtotal: number;
  deliveryFee: number;
  refundedAmount: number;
}

export interface ParentOrderResponse {
  parentOrderId: string;
  orderReference: string;
  compositeStatus: ParentOrderCompositeStatus;
  paymentStatus: string;
  currencyCode: string;
  baseCurrencyCode: string;
  fxRateToBase: number;
  fxRateCapturedAt: string;
  grandTotal: number;
  subOrders: SubOrderRoutingSummary[];
}
