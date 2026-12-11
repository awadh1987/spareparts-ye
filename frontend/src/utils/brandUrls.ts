/** Repo-shipped platform logo files (frontend/public/logo.*) used as default and fallback. */
export const PLATFORM_LOGO_URL = "/logo.svg";
export const PLATFORM_LOGO_PNG_URL = "/logo.png";

/**
 * Accepts only same-origin app paths, https URLs and raster/svg data URLs for <img>/<link> use.
 * Anything else (javascript:, http:, protocol-relative, path traversal) is rejected.
 */
export function safeAssetUrl(raw: string | null | undefined): string | undefined {
  const url = (raw || "").trim();
  if (!url || url.length > 2_000_000) return undefined;
  if (/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,[a-z0-9+/=]+$/i.test(url)) return url;
  if (url.startsWith("//") || url.includes("..") || /[\s<>"'`\\]/.test(url)) return undefined;
  if (url.startsWith("/")) return url;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}
