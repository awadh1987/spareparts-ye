from __future__ import annotations

import html
import re
from collections.abc import Mapping
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

from app.media import SAFE_FILENAME_RE, SLUG_RE

STATIC_DIR = Path(__file__).resolve().parent / "static"

HEX3_RE = re.compile(r"^#([0-9a-fA-F]{3})$")
HEX6_RE = re.compile(r"^#([0-9a-fA-F]{6})$")

MIME_BY_EXT: dict[str, str] = {
    ".webp": "image/webp",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
}

DEFAULT_SITE_ORIGIN = "https://spareparts-ye.online"
PLATFORM_NAME_EN = "SPMP Yemen"
PLATFORM_NAME_AR = "منصة قطع الغيار — SPMP"
PLATFORM_LEGAL_NAME_EN = "Spare Parts Marketplace Platform"
DEFAULT_LOGO_FALLBACKS: tuple[str, ...] = ("/static/logo.webp", "/static/logo.png")
DEFAULT_OG_LOGO_FALLBACKS: tuple[str, ...] = ("/static/logo.png", "/static/logo.webp")


def parse_hex_color(raw: str | None) -> tuple[int, int, int, str] | None:
    """Parse #RGB or #RRGGBB hex string into (r, g, b, normalized_hex) or None."""
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    m3 = HEX3_RE.fullmatch(cleaned)
    if m3:
        expanded = "".join(ch * 2 for ch in m3.group(1).lower())
        return (
            int(expanded[0:2], 16),
            int(expanded[2:4], 16),
            int(expanded[4:6], 16),
            f"#{expanded}",
        )
    m6 = HEX6_RE.fullmatch(cleaned)
    if m6:
        val = m6.group(1).lower()
        return (
            int(val[0:2], 16),
            int(val[2:4], 16),
            int(val[4:6], 16),
            f"#{val}",
        )
    return None


def compute_contrast_text_color(r: int, g: int, b: int) -> str:
    """Return dark or light foreground hex color for WCAG contrast over (r, g, b)."""

    def _to_linear(channel: int) -> float:
        s = channel / 255.0
        return s / 12.92 if s <= 0.03928 else ((s + 0.055) / 1.055) ** 2.4

    luminance = 0.2126 * _to_linear(r) + 0.7152 * _to_linear(g) + 0.0722 * _to_linear(b)
    return "#09131a" if luminance > 0.45 else "#ffffff"


def adjust_rgb_brightness(r: int, g: int, b: int, factor: float = 0.86) -> str:
    nr = max(0, min(255, round(r * factor)))
    ng = max(0, min(255, round(g * factor)))
    nb = max(0, min(255, round(b * factor)))
    return f"#{nr:02x}{ng:02x}{nb:02x}"


def build_tenant_accent_vars(brand_color: str | None) -> dict[str, str]:
    """Build safe CSS custom property map for a tenant hex color."""
    parsed = parse_hex_color(brand_color)
    if not parsed:
        return {}
    r, g, b, hex_color = parsed
    contrast = compute_contrast_text_color(r, g, b)
    hover = adjust_rgb_brightness(r, g, b, 1.12 if contrast == "#ffffff" else 0.86)
    return {
        "--tenant-accent": hex_color,
        "--tenant-accent-hover": hover,
        "--tenant-accent-text": contrast,
        "--tenant-badge": f"rgba({r}, {g}, {b}, 0.16)",
    }


def format_currency(
    amount: Decimal | int | float | str,
    currency: str | None = "YER",
    locale: str = "ar",
) -> str:
    """Format monetary amount for YER, USD, or SAR in Arabic ('ar') or English ('en')."""
    curr = (currency or "YER").strip().upper()
    if curr not in {"YER", "USD", "SAR"}:
        curr = "YER"
    lang = "en" if (locale or "").strip().lower().startswith("en") else "ar"

    try:
        dec = Decimal(str(amount)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError, TypeError):
        dec = Decimal("0.00")

    is_negative = dec < 0
    abs_dec = abs(dec)

    if curr == "YER" and abs_dec == abs_dec.to_integral_value():
        num_str = f"{int(abs_dec):,}"
    else:
        num_str = f"{abs_dec:,.2f}"

    sign = "-" if is_negative else ""

    if curr == "USD":
        return f"{sign}${num_str}" if lang == "en" else f"{sign}{num_str} $"
    if curr == "SAR":
        return f"{sign}{num_str} SAR" if lang == "en" else f"{sign}{num_str} ر.س"
    return f"{sign}{num_str} YER" if lang == "en" else f"{sign}{num_str} ر.ي"


def detect_asset_mime(url_or_path: str | None) -> str:
    """Detect image MIME type from URL or file path, avoiding image/svg+xml for raster files."""
    if not url_or_path:
        return "image/webp"
    clean_path = url_or_path.split("?", 1)[0].split("#", 1)[0].strip().lower()
    ext = Path(clean_path).suffix.lower()
    return MIME_BY_EXT.get(ext, "image/png")


def _asset_exists(
    candidate_url: str,
    *,
    media_root: Path,
    static_dir: Path,
) -> bool:
    clean = candidate_url.split("?", 1)[0].split("#", 1)[0].strip()
    if not clean:
        return False

    if clean.startswith(("https://", "http://")):
        return True

    if clean.startswith("/static/"):
        rel = clean.removeprefix("/static/").lstrip("/")
        if not rel:
            return False
        base = static_dir.resolve()
        target = (base / rel).resolve()
        return base in target.parents and target.is_file()

    if clean.startswith("/api/v1/media/"):
        rest = clean.removeprefix("/api/v1/media/")
        parts = rest.split("/")
        if len(parts) != 2:
            return False
        slug_part, file_part = parts[0].strip().lower(), parts[1].strip().lower()
        if not SLUG_RE.fullmatch(slug_part) or not SAFE_FILENAME_RE.fullmatch(file_part):
            return False
        base = (media_root / slug_part).resolve()
        target = (base / file_part).resolve()
        return base in target.parents and target.is_file()

    return False


def resolve_branding_asset(
    raw_url: str | None,
    *,
    media_root: Path,
    static_dir: Path = STATIC_DIR,
    fallbacks: tuple[str, ...] = DEFAULT_LOGO_FALLBACKS,
) -> tuple[str, str]:
    """Resolve a tenant logo/favicon URL, falling back to /static/logo.webp then /static/logo.png."""
    cleaned = (raw_url or "").strip()
    if cleaned and _asset_exists(cleaned, media_root=media_root, static_dir=static_dir):
        return cleaned, detect_asset_mime(cleaned)

    for fb in fallbacks:
        if _asset_exists(fb, media_root=media_root, static_dir=static_dir):
            return fb, detect_asset_mime(fb)

    return "/static/logo.png", "image/png"


OG_MIN_SIDE = 512
_RASTER_MIME = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
PLATFORM_OG = ("/static/logo.png", "image/png", 2048, 2048)


def raster_dimensions(path: Path) -> tuple[int, int] | None:
    """(width, height) of a PNG/JPEG/WebP file, or None if unreadable / not a raster image."""
    if path.suffix.lower() not in _RASTER_MIME:
        return None
    try:
        from PIL import Image

        with Image.open(path) as img:
            return int(img.width), int(img.height)
    except Exception:
        return None


def local_public_image(raw_url: str | None, *, static_dir: Path = STATIC_DIR) -> tuple[str, Path] | None:
    """Map a stored /static/... or /uploads/... URL to (public path, file) strictly inside static_dir."""
    clean = (raw_url or "").strip().split("?", 1)[0]
    if clean.startswith("/uploads/"):
        public, rel = clean, "uploads/" + clean.removeprefix("/uploads/")
    elif clean.startswith("/static/"):
        public, rel = clean, clean.removeprefix("/static/")
    else:
        return None
    base = static_dir.resolve()
    target = (base / rel.lstrip("/")).resolve()
    if base not in target.parents or not target.is_file():
        return None
    return public, target


def resolve_og_image(raw_logo: str | None, *, static_dir: Path = STATIC_DIR) -> tuple[str, str, int, int]:
    """Public raster image (>= 512x512) for og:image: the store's own logo if suitable, else the platform PNG."""
    found = local_public_image(raw_logo, static_dir=static_dir)
    if found:
        public, path = found
        dims = raster_dimensions(path)
        if dims and min(dims) >= OG_MIN_SIDE:
            return public, _RASTER_MIME[path.suffix.lower()], dims[0], dims[1]
    return PLATFORM_OG


def to_absolute_url(path_or_url: str, base_origin: str = DEFAULT_SITE_ORIGIN) -> str:
    cleaned = path_or_url.strip()
    if cleaned.startswith(("https://", "http://")):
        return cleaned
    origin = (base_origin or DEFAULT_SITE_ORIGIN).rstrip("/")
    if not cleaned.startswith("/"):
        cleaned = f"/{cleaned}"
    return f"{origin}{cleaned}"


def render_index_html_for_tenant(
    template_html: str,
    tenant_row: Mapping[str, object] | None,
    *,
    base_origin: str = DEFAULT_SITE_ORIGIN,
    media_root: Path,
    static_dir: Path = STATIC_DIR,
    surface: str = "storefront",
    canonical_url: str | None = None,
) -> str:
    """Inject dynamic per-tenant <title>, OG metadata, favicon MIME/href, and boot attributes."""
    if not tenant_row:
        return template_html

    slug = str(tenant_row.get("tenant_slug") or "").strip().lower()
    brand_ar = str(tenant_row.get("brand_name_ar") or tenant_row.get("tenant_name") or slug).strip()
    brand_en = str(tenant_row.get("brand_name_en") or tenant_row.get("tenant_name") or slug).strip()
    city = str(tenant_row.get("city") or "").strip()
    currency = str(tenant_row.get("default_currency") or "YER").strip().upper()
    tagline_ar = str(tenant_row.get("tagline_ar") or "").strip()
    tagline_en = str(tenant_row.get("tagline_en") or "").strip()
    accent_theme = str(tenant_row.get("accent_theme") or "trading_emerald").strip()
    raw_brand_color = str(tenant_row.get("brand_color") or "").strip() or None
    parsed_color = parse_hex_color(raw_brand_color)
    safe_hex = parsed_color[3] if parsed_color else ""

    raw_logo = str(tenant_row.get("logo_url") or "").strip() or None
    raw_favicon = str(tenant_row.get("favicon_url") or "").strip() or raw_logo

    logo_href, logo_mime = resolve_branding_asset(
        raw_logo,
        media_root=media_root,
        static_dir=static_dir,
        fallbacks=DEFAULT_LOGO_FALLBACKS,
    )
    og_logo_href, og_logo_mime, og_w, og_h = resolve_og_image(raw_logo, static_dir=static_dir)
    favicon_href, favicon_mime = resolve_branding_asset(
        raw_favicon,
        media_root=media_root,
        static_dir=static_dir,
        fallbacks=DEFAULT_LOGO_FALLBACKS,
    )

    page_title = f"{brand_ar} ({brand_en}) — {PLATFORM_NAME_EN}"
    og_title = f"{brand_ar} — {brand_en} | {PLATFORM_NAME_EN}"
    fallback_desc = " · ".join(
        part
        for part in (
            tagline_ar,
            tagline_en,
            city,
            f"العملة: {currency}" if currency else "",
        )
        if part
    )
    og_desc = fallback_desc or f"متجر {brand_ar} لقطع الغيار والمولدات عبر {PLATFORM_NAME_AR}"
    store_url = canonical_url or to_absolute_url(f"/store/{slug}", base_origin=base_origin)
    og_image_url = to_absolute_url(og_logo_href, base_origin=base_origin)

    esc_slug = html.escape(slug, quote=True)
    esc_theme = html.escape(accent_theme, quote=True)
    esc_hex = html.escape(safe_hex, quote=True)
    esc_logo = html.escape(logo_href, quote=True)
    esc_title = html.escape(page_title, quote=True)
    esc_og_title = html.escape(og_title, quote=True)
    esc_og_desc = html.escape(og_desc, quote=True)
    esc_store_url = html.escape(store_url, quote=True)
    esc_og_img = html.escape(og_image_url, quote=True)
    esc_og_mime = html.escape(og_logo_mime, quote=True)
    esc_fav_href = html.escape(favicon_href, quote=True)
    esc_fav_mime = html.escape(favicon_mime, quote=True)
    esc_canonical = html.escape(store_url, quote=True)

    html_attrs = (
        f'<html lang="ar" dir="rtl" data-surface="{html.escape(surface, quote=True)}" '
        f'data-initial-tenant="{esc_slug}" '
        f'data-initial-section="{html.escape(surface, quote=True)}" '
        f'data-canonical-url="{esc_canonical}" '
        f'data-tenant-theme="{esc_theme}" '
        f'data-tenant-accent="{esc_hex}" '
        f'data-tenant-logo="{esc_logo}">'
    )

    rendered = re.sub(r"<html\b[^>]*>", lambda _match: html_attrs, template_html, count=1)
    rendered = re.sub(
        r"<body\b[^>]*>",
        lambda _match: (
            f'<body data-surface="{html.escape(surface, quote=True)}" '
            f'data-initial-tenant="{esc_slug}" data-canonical-url="{esc_canonical}">'
        ),
        rendered,
        count=1,
    )

    replacements = [
        (
            r'<meta\s+name="description"\s+content="[^"]*"\s*/?>',
            f'<meta name="description" content="{esc_og_desc}" />',
        ),
        (
            r'<meta\s+property="og:url"\s+content="[^"]*"\s*/?>',
            f'<meta property="og:url" content="{esc_store_url}" />',
        ),
        (
            r'<meta\s+property="og:title"\s+content="[^"]*"\s*/?>',
            f'<meta property="og:title" content="{esc_og_title}" />',
        ),
        (
            r'<meta\s+property="og:description"\s+content="[^"]*"\s*/?>',
            f'<meta property="og:description" content="{esc_og_desc}" />',
        ),
        (
            r'<meta\s+property="og:image"\s+content="[^"]*"\s*/?>',
            f'<meta property="og:image" content="{esc_og_img}" />',
        ),
        (
            r'<meta\s+property="og:image:type"\s+content="[^"]*"\s*/?>',
            f'<meta property="og:image:type" content="{esc_og_mime}" />',
        ),
        (
            r'<meta\s+property="og:image:width"\s+content="[^"]*"\s*/?>',
            f'<meta property="og:image:width" content="{og_w}" />',
        ),
        (
            r'<meta\s+property="og:image:height"\s+content="[^"]*"\s*/?>',
            f'<meta property="og:image:height" content="{og_h}" />',
        ),
        (
            r'<meta\s+name="twitter:image"\s+content="[^"]*"\s*/?>',
            f'<meta name="twitter:image" content="{esc_og_img}" />',
        ),
        (
            r"<title>.*?</title>",
            f"<title>{esc_title}</title>",
        ),
        (
            r'<link\s+id="faviconLink"[^>]*>',
            f'<link id="faviconLink" rel="icon" type="{esc_fav_mime}" href="{esc_fav_href}" />',
        ),
        (
            r'<link\s+rel="canonical"\s+href="[^"]*"\s*/?>',
            f'<link rel="canonical" href="{esc_canonical}" />',
        ),
    ]
    for pattern, repl in replacements:
        rendered = re.sub(
            pattern,
            lambda _m, r=repl: r,
            rendered,
            count=1,
            flags=re.DOTALL,
        )

    return rendered


def render_surface_bootstrap(
    template_html: str,
    *,
    surface: str,
    tenant_slug: str | None = None,
    canonical_url: str,
    title: str | None = None,
) -> str:
    """Set the server-resolved app surface and initial tenant before client scripts run."""
    clean_slug = (tenant_slug or "").strip().lower()
    escaped_surface = html.escape(surface, quote=True)
    escaped_slug = html.escape(clean_slug, quote=True)
    escaped_canonical = html.escape(canonical_url, quote=True)

    def replace_html(_: re.Match[str]) -> str:
        attrs = [
            'lang="ar"',
            'dir="rtl"',
            f'data-surface="{escaped_surface}"',
            f'data-initial-section="{escaped_surface}"',
            f'data-canonical-url="{escaped_canonical}"',
        ]
        if clean_slug:
            attrs.append(f'data-initial-tenant="{escaped_slug}"')
        return f"<html {' '.join(attrs)}>"

    rendered = re.sub(r"<html\b[^>]*>", replace_html, template_html, count=1)

    def replace_body(_: re.Match[str]) -> str:
        attrs = [
            f'data-surface="{escaped_surface}"',
            f'data-canonical-url="{escaped_canonical}"',
        ]
        if clean_slug:
            attrs.append(f'data-initial-tenant="{escaped_slug}"')
        return f"<body {' '.join(attrs)}>"

    rendered = re.sub(r"<body\b[^>]*>", replace_body, rendered, count=1)
    rendered = re.sub(
        r'<link\s+rel="canonical"\s+href="[^"]*"\s*/?>',
        f'<link rel="canonical" href="{escaped_canonical}" />',
        rendered,
        count=1,
    )
    if title:
        rendered = re.sub(
            r"<title>.*?</title>",
            f"<title>{html.escape(title)}</title>",
            rendered,
            count=1,
            flags=re.DOTALL,
        )
    return rendered
