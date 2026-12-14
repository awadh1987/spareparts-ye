/** Repo-shipped platform logo files (frontend/public/logo.*) used as default and fallback. */
export const PLATFORM_LOGO_URL = "/logo.svg";
export const PLATFORM_LOGO_PNG_URL = "/logo.png";

export type StoreBrandAssetName = "logo.svg" | "favicon.svg" | "og.png";

const STORE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const RESERVED_SUBDOMAINS = new Set([
  "www",
  "app",
  "admin",
  "adminportal",
  "api",
  "static",
  "media",
  "mail",
  "cdn",
]);

export function normalizeStoreSlug(raw?: string | null): string {
  const cleaned = (raw || "").trim().toLowerCase();
  return STORE_SLUG_RE.test(cleaned) ? cleaned : "";
}

export function extractStoreSlugFromLocation(): string {
  if (typeof window === "undefined") return "";
  const hashPath = (window.location.hash || "").replace(/^#/, "").trim();
  for (const candidate of [hashPath, window.location.pathname || ""]) {
    const match = candidate.match(/^\/(?:store|s|portal|app|hub|login)\/([^/?#]+)/i);
    const fromPath = normalizeStoreSlug(match?.[1]);
    if (fromPath) return fromPath;
  }
  const host = (window.location.hostname || "").trim().toLowerCase();
  const subMatch = host.match(/^([a-z0-9][a-z0-9-]{0,62})\.spareparts-ye\.online$/i);
  if (subMatch) {
    const sub = normalizeStoreSlug(subMatch[1]);
    if (sub && !RESERVED_SUBDOMAINS.has(sub)) return sub;
  }
  const params = new URLSearchParams(window.location.search || "");
  const fromQuery = normalizeStoreSlug(params.get("store"));
  if (fromQuery) return fromQuery;
  if (typeof document !== "undefined") {
    return normalizeStoreSlug(document.documentElement.dataset.initialTenant);
  }
  return "";
}

export function storeBrandAssetUrl(
  slug: string | null | undefined,
  asset: StoreBrandAssetName,
): string {
  const clean = normalizeStoreSlug(slug);
  return clean
    ? `/api/v1/brand/stores/${encodeURIComponent(clean)}/${asset}`
    : `/api/v1/brand/platform/${asset}`;
}

/**
 * Accepts only same-origin app paths, https URLs and raster/svg data URLs for <img>/<link> use.
 * Anything else (javascript:, http:, protocol-relative, path traversal, double-slash) is rejected.
 */
export function safeAssetUrl(raw: string | null | undefined): string | undefined {
  const url = (raw || "").trim();
  if (!url || url.length > 2_000_000) return undefined;
  if (/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,[a-z0-9+/=]+$/i.test(url)) return url;
  if (url.startsWith("//") || url.includes("..") || /[\s<>"'`\\]/.test(url)) return undefined;
  if (url.startsWith("/")) return url.includes("//") ? undefined : url;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}
