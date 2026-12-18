import React, { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext";
import type { PartMediaItem } from "../../types/spmp";
import { tr } from "../../utils/formatters";
import {
  recompressPartShortVideo,
  replacePartGalleryImage,
  updatePartMediaGallery,
  uploadPartGalleryImage,
  uploadPartShortVideo,
  uploadPartVideoPoster,
} from "../../api/liveState";
import {
  compressVideoInBrowserHdFirst,
  MAX_PART_VIDEO_BYTES as CLIENT_MAX_PART_VIDEO_BYTES,
} from "../../utils/clientVideoCompressor";

export const MAX_PART_GALLERY_IMAGES = 8;
export const MAX_PART_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PART_VIDEO_BYTES = CLIENT_MAX_PART_VIDEO_BYTES; // 5 MB hard stored cap
export const MAX_PART_VIDEO_DURATION_SEC = 15;
export const MAX_PART_VIDEO_TOLERANCE_SEC = 15.05;

const ALLOWED_IMG_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const ALLOWED_VID_MIMES = new Set(["video/mp4", "video/webm"]);

export function formatPartDuration(sec?: number | null): string {
  if (sec === undefined || sec === null || !Number.isFinite(sec) || sec <= 0) return "0:15";
  const s = Math.max(1, Math.min(MAX_PART_VIDEO_DURATION_SEC, Math.round(sec)));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, "0")}`;
}

export function formatBytesCompact(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCompressionStats(meta: {
  originalSizeBytes?: number | null;
  sizeBytes?: number | null;
  height?: number | null;
  compressionProfile?: string | null;
}): string {
  const before = meta.originalSizeBytes ? formatBytesCompact(meta.originalSizeBytes) : "";
  const after = meta.sizeBytes ? formatBytesCompact(meta.sizeBytes) : "";
  const pct =
    meta.originalSizeBytes &&
    meta.sizeBytes &&
    meta.originalSizeBytes > meta.sizeBytes
      ? Math.round(((meta.originalSizeBytes - meta.sizeBytes) / meta.originalSizeBytes) * 100)
      : null;
  const tier =
    meta.compressionProfile ||
    (meta.height && meta.height >= 1000
      ? "1080p HD"
      : meta.height && meta.height >= 700
        ? "720p HD"
        : meta.height
          ? `${meta.height}p`
          : "");
  const sizePart = before && after ? `${before} → ${after}` : after;
  const base = [sizePart, tier].filter(Boolean).join(" · ");
  return pct && pct > 0 ? `${base} (-${pct}%)` : base;
}

export function probePartVideoDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      v.removeAttribute("src");
      v.load();
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("TIMEOUT"));
    }, 8000);
    v.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const d = Number.isFinite(v.duration) ? v.duration : 0;
      cleanup();
      resolve(d);
    };
    v.onerror = () => {
      window.clearTimeout(timer);
      cleanup();
      reject(new Error("INVALID"));
    };
    v.src = objectUrl;
  });
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("READ_ERROR"));
    reader.readAsDataURL(file);
  });
}

export interface PartMediaSnapshot {
  customImageUrl?: string;
  mediaGallery: PartMediaItem[];
  shortVideoUrl?: string;
  videoPosterUrl?: string;
  videoDurationSec?: number;
}

export interface ItemMediaManagerProps {
  partId?: string;
  storeSlug?: string;
  customImageUrl?: string;
  mediaGallery?: PartMediaItem[];
  shortVideoUrl?: string;
  videoPosterUrl?: string;
  videoDurationSec?: number;
  onChange: (next: PartMediaSnapshot) => void;
}

export const ItemMediaManager: React.FC<ItemMediaManagerProps> = ({
  partId,
  storeSlug,
  customImageUrl,
  mediaGallery = [],
  shortVideoUrl,
  videoPosterUrl,
  videoDurationSec,
  onChange,
}) => {
  const { lang } = useSpmp();
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const replaceImgInputRef = useRef<HTMLInputElement | null>(null);
  const vidInputRef = useRef<HTMLInputElement | null>(null);
  const posterInputRef = useRef<HTMLInputElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const [confirmDeleteImageId, setConfirmDeleteImageId] = useState<string | null>(null);
  const [confirmDeleteVideo, setConfirmDeleteVideo] = useState(false);

  const [useHdCompressor, setUseHdCompressor] = useState(false);
  const [compressorHighlighted, setCompressorHighlighted] = useState(false);
  const [lastCompressionBadge, setLastCompressionBadge] = useState<string>("");

  const images = useMemo(() => {
    const list = mediaGallery.filter((m) => m.type === "image");
    if (list.length > 0) return list;
    if (customImageUrl) {
      return [
        {
          id: "legacy-primary",
          url: customImageUrl,
          type: "image" as const,
          isPrimary: true,
          sortOrder: 0,
          isPublic: true,
        },
      ];
    }
    return [];
  }, [mediaGallery, customImageUrl]);

  const videoEntry = useMemo(
    () => mediaGallery.find((m) => m.type === "video") || null,
    [mediaGallery]
  );
  const effectiveVideoUrl = shortVideoUrl || videoEntry?.url;
  const effectiveVideoDur = videoDurationSec ?? videoEntry?.durationSec;
  const isVideoPublic = videoEntry ? videoEntry.isPublic !== false : true;
  const effectivePosterUrl =
    videoPosterUrl || images.find((i) => i.isPrimary)?.url || images[0]?.url;

  const compressionBadge = useMemo(() => {
    if (lastCompressionBadge) return lastCompressionBadge;
    if (videoEntry?.compressionProfile || videoEntry?.originalSizeBytes) {
      return formatCompressionStats({
        originalSizeBytes: videoEntry.originalSizeBytes,
        sizeBytes: videoEntry.sizeBytes,
        height: videoEntry.height,
        compressionProfile: videoEntry.compressionProfile,
      });
    }
    return "";
  }, [lastCompressionBadge, videoEntry]);

  const isPersistedUuid = Boolean(
    partId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(partId)
  );

  const commitGallery = async (
    nextGallery: PartMediaItem[],
    nextVideoUrl?: string,
    nextVideoDur?: number,
    nextPosterUrl: string | undefined = videoPosterUrl
  ) => {
    const imgs = nextGallery
      .filter((m) => m.type === "image")
      .slice(0, MAX_PART_GALLERY_IMAGES)
      .map((m, idx) => ({ ...m, sortOrder: idx }));
    if (imgs.length > 0 && !imgs.some((m) => m.isPrimary)) {
      imgs[0].isPrimary = true;
    }
    const vid = nextGallery.find((m) => m.type === "video");
    const finalGallery = vid ? [...imgs, { ...vid, sortOrder: imgs.length, isPrimary: false }] : imgs;
    const primaryUrl = imgs.find((m) => m.isPrimary)?.url || imgs[0]?.url;

    onChange({
      customImageUrl: primaryUrl,
      mediaGallery: finalGallery,
      shortVideoUrl: nextVideoUrl,
      videoPosterUrl: nextVideoUrl ? nextPosterUrl : undefined,
      videoDurationSec: nextVideoUrl ? nextVideoDur : undefined,
    });

    if (isPersistedUuid && partId && storeSlug) {
      try {
        await updatePartMediaGallery(partId, storeSlug, {
          media_gallery: finalGallery,
          image_url: primaryUrl ?? null,
          short_video_url: nextVideoUrl ?? null,
          video_poster_url: (nextVideoUrl ? nextPosterUrl : null) ?? null,
          video_duration_sec: (nextVideoUrl ? nextVideoDur : null) ?? null,
        });
      } catch {
        // Keep optimistic state if offline/demo store
      }
    }
  };

  const handleUploadImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    setNotice(null);
    const slots = MAX_PART_GALLERY_IMAGES - images.length;
    if (slots <= 0) {
      setError(
        tr(
          lang,
          `الحد الأقصى هو ${MAX_PART_GALLERY_IMAGES} صور لكل قطعة`,
          `Maximum ${MAX_PART_GALLERY_IMAGES} images per item`
        )
      );
      return;
    }

    const picked = Array.from(files).slice(0, slots);
    setBusy(true);
    setBusyLabel(tr(lang, "جاري رفع الصور...", "Uploading photos..."));
    let workingGallery: PartMediaItem[] = [
      ...images,
      ...(videoEntry ? [videoEntry] : []),
    ];
    let added = 0;

    try {
      for (const file of picked) {
        if (!ALLOWED_IMG_MIMES.has(file.type.toLowerCase())) {
          setError(
            tr(
              lang,
              `صيغة غير مدعومة (${file.name}) — JPG/PNG/WEBP فقط`,
              `Unsupported image format (${file.name}) — JPG/PNG/WEBP only`
            )
          );
          continue;
        }
        if (file.size > MAX_PART_IMAGE_BYTES) {
          setError(
            tr(
              lang,
              `حجم ${file.name} يتجاوز 5 ميجابايت`,
              `${file.name} exceeds the 5 MB limit`
            )
          );
          continue;
        }

        if (isPersistedUuid && partId && storeSlug) {
          try {
            const resp = await uploadPartGalleryImage(partId, storeSlug, file, {
              isPublic: true,
              setPrimary: images.length === 0 && added === 0,
            });
            if (Array.isArray(resp.media_gallery)) {
              workingGallery = resp.media_gallery;
              added += 1;
              continue;
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : "";
            if (msg && !msg.includes("404")) {
              setError(msg);
              continue;
            }
          }
        }

        const dataUrl = await readAsDataUrl(file);
        const curImgs = workingGallery.filter((m) => m.type === "image");
        const curVids = workingGallery.filter((m) => m.type === "video");
        const entry: PartMediaItem = {
          id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          url: dataUrl,
          type: "image",
          isPrimary: curImgs.length === 0,
          sortOrder: curImgs.length,
          mimeType: file.type,
          sizeBytes: file.size,
          isPublic: true,
        };
        workingGallery = [...curImgs, entry, ...curVids];
        added += 1;
      }

      if (added > 0) {
        await commitGallery(workingGallery, effectiveVideoUrl, effectiveVideoDur);
        setNotice(tr(lang, `تمت إضافة ${added} صورة`, `Added ${added} image(s)`));
      }
    } finally {
      setBusy(false);
      setBusyLabel(null);
      if (imgInputRef.current) imgInputRef.current.value = "";
    }
  };

  const handleReplaceImage = async (files: FileList | null) => {
    const file = files?.[0];
    const targetId = replaceTargetId;
    if (!file || !targetId) return;
    setError(null);
    setNotice(null);

    if (!ALLOWED_IMG_MIMES.has(file.type.toLowerCase())) {
      setError(tr(lang, "صيغة غير مدعومة (JPG/PNG/WEBP فقط)", "Unsupported format (JPG/PNG/WEBP only)"));
      if (replaceImgInputRef.current) replaceImgInputRef.current.value = "";
      return;
    }
    if (file.size > MAX_PART_IMAGE_BYTES) {
      setError(tr(lang, "حجم الصورة يتجاوز 5 ميجابايت", "Image exceeds 5 MB limit"));
      if (replaceImgInputRef.current) replaceImgInputRef.current.value = "";
      return;
    }

    setBusy(true);
    setBusyLabel(tr(lang, "جاري استبدال الصورة...", "Replacing photo..."));
    try {
      if (isPersistedUuid && partId && storeSlug) {
        try {
          const resp = await replacePartGalleryImage(partId, targetId, storeSlug, file);
          onChange({
            customImageUrl: resp.image_url || customImageUrl,
            mediaGallery: resp.media_gallery || images,
            shortVideoUrl: resp.short_video_url || effectiveVideoUrl,
            videoPosterUrl: resp.video_poster_url || videoPosterUrl,
            videoDurationSec: resp.video_duration_sec ?? effectiveVideoDur,
          });
          setNotice(tr(lang, "تم استبدال الصورة في مكانها بنجاح", "Photo replaced in place"));
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          if (msg && !msg.includes("404")) {
            setError(msg);
            return;
          }
        }
      }

      const dataUrl = await readAsDataUrl(file);
      const updated = images.map((m) =>
        m.id === targetId ? { ...m, url: dataUrl, mimeType: file.type, sizeBytes: file.size } : m
      );
      await commitGallery([...updated, ...(videoEntry ? [videoEntry] : [])], effectiveVideoUrl, effectiveVideoDur);
      setNotice(tr(lang, "تم استبدال الصورة بنجاح", "Photo replaced"));
    } finally {
      setBusy(false);
      setBusyLabel(null);
      setReplaceTargetId(null);
      if (replaceImgInputRef.current) replaceImgInputRef.current.value = "";
    }
  };

  const handleUploadPoster = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);

    if (!ALLOWED_IMG_MIMES.has(file.type.toLowerCase())) {
      setError(tr(lang, "صيغة غلاف الفيديو غير مدعومة (JPG/PNG/WEBP)", "Unsupported poster format (JPG/PNG/WEBP)"));
      if (posterInputRef.current) posterInputRef.current.value = "";
      return;
    }
    if (file.size > MAX_PART_IMAGE_BYTES) {
      setError(tr(lang, "حجم صورة الغلاف يتجاوز 5MB", "Poster image exceeds 5 MB"));
      if (posterInputRef.current) posterInputRef.current.value = "";
      return;
    }

    setBusy(true);
    setBusyLabel(tr(lang, "جاري رفع غلاف الفيديو...", "Uploading video poster..."));
    try {
      if (isPersistedUuid && partId && storeSlug) {
        try {
          const resp = await uploadPartVideoPoster(partId, storeSlug, file);
          const nextPoster = resp.video_poster_url || resp.posterUrl || undefined;
          onChange({
            customImageUrl: resp.image_url || customImageUrl,
            mediaGallery: resp.media_gallery || mediaGallery,
            shortVideoUrl: resp.short_video_url || effectiveVideoUrl,
            videoPosterUrl: nextPoster,
            videoDurationSec: resp.video_duration_sec ?? effectiveVideoDur,
          });
          setNotice(tr(lang, "تم تحديث غلاف الفيديو بنجاح", "Video poster updated"));
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          if (msg && !msg.includes("404")) {
            setError(msg);
            return;
          }
        }
      }

      const dataUrl = await readAsDataUrl(file);
      await commitGallery([...images, ...(videoEntry ? [videoEntry] : [])], effectiveVideoUrl, effectiveVideoDur, dataUrl);
      setNotice(tr(lang, "تم تحديث غلاف الفيديو", "Video poster updated"));
    } finally {
      setBusy(false);
      setBusyLabel(null);
      if (posterInputRef.current) posterInputRef.current.value = "";
    }
  };

  const handleUploadVideo = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    setConfirmDeleteVideo(false);

    if (!ALLOWED_VID_MIMES.has(file.type.toLowerCase())) {
      setError(
        tr(
          lang,
          "صيغة الفيديو غير مدعومة (MP4 أو WEBM فقط)",
          "Unsupported video format (MP4 or WEBM only)"
        )
      );
      if (vidInputRef.current) vidInputRef.current.value = "";
      return;
    }

    const exceeds5Mb = file.size > MAX_PART_VIDEO_BYTES;
    if (exceeds5Mb) {
      setUseHdCompressor(true);
      setCompressorHighlighted(true);
    }

    setBusy(true);
    setBusyLabel(
      exceeds5Mb || useHdCompressor
        ? tr(lang, "جاري فحص وضغط الفيديو بأعلى دقة HD (≤ 5MB)...", "Compressing video (HD-First <= 5 MB)...")
        : tr(lang, "جاري رفع الفيديو القصير...", "Uploading short video...")
    );

    try {
      let dur = 0;
      try {
        dur = await probePartVideoDuration(file);
      } catch {
        setError(
          tr(
            lang,
            "تعذر قراءة بيانات الفيديو، اختر ملف MP4 أو WEBM سليم",
            "Could not read video metadata; select a valid MP4/WEBM file"
          )
        );
        return;
      }

      if (dur > MAX_PART_VIDEO_TOLERANCE_SEC) {
        setError(
          tr(
            lang,
            `الفيديو يتجاوز الحد الأقصى (15 ثانية — المدة ${Math.ceil(dur)}ث) / Video exceeds 15s limit`,
            `Video exceeds 15s max duration (${Math.ceil(dur)}s) / الفيديو يتجاوز 15 ثانية`
          )
        );
        return;
      }

      let uploadFile = file;
      let posterFile: File | null = null;
      let roundedDur = Math.min(MAX_PART_VIDEO_DURATION_SEC, Math.round(dur * 10) / 10);
      let origSizeBytes = file.size;
      let clientProfile: string | undefined;
      let clientW: number | undefined;
      let clientH: number | undefined;

      // Because Nginx on spareparts-ye.online caps request bodies at 6 MB, compress in the
      // browser FIRST whenever the selected video exceeds 5 MB so it never hits HTTP 413.
      if (exceeds5Mb) {
        try {
          const clientComp = await compressVideoInBrowserHdFirst(file);
          uploadFile = clientComp.file;
          posterFile = clientComp.posterFile;
          roundedDur = clientComp.durationSec;
          origSizeBytes = clientComp.originalSizeBytes;
          clientProfile = clientComp.compressionProfile;
          clientW = clientComp.width;
          clientH = clientComp.height;
        } catch (err) {
          setError(
            err instanceof Error
              ? err.message
              : tr(
                  lang,
                  "حجم الفيديو يتجاوز 5 ميجابايت وتعذر ضغطه محلياً",
                  "Video exceeds 5 MB and could not be compressed locally"
                )
          );
          return;
        }
      }

      const runServerCompress = !exceeds5Mb && useHdCompressor;

      if (isPersistedUuid && partId && storeSlug) {
        try {
          const resp = await uploadPartShortVideo(partId, storeSlug, uploadFile, {
            durationSec: roundedDur,
            isPublic: isVideoPublic,
            compress: runServerCompress,
            poster: posterFile,
            originalSizeBytes: origSizeBytes,
            compressionProfile: clientProfile,
            width: clientW,
            height: clientH,
          });
          const badge = formatCompressionStats({
            originalSizeBytes: resp.originalSizeBytes ?? origSizeBytes,
            sizeBytes: resp.sizeBytes ?? resp.size_bytes ?? uploadFile.size,
            height: resp.height ?? clientH,
            compressionProfile: resp.compressionProfile ?? clientProfile,
          });
          if (badge && (resp.compressionProfile || clientProfile)) {
            setLastCompressionBadge(badge);
          }
          onChange({
            customImageUrl: resp.image_url || customImageUrl,
            mediaGallery: resp.media_gallery || [],
            shortVideoUrl: resp.short_video_url || undefined,
            videoPosterUrl: resp.video_poster_url || resp.posterUrl || undefined,
            videoDurationSec: resp.video_duration_sec ?? roundedDur,
          });
          setNotice(
            tr(
              lang,
              `تم رفع الفيديو القصير (${formatPartDuration(roundedDur)})${badge && (resp.compressionProfile || clientProfile) ? ` • ${badge}` : ""}`,
              `Short video uploaded (${formatPartDuration(roundedDur)})${badge && (resp.compressionProfile || clientProfile) ? ` • ${badge}` : ""}`
            )
          );
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          if (msg && !msg.includes("404")) {
            setError(msg);
            return;
          }
        }
      }

      const objectUrl = URL.createObjectURL(uploadFile);
      const localPoster = posterFile ? await readAsDataUrl(posterFile) : videoPosterUrl;
      const vidEntry: PartMediaItem = {
        id: `vid_${Date.now()}`,
        url: objectUrl,
        type: "video",
        isPrimary: false,
        sortOrder: images.length,
        durationSec: roundedDur,
        mimeType: uploadFile.type,
        sizeBytes: uploadFile.size,
        width: clientW,
        height: clientH,
        originalSizeBytes: origSizeBytes,
        compressionProfile: clientProfile,
        isPublic: isVideoPublic,
      };
      if (clientProfile) {
        setLastCompressionBadge(
          formatCompressionStats({
            originalSizeBytes: origSizeBytes,
            sizeBytes: uploadFile.size,
            height: clientH,
            compressionProfile: clientProfile,
          })
        );
      }
      await commitGallery([...images, vidEntry], objectUrl, roundedDur, localPoster);
      setNotice(
        tr(
          lang,
          `تم تجهيز الفيديو القصير (${formatPartDuration(roundedDur)})`,
          `Short video ready (${formatPartDuration(roundedDur)})`
        )
      );
    } finally {
      setBusy(false);
      setBusyLabel(null);
      if (vidInputRef.current) vidInputRef.current.value = "";
    }
  };

  const handleRecompressVideo = async () => {
    if (!isPersistedUuid || !partId || !storeSlug || !effectiveVideoUrl) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    setBusyLabel(tr(lang, "جاري إعادة ضغط الفيديو (HD-First ≤ 5MB)...", "Re-compressing video (HD-First <= 5 MB)..."));
    try {
      const resp = await recompressPartShortVideo(partId, storeSlug);
      const badge = formatCompressionStats({
        originalSizeBytes: resp.originalSizeBytes,
        sizeBytes: resp.sizeBytes ?? resp.size_bytes,
        height: resp.height,
        compressionProfile: resp.compressionProfile,
      });
      setLastCompressionBadge(badge);
      onChange({
        customImageUrl: resp.image_url || customImageUrl,
        mediaGallery: resp.media_gallery || mediaGallery,
        shortVideoUrl: resp.short_video_url || effectiveVideoUrl,
        videoPosterUrl: resp.video_poster_url || resp.posterUrl || videoPosterUrl,
        videoDurationSec: resp.video_duration_sec ?? effectiveVideoDur,
      });
      setNotice(
        tr(
          lang,
          `تم ضغط الفيديو بأعلى دقة ممكنة: ${badge}`,
          `Video re-compressed: ${badge}`
        )
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr(lang, "تعذر إعادة ضغط الفيديو", "Failed to re-compress video")
      );
    } finally {
      setBusy(false);
      setBusyLabel(null);
    }
  };

  return (
    <div
      dir="auto"
      className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
            {tr(
              lang,
              `معرض صور وفيديو القطعة (${images.length}/${MAX_PART_GALLERY_IMAGES} صور + فيديو ≤ 15ث / 5MB)`,
              `Item Media Manager (${images.length}/${MAX_PART_GALLERY_IMAGES} photos + 15s / 5 MB video)`
            )}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {tr(
              lang,
              "JPG/PNG/WEBP ≤ 5MB • فيديو MP4/WEBM ≤ 15 ثانية و 5MB بضغط HD-First • استبدال وترتيب وتحكم بالنشر",
              "JPG/PNG/WEBP ≤ 5MB • MP4/WEBM ≤ 15s & 5MB with HD-First compressor • Replace, reorder & visibility"
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={imgInputRef}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => void handleUploadImages(e.target.files)}
          />
          <input
            ref={replaceImgInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => void handleReplaceImage(e.target.files)}
          />
          <input
            ref={vidInputRef}
            type="file"
            accept="video/mp4,video/webm"
            className="hidden"
            onChange={(e) => void handleUploadVideo(e.target.files)}
          />
          <input
            ref={posterInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => void handleUploadPoster(e.target.files)}
          />

          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setUseHdCompressor((v) => !v);
              setCompressorHighlighted(false);
            }}
            className={`px-2 py-1.5 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1 ${
              useHdCompressor
                ? compressorHighlighted
                  ? "bg-amber-500/20 border-amber-500 text-amber-800 dark:text-amber-200 ring-1 ring-amber-400"
                  : "bg-indigo-100 dark:bg-indigo-950/60 border-indigo-400 text-indigo-800 dark:text-indigo-200"
                : "bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>
              {tr(
                lang,
                `ضغط HD-First: ${useHdCompressor ? "مفعّل" : "تلقائي > 5MB"}`,
                `HD-First: ${useHdCompressor ? "ON" : "Auto > 5MB"}`
              )}
            </span>
          </button>

          <button
            type="button"
            disabled={busy || images.length >= MAX_PART_GALLERY_IMAGES}
            onClick={() => imgInputRef.current?.click()}
            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-bold inline-flex items-center gap-1"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
            <span>{tr(lang, "إضافة صور", "Add Photos")}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => vidInputRef.current?.click()}
            className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-[11px] font-bold inline-flex items-center gap-1"
          >
            <Film className="w-3.5 h-3.5" />
            <span>
              {effectiveVideoUrl
                ? tr(lang, "تغيير الفيديو", "Replace Video")
                : tr(lang, "فيديو 15ث", "15s Video")}
            </span>
          </button>
        </div>
      </div>

      {busy && busyLabel && (
        <div className="rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 px-2.5 py-1.5 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>{busyLabel}</span>
        </div>
      )}

      {error && (
        <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && !error && (
        <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {images.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {images.map((img, idx) => {
            const pub = img.isPublic !== false;
            const confirming = confirmDeleteImageId === img.id;
            return (
              <div
                key={img.id || img.url}
                className={`rounded-xl overflow-hidden border bg-white dark:bg-slate-900 ${
                  img.isPrimary
                    ? "border-emerald-500 ring-1 ring-emerald-500/40"
                    : "border-slate-200 dark:border-slate-700"
                }`}
              >
                <div className="relative aspect-square bg-slate-100 dark:bg-slate-950">
                  <img
                    src={img.url}
                    alt={img.alt || `Photo ${idx + 1}`}
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                  {img.isPrimary && (
                    <span className="absolute top-1 start-1 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-bold">
                      {tr(lang, "رئيسية", "Primary")}
                    </span>
                  )}
                  <span
                    className={`absolute top-1 end-1 px-1.5 py-0.5 rounded text-[9px] font-bold ${
                      pub ? "bg-sky-600/90 text-white" : "bg-slate-900/90 text-amber-300"
                    }`}
                  >
                    {pub ? tr(lang, "عام", "Public") : tr(lang, "داخلي", "Internal")}
                  </span>
                </div>

                {confirming ? (
                  <div className="p-1.5 flex items-center justify-between gap-1 bg-rose-50 dark:bg-rose-950/60 border-t border-rose-200 dark:border-rose-800 text-[10px]">
                    <span className="font-bold text-rose-700 dark:text-rose-200">
                      {tr(lang, "حذف؟", "Remove?")}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteImageId(null);
                          const rem = images.filter((m) => m.id !== img.id);
                          void commitGallery([...rem, ...(videoEntry ? [videoEntry] : [])], effectiveVideoUrl, effectiveVideoDur);
                        }}
                        className="px-1.5 py-0.5 rounded bg-rose-600 text-white font-bold hover:bg-rose-700"
                      >
                        {tr(lang, "نعم", "Yes")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteImageId(null)}
                        className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 font-bold"
                      >
                        {tr(lang, "لا", "No")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-1 flex items-center justify-between gap-0.5 bg-slate-50 dark:bg-slate-900 border-t border-slate-200/80 dark:border-slate-800">
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={busy}
                        title={tr(lang, "تعيين كرئيسية", "Set primary")}
                        onClick={() => {
                          const updated = images.map((m) => ({ ...m, isPrimary: m.id === img.id }));
                          void commitGallery([...updated, ...(videoEntry ? [videoEntry] : [])], effectiveVideoUrl, effectiveVideoDur);
                        }}
                        className={`p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 ${
                          img.isPrimary ? "text-amber-500" : "text-slate-500"
                        }`}
                      >
                        <Star className={`w-3 h-3 ${img.isPrimary ? "fill-current" : ""}`} />
                      </button>
                      <button
                        type="button"
                        disabled={busy || idx === 0}
                        title={tr(lang, "تقديم", "Move left")}
                        onClick={() => {
                          const cp = [...images];
                          const [mv] = cp.splice(idx, 1);
                          cp.splice(idx - 1, 0, mv);
                          void commitGallery([...cp, ...(videoEntry ? [videoEntry] : [])], effectiveVideoUrl, effectiveVideoDur);
                        }}
                        className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                      >
                        <ChevronLeft className="w-3 h-3 rtl:rotate-180" />
                      </button>
                      <button
                        type="button"
                        disabled={busy || idx === images.length - 1}
                        title={tr(lang, "تأخير", "Move right")}
                        onClick={() => {
                          const cp = [...images];
                          const [mv] = cp.splice(idx, 1);
                          cp.splice(idx + 1, 0, mv);
                          void commitGallery([...cp, ...(videoEntry ? [videoEntry] : [])], effectiveVideoUrl, effectiveVideoDur);
                        }}
                        className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                      >
                        <ChevronRight className="w-3 h-3 rtl:rotate-180" />
                      </button>
                    </div>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={busy}
                        title={tr(lang, "استبدال / تغيير الصورة", "Replace / Change photo")}
                        onClick={() => {
                          setReplaceTargetId(img.id);
                          replaceImgInputRef.current?.click();
                        }}
                        className="p-1 rounded hover:bg-indigo-100 dark:hover:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400"
                      >
                        <RefreshCw className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title={pub ? tr(lang, "جعله داخلياً", "Make internal") : tr(lang, "نشر للعملاء", "Publish")}
                        onClick={() => {
                          const updated = images.map((m) =>
                            m.id === img.id ? { ...m, isPublic: m.isPublic === false ? true : false } : m
                          );
                          void commitGallery([...updated, ...(videoEntry ? [videoEntry] : [])], effectiveVideoUrl, effectiveVideoDur);
                        }}
                        className={`p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 ${
                          pub ? "text-sky-600 dark:text-sky-400" : "text-amber-600 dark:text-amber-400"
                        }`}
                      >
                        {pub ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title={tr(lang, "حذف", "Remove")}
                        onClick={() => setConfirmDeleteImageId(img.id)}
                        className="p-1 rounded hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-600"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {effectiveVideoUrl && (
        <div className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 p-2.5 flex flex-col sm:flex-row items-start sm:items-center gap-3">
          <video
            key={`${effectiveVideoUrl}-${effectivePosterUrl || ""}`}
            src={effectiveVideoUrl}
            poster={effectivePosterUrl}
            controls
            playsInline
            muted
            preload="metadata"
            className="w-full sm:w-44 h-28 rounded-lg bg-black object-contain shrink-0"
          />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 text-[10px] font-extrabold inline-flex items-center gap-1">
                <Film className="w-3 h-3" />
                <span>{formatPartDuration(effectiveVideoDur)} / 0:15</span>
              </span>
              {videoEntry?.sizeBytes ? (
                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-bold">
                  {formatBytesCompact(videoEntry.sizeBytes)} / 5 MB
                </span>
              ) : null}
              {compressionBadge ? (
                <span
                  dir="ltr"
                  className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-extrabold inline-flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{compressionBadge}</span>
                </span>
              ) : null}
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  isVideoPublic
                    ? "bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300"
                    : "bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300"
                }`}
              >
                {isVideoPublic ? tr(lang, "عام للعملاء", "Public") : tr(lang, "داخلي فقط", "Internal")}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => vidInputRef.current?.click()}
                className="px-2 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold inline-flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{tr(lang, "تغيير الفيديو", "Replace Video")}</span>
              </button>

              {isPersistedUuid && partId && storeSlug && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRecompressVideo()}
                  className="px-2 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold inline-flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{tr(lang, "إعادة ضغط (HD-First)", "Re-compress (HD-First)")}</span>
                </button>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => posterInputRef.current?.click()}
                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold inline-flex items-center gap-1"
              >
                <ImageIcon className="w-3 h-3" />
                <span>{tr(lang, "تعيين غلاف الفيديو", "Set Video Poster")}</span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const nextVid: PartMediaItem = videoEntry
                    ? { ...videoEntry, isPublic: videoEntry.isPublic === false ? true : false }
                    : {
                        id: `vid_${Date.now()}`,
                        url: effectiveVideoUrl,
                        type: "video",
                        isPrimary: false,
                        sortOrder: images.length,
                        durationSec: effectiveVideoDur,
                        isPublic: false,
                      };
                  void commitGallery([...images, nextVid], effectiveVideoUrl, effectiveVideoDur);
                }}
                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold inline-flex items-center gap-1"
              >
                {isVideoPublic ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                <span>{isVideoPublic ? tr(lang, "جعله داخلياً", "Make Internal") : tr(lang, "نشر للعملاء", "Publish")}</span>
              </button>

              {confirmDeleteVideo ? (
                <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 text-[11px]">
                  <span className="font-bold text-rose-700 dark:text-rose-200">
                    {tr(lang, "حذف الفيديو؟", "Delete video?")}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteVideo(false);
                      setLastCompressionBadge("");
                      void commitGallery(images, undefined, undefined, undefined);
                    }}
                    className="px-1.5 py-0.5 rounded bg-rose-600 text-white font-bold hover:bg-rose-700"
                  >
                    {tr(lang, "نعم", "Yes")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteVideo(false)}
                    className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 font-bold"
                  >
                    {tr(lang, "إلغاء", "Cancel")}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDeleteVideo(true)}
                  className="px-2 py-1 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-[11px] font-bold inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{tr(lang, "إزالة الفيديو", "Remove Video")}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
