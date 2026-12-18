from __future__ import annotations

import json
import re
import shutil
import struct
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Any

from fastapi import HTTPException, status

MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_VIDEO_BYTES = 5 * 1024 * 1024  # 5 MB hard stored cap
TARGET_COMPRESSED_VIDEO_BYTES = int(4.8 * 1024 * 1024)  # 4.8 MB HD-first target
MAX_RAW_VIDEO_UPLOAD_BYTES = 35 * 1024 * 1024  # 35 MB pre-compression limit
MAX_VIDEO_DURATION_SEC = 15.0
MAX_VIDEO_DURATION_TOLERANCE_SEC = 15.05
MAX_GALLERY_IMAGES = 8

MAGIC_SIGNATURES: list[tuple[bytes, str, str]] = [
    (b"\x89PNG\r\n\x1a\n", "image/png", ".png"),
    (b"\xff\xd8\xff", "image/jpeg", ".jpg"),
]

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")
SAFE_FILENAME_RE = re.compile(r"^[a-f0-9]{12,64}\.(png|jpg|webp|mp4|webm)$")
SAFE_TOKEN_RE = re.compile(r"[^a-z0-9_-]+")
SAFE_URL_RE = re.compile(r"^(?:/api/v1/media/|/uploads/|/static/|https?://[^\s\"'<>]+)$", re.I)


def is_safe_media_url(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    trimmed = raw.strip()
    if not trimmed:
        return None
    if (
        trimmed.startswith("/api/v1/media/")
        or trimmed.startswith("/uploads/")
        or trimmed.startswith("/static/")
        or re.match(r"^https?://[^\s\"'<>]+$", trimmed, re.I)
    ):
        return trimmed[:600]
    return None


def validate_and_detect_image(data: bytes) -> tuple[str, str]:
    """Validate image bytes and return (content_type, extension)."""
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="حجم الصورة يجب أن يكون أقل من 5 ميجابايت / Image must be non-empty and at most 5 MB",
        )

    for magic, mime, ext in MAGIC_SIGNATURES:
        if data.startswith(magic):
            return mime, ext

    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp", ".webp"

    raise HTTPException(
        status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
        detail="صيغة الصورة غير مدعومة (PNG/JPG/WEBP فقط) / Unsupported image format; only PNG, JPEG, and WEBP are allowed",
    )


def extract_mp4_duration_seconds(data: bytes) -> float | None:
    """Pure-Python MP4 (`moov` -> `mvhd`) duration extractor (no ffprobe dependency)."""
    length = len(data)

    def _scan(start: int, end: int) -> float | None:
        offset = start
        while offset + 8 <= end:
            size = struct.unpack_from(">I", data, offset)[0]
            box_type = data[offset + 4 : offset + 8]
            header_size = 8
            if size == 1:
                if offset + 16 > end:
                    break
                size = struct.unpack_from(">Q", data, offset + 8)[0]
                header_size = 16
            elif size == 0:
                size = end - offset
            if size < header_size or offset + size > end:
                break
            body_start = offset + header_size
            box_end = offset + size
            if box_type == b"moov":
                found = _scan(body_start, box_end)
                if found is not None:
                    return found
            elif box_type == b"mvhd" and body_start + 20 <= box_end:
                version = data[body_start]
                if version == 0 and body_start + 20 <= box_end:
                    timescale = struct.unpack_from(">I", data, body_start + 12)[0]
                    duration = struct.unpack_from(">I", data, body_start + 16)[0]
                    if timescale > 0:
                        return duration / timescale
                elif version == 1 and body_start + 32 <= box_end:
                    timescale = struct.unpack_from(">I", data, body_start + 20)[0]
                    duration = struct.unpack_from(">Q", data, body_start + 24)[0]
                    if timescale > 0:
                        return duration / timescale
            offset = box_end
        return None

    return _scan(0, length)


def extract_webm_duration_seconds(data: bytes) -> float | None:
    """Pure-Python WebM (EBML Segment -> Info -> TimecodeScale & Duration) extractor."""
    length = len(data)

    def _read_vint_id(pos: int) -> tuple[int, int] | None:
        if pos >= length:
            return None
        first = data[pos]
        if first == 0:
            return None
        mask = 0x80
        width = 1
        while width <= 4 and (first & mask) == 0:
            mask >>= 1
            width += 1
        if width > 4 or pos + width > length:
            return None
        val = 0
        for i in range(width):
            val = (val << 8) | data[pos + i]
        return val, width

    def _read_vint_size(pos: int) -> tuple[int, int, bool] | None:
        if pos >= length:
            return None
        first = data[pos]
        if first == 0:
            return None
        mask = 0x80
        width = 1
        while width <= 8 and (first & mask) == 0:
            mask >>= 1
            width += 1
        if width > 8 or pos + width > length:
            return None
        val = first & (mask - 1)
        all_ones = val == mask - 1
        for i in range(1, width):
            b = data[pos + i]
            if b != 0xFF:
                all_ones = False
            val = (val << 8) | b
        return val, width, all_ones

    def _parse_info(start: int, end: int) -> float | None:
        timecode_scale = 1_000_000
        duration: float | None = None
        pos = start
        while pos < end:
            id_res = _read_vint_id(pos)
            if not id_res:
                break
            eid, id_len = id_res
            pos += id_len
            sz_res = _read_vint_size(pos)
            if not sz_res:
                break
            sz, sz_len, unknown = sz_res
            pos += sz_len
            elem_end = end if unknown else min(end, pos + sz)
            if eid == 0x2AD7B1 and 1 <= sz <= 8 and pos + sz <= end:
                v = 0
                for i in range(sz):
                    v = (v << 8) | data[pos + i]
                if v > 0:
                    timecode_scale = v
            elif eid == 0x4489 and pos + sz <= end:
                if sz == 4:
                    duration = struct.unpack_from(">f", data, pos)[0]
                elif sz == 8:
                    duration = struct.unpack_from(">d", data, pos)[0]
            pos = elem_end
        if duration is not None and duration > 0:
            return (duration * timecode_scale) / 1e9
        return None

    pos = 0
    guard = 0
    while pos < length and guard < 2000:
        guard += 1
        id_res = _read_vint_id(pos)
        if not id_res:
            break
        eid, id_len = id_res
        pos += id_len
        sz_res = _read_vint_size(pos)
        if not sz_res:
            break
        sz, sz_len, unknown = sz_res
        pos += sz_len
        elem_end = length if unknown else min(length, pos + sz)
        if eid == 0x18538067:  # Segment
            seg_pos = pos
            seg_guard = 0
            while seg_pos < elem_end and seg_guard < 500:
                seg_guard += 1
                cid_res = _read_vint_id(seg_pos)
                if not cid_res:
                    break
                cid, cid_len = cid_res
                seg_pos += cid_len
                csz_res = _read_vint_size(seg_pos)
                if not csz_res:
                    break
                csz, csz_len, cunk = csz_res
                seg_pos += csz_len
                child_end = elem_end if cunk else min(elem_end, seg_pos + csz)
                if cid == 0x1549A966:  # Info
                    return _parse_info(seg_pos, child_end)
                seg_pos = child_end
            return None
        pos = elem_end
    return None


def is_ffmpeg_available() -> bool:
    return bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


def _probe_video_file(file_path: Path) -> dict[str, Any]:
    try:
        proc = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                str(file_path),
            ],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if proc.returncode != 0:
            return {"duration_sec": None, "width": None, "height": None, "has_audio": False}
        parsed = json.loads(proc.stdout or "{}")
        streams = parsed.get("streams") or []
        v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
        has_audio = any(s.get("codec_type") == "audio" for s in streams)
        raw_dur = (parsed.get("format") or {}).get("duration") or (v_stream or {}).get("duration")
        dur: float | None = None
        if raw_dur is not None:
            try:
                val = float(raw_dur)
                if val > 0:
                    dur = val
            except Exception:
                dur = None
        width = int(v_stream["width"]) if v_stream and v_stream.get("width") else None
        height = int(v_stream["height"]) if v_stream and v_stream.get("height") else None
        return {"duration_sec": dur, "width": width, "height": height, "has_audio": has_audio}
    except Exception:
        return {"duration_sec": None, "width": None, "height": None, "has_audio": False}


COMPRESSION_LADDER: list[dict[str, Any]] = [
    {"label": "1080p HD (CRF 23)", "max_w": 1920, "max_h": 1080, "crf": 23, "audio_kbps": 96},
    {"label": "1080p HD (CRF 26)", "max_w": 1920, "max_h": 1080, "crf": 26, "audio_kbps": 96},
    {"label": "1080p HD (CRF 28)", "max_w": 1920, "max_h": 1080, "crf": 28, "audio_kbps": 80},
    {"label": "720p HD (CRF 25)", "max_w": 1280, "max_h": 720, "crf": 25, "audio_kbps": 80},
    {"label": "720p HD (CRF 28)", "max_w": 1280, "max_h": 720, "crf": 28, "audio_kbps": 64},
    {"label": "540p (24fps)", "max_w": 960, "max_h": 540, "crf": 28, "audio_kbps": 64, "fps": 24, "bitrate_cap": True},
    {"label": "480p (24fps)", "max_w": 854, "max_h": 480, "crf": 30, "audio_kbps": 64, "fps": 24, "bitrate_cap": True},
]


def compress_video_hd_first(data: bytes, ext: str = ".mp4") -> dict[str, Any]:
    """Quality-first HD video compressor targeting <= 4.8 MB (hard cap <= 5 MB, max 15s)."""
    if not is_ffmpeg_available():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="محرك ضغط الفيديو غير متاح على الخادم حالياً (الحد 5MB و 15 ثانية) / Server ffmpeg compressor is unavailable (max 5 MB & 15s)",
        )

    original_size = len(data)
    safe_ext = ".webm" if str(ext).lower().endswith("webm") else ".mp4"

    with tempfile.TemporaryDirectory(prefix="spmp-vid-") as tmp_dir:
        tmp_path = Path(tmp_dir)
        in_path = tmp_path / f"input{safe_ext}"
        out_path = tmp_path / "output.mp4"
        poster_path = tmp_path / "poster.jpg"
        in_path.write_bytes(data)

        probe = _probe_video_file(in_path)
        src_dur = probe["duration_sec"]
        if src_dur is not None and src_dur > MAX_VIDEO_DURATION_TOLERANCE_SEC + 0.45:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"الفيديو يتجاوز الحد الأقصى للمدة (15 ثانية — مدة الملف {int(src_dur + 0.99)}ث) / Video exceeds 15-second limit ({int(src_dur + 0.99)}s)",
            )

        effective_dur = max(1.0, min(MAX_VIDEO_DURATION_SEC, src_dur or MAX_VIDEO_DURATION_SEC))
        best_bytes: bytes | None = None
        best_profile = "1080p HD"

        for tier in COMPRESSION_LADDER:
            if (
                tier["max_h"] == 1080
                and probe["height"] is not None
                and probe["width"] is not None
                and probe["height"] <= 720
                and probe["width"] <= 1280
            ):
                continue

            audio_kbps = tier["audio_kbps"] if probe["has_audio"] else 0
            total_target_kbps = int(((TARGET_COMPRESSED_VIDEO_BYTES * 8) / effective_dur) / 1000)
            max_video_kbps = max(250, int(total_target_kbps * 0.94) - audio_kbps)
            vf = (
                f"scale='min({tier['max_w']},iw)':'min({tier['max_h']},ih)':"
                "force_original_aspect_ratio=decrease:flags=lanczos,"
                "scale=trunc(iw/2)*2:trunc(ih/2)*2"
            )
            cmd = [
                "ffmpeg",
                "-y",
                "-i",
                str(in_path),
                "-t",
                str(int(MAX_VIDEO_DURATION_SEC)),
                "-vf",
                vf,
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
            ]
            if tier.get("fps"):
                cmd.extend(["-r", str(tier["fps"])])
            if tier.get("bitrate_cap"):
                cap_kbps = max(220, int(max_video_kbps * 0.9))
                cmd.extend(["-b:v", f"{cap_kbps}k", "-maxrate", f"{cap_kbps}k", "-bufsize", f"{cap_kbps * 2}k"])
            else:
                cmd.extend(["-crf", str(tier["crf"]), "-maxrate", f"{max_video_kbps}k", "-bufsize", f"{max_video_kbps * 2}k"])
            if probe["has_audio"]:
                cmd.extend(["-c:a", "aac", "-b:a", f"{audio_kbps}k", "-ac", "2"])
            else:
                cmd.append("-an")
            cmd.append(str(out_path))

            proc = subprocess.run(cmd, capture_output=True, timeout=60, check=False)
            if proc.returncode != 0 or not out_path.is_file():
                continue
            out_bytes = out_path.read_bytes()
            if not out_bytes:
                continue

            if best_bytes is None or len(out_bytes) < len(best_bytes):
                best_bytes = out_bytes
                best_profile = tier["label"]

            if len(out_bytes) <= TARGET_COMPRESSED_VIDEO_BYTES:
                best_bytes = out_bytes
                best_profile = tier["label"]
                break
            if len(out_bytes) <= MAX_VIDEO_BYTES and tier["max_h"] <= 720:
                best_bytes = out_bytes
                best_profile = tier["label"]
                break

        if best_bytes is None or len(best_bytes) > MAX_VIDEO_BYTES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="تعذر ضغط الفيديو إلى أقل من 5 ميجابايت مع الحفاظ على الوضوح / Unable to compress video under the hard 5 MB limit",
            )

        out_path.write_bytes(best_bytes)
        out_probe = _probe_video_file(out_path)

        poster_bytes: bytes | None = None
        seek_sec = (
            round(out_probe["duration_sec"] / 2, 2)
            if out_probe["duration_sec"] is not None and out_probe["duration_sec"] < 1.0
            else 0.5
        )
        for ss in [str(seek_sec), "0"]:
            p_proc = subprocess.run(
                ["ffmpeg", "-y", "-ss", ss, "-i", str(out_path), "-vframes", "1", "-q:v", "3", str(poster_path)],
                capture_output=True,
                timeout=15,
                check=False,
            )
            if p_proc.returncode == 0 and poster_path.is_file():
                p_data = poster_path.read_bytes()
                if p_data:
                    poster_bytes = p_data
                    break

        final_dur = (
            min(MAX_VIDEO_DURATION_SEC, round(out_probe["duration_sec"], 1))
            if out_probe["duration_sec"] is not None
            else (min(MAX_VIDEO_DURATION_SEC, round(src_dur, 1)) if src_dur is not None else None)
        )

        return {
            "data": best_bytes,
            "poster_data": poster_bytes,
            "mime_type": "video/mp4",
            "ext": ".mp4",
            "duration_sec": final_dur,
            "width": out_probe["width"],
            "height": out_probe["height"],
            "original_size_bytes": original_size,
            "size_bytes": len(best_bytes),
            "compression_profile": best_profile,
        }


def parse_local_media_url(raw_url: str | None) -> tuple[str, str] | None:
    if not raw_url or not isinstance(raw_url, str):
        return None
    clean = raw_url.strip().split("?")[0]
    m = re.match(r"^/api/v1/media/([^/]+)/([^/]+)$", clean)
    if not m:
        return None
    return m.group(1), m.group(2)


def validate_and_detect_video(
    data: bytes,
    client_duration_sec: float | None = None,
    allow_raw_pre_compress: bool = False,
) -> tuple[str, str, float | None]:
    """Validate MP4/WebM short video (<= 5 MB stored, <= 15s) and return (mime, ext, duration_sec)."""
    size_cap = MAX_RAW_VIDEO_UPLOAD_BYTES if allow_raw_pre_compress else MAX_VIDEO_BYTES
    if not data or len(data) > size_cap:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "حجم الفيديو الأصلي يتجاوز حد المعالجة (35 ميجابايت) / Raw video exceeds 35 MB processing limit"
                if allow_raw_pre_compress
                else "حجم الفيديو يجب أن لا يتجاوز 5 ميجابايت (فعّل ضغط HD-First) / Short video must be non-empty and at most 5 MB (enable HD-First compression)"
            ),
        )

    mime: str | None = None
    ext: str | None = None
    if len(data) >= 16 and data[4:8] == b"ftyp":
        mime, ext = "video/mp4", ".mp4"
    elif len(data) >= 16 and data[:4] == b"\x1a\x45\xdf\xa3":
        mime, ext = "video/webm", ".webm"

    if not mime or not ext:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="صيغة الفيديو غير مدعومة (MP4 أو WEBM فقط) / Unsupported video format; only MP4 and WEBM are allowed",
        )

    parsed_dur = (
        extract_mp4_duration_seconds(data)
        if mime == "video/mp4"
        else extract_webm_duration_seconds(data)
    )
    client_dur = (
        float(client_duration_sec)
        if client_duration_sec is not None and client_duration_sec > 0
        else None
    )
    effective_dur = parsed_dur if parsed_dur is not None else client_dur

    if effective_dur is not None and effective_dur > MAX_VIDEO_DURATION_TOLERANCE_SEC:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"الفيديو يتجاوز الحد الأقصى للمدة (15 ثانية) / Video exceeds maximum 15-second limit ({int(effective_dur + 0.99)}s)",
        )
    if client_dur is not None and client_dur > MAX_VIDEO_DURATION_TOLERANCE_SEC:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="الفيديو يتجاوز الحد الأقصى للمدة (15 ثانية) / Video exceeds maximum 15-second limit",
        )

    rounded_dur = (
        min(MAX_VIDEO_DURATION_SEC, round(effective_dur, 1))
        if effective_dur is not None
        else None
    )
    return mime, ext, rounded_dur


def normalize_media_gallery(raw: Any) -> list[dict[str, Any]]:
    items: list[Any] = []
    if isinstance(raw, list):
        items = raw
    elif isinstance(raw, str):
        s = raw.strip()
        if s.startswith("["):
            try:
                parsed = json.loads(s)
                if isinstance(parsed, list):
                    items = parsed
            except Exception:
                items = []

    images: list[dict[str, Any]] = []
    video_entry: dict[str, Any] | None = None
    seen_urls: set[str] = set()

    for idx, row in enumerate(items):
        if not isinstance(row, dict):
            continue
        url = is_safe_media_url(row.get("url"))
        if not url or url in seen_urls:
            continue
        raw_type = str(row.get("type") or "image").lower()
        mtype = "video" if raw_type == "video" else "image"
        mid = str(row.get("id") or "").strip()[:80] or f"{'vid' if mtype == 'video' else 'img'}_{uuid.uuid4().hex[:10]}"
        sort_raw = row.get("sortOrder", row.get("sort_order", idx))
        try:
            sort_order = max(0, int(sort_raw))
        except Exception:
            sort_order = idx
        is_primary = bool(row.get("isPrimary", row.get("is_primary", False))) and mtype == "image"
        is_public_raw = row.get("isPublic", row.get("is_public", True))
        is_public = False if is_public_raw is False else True

        entry: dict[str, Any] = {
            "id": mid,
            "url": url,
            "type": mtype,
            "isPrimary": is_primary,
            "sortOrder": sort_order,
            "isPublic": is_public,
        }
        alt = row.get("alt")
        if isinstance(alt, str) and alt.strip():
            entry["alt"] = alt.strip()[:160]
        dur = row.get("durationSec", row.get("duration_sec"))
        if isinstance(dur, (int, float)) and dur >= 0:
            entry["durationSec"] = min(MAX_VIDEO_DURATION_SEC, round(float(dur), 1))
        mime = row.get("mimeType", row.get("mime_type"))
        if isinstance(mime, str) and mime.strip():
            entry["mimeType"] = mime.strip()[:64]
        sz = row.get("sizeBytes", row.get("size_bytes"))
        if isinstance(sz, (int, float)) and sz >= 0:
            entry["sizeBytes"] = int(sz)
        w = row.get("width")
        if isinstance(w, (int, float)) and w > 0:
            entry["width"] = int(w)
        h = row.get("height")
        if isinstance(h, (int, float)) and h > 0:
            entry["height"] = int(h)
        orig_sz = row.get("originalSizeBytes", row.get("original_size_bytes"))
        if isinstance(orig_sz, (int, float)) and orig_sz >= 0:
            entry["originalSizeBytes"] = int(orig_sz)
        profile = row.get("compressionProfile", row.get("compression_profile"))
        if isinstance(profile, str) and profile.strip():
            entry["compressionProfile"] = profile.strip()[:64]

        seen_urls.add(url)
        if mtype == "video":
            if video_entry is None:
                video_entry = entry
        elif len(images) < MAX_GALLERY_IMAGES:
            images.append(entry)

    images.sort(key=lambda x: x["sortOrder"])
    has_primary = False
    for i, img in enumerate(images):
        img["sortOrder"] = i
        if img["isPrimary"] and not has_primary:
            has_primary = True
        else:
            img["isPrimary"] = False
    if not has_primary and images:
        images[0]["isPrimary"] = True

    if video_entry is not None:
        video_entry["sortOrder"] = len(images)
        video_entry["isPrimary"] = False
        return [*images, video_entry]
    return images


def filter_public_media(
    image_url: str | None,
    media_gallery: Any,
    short_video_url: str | None,
    video_poster_url: str | None,
    video_duration_sec: float | None,
) -> dict[str, Any]:
    gallery = normalize_media_gallery(media_gallery)
    all_images = [e for e in gallery if e["type"] == "image"]
    pub_gallery = [e for e in gallery if e.get("isPublic", True) is not False]
    pub_images = [e for e in pub_gallery if e["type"] == "image"]

    if pub_images:
        primary_pub = next((e for e in pub_images if e.get("isPrimary")), pub_images[0])
        pub_image_url = primary_pub["url"]
    elif not all_images:
        pub_image_url = is_safe_media_url(image_url)
    else:
        pub_image_url = None

    vid_entry = next((e for e in gallery if e["type"] == "video"), None)
    vid_private = vid_entry is not None and vid_entry.get("isPublic", True) is False
    pub_video_url = None if vid_private else (is_safe_media_url(short_video_url) or (vid_entry["url"] if vid_entry else None))
    pub_poster = is_safe_media_url(video_poster_url) if pub_video_url else None
    pub_dur = (
        min(MAX_VIDEO_DURATION_SEC, round(float(video_duration_sec), 1))
        if pub_video_url and video_duration_sec is not None
        else (vid_entry.get("durationSec") if pub_video_url and vid_entry else None)
    )
    return {
        "image_url": pub_image_url,
        "media_gallery": pub_gallery,
        "short_video_url": pub_video_url,
        "video_poster_url": pub_poster,
        "video_duration_sec": pub_dur,
    }


def validate_tenant_slug(tenant_slug: str) -> str:
    cleaned = tenant_slug.strip().lower()
    if not SLUG_RE.fullmatch(cleaned):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid tenant slug",
        )
    return cleaned


def build_storage_filename(ext: str) -> str:
    return f"{uuid.uuid4().hex}{ext}"


def resolve_media_file(media_root: Path, tenant_slug: str, filename: str) -> Path:
    safe_tenant = validate_tenant_slug(tenant_slug)
    clean_name = filename.strip().lower()
    if not SAFE_FILENAME_RE.fullmatch(clean_name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid media filename",
        )

    base_dir = (media_root / safe_tenant).resolve()
    target = (base_dir / clean_name).resolve()
    if base_dir not in target.parents or not target.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media file not found",
        )
    return target


def build_download_filename(sku: str, name: str, ext: str) -> str:
    sku_part = SAFE_TOKEN_RE.sub("-", sku.strip().lower()).strip("-") or "part"
    name_part = SAFE_TOKEN_RE.sub("-", name.strip().lower()).strip("-")[:48] or "item"
    safe_ext = ext if ext in {".png", ".jpg", ".webp", ".mp4", ".webm"} else ".jpg"
    return f"{sku_part}-{name_part}{safe_ext}"
