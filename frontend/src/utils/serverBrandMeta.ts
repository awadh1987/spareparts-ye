import zlib from "node:zlib";

export interface BrandVisualInput {
  monogram: string;
  primaryColor: string;
  secondaryColor: string;
  variant?: "platform" | "auto" | "power" | "heavy";
  kind?: "logo" | "favicon";
}

export interface DynamicPageBrandMeta {
  title: string;
  description: string;
  siteName: string;
  canonicalUrl: string;
  ogImageUrl: string;
  faviconUrl: string;
  shortcutIconUrl: string;
  themeColor: string;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function sanitizeHexColor(raw: string | undefined | null, fallback: string): string {
  const trimmed = (raw || "").trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

export function computeBrandMonogram(label: string | undefined | null, fallback = "SP"): string {
  const asciiWords = (label || "")
    .replace(/[^a-zA-Z0-9\s-]/g, " ")
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean);
  if (asciiWords.length >= 2) {
    return `${asciiWords[0][0]}${asciiWords[1][0]}`.toUpperCase();
  }
  if (asciiWords.length === 1 && asciiWords[0].length >= 2) {
    return asciiWords[0].slice(0, 2).toUpperCase();
  }
  if (asciiWords.length === 1 && asciiWords[0].length === 1) {
    return `${asciiWords[0].toUpperCase()}P`;
  }
  return fallback.slice(0, 2).toUpperCase();
}

export function inferStoreVariant(slug: string): "auto" | "power" | "heavy" {
  const s = slug.toLowerCase();
  if (s.includes("power") || s.includes("gen") || s.includes("energy")) return "power";
  if (s.includes("truck") || s.includes("heavy") || s.includes("marine") || s.includes("aden")) {
    return "heavy";
  }
  return "auto";
}

export function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderBrandEmblemSvg(input: BrandVisualInput): string {
  const primary = sanitizeHexColor(input.primaryColor, "#059669");
  const secondary = sanitizeHexColor(input.secondaryColor, "#071410");
  const mono = escapeHtmlText(computeBrandMonogram(input.monogram, "SP"));
  const variant = input.variant || "platform";
  const size = input.kind === "favicon" ? 64 : 160;

  let emblemInner = "";
  if (variant === "power") {
    emblemInner = `
      <circle cx="80" cy="80" r="54" fill="none" stroke="${primary}" stroke-width="8" stroke-dasharray="16 8" opacity="0.92"/>
      <circle cx="80" cy="80" r="41" fill="none" stroke="${primary}" stroke-width="3.5" opacity="0.55"/>
      <polygon points="84,26 67,52 79,52 75,70 93,43 81,43" fill="#38bdf8" opacity="0.95"/>
    `;
  } else if (variant === "heavy") {
    emblemInner = `
      <polygon points="80,20 132,50 132,110 80,140 28,110 28,50" fill="none" stroke="${primary}" stroke-width="8" stroke-linejoin="round"/>
      <polygon points="80,32 121,56 121,104 80,128 39,104 39,56" fill="none" stroke="${primary}" stroke-width="3" opacity="0.5"/>
    `;
  } else if (variant === "auto") {
    emblemInner = `
      <circle cx="80" cy="80" r="54" fill="none" stroke="${primary}" stroke-width="10" stroke-dasharray="20 9"/>
      <circle cx="80" cy="80" r="41" fill="none" stroke="${primary}" stroke-width="4" opacity="0.7"/>
    `;
  } else {
    emblemInner = `
      <circle cx="80" cy="80" r="54" fill="none" stroke="${primary}" stroke-width="11" stroke-dasharray="18 9.5"/>
      <circle cx="80" cy="80" r="39" fill="none" stroke="#34d399" stroke-width="3.5" opacity="0.75"/>
    `;
  }

  const textY = variant === "power" ? "102" : "93";
  const fontSize = variant === "platform" ? "38" : "40";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 160 160" role="img" aria-label="${mono}">
  <rect width="160" height="160" rx="34" fill="${secondary}"/>
  <rect x="5" y="5" width="150" height="150" rx="30" fill="none" stroke="${primary}" stroke-opacity="0.38" stroke-width="2.5"/>
  ${emblemInner}
  <text x="80" y="${textY}" text-anchor="middle" fill="#ffffff" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-weight="800" font-size="${fontSize}" letter-spacing="1.5">${mono}</text>
</svg>`;
}

// 5x7 crisp bitmap font for uppercase A-Z and 0-9 used by pure-Node PNG generator
const GLYPHS_5X7: Record<string, readonly number[]> = {
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  C: [0b01111, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b01111],
  D: [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  F: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  G: [0b01111, 0b10000, 0b10000, 0b10011, 0b10001, 0b10001, 0b01111],
  H: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  I: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b11111],
  J: [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100],
  K: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
  L: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  M: [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
  N: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  O: [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  Q: [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
  R: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
  S: [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
  T: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  U: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  V: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
  W: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
  X: [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
  Y: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
  Z: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
  "0": [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
  "1": [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  "2": [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
  "3": [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
  "4": [0b10010, 0b10010, 0b10010, 0b11111, 0b00010, 0b00010, 0b00010],
  "5": [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
  "6": [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
  "7": [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
  "8": [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
  "9": [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110],
};

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const n = parseInt(clean, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

const pngCache = new Map<string, Buffer>();

/**
 * Generates a real 256x256 RGBA PNG emblem buffer in pure Node.js so WhatsApp,
 * Telegram, iMessage, and browser shortcut icons always receive a crisp raster PNG.
 */
export function renderBrandEmblemPng(input: {
  monogram: string;
  primaryColor: string;
  secondaryColor: string;
}): Buffer {
  const primary = sanitizeHexColor(input.primaryColor, "#059669");
  const secondary = sanitizeHexColor(input.secondaryColor, "#071410");
  const mono = computeBrandMonogram(input.monogram, "SP");
  const cacheKey = `${mono}|${primary}|${secondary}`;
  const cached = pngCache.get(cacheKey);
  if (cached) return cached;

  const width = 256;
  const height = 256;
  const [pr, pg, pb] = hexToRgb(primary);
  const [sr, sg, sb] = hexToRgb(secondary);

  // Scanlines: each row has 1 filter byte (0) + width * 4 RGBA bytes
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(height * stride);
  const cx = 127.5;
  const cy = 127.5;
  const cornerR = 44;

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // Filter type: None
    for (let x = 0; x < width; x += 1) {
      const pxOff = rowOff + 1 + x * 4;

      // Rounded rectangle SDF check
      const qx = Math.abs(x - cx) - (128 - cornerR);
      const qy = Math.abs(y - cy) - (128 - cornerR);
      const rectDist =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerR;

      if (rectDist > 0.5) {
        // Transparent corner outside rounded emblem
        raw[pxOff] = 0;
        raw[pxOff + 1] = 0;
        raw[pxOff + 2] = 0;
        raw[pxOff + 3] = 0;
        continue;
      }

      let r = sr;
      let g = sg;
      let b = sb;

      // Subtle border frame
      if (rectDist > -5.5 && rectDist < -2.0) {
        r = Math.round(sr * 0.55 + pr * 0.45);
        g = Math.round(sg * 0.55 + pg * 0.45);
        b = Math.round(sb * 0.55 + pb * 0.45);
      }

      // Precision gear outer ring + inner ring
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      const toothPhase = Math.cos(angle * 12);

      if (dist >= 78 && dist <= 94 && toothPhase > -0.35) {
        r = pr;
        g = pg;
        b = pb;
      } else if (dist >= 65 && dist <= 70) {
        r = Math.min(255, Math.round(pr * 0.8 + 45));
        g = Math.min(255, Math.round(pg * 0.8 + 45));
        b = Math.min(255, Math.round(pb * 0.8 + 45));
      }

      raw[pxOff] = r;
      raw[pxOff + 1] = g;
      raw[pxOff + 2] = b;
      raw[pxOff + 3] = 255;
    }
  }

  // Draw 2-letter crisp white monogram centered inside the inner ring
  const chars = mono.slice(0, 2).split("");
  const scale = 9;
  const glyphW = 5 * scale;
  const glyphH = 7 * scale;
  const gap = 10;
  const totalW = chars.length * glyphW + (chars.length - 1) * gap;
  const startX = Math.round((width - totalW) / 2);
  const startY = Math.round((height - glyphH) / 2);

  chars.forEach((ch, idx) => {
    const rows = GLYPHS_5X7[ch] || GLYPHS_5X7.S;
    const ox = startX + idx * (glyphW + gap);
    for (let gy = 0; gy < 7; gy += 1) {
      const mask = rows[gy];
      for (let gx = 0; gx < 5; gx += 1) {
        if ((mask & (1 << (4 - gx))) === 0) continue;
        for (let sy = 0; sy < scale; sy += 1) {
          const py = startY + gy * scale + sy;
          if (py < 0 || py >= height) continue;
          const rowOff = py * stride;
          for (let sx = 0; sx < scale; sx += 1) {
            const px = ox + gx * scale + sx;
            if (px < 0 || px >= width) continue;
            const pxOff = rowOff + 1 + px * 4;
            raw[pxOff] = 255;
            raw[pxOff + 1] = 255;
            raw[pxOff + 2] = 255;
            raw[pxOff + 3] = 255;
          }
        }
      }
    }
  });

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const out = Buffer.concat([
    pngSig,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);

  if (pngCache.size > 64) pngCache.clear();
  pngCache.set(cacheKey, out);
  return out;
}

const SLUG_TOKEN_RE = /^[a-z0-9][a-z0-9-]{1,62}$/i;

export function extractStoreSlugFromRequest(params: {
  pathname: string;
  queryStore?: string;
  hostHeader?: string;
  baseDomain: string;
}): string | null {
  const cleanPath = (params.pathname || "/").split("?")[0];
  const segments = cleanPath.split("/").filter(Boolean);

  // Match /store/:slug, /s/:slug, /hub/:slug, /portal/:slug, /login/:slug, /app/:slug
  if (
    segments.length >= 2 &&
    ["store", "s", "hub", "portal", "login", "app"].includes(segments[0].toLowerCase())
  ) {
    const candidate = decodeURIComponent(segments[1]).trim().toLowerCase();
    if (SLUG_TOKEN_RE.test(candidate)) return candidate;
  }

  if (params.queryStore) {
    const qCandidate = params.queryStore.trim().toLowerCase();
    if (SLUG_TOKEN_RE.test(qCandidate)) return qCandidate;
  }

  const host = (params.hostHeader || "").split(":")[0].trim().toLowerCase();
  const base = params.baseDomain.trim().toLowerCase();
  if (host && base && host.endsWith(`.${base}`)) {
    const sub = host.slice(0, -(base.length + 1));
    if (sub && sub !== "www" && sub !== "admin" && SLUG_TOKEN_RE.test(sub)) {
      return sub;
    }
  }

  return null;
}

export function injectBrandHtmlHead(rawHtml: string, meta: DynamicPageBrandMeta): string {
  const title = escapeHtmlText(meta.title);
  const desc = escapeHtmlText(meta.description);
  const siteName = escapeHtmlText(meta.siteName);
  const canonical = escapeHtmlText(meta.canonicalUrl);
  const ogImg = escapeHtmlText(meta.ogImageUrl);
  const fav = escapeHtmlText(meta.faviconUrl);
  const shortFav = escapeHtmlText(meta.shortcutIconUrl);
  const themeColor = escapeHtmlText(meta.themeColor);
  const favType = fav.endsWith(".svg") ? "image/svg+xml" : "image/png";

  let html = rawHtml;
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`);
  html = html.replace(
    /<link[^>]*id="canonicalLink"[^>]*>/i,
    `<link id="canonicalLink" rel="canonical" href="${canonical}" />`
  );
  html = html.replace(
    /<meta[^>]*id="metaDescription"[^>]*>/i,
    `<meta id="metaDescription" name="description" content="${desc}" />`
  );
  html = html.replace(
    /<meta[^>]*id="ogSiteName"[^>]*>/i,
    `<meta id="ogSiteName" property="og:site_name" content="${siteName}" />`
  );
  html = html.replace(
    /<meta[^>]*id="ogUrl"[^>]*>/i,
    `<meta id="ogUrl" property="og:url" content="${canonical}" />`
  );
  html = html.replace(
    /<meta[^>]*id="ogTitle"[^>]*>/i,
    `<meta id="ogTitle" property="og:title" content="${title}" />`
  );
  html = html.replace(
    /<meta[^>]*id="ogDescription"[^>]*>/i,
    `<meta id="ogDescription" property="og:description" content="${desc}" />`
  );
  html = html.replace(
    /<meta[^>]*id="ogImage"[^>]*>/i,
    `<meta id="ogImage" property="og:image" content="${ogImg}" />`
  );
  html = html.replace(
    /<meta[^>]*id="twitterTitle"[^>]*>/i,
    `<meta id="twitterTitle" name="twitter:title" content="${title}" />`
  );
  html = html.replace(
    /<meta[^>]*id="twitterDescription"[^>]*>/i,
    `<meta id="twitterDescription" name="twitter:description" content="${desc}" />`
  );
  html = html.replace(
    /<meta[^>]*id="twitterImage"[^>]*>/i,
    `<meta id="twitterImage" name="twitter:image" content="${ogImg}" />`
  );
  html = html.replace(
    /<meta[^>]*id="metaThemeColor"[^>]*>/i,
    `<meta id="metaThemeColor" name="theme-color" content="${themeColor}" />`
  );
  html = html.replace(
    /<link[^>]*id="appleTouchIconLink"[^>]*>/i,
    `<link id="appleTouchIconLink" rel="apple-touch-icon" href="${shortFav}" />`
  );
  html = html.replace(
    /<link[^>]*id="faviconLink"[^>]*>/i,
    `<link id="faviconLink" rel="icon" type="${favType}" href="${fav}" />`
  );
  html = html.replace(
    /<link[^>]*id="shortcutFaviconLink"[^>]*>/i,
    `<link id="shortcutFaviconLink" rel="shortcut icon" href="${shortFav}" />`
  );
  return html;
}
