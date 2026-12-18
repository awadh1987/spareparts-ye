import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Contrast,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  LayoutGrid,
  List as ListIcon,
  MessageCircle,
  Minus,
  Play,
  Plus,
  X,
  ZoomIn,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { AccentThemeId, PartRecord } from "../../types/spmp.ts";
import { formatMoney, labelCondition, labelVertical, tr } from "../../utils/formatters.ts";
import { PartSchematicSvg } from "../PartSchematicSvg.tsx";
import { formatPartDuration } from "./ItemMediaManager.tsx";

/* ------------------------------------------------------------------ prefs */
export type CatalogViewMode = "list" | "cards";
export type CatalogCardSize = "small" | "medium" | "large";
export type CatalogSkin = "slate" | "pure" | "emerald" | "sand";

export type HoverZoom = 1 | 1.85 | 2.5;

interface CatalogPrefs {
  mode: CatalogViewMode;
  size: CatalogCardSize;
  skin: CatalogSkin;
  hoverZoom: HoverZoom;
}

const PREFS_KEY = "spmp.catalogUi.v1";
const DEFAULT_PREFS: CatalogPrefs = { mode: "cards", size: "medium", skin: "emerald", hoverZoom: 1.85 };

function loadPrefs(): CatalogPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "null") as Partial<CatalogPrefs> | null;
    if (!raw) return DEFAULT_PREFS;
    return {
      mode: raw.mode === "list" ? "list" : "cards",
      size: raw.size === "small" || raw.size === "large" ? raw.size : "medium",
      skin: raw.skin === "slate" || raw.skin === "pure" || raw.skin === "sand" ? raw.skin : "emerald",
      hoverZoom: raw.hoverZoom === 1 || raw.hoverZoom === 2.5 ? raw.hoverZoom : 1.85,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export interface CatalogUi extends CatalogPrefs {
  setMode: (m: CatalogViewMode) => void;
  setSize: (s: CatalogCardSize) => void;
  setSkin: (s: CatalogSkin) => void;
  setHoverZoom: (z: HoverZoom) => void;
}

export function useCatalogUi(): CatalogUi {
  const { setTheme, setAccentTheme } = useSpmp();
  const [prefs, setPrefs] = useState<CatalogPrefs>(loadPrefs);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // storage unavailable: keep in-memory state
    }
  }, [prefs]);

  const setSkin = useCallback(
    (skin: CatalogSkin) => {
      setPrefs((p) => ({ ...p, skin }));
      // Global light/dark follows the chip; emerald also selects the emerald accent.
      setTheme(skin === "slate" || skin === "emerald" ? "dark" : "light");
      if (skin === "emerald") setAccentTheme("emerald" as AccentThemeId);
    },
    [setTheme, setAccentTheme]
  );

  return {
    ...prefs,
    setMode: (mode) => setPrefs((p) => ({ ...p, mode })),
    setSize: (size) => setPrefs((p) => ({ ...p, size })),
    setSkin,
    setHoverZoom: (hoverZoom) => setPrefs((p) => ({ ...p, hoverZoom })),
  };
}

/* ---------------------------------------------------------------- toolbar */
const SKINS: Array<{ id: CatalogSkin; ar: string; en: string; dot: string }> = [
  { id: "slate", ar: "داكن رمادي", en: "Slate Dark", dot: "#334155" },
  { id: "pure", ar: "فاتح نقي", en: "Pure Light", dot: "#ffffff" },
  { id: "emerald", ar: "زمردي تجاري", en: "Commercial Emerald", dot: "#059669" },
  { id: "sand", ar: "رملي دافئ", en: "Warm Sand", dot: "#d6b98c" },
];

const chip =
  "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap transition-colors";
const chipOn = "border-emerald-500 bg-emerald-600 text-white";
const chipOff = "border-[var(--cat-border)] text-[var(--cat-fg)] hover:border-emerald-500";

export const CatalogToolbar: React.FC<{ ui: CatalogUi; total: number }> = ({ ui, total }) => {
  const { lang, setLang, highContrast, setHighContrast } = useSpmp();
  return (
    <div
      className="rounded-xl border border-[var(--cat-border)] bg-[var(--cat-card)] text-[var(--cat-fg)] p-3 flex flex-wrap items-center gap-x-5 gap-y-2.5"
      data-testid="catalog-toolbar"
    >
      <span className="text-xs font-mono tabular-nums opacity-70">
        {total} {tr(lang, "صنف", "items")}
      </span>

      <div className="flex items-center gap-1.5" role="group" aria-label={tr(lang, "طريقة العرض", "View mode")}>
        <button type="button" aria-pressed={ui.mode === "list"} onClick={() => ui.setMode("list")} className={`${chip} ${ui.mode === "list" ? chipOn : chipOff}`}>
          <ListIcon className="w-3.5 h-3.5" />
          {tr(lang, "قائمة", "List")}
        </button>
        <button type="button" aria-pressed={ui.mode === "cards"} onClick={() => ui.setMode("cards")} className={`${chip} ${ui.mode === "cards" ? chipOn : chipOff}`}>
          <LayoutGrid className="w-3.5 h-3.5" />
          {tr(lang, "بطاقات", "Cards")}
        </button>
      </div>

      {ui.mode === "cards" && (
        <div className="flex items-center gap-1.5" role="group" aria-label={tr(lang, "حجم البطاقة", "Card size")}>
          {(
            [
              ["small", "صغيرة", "Small"],
              ["medium", "متوسطة", "Medium"],
              ["large", "كبيرة", "Large"],
            ] as const
          ).map(([id, ar, en]) => (
            <button key={id} type="button" aria-pressed={ui.size === id} onClick={() => ui.setSize(id)} className={`${chip} ${ui.size === id ? chipOn : chipOff}`}>
              {tr(lang, ar, en)}
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center gap-1.5" role="group" aria-label={tr(lang, "تكبير المعاينة", "Hover zoom")}>
        <span className="text-[11px] opacity-70">{tr(lang, "تكبير الصورة:", "Image zoom:")}</span>
        {([1, 1.85, 2.5] as const).map((z) => (
          <button key={z} type="button" aria-pressed={ui.hoverZoom === z} onClick={() => ui.setHoverZoom(z)} className={`${chip} font-mono ${ui.hoverZoom === z ? chipOn : chipOff}`}>
            {z}x
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={tr(lang, "السمة", "Theme")}>
        {SKINS.map((s) => (
          <button key={s.id} type="button" aria-pressed={ui.skin === s.id} onClick={() => ui.setSkin(s.id)} className={`${chip} ${ui.skin === s.id ? chipOn : chipOff}`}>
            <span className="w-3 h-3 rounded-full border border-slate-400/60" style={{ background: s.dot }} />
            {tr(lang, s.ar, s.en)}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-1.5 ms-auto">
        <button
          type="button"
          onClick={() => setLang(lang === "ar" ? "en" : "ar")}
          title={tr(lang, "تبديل الاتجاه RTL/LTR واللغة", "Toggle RTL/LTR and language")}
          className={`${chip} ${chipOff}`}
        >
          {lang === "ar" ? "RTL → LTR" : "LTR → RTL"}
        </button>
        <button type="button" aria-pressed={highContrast} onClick={() => setHighContrast(!highContrast)} className={`${chip} ${highContrast ? chipOn : chipOff}`}>
          <Contrast className="w-3.5 h-3.5" />
          {tr(lang, "تباين عالي", "High Contrast")}
        </button>
      </div>
    </div>
  );
};

/* --------------------------------------------------------------- lightbox */
/** Only public images; never cost/margin. Falls back to the schematic when no photo exists. */
export function partPublicMedia(part: PartRecord): {
  images: string[];
  shortVideoUrl?: string;
  videoPosterUrl?: string;
  videoDurationSec?: number;
} {
  const gallery = Array.isArray(part.mediaGallery) ? part.mediaGallery : [];
  const allGalleryImages = gallery.filter((m) => m.type === "image");
  const publicGalleryImages = allGalleryImages
    .filter((m) => m.isPublic !== false)
    .sort((a, b) => (a.isPrimary === b.isPrimary ? a.sortOrder - b.sortOrder : a.isPrimary ? -1 : 1))
    .map((m) => m.url);

  const extra = (part as PartRecord & { images?: string[] }).images;
  const fallbackList =
    publicGalleryImages.length > 0
      ? publicGalleryImages
      : allGalleryImages.length === 0
        ? [part.customImageUrl, ...(Array.isArray(extra) ? extra : [])]
        : [];
  const images = Array.from(
    new Set(fallbackList.filter((u): u is string => typeof u === "string" && u.trim().length > 0))
  );

  const videoEntry = gallery.find((m) => m.type === "video");
  const isVideoPrivate = videoEntry?.isPublic === false;
  const shortVideoUrl = isVideoPrivate
    ? undefined
    : part.shortVideoUrl || videoEntry?.url || undefined;
  const videoDurationSec = shortVideoUrl
    ? part.videoDurationSec ?? videoEntry?.durationSec
    : undefined;

  return {
    images,
    shortVideoUrl,
    videoPosterUrl: shortVideoUrl ? part.videoPosterUrl || images[0] : undefined,
    videoDurationSec,
  };
}

export function partImages(part: PartRecord): string[] {
  return partPublicMedia(part).images;
}

const ZOOMS = [1, 1.85, 2.5] as const;

export const ImageLightbox: React.FC<{ part: PartRecord; qty: number; onClose: () => void; initialZoom?: HoverZoom }> = ({ part, qty, onClose, initialZoom = 1 }) => {
  const { lang } = useSpmp();
  const media = useMemo(() => partPublicMedia(part), [part]);
  const images = media.images;
  const [tab, setTab] = useState<"photos" | "video">(
    images.length === 0 && media.shortVideoUrl ? "video" : "photos"
  );
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(initialZoom);
  const current = images[index];
  const downloadHref = tab === "video" && media.shortVideoUrl ? media.shortVideoUrl : current;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (tab === "photos" && images.length > 1 && e.key === "ArrowRight") {
        setIndex((i) => (i + 1) % images.length);
        setZoom(1);
      }
      if (tab === "photos" && images.length > 1 && e.key === "ArrowLeft") {
        setIndex((i) => (i - 1 + images.length) % images.length);
        setZoom(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab, images.length, onClose]);

  const step = (d: number) => {
    setIndex((i) => (i + d + images.length) % images.length);
    setZoom(1);
  };
  const cycleZoom = () => setZoom((z) => ZOOMS[(ZOOMS.indexOf(z) + 1) % ZOOMS.length]);

  return (
    <div
      dir="auto"
      className="fixed inset-0 z-[100] bg-black/85 flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label={tr(lang, part.nameAr, part.nameEn)}
      onClick={onClose}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 text-white" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-1.5">
          {media.shortVideoUrl && (
            <>
              <button
                type="button"
                onClick={() => setTab("photos")}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold border ${
                  tab === "photos" ? "bg-emerald-600 border-emerald-500" : "border-white/30 hover:border-white"
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5" />
                {tr(lang, `الصور (${images.length})`, `Photos (${images.length})`)}
              </button>
              <button
                type="button"
                onClick={() => setTab("video")}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold border ${
                  tab === "video" ? "bg-emerald-600 border-emerald-500" : "border-white/30 hover:border-white"
                }`}
              >
                <Film className="w-3.5 h-3.5" />
                {tr(
                  lang,
                  `فيديو (${formatPartDuration(media.videoDurationSec)})`,
                  `15s Video (${formatPartDuration(media.videoDurationSec)})`
                )}
              </button>
            </>
          )}
          {tab === "photos" &&
            ZOOMS.map((z) => (
              <button
                key={z}
                type="button"
                aria-pressed={zoom === z}
                onClick={() => setZoom(z)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold border ${zoom === z ? "bg-emerald-600 border-emerald-500" : "border-white/30 hover:border-white"}`}
              >
                {z}x
              </button>
            ))}
        </div>
        <div className="flex items-center gap-1.5">
          {downloadHref && (
            <>
              <a href={downloadHref} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/30 text-xs hover:border-white">
                <ExternalLink className="w-3.5 h-3.5" />
                {tr(lang, "فتح", "Open")}
              </a>
              <a href={downloadHref} download className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/30 text-xs hover:border-white">
                <Download className="w-3.5 h-3.5" />
                {tab === "video"
                  ? tr(lang, "تنزيل الفيديو", "Download Video")
                  : tr(lang, "تنزيل الصورة", "Download Photo")}
              </a>
            </>
          )}
          <button type="button" onClick={onClose} aria-label={tr(lang, "إغلاق", "Close")} className="p-1.5 rounded-lg border border-white/30 hover:border-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {tab === "video" && media.shortVideoUrl ? (
        <div className="relative flex-1 flex flex-col items-center justify-center p-4" onClick={(e) => e.stopPropagation()}>
          <video
            key={media.shortVideoUrl}
            src={media.shortVideoUrl}
            poster={media.videoPosterUrl || images[0]}
            controls
            playsInline
            muted
            preload="metadata"
            className="max-h-[64vh] w-[min(92vw,720px)] rounded-xl bg-black object-contain"
          />
          <p className="mt-2 text-xs text-slate-300">
            {tr(
              lang,
              `فيديو تعريفي قصير للقطعة (≤ 15 ثانية • ${formatPartDuration(media.videoDurationSec)})`,
              `Short item video clip (<= 15s • ${formatPartDuration(media.videoDurationSec)})`
            )}
          </p>
        </div>
      ) : (
        <>
          <div className="relative flex-1 overflow-auto flex items-center justify-center p-4" onClick={(e) => e.stopPropagation()}>
            {images.length > 1 && (
              <>
                <button type="button" onClick={() => step(-1)} aria-label="Previous" className="absolute start-3 top-1/2 z-10 p-2 rounded-full bg-black/60 text-white">
                  <ChevronLeft className="w-5 h-5 rtl:rotate-180" />
                </button>
                <button type="button" onClick={() => step(1)} aria-label="Next" className="absolute end-3 top-1/2 z-10 p-2 rounded-full bg-black/60 text-white">
                  <ChevronRight className="w-5 h-5 rtl:rotate-180" />
                </button>
              </>
            )}
            <div
              onClick={cycleZoom}
              className="cursor-zoom-in origin-center transition-transform duration-150 bg-white rounded-lg overflow-hidden w-[min(80vw,640px)] h-[min(56vh,460px)] shrink-0"
              style={{ transform: `scale(${zoom})` }}
            >
              {current ? (
                <img src={current} alt={tr(lang, part.nameAr, part.nameEn)} className="w-full h-full object-contain" />
              ) : (
                <PartSchematicSvg kind={part.schematic} sku={`${part.brand} · ${part.sku}`} className="w-full h-full" />
              )}
            </div>
          </div>

          {images.length > 1 && (
            <div
              className="px-4 py-2 bg-black/75 flex items-center justify-center gap-2 overflow-x-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {images.map((url, idx) => (
                <button
                  key={`${url}-${idx}`}
                  type="button"
                  onClick={() => {
                    setIndex(idx);
                    setZoom(1);
                  }}
                  className={`w-12 h-12 rounded-lg overflow-hidden shrink-0 border-2 bg-white transition ${
                    idx === index ? "border-emerald-500 ring-2 ring-emerald-500/40" : "border-white/25 opacity-70 hover:opacity-100"
                  }`}
                >
                  <img src={url} alt={`${part.sku} ${idx + 1}`} loading="lazy" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <div className="p-3 text-white text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3 bg-black/60" onClick={(e) => e.stopPropagation()}>
        <div className="min-w-0">
          <p className="font-bold truncate">{tr(lang, part.nameAr, part.nameEn)}</p>
          <p className="font-mono opacity-80 truncate">
            SKU {part.sku} · OEM {part.oemNumber}
            {images.length > 1 ? ` · ${index + 1}/${images.length}` : ""}
          </p>
        </div>
        <p className="font-mono font-bold tabular-nums">
          {formatMoney(part.unitPrice, part.currency)}
          {qty > 1 ? ` × ${qty} = ${formatMoney(part.unitPrice * qty, part.currency)}` : ""}
        </p>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------ items view */
export interface CatalogItemsProps {
  parts: PartRecord[];
  ui: CatalogUi;
  showStoreName?: (part: PartRecord) => React.ReactNode;
  whatsappHref?: (part: PartRecord, qty: number) => string;
  onInspect: (part: PartRecord) => void;
}

const GRID: Record<CatalogCardSize, string> = {
  small: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3",
  medium: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5",
  large: "grid-cols-1 lg:grid-cols-2 gap-6",
};
const IMG_H: Record<CatalogCardSize, string> = { small: "h-28", medium: "h-44", large: "h-64" };

interface HoverState {
  part: PartRecord;
  px: number; // cursor position inside the image, 0-100 (%)
  py: number;
  cx: number; // viewport cursor position
  cy: number;
}

const PREVIEW = 320;

/** Floating, non-interactive zoom panel that follows the mouse. Never rendered for touch/pen input. */
const HoverPreview: React.FC<{ hover: HoverState; zoom: HoverZoom }> = ({ hover, zoom }) => {
  const { lang } = useSpmp();
  const { part } = hover;
  const img = partImages(part)[0];
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const gap = 18;
  let left = hover.cx + gap;
  if (left + PREVIEW > vw - 8) left = hover.cx - gap - PREVIEW;
  left = Math.max(8, left);
  const top = Math.min(Math.max(8, hover.cy - PREVIEW / 2), Math.max(8, vh - PREVIEW - 8));
  return (
    <div
      aria-hidden="true"
      className="fixed z-[90] pointer-events-none rounded-xl overflow-hidden border-2 border-emerald-500 bg-white shadow-2xl"
      style={{ left, top, width: PREVIEW, height: PREVIEW }}
    >
      <div
        className="absolute inset-0 will-change-transform"
        style={{ transform: `scale(${zoom})`, transformOrigin: `${hover.px}% ${hover.py}%` }}
      >
        <PartSchematicSvg kind={part.schematic} sku={`${part.brand} · ${part.sku}`} className="w-full h-full" />
        {img && <img src={img} alt="" className="absolute inset-0 w-full h-full object-contain bg-white" onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = "none")} />}
      </div>
      <span className="absolute bottom-1.5 start-1.5 px-1.5 py-0.5 rounded bg-black/70 text-white text-[10px] font-mono">
        {zoom}x · {tr(lang, "اضغط للتكبير الكامل", "click for full view")}
      </span>
    </div>
  );
};

const QtyStepper: React.FC<{ qty: number; max: number; onChange: (n: number) => void }> = ({ qty, max, onChange }) => (
  <div className="inline-flex items-center rounded-lg border border-[var(--cat-border)] overflow-hidden">
    <button type="button" aria-label="-" disabled={qty <= 1} onClick={() => onChange(qty - 1)} className="px-2 py-1.5 disabled:opacity-40">
      <Minus className="w-3 h-3" />
    </button>
    <input
      type="number"
      min={1}
      max={Math.max(max, 1)}
      value={qty}
      onChange={(e) => onChange(Number(e.target.value))}
      className="w-10 text-center bg-transparent font-mono text-xs tabular-nums focus:outline-none [appearance:textfield]"
      aria-label="Quantity"
    />
    <button type="button" aria-label="+" disabled={qty >= max} onClick={() => onChange(qty + 1)} className="px-2 py-1.5 disabled:opacity-40">
      <Plus className="w-3 h-3" />
    </button>
  </div>
);

export const CatalogItems: React.FC<CatalogItemsProps> = ({ parts, ui, showStoreName, whatsappHref, onInspect }) => {
  const { lang, getPartStockTotals, addToCart, state } = useSpmp();
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [zoomPart, setZoomPart] = useState<PartRecord | null>(null);
  const closeZoom = useCallback(() => setZoomPart(null), []);
  const [hover, setHover] = useState<HoverState | null>(null);
  const clearHover = useCallback(() => setHover(null), []);

  // Never leave a preview stuck: drop it on scroll, blur, Escape or any touch.
  useEffect(() => {
    if (!hover) return;
    const off = () => setHover(null);
    window.addEventListener("scroll", off, true);
    window.addEventListener("blur", off);
    window.addEventListener("touchstart", off, { passive: true });
    window.addEventListener("keydown", off);
    return () => {
      window.removeEventListener("scroll", off, true);
      window.removeEventListener("blur", off);
      window.removeEventListener("touchstart", off);
      window.removeEventListener("keydown", off);
    };
  }, [hover]);

  const trackHover = (part: PartRecord) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== "mouse") return;
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    setHover({
      part,
      px: Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)),
      py: Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100)),
      cx: e.clientX,
      cy: e.clientY,
    });
  };

  const renderOne = (part: PartRecord) => {
    const stock = getPartStockTotals(part.id);
    const max = Math.max(Math.floor(stock.available), 0);
    const qty = Math.min(Math.max(qtys[part.id] ?? 1, 1), Math.max(max, 1));
    const setQty = (n: number) => setQtys((q) => ({ ...q, [part.id]: Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 1 }));
    const fit = part.fitments[0];
    const store = state.stores.find((s) => s.slug === part.storeSlug);
    const origin = part.binLocation || (store ? tr(lang, store.cityAr, store.cityEn) : "");
    const media = partPublicMedia(part);
    const imgs = media.images;
    const extraPhotos = Math.max(0, imgs.length - 1);
    const total = part.unitPrice * qty;
    const list = ui.mode === "list";

    const thumb = (
      <div className={`group relative shrink-0 ${list ? "w-20 h-20 sm:w-28 sm:h-24" : "w-full"}`}>
        <button
          type="button"
          onClick={() => {
            clearHover();
            setZoomPart(part);
          }}
          onPointerEnter={trackHover(part)}
          onPointerMove={trackHover(part)}
          onPointerLeave={clearHover}
          onPointerCancel={clearHover}
          title={tr(lang, "تكبير الصورة", "Zoom image")}
          aria-label={tr(lang, "تكبير الصورة", "Zoom image")}
          className={`relative block overflow-hidden bg-white cursor-zoom-in touch-manipulation ${list ? "w-full h-full rounded-lg" : `w-full ${IMG_H[ui.size]}`}`}
        >
          {/* schematic is always rendered underneath as the fallback if the photo is absent or fails to load */}
          <div className="absolute inset-0 pointer-events-none">
            <PartSchematicSvg kind={part.schematic} sku={`${part.brand} · ${part.sku}`} className="w-full h-full" />
          </div>
          {imgs[0] ? (
            <img
              src={imgs[0]}
              alt={tr(lang, part.nameAr, part.nameEn)}
              loading="lazy"
              draggable={false}
              className="absolute inset-0 w-full h-full object-contain bg-white pointer-events-none"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          ) : null}
          {(extraPhotos > 0 || media.shortVideoUrl) && (
            <div dir="ltr" className="pointer-events-none absolute top-1.5 start-1.5 flex items-center gap-1 z-10">
              {extraPhotos > 0 && (
                <span className="px-1.5 py-0.5 rounded-md bg-slate-950/75 text-white text-[10px] leading-none font-bold shadow">
                  +{extraPhotos}
                </span>
              )}
              {media.shortVideoUrl && (
                <span className="px-1.5 py-0.5 rounded-md bg-emerald-600/90 text-white text-[10px] leading-none font-bold inline-flex items-center gap-0.5 shadow">
                  <Play className="w-2.5 h-2.5 fill-current" />
                  <span>{formatPartDuration(media.videoDurationSec)}</span>
                </span>
              )}
            </div>
          )}
          <ZoomIn className="absolute bottom-1.5 end-1.5 w-4 h-4 text-slate-700 bg-white/80 rounded p-0.5 pointer-events-none" />
        </button>
        {imgs[0] && !list && (
          <div className="absolute top-1.5 end-1.5 flex gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity">
            <a href={imgs[0]} target="_blank" rel="noopener noreferrer" title={tr(lang, "فتح الصورة", "Open image")} aria-label={tr(lang, "فتح الصورة", "Open image")} className="p-1 rounded bg-white/90 text-slate-800 shadow">
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <a href={imgs[0]} download title={tr(lang, "تنزيل الصورة", "Download image")} aria-label={tr(lang, "تنزيل الصورة", "Download image")} className="p-1 rounded bg-white/90 text-slate-800 shadow">
              <Download className="w-3.5 h-3.5" />
            </a>
          </div>
        )}
      </div>
    );

    const availability = (
      <span className={`font-mono tabular-nums ${stock.available > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600"}`}>
        {stock.available > 0 ? `${tr(lang, "متاح:", "Avail:")} ${stock.available}` : tr(lang, "حسب الطلب", "On Request")}
      </span>
    );

    const meta = (
      <div className="space-y-1 min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 text-[11px] opacity-80">
          <span>{part.brand}</span>
          <span>· {labelCondition(lang, part.condition)}</span>
          <span>· {labelVertical(lang, part.vertical)}</span>
        </div>
        <h3 className={`font-bold leading-snug ${ui.size === "small" && !list ? "text-sm" : "text-base"}`}>
          <button type="button" onClick={() => onInspect(part)} className="text-start hover:text-emerald-600">
            {tr(lang, part.nameAr, part.nameEn)}
          </button>
        </h3>
        <p className="text-[11px] font-mono tabular-nums truncate opacity-90">
          SKU {part.sku} · OEM {part.oemNumber}
        </p>
        {fit && (
          <p className="text-[11px] truncate opacity-80">
            {fit.make} {fit.model} ({fit.yearFrom}–{fit.yearTo})
          </p>
        )}
        <p className="text-[11px] flex flex-wrap items-center gap-x-2 opacity-90">
          {availability}
          <span>
            · {tr(lang, `لكل ${part.unitLabelAr}`, `per ${part.unitLabelEn}`)}
          </span>
          {origin && <span>· {origin}</span>}
        </p>
        {showStoreName?.(part)}
      </div>
    );

    const buy = (
      <div className={`flex ${list ? "flex-col items-end" : "items-center justify-between"} gap-2`}>
        <div className="text-start">
          <p className="font-mono text-sm font-bold tabular-nums">{formatMoney(part.unitPrice, part.currency)}</p>
          <p className="font-mono text-[11px] tabular-nums text-emerald-600 dark:text-emerald-400" data-testid="line-total">
            {qty} × {formatMoney(part.unitPrice, part.currency)} = <strong>{formatMoney(total, part.currency)}</strong>
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <QtyStepper qty={qty} max={Math.max(max, 1)} onChange={setQty} />
          {whatsappHref && (
            <a
              href={whatsappHref(part, qty)}
              target="_blank"
              rel="noopener noreferrer"
              title={tr(lang, "إرسال عبر واتساب", "Send via WhatsApp")}
              className="p-2 rounded-lg border border-emerald-600/70 text-emerald-700 dark:text-emerald-300"
            >
              <MessageCircle className="w-3.5 h-3.5" />
            </a>
          )}
          <button
            type="button"
            disabled={stock.available <= 0}
            onClick={() => addToCart(part.id, qty)}
            className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-xs font-semibold whitespace-nowrap"
          >
            {tr(lang, "أضف للسلة", "Add to Cart")}
          </button>
        </div>
      </div>
    );

    return list ? (
      <article key={part.id} className="rounded-xl border border-[var(--cat-border)] bg-[var(--cat-card)] text-[var(--cat-fg)] p-3 flex items-center gap-3 sm:gap-4">
        {thumb}
        <div className="flex-1 min-w-0">{meta}</div>
        <div className="shrink-0">{buy}</div>
      </article>
    ) : (
      <article key={part.id} className="rounded-xl border border-[var(--cat-border)] bg-[var(--cat-card)] text-[var(--cat-fg)] overflow-hidden flex flex-col justify-between">
        <div>
          {thumb}
          <div className="p-4">{meta}</div>
        </div>
        <div className="px-4 py-3 border-t border-[var(--cat-border)] bg-[var(--cat-bar)]">{buy}</div>
      </article>
    );
  };

  return (
    <>
      <div className={ui.mode === "list" ? "flex flex-col gap-3" : `grid ${GRID[ui.size]}`}>{parts.map(renderOne)}</div>
      {hover && !zoomPart && <HoverPreview hover={hover} zoom={ui.hoverZoom} />}
      {zoomPart && <ImageLightbox part={zoomPart} qty={qtys[zoomPart.id] ?? 1} onClose={closeZoom} />}
    </>
  );
};
