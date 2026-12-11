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

export type PlanTierId = "starter" | "pro" | "enterprise";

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
  | "marketplace"
  | "storefront"
  | "portal"
  | "workspace"
  | "admin";

export type StaffRoleId =
  | "store_admin"
  | "sales_reviewer"
  | "warehouse_operator"
  | "dispatch_coordinator"
  | "purchasing_officer"
  | "accountant";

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
  defaultCurrency: Currency;
  planTier: PlanTierId;
  billingCycle: "monthly" | "quarterly" | "yearly";
  billingStatus: "active" | "trial" | "past_due" | "suspended";
  marketplaceOptIn: boolean;
  isActive: boolean;
  verifiedYear: number;
  primaryVertical: PartVertical;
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
}

export interface FitmentSpec {
  make: string;
  model: string;
  yearFrom: number;
  yearTo: number;
  specNote: string;
  kvaRating?: number;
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
  unitCost?: number;
  warrantyAr: string;
  warrantyEn: string;
  schematic: SchematicKind;
  customImageUrl?: string;
  fitments: FitmentSpec[];
  kvaMin?: number;
  kvaMax?: number;
  isPublished: boolean;
}

export interface WarehouseStockBucket {
  id: string;
  storeSlug: string;
  warehouseId: string;
  partId: string;
  onHand: number;
  reserved: number;
  staged: number;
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
  customerName: string;
  customerPhone: string;
  customerCity: string;
  status: OrderStatus;
  currency: Currency;
  totalAmount: number;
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
  createdAt: string;
}

export interface PaymentProofRecord {
  id: string;
  referenceCode: string;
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
  status: "pending" | "approved" | "rejected";
  reviewerNote?: string;
  createdAt: string;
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
  accountCode: string;
  accountNameAr: string;
  accountNameEn: string;
  debit: number;
  credit: number;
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
  status: "posted" | "draft";
  partnerType?: "client" | "vendor";
  partnerName?: string;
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

export interface AppNotification {
  id: string;
  storeSlug: string;
  titleAr: string;
  titleEn: string;
  detailAr: string;
  detailEn: string;
  category: "order" | "rfq" | "payment" | "stock" | "governance" | "procurement" | "dispatch";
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
