import type { ConditionGrade, Currency, Language, ShellId } from "../types/spmp.ts";

export const CART_SCHEMA_VERSION = 2;
const CART_STORAGE_KEY = "spmp.client.cart.v2";
const IDEMPOTENCY_STORAGE_KEY = "spmp.client.checkoutIdempotencyKey";

export interface VersionedCartItem {
  key: string; // `${storeId}:${partId}:${conditionGrade}`
  storeId: string;
  partId: string;
  conditionGrade: ConditionGrade;
  qty: number;
  unitPriceSnapshot?: number;
  currencyCode?: Currency;
}

export interface VersionedCartPayload {
  cartSchemaVersion: typeof CART_SCHEMA_VERSION;
  items: Record<string, VersionedCartItem>;
  updatedAt: string;
}

export interface UrlRouteState {
  shell: ShellId;
  storeSlug: string | null;
  workspaceTab: string | null;
  adminSection: string | null;
  orderReference: string | null;
  queryParams: Record<string, string>;
  guardError: "unauthorized" | "forbidden" | null;
}

export function buildCartLineKey(
  storeId: string,
  partId: string,
  conditionGrade: ConditionGrade,
): string {
  return `${storeId}:${partId}:${conditionGrade}`;
}

export function loadVersionedCart(): VersionedCartPayload {
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) {
      return { cartSchemaVersion: CART_SCHEMA_VERSION, items: {}, updatedAt: new Date().toISOString() };
    }
    const parsed = JSON.parse(raw) as Partial<VersionedCartPayload>;
    if (parsed.cartSchemaVersion !== CART_SCHEMA_VERSION || typeof parsed.items !== "object" || !parsed.items) {
      return { cartSchemaVersion: CART_SCHEMA_VERSION, items: {}, updatedAt: new Date().toISOString() };
    }
    return {
      cartSchemaVersion: CART_SCHEMA_VERSION,
      items: parsed.items,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return { cartSchemaVersion: CART_SCHEMA_VERSION, items: {}, updatedAt: new Date().toISOString() };
  }
}

export function saveVersionedCart(items: Record<string, VersionedCartItem>): VersionedCartPayload {
  const payload: VersionedCartPayload = {
    cartSchemaVersion: CART_SCHEMA_VERSION,
    items,
    updatedAt: new Date().toISOString(),
  };
  try {
    window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota failures
  }
  return payload;
}

export function getOrCreateCheckoutIdempotencyKey(): string {
  try {
    const existing = window.sessionStorage.getItem(IDEMPOTENCY_STORAGE_KEY);
    if (existing) return existing;
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `spmp-chk-${crypto.randomUUID()}`
        : `spmp-chk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(IDEMPOTENCY_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `spmp-chk-${Date.now()}`;
  }
}

export function resetCheckoutIdempotencyKey(): void {
  try {
    window.sessionStorage.removeItem(IDEMPOTENCY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function parseUrlRouteState(loc: Location = window.location): UrlRouteState {
  const path = loc.pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(loc.search);
  const queryParams: Record<string, string> = {};
  params.forEach((value, key) => {
    queryParams[key] = value;
  });

  if (path === "/unauthorized") {
    return { shell: "landing", storeSlug: null, workspaceTab: null, adminSection: null, orderReference: null, queryParams, guardError: "unauthorized" };
  }
  if (path === "/forbidden") {
    return { shell: "landing", storeSlug: null, workspaceTab: null, adminSection: null, orderReference: null, queryParams, guardError: "forbidden" };
  }
  if (path.startsWith("/marketplace")) {
    return { shell: "marketplace", storeSlug: queryParams.storeSlug ?? null, workspaceTab: null, adminSection: null, orderReference: queryParams.orderReference ?? null, queryParams, guardError: null };
  }
  if (path.startsWith("/portal")) {
    return { shell: "portal", storeSlug: null, workspaceTab: null, adminSection: null, orderReference: queryParams.orderReference ?? null, queryParams, guardError: null };
  }
  const wsMatch = path.match(/^\/stores\/([^/]+)\/workspace(?:\/([^/]+))?$/);
  if (wsMatch) {
    return { shell: "workspace", storeSlug: decodeURIComponent(wsMatch[1]), workspaceTab: wsMatch[2] ?? "procurement", adminSection: null, orderReference: null, queryParams, guardError: null };
  }
  const adminMatch = path.match(/^\/admin(?:\/([^/]+))?$/);
  if (adminMatch) {
    return { shell: "admin", storeSlug: null, workspaceTab: null, adminSection: adminMatch[1] ?? "fleet", orderReference: null, queryParams, guardError: null };
  }
  return { shell: "landing", storeSlug: null, workspaceTab: null, adminSection: null, orderReference: queryParams.orderReference ?? null, queryParams, guardError: null };
}

export function syncUrlRouteState(next: Partial<UrlRouteState>): void {
  if (typeof window === "undefined") return;
  const current = parseUrlRouteState(window.location);
  const merged: UrlRouteState = {
    ...current,
    ...next,
    queryParams: { ...current.queryParams, ...(next.queryParams ?? {}) },
  };
  let targetPath = "/";
  if (merged.guardError === "unauthorized") targetPath = "/unauthorized";
  else if (merged.guardError === "forbidden") targetPath = "/forbidden";
  else if (merged.shell === "marketplace") targetPath = "/marketplace";
  else if (merged.shell === "portal") targetPath = "/portal";
  else if (merged.shell === "workspace" && merged.storeSlug) {
    targetPath = `/stores/${encodeURIComponent(merged.storeSlug)}/workspace/${merged.workspaceTab || "procurement"}`;
  } else if (merged.shell === "admin") {
    targetPath = `/admin/${merged.adminSection || "fleet"}`;
  }

  const sp = new URLSearchParams();
  Object.entries(merged.queryParams).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") sp.set(k, v);
  });
  const qs = sp.toString();
  const nextUrl = qs ? `${targetPath}?${qs}` : targetPath;
  if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
    window.history.pushState({}, "", nextUrl);
  }
}

export function applyDocumentDirection(locale: Language): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
}
