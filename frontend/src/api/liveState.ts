import type {
  AppNotification,
  AuditLogEntry,
  Coa6AccountNode,
  DispatchTripRecord,
  GlAccountCategory,
  GrnRecord,
  JournalEntry,
  JournalLine,
  OrderRecord,
  PartMediaItem,
  PartRecord,
  PaymentProofRecord,
  PurchaseOrderRecord,
  RfqRecord,
  SaasPlanDefinition,
  StockMovementEntry,
  StoreRecord,
  VendorBillRecord,
  VendorRecord,
  WarehouseRecord,
  WarehouseStockBucket,
  WorkshopClientAccount,
} from "../types/spmp.ts";
import { clearAuthToken, getAuthToken, getAuthTokenKind } from "../utils/authSession.ts";
import { extractStoreSlugFromLocation, storeBrandAssetUrl } from "../utils/brandUrls.ts";
import { normalizeIdentityTheme } from "../utils/identityThemes.ts";
import { isDemoDataEnabled, type SpmpSeedState } from "../data/mockSpmpData.ts";

import {
  buildMutationIdempotencyKey,
  coalescedGetFetch,
} from "../utils/concurrencyGuard.ts";

type Row = Record<string, unknown>;
const token = () => getAuthToken();
const staffToken = (): string => {
  const tok = token();
  if (!tok || tok.startsWith("spmp_portal_")) return "";
  return tok;
};

export function isStaffOrAdminSurface(): boolean {
  if (typeof window === "undefined") return false;
  const hash = (window.location.hash || "").trim();
  const routePath = hash.startsWith("#/") ? hash.slice(1) : window.location.pathname || "/";
  if (
    routePath === "/app" ||
    routePath.startsWith("/app/") ||
    routePath === "/admin" ||
    routePath.startsWith("/admin/")
  ) {
    return true;
  }
  if ((routePath === "/" || routePath === "") && typeof document !== "undefined") {
    const surface =
      document.documentElement.dataset.initialSection || document.body?.dataset.surface || "";
    return surface === "workspace" || surface === "admin";
  }
  return false;
}
const num = (value: unknown, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const str = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const list = (value: unknown): Row[] =>
  Array.isArray(value) ? value.filter((row): row is Row => !!row && typeof row === "object") : [];

export class LiveApiError extends Error {
  status: number;
  detail: unknown;

  constructor(status: number, detail: unknown, message?: string) {
    const resolved =
      message ||
      (typeof detail === "string"
        ? detail
        : detail && typeof detail === "object"
          ? JSON.stringify(detail)
          : `HTTP ${status}`);
    super(resolved);
    this.name = "LiveApiError";
    this.status = status;
    this.detail = detail;
  }
}

function buildHeaders(storeSlug?: string, includeAuth = false, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (storeSlug) headers["X-Tenant-Slug"] = storeSlug;
  const tok = staffToken();
  if (includeAuth && tok) {
    headers["Authorization"] = `Bearer ${tok}`;
    headers["X-API-Key"] = tok;
  }
  return headers;
}

async function parseErrorDetail(response: Response): Promise<unknown> {
  try {
    const body = await response.json();
    if (body && typeof body === "object" && "detail" in body) {
      return (body as Row).detail;
    }
    return body;
  } catch {
    return response.statusText || `HTTP ${response.status}`;
  }
}

export async function requestLiveJson<T = Row>(
  path: string,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  payload?: Row,
  storeSlug?: string,
  extraHeaders: Record<string, string> = {}
): Promise<T> {
  const isMutation = method !== "GET";
  const headers = buildHeaders(storeSlug, true, {
    ...(isMutation ? { "Content-Type": "application/json" } : {}),
    ...(isMutation
      ? {
          "X-Idempotency-Key":
            extraHeaders["X-Idempotency-Key"] ||
            buildMutationIdempotencyKey(method, path, payload || {}, storeSlug),
        }
      : {}),
    ...extraHeaders,
  });

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      ...(isMutation && payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    });
  } catch (networkErr) {
    const msg = networkErr instanceof Error ? networkErr.message : "Network connection failed";
    const err = new LiveApiError(0, msg, msg);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("spmp-api-error", { detail: { status: 0, message: err.message } }));
    }
    throw err;
  }

  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    const err = new LiveApiError(response.status, detail);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("spmp-api-error", { detail: { status: err.status, message: err.message } }));
    }
    throw err;
  }

  const body: unknown = await response.json();
  return body as T;
}

export async function persistLiveAction(
  path: string,
  method: "POST" | "PATCH" | "PUT",
  payload: Row,
  storeSlug?: string,
  extraHeaders: Record<string, string> = {}
): Promise<Row | undefined> {
  const result = await requestLiveJson<unknown>(path, method, payload, storeSlug, extraHeaders);
  if (typeof window !== "undefined" && !path.includes("/notifications")) {
    window.dispatchEvent(new CustomEvent("spmp-notifications-refresh"));
  }
  return result && typeof result === "object" ? (result as Row) : undefined;
}

async function get(path: string, storeSlug?: string, auth = false): Promise<Row[] | undefined> {
  const headers = buildHeaders(storeSlug, auth);
  const response = await coalescedGetFetch(path, headers);
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    return undefined;
  }
  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new LiveApiError(response.status, detail);
  }
  const body: unknown = await response.json();
  return Array.isArray(body) ? list(body) : [body as Row];
}

function asStore(row: Row): StoreRecord {
  const slug = str(row.tenant_slug, str(row.slug));
  const nameAr = str(row.brand_name_ar, str(row.tenant_name, slug));
  const nameEn = str(row.brand_name_en, slug);
  const primaryColor = str(row.primary_color) || undefined;
  const secondaryColor = str(row.secondary_color) || undefined;
  const rawTheme = str(row.accent_theme);
  return {
    id: str(row.id, slug),
    slug,
    nameAr,
    nameEn,
    taglineAr: str(row.tagline_ar),
    taglineEn: str(row.tagline_en),
    cityAr: str(row.city),
    cityEn: str(row.city),
    phone: str(row.phone),
    whatsapp: str(row.whatsapp),
    logoUrl: str(row.logo_url) || storeBrandAssetUrl(slug, "logo.svg"),
    faviconUrl: str(row.favicon_url) || storeBrandAssetUrl(slug, "favicon.svg"),
    primaryColor,
    secondaryColor,
    accentTheme: rawTheme || primaryColor ? normalizeIdentityTheme(rawTheme, "emerald", primaryColor) : undefined,
    defaultCurrency: str(row.default_currency, "YER") as StoreRecord["defaultCurrency"],
    planTier: str(row.plan_tier, "pro") as StoreRecord["planTier"],
    billingCycle: str(row.billing_cycle, "monthly") as StoreRecord["billingCycle"],
    billingStatus: str(row.billing_status, "active") as StoreRecord["billingStatus"],
    marketplaceOptIn: row.marketplace_opt_in !== false,
    isActive: row.is_active !== false,
    verifiedYear: new Date().getFullYear(),
    primaryVertical: "auto_vehicle",
  };
}

function asPart(row: Row): PartRecord {
  const summary = str(row.fitments_summary);
  const yearRange = summary.match(/\((\d{4})\s*[-–]\s*(\d{4})\)/);
  const kva = summary.match(/(\d+(?:\.\d+)?)\s*kva/i);
  const fitments = summary
    ? [
        {
          make: summary.split(/[([]/)[0].trim(),
          model: "",
          yearFrom: yearRange ? num(yearRange[1]) : 0,
          yearTo: yearRange ? num(yearRange[2]) : 0,
          specNote: summary,
          ...(kva ? { kvaRating: num(kva[1]) } : {}),
        },
      ]
    : [];
  const vertical = str(row.vertical, "auto_vehicle");
  const condition = str(row.condition_grade, "oem");
  const rawGallery = Array.isArray(row.media_gallery)
    ? (row.media_gallery as PartMediaItem[])
    : [];
  return {
    id: str(row.id),
    storeSlug: str(row.tenant_slug),
    sku: str(row.sku),
    oemNumber: str(row.oem_part_number),
    interchangeNumbers: Array.isArray(row.cross_refs) ? row.cross_refs.map(String) : [],
    brand: str(row.brand),
    nameAr: str(row.name),
    nameEn: str(row.name),
    vertical: vertical as PartRecord["vertical"],
    condition: condition as PartRecord["condition"],
    unitLabelAr: str(row.unit_label, "قطعة"),
    unitLabelEn: str(row.unit_label, "piece"),
    packSize: num(row.pack_multiplier, 1),
    currency: str(row.currency, "YER") as PartRecord["currency"],
    unitPrice: num(row.unit_price),
    unitCost: num(row.unit_cost),
    coreDepositAmount: num(row.core_deposit_amount),
    warrantyAr: str(row.warranty_notes),
    warrantyEn: str(row.warranty_notes),
    schematic: "gear",
    customImageUrl: str(row.image_url) || undefined,
    mediaGallery: rawGallery,
    shortVideoUrl: str(row.short_video_url) || undefined,
    videoPosterUrl: str(row.video_poster_url) || undefined,
    videoDurationSec:
      row.video_duration_sec !== null && row.video_duration_sec !== undefined
        ? num(row.video_duration_sec)
        : undefined,
    fitments,
    isPublished: row.is_published !== false,
    publishInClientPortal: row.publish_in_client_portal !== false,
    publishInStoreMarketplace: row.publish_in_store_marketplace !== false,
    publishInPlatformMarketplace: row.publish_in_platform_marketplace !== false,
  };
}

function asPlan(row: Row, fallback: SaasPlanDefinition): SaasPlanDefinition {
  const limits = (row.limits && typeof row.limits === "object" ? row.limits : {}) as Row;
  const prices = (row.prices && typeof row.prices === "object" ? row.prices : {}) as Row;
  const price = (currency: string) => {
    const tier = (prices[currency] && typeof prices[currency] === "object" ? prices[currency] : {}) as Row;
    return num(tier.monthly, fallback.prices[currency as keyof typeof fallback.prices]);
  };
  return {
    ...fallback,
    nameAr: str(row.name_ar, fallback.nameAr),
    nameEn: str(row.name_en, fallback.nameEn),
    maxParts: num(limits.parts, fallback.maxParts),
    maxWarehouses: num(limits.warehouses, fallback.maxWarehouses),
    maxStaffSeats: num(limits.staff_seats, fallback.maxStaffSeats),
    prices: { YER: price("YER"), USD: price("USD"), SAR: price("SAR") },
  };
}

export function asCoa6Node(row: Row, storeSlug: string): Coa6AccountNode {
  const genRaw = num(row.level, 6);
  const generation = (Math.min(6, Math.max(1, genRaw)) as 1 | 2 | 3 | 4 | 5 | 6);
  const rawNature = str(row.account_nature, str(row.normal_balance, "debit")).toLowerCase();
  return {
    id: str(row.id),
    storeSlug,
    code: str(row.code),
    parentCode: str(row.parent_code) || null,
    generation,
    nameAr: str(row.name_ar, str(row.name_en)),
    nameEn: str(row.name_en, str(row.name_ar)),
    category: str(row.category, "asset") as GlAccountCategory,
    nature: rawNature === "credit" ? "credit" : "debit",
    isPostable: row.is_postable !== false,
    isControlAccount: Boolean(row.is_control_account),
    subledgerType: (str(row.subledger_type) || null) as Coa6AccountNode["subledgerType"],
    linkedLegacyCode: str(row.legacy_code) || undefined,
    linkedPartnerId: str(row.partner_ref) || undefined,
  };
}

export function asJournalEntry(row: Row, storeSlug: string, fallbackCurrency: JournalEntry["currency"]): JournalEntry {
  const rawLines = list(row.lines);
  const lines: JournalLine[] = rawLines.map((ln) => ({
    accountId: str(ln.account_id) || undefined,
    accountCode: str(ln.account_code),
    accountNameAr: str(ln.account_name_ar, str(ln.account_name_en)),
    accountNameEn: str(ln.account_name_en, str(ln.account_name_ar)),
    description: str(ln.description) || undefined,
    debit: num(ln.debit),
    credit: num(ln.credit),
    baseDebit: ln.base_debit !== undefined ? num(ln.base_debit) : num(ln.debit),
    baseCredit: ln.base_credit !== undefined ? num(ln.base_credit) : num(ln.credit),
  }));
  const rawStatus = str(row.status, "posted");
  const status = (
    rawStatus === "draft" || rawStatus === "pending_approval" || rawStatus === "rejected"
      ? rawStatus
      : "posted"
  ) as JournalEntry["status"];
  const counterpartyType = str(row.counterparty_type);
  return {
    id: str(row.id),
    entryNumber: str(row.entry_number),
    storeSlug,
    date: str(row.entry_date),
    reference: str(row.source_type, "manual"),
    descriptionAr: str(row.description),
    descriptionEn: str(row.description),
    currency: str(row.currency, fallbackCurrency) as JournalEntry["currency"],
    baseCurrency: (str(row.base_currency_code) || fallbackCurrency) as JournalEntry["currency"],
    fxRateToBase: row.fx_rate_to_base !== undefined ? num(row.fx_rate_to_base, 1) : 1,
    revaluedCurrency: (str(row.revalued_currency) || undefined) as JournalEntry["revaluedCurrency"],
    baseDebitTotal: row.base_debit_total !== undefined ? num(row.base_debit_total) : undefined,
    baseCreditTotal: row.base_credit_total !== undefined ? num(row.base_credit_total) : undefined,
    status,
    partnerType: counterpartyType === "client" || counterpartyType === "vendor" ? counterpartyType : undefined,
    partnerName: str(row.counterparty_ref) || undefined,
    createdBy: str(row.created_by) || undefined,
    submittedBy: str(row.submitted_by) || undefined,
    submittedAt: str(row.submitted_at) || undefined,
    approvedBy: str(row.approved_by) || undefined,
    approvedAt: str(row.approved_at) || undefined,
    rejectedBy: str(row.rejected_by) || undefined,
    rejectionReason: str(row.rejection_reason) || undefined,
    postedBy: str(row.posted_by) || undefined,
    reversesEntryId: str(row.reverses_entry_id) || undefined,
    isReversed: Boolean(row.is_reversed),
    lines,
  };
}

function normalizeNotificationCategory(raw: unknown): AppNotification["category"] {
  const c = str(raw).toLowerCase();
  if (c === "orders" || c === "order") return "order";
  if (c === "payments" || c === "payment") return "payment";
  if (c === "rfq") return "rfq";
  if (c === "stock") return "stock";
  if (c === "procurement") return "procurement";
  if (c === "dispatch") return "dispatch";
  if (c === "accounting") return "accounting";
  return "governance";
}

function normalizeNotificationSeverity(raw: unknown): AppNotification["severity"] {
  const s = str(raw).toLowerCase();
  if (s === "warning" || s === "critical" || s === "success") return s;
  return "info";
}

export function asAppNotification(row: Row, fallbackSlug: string): AppNotification {
  return {
    id: str(row.id),
    storeSlug: str(row.tenant_slug, fallbackSlug),
    titleAr: str(row.title_ar, str(row.title_en, str(row.title))),
    titleEn: str(row.title_en, str(row.title_ar, str(row.title))),
    detailAr: str(row.body_ar, str(row.body_en, str(row.detail))),
    detailEn: str(row.body_en, str(row.body_ar, str(row.detail))),
    category: normalizeNotificationCategory(row.category),
    severity: normalizeNotificationSeverity(row.severity),
    targetRoute: str(row.target_route) || undefined,
    entityType: str(row.entity_type) || undefined,
    entityId: str(row.entity_id) || undefined,
    isRead: typeof row.is_read === "boolean" ? row.is_read : Boolean(row.read_at),
    createdAt: str(row.created_at),
  };
}

function mergeById<T extends { id: string }>(seedItems: T[], remoteItems: T[]): T[] {
  if (!remoteItems.length) return seedItems;
  const map = new Map<string, T>();
  for (const item of remoteItems) map.set(item.id, item);
  for (const item of seedItems) {
    if (!map.has(item.id)) map.set(item.id, item);
  }
  return Array.from(map.values());
}

export interface LoadLiveStateOptions {
  allowStaffEndpoints?: boolean;
  targetStoreSlug?: string;
}

export async function loadLiveState(
  seed: SpmpSeedState,
  options?: LoadLiveStateOptions
): Promise<SpmpSeedState> {
  const allowStaff = options?.allowStaffEndpoints ?? isStaffOrAdminSurface();
  let activeStaffTok = allowStaff ? staffToken() : "";
  if (activeStaffTok) {
    try {
      const probe = await fetch("/api/v1/auth/me", {
        headers: {
          Authorization: `Bearer ${activeStaffTok}`,
          "X-API-Key": activeStaffTok,
        },
      });
      if (!probe.ok) {
        activeStaffTok = "";
      } else {
        const me = (await probe.json().catch(() => null)) as Record<string, unknown> | null;
        if (!me || me.authenticated !== true) {
          activeStaffTok = "";
          if (getAuthTokenKind() === "session") {
            clearAuthToken();
          }
        }
      }
    } catch {
      // Keep token on transient network error; subsequent fetches remain guarded
    }
  }

  let storesRows = await get(
    activeStaffTok ? "/api/v1/tenants" : "/api/v1/public/tenants",
    undefined,
    Boolean(activeStaffTok)
  );
  if (activeStaffTok && !Array.isArray(storesRows)) {
    activeStaffTok = "";
    storesRows = await get("/api/v1/public/tenants");
  }
  const authorizedStaffSlugs = new Set<string>(
    activeStaffTok && Array.isArray(storesRows)
      ? storesRows.map((r) => asStore(r).slug).filter(Boolean)
      : []
  );
  const remoteStores = storesRows?.length ? storesRows.map(asStore) : [];
  const storeMap = new Map<string, StoreRecord>();
  // Production: server is always authoritative for stores and server-backed records.
  const serverAuthoritative = !isDemoDataEnabled() && Array.isArray(storesRows);
  if (!serverAuthoritative) for (const st of seed.stores) storeMap.set(st.slug, st);
  for (const st of remoteStores) {
    const existing = storeMap.get(st.slug);
    storeMap.set(st.slug, existing ? { ...existing, ...st } : st);
  }
  const currentSlug = extractStoreSlugFromLocation();
  if (currentSlug && !storeMap.has(currentSlug)) {
    const targetRows = await get(`/api/v1/public/tenants?tenant_slug=${encodeURIComponent(currentSlug)}`);
    if (targetRows?.length) {
      for (const row of targetRows) {
        const st = asStore(row);
        if (st.slug) {
          const existing = storeMap.get(st.slug);
          storeMap.set(st.slug, existing ? { ...existing, ...st } : st);
        }
      }
    }
  }
  const stores = Array.from(storeMap.values());
  const plansRows = await get("/api/v1/saas/plans");
  const plans = plansRows?.length
    ? seed.plans.map((plan) => {
        const row = plansRows.find((candidate) => candidate.plan_tier === plan.id);
        return row ? asPlan(row, plan) : plan;
      })
    : seed.plans;

  const parts: PartRecord[] = [];
  const warehouses: WarehouseRecord[] = [];
  const stockBuckets: WarehouseStockBucket[] = [];
  const stockMovements: StockMovementEntry[] = [];
  const orders: OrderRecord[] = [];
  const rfqs: RfqRecord[] = [];
  const journals: JournalEntry[] = [];
  const coa6Nodes: Coa6AccountNode[] = [];
  const dispatchTrips: DispatchTripRecord[] = [];
  const paymentProofs: PaymentProofRecord[] = [];
  const auditLogs: AuditLogEntry[] = [];
  const notifications: AppNotification[] = [];
  const vendors: VendorRecord[] = [];
  const purchaseOrders: PurchaseOrderRecord[] = [];
  const grns: GrnRecord[] = [];
  const vendorBills: VendorBillRecord[] = [];
  const workshopClients: WorkshopClientAccount[] = [];

  for (const store of stores) {
    const canFetchStoreStaff =
      Boolean(activeStaffTok) &&
      authorizedStaffSlugs.has(store.slug) &&
      (!options?.targetStoreSlug || store.slug === options.targetStoreSlug);
    const [partRows, warehouseRows, bucketRows, movementRows] = await Promise.all([
      get(`/api/v1/parts?tenant_slug=${encodeURIComponent(store.slug)}&limit=200`, store.slug),
      get(`/api/v1/warehouses?tenant_slug=${encodeURIComponent(store.slug)}`, store.slug),
      canFetchStoreStaff ? get("/api/v1/inventory", store.slug, true) : Promise.resolve(undefined),
      canFetchStoreStaff ? get(`/api/v1/stock/movements?limit=200&tenant_slug=${encodeURIComponent(store.slug)}`, store.slug, true) : Promise.resolve(undefined),
    ]);
    if (partRows) parts.push(...partRows.map(asPart));
    if (warehouseRows)
      warehouses.push(
        ...warehouseRows.map((row) => ({
          id: str(row.id),
          storeSlug: store.slug,
          code: str(row.code),
          nameAr: str(row.name),
          nameEn: str(row.name),
          cityAr: str(row.city),
          cityEn: str(row.city),
          isActive: row.is_active !== false,
        }))
      );
    if (bucketRows)
      stockBuckets.push(
        ...bucketRows.map((row) => ({
          id: `${str(row.warehouse_id)}:${str(row.part_id)}`,
          storeSlug: store.slug,
          warehouseId: str(row.warehouse_id),
          partId: str(row.part_id),
          onHand: num(row.on_hand_qty),
          reserved: num(row.reserved_qty),
          staged: num(row.staged_qty),
          damaged: num(row.damaged_qty),
          updatedAt: "",
        }))
      );
    if (movementRows)
      stockMovements.push(
        ...movementRows.map((row) => ({
          id: str(row.id),
          storeSlug: store.slug,
          warehouseCode: str(row.warehouse_code),
          partSku: str(row.sku),
          movementType: str(row.movement_type) as StockMovementEntry["movementType"],
          deltaOnHand: num(row.delta_on_hand),
          deltaReserved: num(row.delta_reserved),
          deltaStaged: num(row.delta_staged),
          availableAfter: Math.max(
            0,
            num(row.qty_on_hand_after)
              - num(row.qty_reserved_after)
              - num(row.qty_staged_after)
              - num(row.qty_damaged_after)
          ),
          reference: str(row.reference),
          actor: str(row.actor),
          createdAt: str(row.created_at),
        }))
      );
    if (canFetchStoreStaff) {
      const [
        orderRows,
        rfqRows,
        accountRows,
        journalRows,
        paymentRows,
        saasPaymentRows,
        auditRows,
        notificationRows,
        vendorRows,
        poRows,
        grnRows,
        billRows,
        clientRows,
        settingsRows,
      ] = await Promise.all([
        get("/api/v1/orders", store.slug, true),
        get("/api/v1/rfqs", store.slug, true),
        get("/api/v1/accounting/accounts", store.slug, true),
        get("/api/v1/accounting/journals", store.slug, true),
        get("/api/v1/payments?limit=500", store.slug, true),
        get("/api/v1/saas/payments", store.slug, true),
        get("/api/v1/governance/audit?limit=500", store.slug, true),
        get("/api/v1/notifications", store.slug, true),
        get("/api/v1/procurement/vendors", store.slug, true),
        get("/api/v1/procurement/purchase-orders", store.slug, true),
        get("/api/v1/procurement/grns", store.slug, true),
        get("/api/v1/procurement/bills", store.slug, true),
        get("/api/v1/portal-clients", store.slug, true),
        get("/api/v1/accounting/settings", store.slug, true),
      ]);
      if (settingsRows?.[0]) {
        store.fiscalLockDate = str(settingsRows[0].period_lock_date) || undefined;
      }
      if (orderRows) {
        const detailedOrders = await Promise.all(
          orderRows.map(async (row) => {
            const id = str(row.id);
            const [detailRows, threadRows] = await Promise.all([
              get(`/api/v1/orders/${encodeURIComponent(id)}`, store.slug, true),
              get(`/api/v1/orders/${encodeURIComponent(id)}/threads`, store.slug, true),
            ]);
            const detail = detailRows?.[0] || row;
            const rawStatus = str(detail.status, "submitted");
            return {
              id,
              orderNumber: str(detail.order_number),
              storeSlug: store.slug,
              customerName: str(detail.customer_name),
              customerPhone: str(detail.customer_phone),
              customerCity: str(detail.customer_city),
              status: (rawStatus === "draft" ? "submitted" : rawStatus) as OrderRecord["status"],
              currency: str(detail.currency, store.defaultCurrency) as OrderRecord["currency"],
              baseCurrency: (str(detail.base_currency_code) || store.defaultCurrency) as OrderRecord["currency"],
              fxRateToBase: detail.fx_rate_to_base !== undefined ? num(detail.fx_rate_to_base, 1) : 1,
              totalAmount: num(detail.total_amount),
              baseTotalAmount: detail.base_total_amount !== undefined ? num(detail.base_total_amount) : num(detail.total_amount),
              warehouseId: str(detail.reserved_warehouse_id),
              customerAccountId: str(detail.portal_client_id) || undefined,
              shortPickFlag: Boolean(detail.short_pick_flag),
              shortPickNote: str(detail.short_pick_note) || undefined,
              packBoxCount: detail.pack_box_count !== null && detail.pack_box_count !== undefined ? num(detail.pack_box_count) : undefined,
              podStatus: (str(detail.pod_status) || undefined) as OrderRecord["podStatus"],
              podNote: str(detail.pod_note) || undefined,
              notes: str(detail.notes),
              createdAt: str(detail.created_at),
              items: list(detail.items).map((item) => ({
                partId: str(item.part_id),
                sku: str(item.sku),
                oemNumber: str(item.oem_part_number),
                nameAr: str(item.part_name),
                nameEn: str(item.part_name),
                quantity: num(item.quantity),
                pickedQuantity: item.picked_quantity !== null && item.picked_quantity !== undefined ? num(item.picked_quantity) : undefined,
                deliveredQuantity: item.delivered_quantity !== null && item.delivered_quantity !== undefined ? num(item.delivered_quantity) : undefined,
                unitPrice: num(item.unit_price),
                lineTotal: num(item.line_total),
                unitLabel: str(item.unit_label) || undefined,
                unitFactor: item.pack_multiplier !== undefined ? num(item.pack_multiplier, 1) : 1,
              })),
              messages: (threadRows || []).map((message) => ({
                id: str(message.id),
                senderRole: str(message.sender_role) === "buyer" ? ("buyer" as const) : ("store" as const),
                senderName: str(message.sender_role),
                body: str(message.body),
                attachmentLabel: str(message.attachment_url) || undefined,
                createdAt: str(message.created_at),
              })),
            } satisfies OrderRecord;
          })
        );
        orders.push(...detailedOrders);
      }
      if (rfqRows)
        rfqs.push(
          ...rfqRows.map((row) => ({
            id: str(row.id),
            rfqNumber: str(row.request_number),
            storeSlug: store.slug,
            customerName: str(row.customer_name),
            customerPhone: str(row.customer_phone),
            partName: str(row.part_name),
            skuOrOem: str(row.requested_sku, str(row.requested_oem)),
            generatorKva: str(row.generator_kva) || undefined,
            vinOrNotes: str(row.notes, str(row.vin)),
            quantity: num(row.requested_qty, 1),
            status: (str(row.status) === "quoted" ? "quoted" : "open") as RfqRecord["status"],
            quotedPrice: num(row.quote_amount) || undefined,
            quotedCurrency: str(row.quote_currency) as RfqRecord["quotedCurrency"],
            sellerNote: str(row.quote_notes),
            createdAt: str(row.created_at),
          }))
        );
      if (accountRows) {
        coa6Nodes.push(...accountRows.map((row) => asCoa6Node(row, store.slug)));
      }
      if (journalRows) {
        journals.push(...journalRows.map((row) => asJournalEntry(row, store.slug, store.defaultCurrency)));
      }
      if (paymentRows)
        paymentProofs.push(
          ...paymentRows.map((row) => ({
            id: str(row.id),
            referenceCode: str(row.transaction_ref),
            scope: row.subscription_ref ? ("store_subscription" as const) : ("buyer_order" as const),
            storeSlug: store.slug,
            orderNumber: str(row.order_number) || undefined,
            payerName: str(row.created_by),
            method: str(row.payment_method, "cash") as PaymentProofRecord["method"],
            amount: num(row.amount),
            currency: str(row.currency, store.defaultCurrency) as PaymentProofRecord["currency"],
            transferReference: str(row.transaction_ref),
            notes: str(row.notes),
            status:
              row.status === "refunded"
                ? ("rejected" as const)
                : row.status === "settled"
                  ? ("approved" as const)
                  : ("pending" as const),
            createdAt: str(row.created_at),
          }))
        );
      if (saasPaymentRows)
        paymentProofs.push(
          ...saasPaymentRows.map((row) => ({
            id: str(row.id),
            referenceCode: str(row.reference_no),
            scope: "store_subscription" as const,
            storeSlug: store.slug,
            planTier: str(row.plan_tier, "pro") as PaymentProofRecord["planTier"],
            payerName: str(row.payer_name),
            method: str(row.payment_method, "cash") as PaymentProofRecord["method"],
            amount: num(row.amount),
            currency: str(row.currency, store.defaultCurrency) as PaymentProofRecord["currency"],
            transferReference: str(row.reference_no),
            notes: str(row.notes),
            status: (
              str(row.status) === "approved" ? "approved" : str(row.status) === "rejected" ? "rejected" : "pending"
            ) as PaymentProofRecord["status"],
            createdAt: str(row.created_at),
          }))
        );
      if (auditRows)
        auditLogs.push(
          ...auditRows.map((row) => ({
            id: str(row.id),
            scope: "store" as const,
            storeSlug: store.slug,
            actor: str(row.actor),
            actionAr: str(row.action),
            actionEn: str(row.action),
            target: str(row.entity_id, str(row.entity_type)),
            notes: str(row.notes),
            timestamp: str(row.created_at),
          }))
        );
      if (notificationRows)
        notifications.push(
          ...notificationRows.map((row) => asAppNotification(row, store.slug))
        );
      if (vendorRows)
        vendors.push(
          ...vendorRows.map((row) => ({
            id: str(row.id),
            code: str(row.code),
            storeSlug: store.slug,
            nameAr: str(row.name_ar, str(row.name_en)),
            nameEn: str(row.name_en, str(row.name_ar)),
            cityAr: str(row.city_ar),
            cityEn: str(row.city_en),
            phone: str(row.phone),
            currency: str(row.currency, store.defaultCurrency) as VendorRecord["currency"],
            paymentTermsAr: str(row.payment_terms_ar),
            paymentTermsEn: str(row.payment_terms_en),
            specialtyVertical: str(row.specialty_vertical, "auto_vehicle") as VendorRecord["specialtyVertical"],
          }))
        );
      if (poRows)
        purchaseOrders.push(
          ...poRows.map((row) => ({
            id: str(row.id),
            poNumber: str(row.po_number),
            storeSlug: store.slug,
            vendorId: str(row.vendor_id),
            warehouseId: str(row.warehouse_id),
            status: str(row.status, "sent_to_vendor") as PurchaseOrderRecord["status"],
            currency: str(row.currency, store.defaultCurrency) as PurchaseOrderRecord["currency"],
            totalAmount: num(row.total_amount),
            expectedDate: str(row.expected_date),
            notes: str(row.notes),
            createdAt: str(row.created_at),
            lines: list(row.lines).map((ln) => ({
              partId: str(ln.part_id),
              sku: str(ln.sku),
              nameAr: str(ln.part_name, str(ln.sku)),
              nameEn: str(ln.part_name, str(ln.sku)),
              orderedQty: num(ln.ordered_qty),
              receivedQty: num(ln.received_accepted_qty),
              rejectedQcQty: num(ln.rejected_qc_qty),
              unitCost: num(ln.unit_cost),
            })),
          }))
        );
      if (grnRows)
        grns.push(
          ...grnRows.map((row) => ({
            id: str(row.id),
            grnNumber: str(row.grn_number),
            poNumber: str(row.po_number),
            storeSlug: store.slug,
            vendorId: str(row.vendor_id),
            warehouseId: str(row.warehouse_id),
            receivedAcceptedQty: num(row.total_accepted_qty),
            rejectedQcQty: num(row.total_rejected_qc_qty),
            qcStatus: (str(row.qc_status) === "variance_noted" ? "variance_noted" : "passed") as GrnRecord["qcStatus"],
            varianceNote: str(row.variance_note),
            receivedBy: str(row.received_by),
            createdAt: str(row.created_at),
          }))
        );
      if (billRows)
        vendorBills.push(
          ...billRows.map((row) => ({
            id: str(row.id),
            billNumber: str(row.bill_number),
            poNumber: str(row.po_number),
            grnNumber: str(row.grn_number) || undefined,
            storeSlug: store.slug,
            vendorId: str(row.vendor_id),
            currency: str(row.currency, store.defaultCurrency) as VendorBillRecord["currency"],
            totalAmount: num(row.total_amount),
            paidAmount: num(row.paid_amount),
            status: (str(row.status) === "paid" ? "paid" : str(row.status) === "partial" ? "partial" : "unpaid") as VendorBillRecord["status"],
            dueDate: str(row.due_date),
            createdAt: str(row.created_at),
          }))
        );
      if (clientRows)
        workshopClients.push(
          ...clientRows.map((row) => ({
            id: str(row.id),
            code: str(row.client_code),
            storeSlug: store.slug,
            coaSubAccountCode: str(row.coa_account_code),
            nameAr: str(row.workshop_name),
            nameEn: str(row.workshop_name),
            contactPerson: str(row.contact_name, str(row.workshop_name)),
            phone: str(row.phone),
            email: str(row.email),
            cityAr: "",
            cityEn: "",
            pinCode: "",
            status: (
              str(row.status).toUpperCase() === "SUSPENDED"
                ? "suspended"
                : str(row.credit_status).toUpperCase() === "APPROVED"
                  ? "active"
                  : "pending"
            ) as WorkshopClientAccount["status"],
            currency: str(row.currency, store.defaultCurrency) as WorkshopClientAccount["currency"],
            creditLimit: num(row.credit_limit),
            availableCredit: row.available_credit !== undefined ? num(row.available_credit) : undefined,
            usedCredit: row.used_credit !== undefined ? num(row.used_credit) : undefined,
            openingBalance: 0,
            repeatPartIds: [],
            fleetAssets: [],
            createdAt: str(row.created_at),
          }))
        );
    }
  }

  // Drop any cached record belonging to a store that no longer exists on the server.
  const liveSlugs = new Set(stores.map((st) => st.slug));
  const keep = <T,>(items: T[]): T[] =>
    serverAuthoritative
      ? items.filter((item) => {
          const slug = (item as { storeSlug?: unknown }).storeSlug;
          return typeof slug !== "string" || !slug || liveSlugs.has(slug);
        })
      : items;

  const authed = Boolean(activeStaffTok) && authorizedStaffSlugs.size > 0;
  return {
    ...seed,
    stores,
    plans,
    parts: serverAuthoritative ? parts : mergeById(keep(seed.parts), parts),
    warehouses: serverAuthoritative ? warehouses : mergeById(keep(seed.warehouses), warehouses),
    stockBuckets: serverAuthoritative && authed ? stockBuckets : mergeById(keep(seed.stockBuckets), stockBuckets),
    stockMovements: serverAuthoritative && authed ? stockMovements : mergeById(keep(seed.stockMovements), stockMovements),
    orders: serverAuthoritative && authed ? orders : mergeById(keep(seed.orders), orders),
    rfqs: serverAuthoritative && authed ? rfqs : mergeById(keep(seed.rfqs), rfqs),
    journals: serverAuthoritative && authed ? journals : mergeById(keep(seed.journals), journals),
    coa6Nodes: serverAuthoritative && authed ? coa6Nodes : mergeById(keep(seed.coa6Nodes), coa6Nodes),
    dispatchTrips: serverAuthoritative && authed ? dispatchTrips : mergeById(keep(seed.dispatchTrips), dispatchTrips),
    paymentProofs: serverAuthoritative && authed ? paymentProofs : mergeById(keep(seed.paymentProofs), paymentProofs),
    auditLogs: serverAuthoritative && authed ? auditLogs : mergeById(keep(seed.auditLogs), auditLogs),
    notifications: serverAuthoritative && authed ? notifications : mergeById(keep(seed.notifications), notifications),
    vendors: serverAuthoritative && authed ? vendors : mergeById(keep(seed.vendors), vendors),
    purchaseOrders: serverAuthoritative && authed ? purchaseOrders : mergeById(keep(seed.purchaseOrders), purchaseOrders),
    grns: serverAuthoritative && authed ? grns : mergeById(keep(seed.grns), grns),
    vendorBills: serverAuthoritative && authed ? vendorBills : mergeById(keep(seed.vendorBills), vendorBills),
    governanceItems: keep(seed.governanceItems),
    workshopClients: serverAuthoritative && authed ? workshopClients : mergeById(keep(seed.workshopClients), workshopClients),
    backupSnapshots: keep(seed.backupSnapshots),
  };
}

export interface PartMediaApiResponse {
  part_id: string;
  tenant_slug: string;
  image_url?: string | null;
  media_gallery?: PartMediaItem[];
  short_video_url?: string | null;
  video_poster_url?: string | null;
  video_duration_sec?: number | null;
  uploaded_url?: string | null;
  content_type?: string | null;
  size_bytes?: number | null;
  url?: string | null;
  posterUrl?: string | null;
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
  originalSizeBytes?: number | null;
  sizeBytes?: number | null;
  compressionProfile?: string | null;
}

export async function uploadPartGalleryImage(
  partId: string,
  storeSlug: string,
  file: File,
  opts?: { isPublic?: boolean; setPrimary?: boolean; alt?: string }
): Promise<PartMediaApiResponse> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("is_public", opts?.isPublic === false ? "false" : "true");
  fd.append("set_primary", opts?.setPrimary ? "true" : "false");
  if (opts?.alt) fd.append("alt", opts.alt);
  const res = await fetch(`/api/v1/parts/${encodeURIComponent(partId)}/media/images`, {
    method: "POST",
    headers: buildHeaders(storeSlug, true),
    body: fd,
  });
  if (!res.ok) {
    throw new LiveApiError(res.status, await parseErrorDetail(res));
  }
  return (await res.json()) as PartMediaApiResponse;
}

export async function replacePartGalleryImage(
  partId: string,
  mediaId: string,
  storeSlug: string,
  file: File
): Promise<PartMediaApiResponse> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch(
    `/api/v1/parts/${encodeURIComponent(partId)}/media/images/${encodeURIComponent(mediaId)}/replace`,
    {
      method: "POST",
      headers: buildHeaders(storeSlug, true),
      body: fd,
    }
  );
  if (!res.ok) {
    throw new LiveApiError(res.status, await parseErrorDetail(res));
  }
  return (await res.json()) as PartMediaApiResponse;
}

export async function uploadPartVideoPoster(
  partId: string,
  storeSlug: string,
  file: File
): Promise<PartMediaApiResponse> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch(`/api/v1/parts/${encodeURIComponent(partId)}/media/video-poster`, {
    method: "POST",
    headers: buildHeaders(storeSlug, true),
    body: fd,
  });
  if (!res.ok) {
    throw new LiveApiError(res.status, await parseErrorDetail(res));
  }
  return (await res.json()) as PartMediaApiResponse;
}

export async function uploadPartShortVideo(
  partId: string,
  storeSlug: string,
  file: File,
  opts?: {
    durationSec?: number;
    isPublic?: boolean;
    compress?: boolean;
    poster?: File | null;
    originalSizeBytes?: number;
    compressionProfile?: string;
    width?: number;
    height?: number;
  }
): Promise<PartMediaApiResponse> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("is_public", opts?.isPublic === false ? "false" : "true");
  if (opts?.durationSec !== undefined) fd.append("duration_sec", String(opts.durationSec));
  if (opts?.compress) fd.append("compress", "true");
  if (opts?.poster) fd.append("poster", opts.poster);
  if (opts?.originalSizeBytes) fd.append("original_size_bytes", String(opts.originalSizeBytes));
  if (opts?.compressionProfile) fd.append("compression_profile", opts.compressionProfile);
  if (opts?.width) fd.append("width", String(opts.width));
  if (opts?.height) fd.append("height", String(opts.height));
  const res = await fetch(`/api/v1/parts/${encodeURIComponent(partId)}/media/video`, {
    method: "POST",
    headers: buildHeaders(storeSlug, true),
    body: fd,
  });
  if (!res.ok) {
    throw new LiveApiError(res.status, await parseErrorDetail(res));
  }
  return (await res.json()) as PartMediaApiResponse;
}

export async function recompressPartShortVideo(
  partId: string,
  storeSlug: string
): Promise<PartMediaApiResponse> {
  const res = await fetch(`/api/v1/parts/${encodeURIComponent(partId)}/media/video/recompress`, {
    method: "POST",
    headers: buildHeaders(storeSlug, true),
  });
  if (!res.ok) {
    throw new LiveApiError(res.status, await parseErrorDetail(res));
  }
  return (await res.json()) as PartMediaApiResponse;
}

export async function updatePartMediaGallery(
  partId: string,
  storeSlug: string,
  payload: {
    media_gallery: PartMediaItem[];
    image_url?: string | null;
    short_video_url?: string | null;
    video_poster_url?: string | null;
    video_duration_sec?: number | null;
  }
): Promise<PartMediaApiResponse> {
  return requestLiveJson<PartMediaApiResponse>(
    `/api/v1/parts/${encodeURIComponent(partId)}/media`,
    "PUT",
    payload as unknown as Row,
    storeSlug
  );
}
