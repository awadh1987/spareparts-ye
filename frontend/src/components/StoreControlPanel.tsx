import React, { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, ImagePlus, KeyRound, Palette, RefreshCw, Save, ShieldCheck, Trash2, UserPlus, Users } from "lucide-react";
import type { AccentThemeId, Language } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";
import { storeBrandAssetUrl } from "../utils/brandUrls.ts";
import { IdentityThemeSelector, normalizeIdentityTheme } from "../utils/identityThemes.ts";
import { refreshStoreBranding, WhatsAppBrandPreviewCard } from "../utils/storeBranding.tsx";
import { buildStorePublicOrigin } from "../utils/whatsappShare.ts";
import { ActiveSessionsPanel, ChangePasswordForm } from "./AuthSignInCard.tsx";
import { StoreLogo, UserAvatar } from "./BrandImages.tsx";
import { WorkspaceWebhooksDomainsPanel } from "./WorkspaceWebhooksDomainsPanel.tsx";

type Headers = () => Record<string, string>;
type Notify = (kind: "success" | "error", title: string, message?: string) => void;
type Row = Record<string, unknown>;

const card = "rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0d211b] p-4 space-y-3 text-xs";
const input = "w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091813] text-slate-900 dark:text-emerald-50";
const label = "block font-semibold text-slate-600 dark:text-slate-300 mb-1";
const primaryBtn = "inline-flex items-center gap-1.5 px-4 py-2 rounded-lg spmp-identity-btn disabled:opacity-60 font-bold transition-colors";
const ghostBtn = "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold spmp-identity-border-hover disabled:opacity-50 transition-colors";

const detailOf = (data: unknown, fallback: string): string => {
  const detail = (data as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && detail[0] && typeof detail[0].msg === "string") {
    const loc = Array.isArray(detail[0].loc) ? String(detail[0].loc[detail[0].loc.length - 1]) : "";
    return loc ? `${loc}: ${detail[0].msg}` : detail[0].msg;
  }
  return fallback;
};

async function api(path: string, init: RequestInit, getHeaders: Headers): Promise<{ ok: boolean; status: number; data: Row & Row[] }> {
  const isForm = init.body instanceof FormData;
  const response = await fetch(path, {
    ...init,
    headers: { ...(isForm || !init.body ? {} : { "Content-Type": "application/json" }), ...getHeaders(), ...(init.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

export const STORE_ROLE_OPTIONS: Array<{ id: string; ar: string; en: string }> = [
  { id: "STORE_OWNER", ar: "مالك المتجر", en: "Store Owner" },
  { id: "STORE_MANAGER", ar: "مدير المتجر", en: "Store Manager" },
  { id: "SALES_AGENT", ar: "مندوب مبيعات", en: "Sales Agent" },
  { id: "WAREHOUSE_KEEPER", ar: "أمين مستودع", en: "Warehouse Keeper" },
  { id: "ACCOUNTANT", ar: "محاسب", en: "Accountant" },
  { id: "DISPATCHER", ar: "مسؤول التوصيل", en: "Dispatcher" },
];
const LEGACY_ROLES: Record<string, { ar: string; en: string }> = {
  PROCUREMENT_OFFICER: { ar: "مسؤول مشتريات", en: "Procurement Officer" },
  DISPATCH_OPERATOR: { ar: "مشغل توصيل", en: "Dispatch Operator" },
  BACKUP_ADMIN: { ar: "مسؤول النسخ الاحتياطي", en: "Backup Admin" },
};
export const roleLabel = (lang: Language, role: string) => {
  const hit = STORE_ROLE_OPTIONS.find((r) => r.id === role) || LEGACY_ROLES[role];
  return hit ? tr(lang, hit.ar, hit.en) : role;
};

export const PERMISSION_OPTIONS: Array<{ id: string; ar: string; en: string; ownerOnly?: boolean }> = [
  { id: "catalog:write", ar: "تعديل الكتالوج", en: "Edit catalog" },
  { id: "inventory:write", ar: "حركات المخزون", en: "Inventory moves" },
  { id: "sales:write", ar: "المبيعات والطلبات", en: "Sales & orders" },
  { id: "procurement:write", ar: "أوامر الشراء", en: "Purchase orders" },
  { id: "procurement:receive", ar: "استلام البضائع", en: "Receive goods" },
  { id: "dispatch:ship", ar: "شحن الطلبات", en: "Ship orders" },
  { id: "dispatch:override", ar: "تجاوز التوصيل", en: "Dispatch override" },
  { id: "treasury:read", ar: "عرض الخزينة", en: "View treasury" },
  { id: "treasury:post", ar: "ترحيل القيود", en: "Post journals" },
  { id: "store:manage", ar: "إدارة المتجر", en: "Manage store", ownerOnly: true },
  { id: "rbac:manage", ar: "إدارة الصلاحيات", en: "Manage RBAC", ownerOnly: true },
  { id: "backup:manage", ar: "النسخ الاحتياطي", en: "Backups", ownerOnly: true },
];

const PROFILE_FIELDS = [
  "name", "brand_name_ar", "brand_name_en", "tagline_ar", "tagline_en", "city", "phone", "whatsapp",
  "support_email", "address_ar", "address_en", "working_hours", "tax_or_cr_number",
  "invoice_footer_ar", "invoice_footer_en", "subdomain_host", "custom_domain",
  "primary_color", "secondary_color", "accent_theme", "default_currency",
] as const;
type ProfileField = (typeof PROFILE_FIELDS)[number];
const OWNER_ONLY_FIELDS: ProfileField[] = ["name", "default_currency", "subdomain_host", "custom_domain"];

/* ----------------------------------------------------------------------------
 * Store Branding & Domain
 * ------------------------------------------------------------------------- */
export const StoreBrandingStudio: React.FC<{
  lang: Language;
  slug: string;
  getHeaders: Headers;
  isOwner: boolean;
  notify: Notify;
  onSaved?: (profile: Row) => void;
  onThemePreview?: (themeId: AccentThemeId, primaryColor: string, secondaryColor: string) => void;
}> = ({ lang, slug, getHeaders, isOwner, notify, onSaved, onThemePreview }) => {
  const [profile, setProfile] = useState<Row | null>(null);
  const [form, setForm] = useState<Record<ProfileField, string>>(() =>
    Object.fromEntries(PROFILE_FIELDS.map((f) => [f, ""])) as Record<ProfileField, string>,
  );
  const [marketplaceOptIn, setMarketplaceOptIn] = useState(true);
  const [busy, setBusy] = useState<"" | "load" | "save" | "logo" | "favicon" | "banner">("");
  const [error, setError] = useState("");

  const applyProfile = useCallback((data: Row) => {
    setProfile(data);
    setForm(Object.fromEntries(PROFILE_FIELDS.map((f) => [f, data[f] == null ? "" : String(data[f])])) as Record<ProfileField, string>);
    setMarketplaceOptIn(data.marketplace_opt_in !== false);
  }, []);

  const load = useCallback(async () => {
    setBusy("load");
    setError("");
    const res = await api(`/api/v1/stores/${encodeURIComponent(slug)}/profile`, {}, () => ({})).catch(() => null);
    setBusy("");
    if (!res || !res.ok) {
      setError(detailOf(res?.data, tr(lang, "تعذر تحميل ملف المتجر.", "Could not load store profile.")));
      return;
    }
    applyProfile(res.data);
  }, [slug, lang, applyProfile]);

  useEffect(() => {
    void load();
  }, [load]);

  const set = (field: ProfileField) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((current) => ({ ...current, [field]: e.target.value }));

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!profile) return;
    setBusy("save");
    setError("");
    const body: Row = {};
    for (const field of PROFILE_FIELDS) {
      if (!isOwner && OWNER_ONLY_FIELDS.includes(field)) continue;
      const before = profile[field] == null ? "" : String(profile[field]);
      if (form[field] !== before) body[field] = form[field];
    }
    if (isOwner && marketplaceOptIn !== (profile.marketplace_opt_in !== false)) body.marketplace_opt_in = marketplaceOptIn;
    if (Object.keys(body).length === 0) {
      setBusy("");
      notify("success", tr(lang, "لا توجد تغييرات للحفظ", "No changes to save"));
      return;
    }
    const res = await api(`/api/v1/stores/${encodeURIComponent(slug)}/profile`, { method: "PATCH", body: JSON.stringify(body) }, getHeaders).catch(() => null);
    setBusy("");
    if (!res || !res.ok) {
      const msg = detailOf(res?.data, tr(lang, "تعذر حفظ ملف المتجر.", "Could not save store profile."));
      setError(msg);
      notify("error", tr(lang, "تعذر حفظ ملف المتجر", "Could not save store profile"), msg);
      return;
    }
    applyProfile(res.data);
    refreshStoreBranding(slug);
    onSaved?.(res.data);
    notify("success", tr(lang, "تم حفظ هوية المتجر والنطاق", "Store branding & domain saved"), String(res.data.subdomain_host || ""));
  };

  const upload = async (kind: "logo" | "favicon" | "banner", event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(kind);
    const body = new FormData();
    body.append("file", file);
    const res = await api(`/api/v1/stores/${encodeURIComponent(slug)}/${kind}`, { method: "POST", body }, getHeaders).catch(() => null);
    setBusy("");
    if (!res || !res.ok) {
      const failTitle =
        kind === "logo"
          ? tr(lang, "تعذر رفع الشعار", "Logo upload failed")
          : kind === "favicon"
            ? tr(lang, "تعذر رفع أيقونة المتصفح", "Favicon upload failed")
            : tr(lang, "تعذر رفع الغلاف", "Banner upload failed");
      notify("error", failTitle, detailOf(res?.data, ""));
      return;
    }
    const next = { ...(profile || {}), ...res.data };
    setProfile(next);
    refreshStoreBranding(slug);
    onSaved?.(next);
    const okTitle =
      kind === "logo"
        ? tr(lang, "تم تحديث شعار المتجر", "Store logo updated")
        : kind === "favicon"
          ? tr(lang, "تم تحديث أيقونة المتصفح وبطاقة واتساب", "Browser tab favicon & WhatsApp icon updated")
          : tr(lang, "تم تحديث صورة الغلاف", "Banner updated");
    notify("success", okTitle);
  };

  const host = (form.subdomain_host || `${slug}.spareparts-ye.online`).replace(/^https?:\/\//i, "").split(/[/?#]/, 1)[0];
  const storefrontUrl = `https://${host}/`;
  const portalUrl = `https://${host}/portal/${encodeURIComponent(slug)}`;
  const primary = /^#[0-9a-f]{6}$/i.test(form.primary_color) ? form.primary_color : "#059669";
  const secondary = /^#[0-9a-f]{6}$/i.test(form.secondary_color) ? form.secondary_color : "#0f172a";
  const bannerUrl = profile?.banner_url ? String(profile.banner_url) : "";
  const logoUrl = profile?.logo_url ? String(profile.logo_url) : storeBrandAssetUrl(slug, "logo.svg");
  const faviconUrl = profile?.favicon_url ? String(profile.favicon_url) : storeBrandAssetUrl(slug, "favicon.svg");
  const ownerHint = !isOwner ? tr(lang, "(للمالك فقط)", "(owner only)") : "";

  const text = (field: ProfileField, ar: string, en: string, opts: { dir?: "ltr"; type?: string; placeholder?: string; disabled?: boolean } = {}) => (
    <div>
      <label className={label}>{tr(lang, ar, en)}</label>
      <input type={opts.type || "text"} dir={opts.dir} value={form[field]} onChange={set(field)} disabled={opts.disabled} placeholder={opts.placeholder} className={`${input} disabled:opacity-60`} />
    </div>
  );
  const area = (field: ProfileField, ar: string, en: string, dir?: "rtl" | "ltr") => (
    <div>
      <label className={label}>{tr(lang, ar, en)}</label>
      <textarea rows={2} dir={dir} value={form[field]} onChange={set(field)} className={input} />
    </div>
  );

  return (
    <div className="space-y-4">
    <form onSubmit={save} className="space-y-4" aria-busy={busy !== ""}>
      {error && <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/25 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{error}</p>}

      {/* Live preview */}
      <div className="rounded-xl overflow-hidden border border-slate-200 dark:border-[#1c382f]">
        <div
          className="h-28 sm:h-32 bg-cover bg-center"
          style={bannerUrl ? { backgroundImage: `url("${bannerUrl}")` } : { background: `linear-gradient(135deg, ${primary}, ${secondary})` }}
        />
        <div className="flex items-center gap-3 px-4 py-3 bg-white dark:bg-[#0b1b16]" style={{ borderTop: `3px solid ${primary}` }}>
          <StoreLogo name={form.brand_name_en || slug} imageUrl={logoUrl || undefined} className="w-12 h-12 -mt-8 ring-4 ring-white dark:ring-[#0b1b16]" />
          <div className="min-w-0">
            <p className="font-bold text-sm truncate" style={{ color: primary }}>{tr(lang, form.brand_name_ar, form.brand_name_en) || slug}</p>
            <p className="text-[11px] text-slate-500 truncate">{tr(lang, form.tagline_ar, form.tagline_en)}</p>
          </div>
        </div>
      </div>

      <section className={card}>
        <p className="font-bold inline-flex items-center gap-1.5"><ImagePlus className="w-3.5 h-3.5" />{tr(lang, "الشعار وأيقونة المتصفح (Favicon) وصورة الغلاف", "Store Logo, Browser Tab Favicon & Banner")}</p>
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#091511] px-2.5 py-1.5">
            <StoreLogo name={form.brand_name_en || slug} imageUrl={faviconUrl} className="w-6 h-6 rounded-md" />
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              {tr(lang, "أيقونة تبويب المتصفح", "Active Tab Favicon")}
            </span>
          </div>
          <label className={`${ghostBtn} cursor-pointer`}>
            {busy === "logo" ? tr(lang, "جارٍ الرفع...", "Uploading...") : tr(lang, "رفع شعار المتجر", "Upload Logo")}
            <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="sr-only" disabled={busy !== ""} onChange={(e) => void upload("logo", e)} />
          </label>
          <label className={`${ghostBtn} cursor-pointer`}>
            {busy === "favicon" ? tr(lang, "جارٍ الرفع...", "Uploading...") : tr(lang, "رفع أيقونة المتصفح (Favicon)", "Upload Favicon")}
            <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="sr-only" disabled={busy !== ""} onChange={(e) => void upload("favicon", e)} />
          </label>
          <label className={`${ghostBtn} cursor-pointer`}>
            {busy === "banner" ? tr(lang, "جارٍ الرفع...", "Uploading...") : tr(lang, "رفع صورة الغلاف", "Upload Banner")}
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy !== ""} onChange={(e) => void upload("banner", e)} />
          </label>
        </div>
        <p className="text-[11px] text-slate-500">{tr(lang, "الشعار وFavicon: PNG/JPEG/WEBP/SVG حتى 2MB (يفضل PNG مربع 256×256 لظهور الشعار في معاينة رابط واتساب وتبويب المتصفح) · الغلاف: حتى 4MB", "Logo & Favicon: PNG/JPEG/WEBP/SVG up to 2 MB (256×256 square PNG recommended for WhatsApp link preview & browser tab) · Banner: up to 4 MB")}</p>
        <WhatsAppBrandPreviewCard
          lang={lang}
          title={tr(lang, form.brand_name_ar, form.brand_name_en) || form.name || slug}
          description={tr(lang, form.tagline_ar, form.tagline_en) || storefrontUrl}
          shareUrl={buildStorePublicOrigin(slug, "store")}
          logoUrl={logoUrl}
          faviconUrl={faviconUrl}
          whatsappPhone={form.whatsapp || form.phone}
          accentColor={primary}
        />
      </section>

      <section className={card}>
        <p className="font-bold">{tr(lang, "الهوية ثنائية اللغة", "Bilingual Identity")}</p>
        {text("name", "الاسم القانوني للمتجر", `Legal store name ${ownerHint}`, { disabled: !isOwner })}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {text("brand_name_ar", "اسم العلامة (عربي)", "Brand name (AR)")}
          {text("brand_name_en", "اسم العلامة (إنجليزي)", "Brand name (EN)", { dir: "ltr" })}
          {text("tagline_ar", "الشعار النصي (عربي)", "Tagline (AR)")}
          {text("tagline_en", "الشعار النصي (إنجليزي)", "Tagline (EN)", { dir: "ltr" })}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {area("address_ar", "العنوان (عربي)", "Address (AR)", "rtl")}
          {area("address_en", "العنوان (إنجليزي)", "Address (EN)", "ltr")}
          {area("invoice_footer_ar", "تذييل الفاتورة (عربي)", "Invoice footer (AR)", "rtl")}
          {area("invoice_footer_en", "تذييل الفاتورة (إنجليزي)", "Invoice footer (EN)", "ltr")}
        </div>
      </section>

      <section className={card}>
        <p className="font-bold">{tr(lang, "التواصل والبيانات التجارية", "Contact & Business Details")}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {text("city", "المدينة", "City")}
          {text("phone", "الهاتف", "Phone", { dir: "ltr", type: "tel" })}
          {text("whatsapp", "واتساب", "WhatsApp", { dir: "ltr", type: "tel" })}
          {text("support_email", "بريد الدعم", "Support email", { dir: "ltr", type: "email" })}
          {text("working_hours", "ساعات العمل", "Working hours")}
          {text("tax_or_cr_number", "السجل التجاري / الرقم الضريبي", "CR / Tax number", { dir: "ltr" })}
        </div>
        <div>
          <label className={label}>{tr(lang, "العملة الافتراضية", "Default currency")} {ownerHint}</label>
          <select value={form.default_currency} onChange={set("default_currency")} disabled={!isOwner} className={`${input} disabled:opacity-60`}>
            <option value="YER">YER</option><option value="SAR">SAR</option><option value="USD">USD</option>
          </select>
        </div>
      </section>

      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-bold inline-flex items-center gap-1.5">
            <Palette className="w-3.5 h-3.5 spmp-identity-text" />
            {tr(lang, "سمات الهوية اللونية المتعددة للمتجر", "Store Multi-Color Identity Themes")}
          </p>
          <span className="text-[11px] text-slate-500">
            {tr(
              lang,
              "معاينة فورية على لوحة المتجر وواجهته وبوابة العملاء",
              "Instant live preview across Store ERP, Storefront & Client Portal"
            )}
          </span>
        </div>
        <IdentityThemeSelector
          lang={lang}
          value={normalizeIdentityTheme(form.accent_theme, "emerald", form.primary_color)}
          onChange={(t) => {
            setForm((cur) => ({
              ...cur,
              accent_theme: t.id,
              primary_color: t.primaryHex,
              secondary_color: t.secondaryHex,
            }));
            onThemePreview?.(t.id, t.primaryHex, t.secondaryHex);
          }}
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
          {(["primary_color", "secondary_color"] as const).map((field) => (
            <div key={field}>
              <label className={label}>
                {field === "primary_color"
                  ? tr(lang, "درجة اللون الأساسي المخصصة", "Custom Primary Hex")
                  : tr(lang, "درجة اللون الثانوي المخصصة", "Custom Secondary Hex")}
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label={field}
                  value={
                    /^#[0-9a-f]{6}$/i.test(form[field])
                      ? form[field]
                      : field === "primary_color"
                        ? "#059669"
                        : "#0f172a"
                  }
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setForm((cur) => {
                      const nextPrimary = field === "primary_color" ? nextVal : cur.primary_color;
                      const nextSecondary = field === "secondary_color" ? nextVal : cur.secondary_color;
                      const resolved = normalizeIdentityTheme(cur.accent_theme, "emerald", nextPrimary);
                      onThemePreview?.(resolved, nextPrimary, nextSecondary);
                      return { ...cur, [field]: nextVal };
                    });
                  }}
                  className="h-9 w-11 rounded border border-slate-300 dark:border-[#214237] bg-transparent cursor-pointer"
                />
                <input
                  type="text"
                  dir="ltr"
                  value={form[field]}
                  onChange={set(field)}
                  placeholder={field === "primary_color" ? "#059669" : "#0f172a"}
                  className={`${input} font-mono`}
                />
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className={card}>
        <p className="font-bold">{tr(lang, "النطاق والظهور", "Domain & Visibility")} <span className="font-normal text-slate-500">{ownerHint}</span></p>
        {text("subdomain_host", "النطاق الفرعي", "Subdomain", { dir: "ltr", placeholder: `${slug}.spareparts-ye.online`, disabled: !isOwner })}
        {text("custom_domain", "نطاق مخصص (اختياري)", "Custom domain (optional)", { dir: "ltr", placeholder: "parts.example.com", disabled: !isOwner })}
        <label className="inline-flex items-center gap-2 font-semibold">
          <input type="checkbox" checked={marketplaceOptIn} disabled={!isOwner} onChange={(e) => setMarketplaceOptIn(e.target.checked)} />
          {tr(lang, "الظهور في السوق العام", "List in the public marketplace")}
        </label>
        <div className="flex flex-wrap gap-2">
          <a href={storefrontUrl} target="_blank" rel="noopener noreferrer" className={`${ghostBtn} spmp-identity-text`}>
            <ExternalLink className="w-3.5 h-3.5" />{tr(lang, "فتح واجهة المتجر", "Open Storefront")}
          </a>
          <a href={portalUrl} target="_blank" rel="noopener noreferrer" className={ghostBtn}>
            <ExternalLink className="w-3.5 h-3.5" />{tr(lang, "فتح بوابة العملاء", "Open Client Portal")}
          </a>
        </div>
        <p className="font-mono text-[11px] text-slate-500 break-all" dir="ltr">{storefrontUrl}</p>
      </section>

      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy !== ""} className={primaryBtn}>
          <Save className="w-3.5 h-3.5" />{busy === "save" ? tr(lang, "جارٍ الحفظ...", "Saving...") : tr(lang, "حفظ هوية المتجر", "Save Branding")}
        </button>
        <button type="button" onClick={() => void load()} disabled={busy !== ""} className={ghostBtn}>
          <RefreshCw className="w-3.5 h-3.5" />{tr(lang, "إعادة التحميل", "Reload")}
        </button>
      </div>
    </form>
    <WorkspaceWebhooksDomainsPanel lang={lang} slug={slug} getHeaders={getHeaders} notify={notify} />
    </div>
  );
};

/* ----------------------------------------------------------------------------
 * Store Team & Permissions
 * ------------------------------------------------------------------------- */
const emptyNewMember = {
  mode: "new" as "new" | "existing",
  identifier: "",
  email: "",
  username: "",
  password: "",
  full_name: "",
  phone: "",
  whatsapp: "",
  city: "",
  job_title: "",
  role: "SALES_AGENT",
  title_label: "",
  permissions: [] as string[],
};

const PermissionPicker: React.FC<{ lang: Language; value: string[]; onChange: (next: string[]) => void; isOwner: boolean }> = ({ lang, value, onChange, isOwner }) => (
  <div className="flex flex-wrap gap-1.5">
    {PERMISSION_OPTIONS.filter((p) => isOwner || !p.ownerOnly).map((p) => {
      const on = value.includes(p.id);
      return (
        <button
          key={p.id}
          type="button"
          aria-pressed={on}
          onClick={() => onChange(on ? value.filter((v) => v !== p.id) : [...value, p.id])}
          className={`px-2 py-1 rounded-md border text-[11px] font-semibold ${on ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-300 dark:border-[#214237]"}`}
          title={p.id}
        >
          {tr(lang, p.ar, p.en)}
        </button>
      );
    })}
  </div>
);

export const StoreTeamPanel: React.FC<{
  lang: Language;
  slug: string;
  getHeaders: Headers;
  isOwner: boolean;
  currentUserId?: string;
  notify: Notify;
}> = ({ lang, slug, getHeaders, isOwner, currentUserId, notify }) => {
  const [members, setMembers] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(emptyNewMember);
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ role: string; title_label: string; permissions: string[]; is_active: boolean; new_password: string }>({ role: "", title_label: "", permissions: [], is_active: true, new_password: "" });
  const [tempPassword, setTempPassword] = useState<{ user: string; password: string } | null>(null);
  // Keep a stable reference so parent re-renders don't retrigger loads.
  const headersRef = useRef(getHeaders);
  headersRef.current = getHeaders;
  const stableHeaders = useCallback(() => headersRef.current(), []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const res = await api(`/api/v1/stores/${encodeURIComponent(slug)}/members`, {}, stableHeaders).catch(() => null);
    setLoading(false);
    if (!res || !res.ok) {
      setMembers([]);
      setError(detailOf(res?.data, tr(lang, "تعذر تحميل فريق المتجر.", "Could not load the store team.")));
      return;
    }
    setMembers(Array.isArray(res.data) ? res.data : []);
  }, [slug, lang, stableHeaders]);

  useEffect(() => {
    void load();
  }, [load]);

  const roleChoices = STORE_ROLE_OPTIONS.filter((r) => isOwner || r.id !== "STORE_OWNER");

  const addMember = async (event: React.FormEvent) => {
    event.preventDefault();
    const common = { role: draft.role, title_label: draft.title_label, permissions: draft.permissions };
    const body =
      draft.mode === "existing"
        ? { identifier: draft.identifier.trim(), ...common }
        : {
            email: draft.email.trim(), username: draft.username.trim() || undefined, password: draft.password,
            full_name: draft.full_name.trim(), phone: draft.phone, whatsapp: draft.whatsapp, city: draft.city,
            job_title: draft.job_title, ...common,
          };
    const res = await api(`/api/v1/stores/${encodeURIComponent(slug)}/members`, { method: "POST", body: JSON.stringify(body) }, stableHeaders).catch(() => null);
    if (!res || !res.ok) {
      notify("error", tr(lang, "تعذر إضافة الموظف", "Could not add staff member"), detailOf(res?.data, ""));
      return;
    }
    setDraft(emptyNewMember);
    await load();
    notify("success", tr(lang, "تمت إضافة الموظف", "Staff member added"), String(res.data.email || ""));
  };

  const startEdit = (m: Row) => {
    setEditing(String(m.user_id));
    setTempPassword(null);
    setEdit({
      role: String(m.role || m.role_code || ""),
      title_label: String(m.title_label || ""),
      permissions: Array.isArray(m.permissions) ? (m.permissions as string[]) : [],
      is_active: m.is_active !== false,
      new_password: "",
    });
  };

  const patch = async (userId: string, body: Row, successTitle: string) => {
    const res = await api(`/api/v1/stores/${encodeURIComponent(slug)}/members/${encodeURIComponent(userId)}`, { method: "PATCH", body: JSON.stringify(body) }, stableHeaders).catch(() => null);
    if (!res || !res.ok) {
      notify("error", tr(lang, "تعذر تحديث الموظف", "Could not update staff member"), detailOf(res?.data, ""));
      return null;
    }
    await load();
    notify("success", successTitle);
    return res.data;
  };

  const saveEdit = async (m: Row) => {
    const userId = String(m.user_id);
    const ok = await patch(userId, { role: edit.role, title_label: edit.title_label, permissions: edit.permissions, is_active: edit.is_active }, tr(lang, "تم حفظ الصلاحيات", "Role & permissions saved"));
    if (ok) setEditing(null);
  };

  const resetPassword = async (m: Row, generate: boolean) => {
    if (!generate && edit.new_password.length < 8) {
      notify("error", tr(lang, "كلمة المرور يجب ألا تقل عن 8 أحرف", "Password must be at least 8 characters"));
      return;
    }
    const data = await patch(String(m.user_id), generate ? { generate_temporary_password: true } : { new_password: edit.new_password }, tr(lang, "تمت إعادة تعيين كلمة المرور", "Password reset"));
    if (data) {
      setEdit((e) => ({ ...e, new_password: "" }));
      if (typeof data.temporary_password === "string") setTempPassword({ user: String(m.username || m.email), password: data.temporary_password });
    }
  };

  const remove = async (m: Row, mode: "deactivate" | "remove") => {
    const name = String(m.full_name || m.email || "");
    const question = mode === "remove"
      ? tr(lang, `إزالة ${name} من المتجر نهائياً؟`, `Remove ${name} from this store permanently?`)
      : tr(lang, `إيقاف عضوية ${name}؟`, `Deactivate ${name}'s membership?`);
    if (!window.confirm(question)) return;
    const res = await api(`/api/v1/stores/${encodeURIComponent(slug)}/members/${encodeURIComponent(String(m.user_id))}?mode=${mode}`, { method: "DELETE" }, stableHeaders).catch(() => null);
    if (!res || !res.ok) {
      notify("error", tr(lang, "تعذر تنفيذ العملية", "Action failed"), detailOf(res?.data, ""));
      return;
    }
    setEditing(null);
    await load();
    notify("success", mode === "remove" ? tr(lang, "تمت الإزالة", "Member removed") : tr(lang, "تم الإيقاف", "Member deactivated"));
  };

  const d = (field: keyof typeof emptyNewMember) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setDraft((cur) => ({ ...cur, [field]: e.target.value }));

  return (
    <div className="space-y-4 text-xs">
      <form onSubmit={addMember} className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-bold inline-flex items-center gap-1.5"><UserPlus className="w-3.5 h-3.5" />{tr(lang, "إضافة موظف", "Add Staff")}</p>
          <div className="inline-flex rounded-lg border border-slate-300 dark:border-[#214237] overflow-hidden">
            {(["new", "existing"] as const).map((mode) => (
              <button key={mode} type="button" onClick={() => setDraft((c) => ({ ...c, mode }))} className={`px-2.5 py-1 font-semibold ${draft.mode === mode ? "bg-emerald-600 text-white" : ""}`}>
                {mode === "new" ? tr(lang, "حساب جديد", "New account") : tr(lang, "مستخدم موجود", "Existing user")}
              </button>
            ))}
          </div>
        </div>
        {draft.mode === "existing" ? (
          <div>
            <label className={label}>{tr(lang, "اسم المستخدم أو البريد", "Username or email")}</label>
            <input required dir="ltr" value={draft.identifier} onChange={d("identifier")} className={input} />
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div><label className={label}>{tr(lang, "الاسم الكامل", "Full name")}</label><input required minLength={2} value={draft.full_name} onChange={d("full_name")} className={input} /></div>
            <div><label className={label}>{tr(lang, "البريد الإلكتروني", "Email")}</label><input required type="email" dir="ltr" value={draft.email} onChange={d("email")} className={input} /></div>
            <div><label className={label}>{tr(lang, "اسم المستخدم (اختياري)", "Username (optional)")}</label><input dir="ltr" value={draft.username} onChange={d("username")} pattern="[a-z0-9][a-z0-9._\-]{2,63}" className={input} /></div>
            <div><label className={label}>{tr(lang, "كلمة المرور الأولية (8+)", "Initial password (8+)")}</label><input required type="password" minLength={8} autoComplete="new-password" value={draft.password} onChange={d("password")} className={input} /></div>
            <div><label className={label}>{tr(lang, "الهاتف", "Phone")}</label><input dir="ltr" type="tel" value={draft.phone} onChange={d("phone")} className={input} /></div>
            <div><label className={label}>WhatsApp</label><input dir="ltr" type="tel" value={draft.whatsapp} onChange={d("whatsapp")} className={input} /></div>
            <div><label className={label}>{tr(lang, "المدينة", "City")}</label><input value={draft.city} onChange={d("city")} className={input} /></div>
            <div><label className={label}>{tr(lang, "المسمى الوظيفي", "Job title")}</label><input value={draft.job_title} onChange={d("job_title")} className={input} /></div>
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <label className={label}>{tr(lang, "الدور في المتجر", "Store role")}</label>
            <select value={draft.role} onChange={d("role")} className={input}>
              {roleChoices.map((r) => <option key={r.id} value={r.id}>{tr(lang, r.ar, r.en)}</option>)}
            </select>
          </div>
          <div><label className={label}>{tr(lang, "اللقب الظاهر", "Title label")}</label><input value={draft.title_label} onChange={d("title_label")} className={input} /></div>
        </div>
        <div>
          <label className={label}>{tr(lang, "صلاحيات إضافية", "Extra permissions")}</label>
          <PermissionPicker lang={lang} value={draft.permissions} isOwner={isOwner} onChange={(permissions) => setDraft((c) => ({ ...c, permissions }))} />
        </div>
        <button type="submit" className={primaryBtn}><UserPlus className="w-3.5 h-3.5" />{tr(lang, "إضافة إلى المتجر", "Add to Store")}</button>
      </form>

      {tempPassword && (
        <div role="status" className="rounded-xl border border-amber-400/60 bg-amber-50 dark:bg-amber-500/10 p-3 space-y-1">
          <p className="font-bold text-amber-800 dark:text-amber-200">{tr(lang, "كلمة مرور مؤقتة — تظهر مرة واحدة فقط", "Temporary password — shown once")}</p>
          <p dir="ltr" className="font-mono">{tempPassword.user}: <span className="select-all font-bold">{tempPassword.password}</span></p>
          <p className="text-[11px] text-amber-800/80 dark:text-amber-200/80">{tr(lang, "شاركها بأمان واطلب من الموظف تغييرها بعد الدخول.", "Share it securely and ask the staff member to change it after signing in.")}</p>
        </div>
      )}

      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f]">
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-[#1c382f]">
          <p className="font-bold inline-flex items-center gap-1.5"><Users className="w-3.5 h-3.5" />{tr(lang, "فريق المتجر", "Store Team")} <span className="font-mono text-slate-500">({members.length})</span></p>
          <button type="button" onClick={() => void load()} disabled={loading} className={ghostBtn}><RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /></button>
        </div>
        {error && <p role="alert" className="px-4 py-3 text-rose-700 dark:text-rose-300">{error}</p>}
        <ul className="divide-y divide-slate-200 dark:divide-[#18332a]">
          {members.map((m) => {
            const uid = String(m.user_id);
            const isSelf = uid === currentUserId;
            const lockedOwner = m.role === "STORE_OWNER" && !isOwner;
            return (
              <li key={uid} className="p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-3">
                  <UserAvatar name={String(m.full_name || m.email || "User")} imageUrl={String(m.avatar_url || "") || undefined} className="w-9 h-9 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="font-bold truncate">
                      {String(m.full_name || "")} {isSelf && <span className="text-emerald-600">({tr(lang, "أنت", "you")})</span>}
                      {m.is_active === false && <span className="ms-1 px-1.5 rounded bg-slate-200 dark:bg-slate-700 text-[10px]">{tr(lang, "موقوف", "inactive")}</span>}
                    </p>
                    <p dir="ltr" className="text-slate-500 font-mono truncate text-start">@{String(m.username || "-")} · {String(m.email || "")}</p>
                    <p className="text-[11px] text-slate-500 truncate">
                      {[m.job_title, m.city, m.phone].filter(Boolean).map(String).join(" · ")}
                      {m.last_login_at ? ` · ${tr(lang, "آخر دخول", "last login")} ${new Date(String(m.last_login_at)).toLocaleString(lang === "ar" ? "ar-YE" : "en-GB")}` : ""}
                    </p>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold">{roleLabel(lang, String(m.role || ""))}{m.title_label ? ` · ${String(m.title_label)}` : ""}</span>
                  {!lockedOwner && (
                    <button type="button" onClick={() => (editing === uid ? setEditing(null) : startEdit(m))} className={ghostBtn}>
                      <ShieldCheck className="w-3.5 h-3.5" />{editing === uid ? tr(lang, "إغلاق", "Close") : tr(lang, "تعديل", "Edit")}
                    </button>
                  )}
                </div>
                {editing === uid && (
                  <div className={card}>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div>
                        <label className={label}>{tr(lang, "الدور", "Role")}</label>
                        <select value={edit.role} onChange={(e) => setEdit((c) => ({ ...c, role: e.target.value }))} className={input}>
                          {roleChoices.map((r) => <option key={r.id} value={r.id}>{tr(lang, r.ar, r.en)}</option>)}
                          {!roleChoices.some((r) => r.id === edit.role) && <option value={edit.role}>{roleLabel(lang, edit.role)}</option>}
                        </select>
                      </div>
                      <div><label className={label}>{tr(lang, "اللقب", "Title")}</label><input value={edit.title_label} onChange={(e) => setEdit((c) => ({ ...c, title_label: e.target.value }))} className={input} /></div>
                      <label className="inline-flex items-center gap-2 font-semibold self-end pb-2">
                        <input type="checkbox" checked={edit.is_active} onChange={(e) => setEdit((c) => ({ ...c, is_active: e.target.checked }))} />
                        {tr(lang, "عضوية نشطة", "Active membership")}
                      </label>
                    </div>
                    <div>
                      <label className={label}>{tr(lang, "صلاحيات إضافية", "Extra permissions")}</label>
                      <PermissionPicker lang={lang} value={edit.permissions} isOwner={isOwner} onChange={(permissions) => setEdit((c) => ({ ...c, permissions }))} />
                      {Array.isArray(m.effective_permissions) && (
                        <p dir="ltr" className="mt-1.5 text-[10px] font-mono text-slate-500 break-words text-start">{(m.effective_permissions as string[]).join(" · ")}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => void saveEdit(m)} className={primaryBtn}><Save className="w-3.5 h-3.5" />{tr(lang, "حفظ", "Save")}</button>
                      {!isSelf && (
                        <>
                          <button type="button" onClick={() => void remove(m, "deactivate")} className={ghostBtn}>{tr(lang, "إيقاف", "Deactivate")}</button>
                          <button type="button" onClick={() => void remove(m, "remove")} className={`${ghostBtn} text-rose-700 dark:text-rose-300`}><Trash2 className="w-3.5 h-3.5" />{tr(lang, "إزالة", "Remove")}</button>
                        </>
                      )}
                    </div>
                    {!isSelf && (
                      <div className="border-t border-slate-200 dark:border-[#1c382f] pt-3 space-y-2">
                        <p className="font-bold inline-flex items-center gap-1.5"><KeyRound className="w-3.5 h-3.5" />{tr(lang, "إعادة تعيين كلمة مرور الموظف", "Reset staff password")}</p>
                        <div className="flex flex-wrap gap-2">
                          <input type="password" autoComplete="new-password" minLength={8} value={edit.new_password} onChange={(e) => setEdit((c) => ({ ...c, new_password: e.target.value }))} placeholder={tr(lang, "كلمة مرور جديدة (8+)", "New password (8+)")} className={`${input} sm:max-w-56`} />
                          <button type="button" onClick={() => void resetPassword(m, false)} className={ghostBtn}>{tr(lang, "تعيين", "Set")}</button>
                          <button type="button" onClick={() => void resetPassword(m, true)} className={ghostBtn}>{tr(lang, "توليد كلمة مؤقتة", "Generate temporary")}</button>
                        </div>
                        <p className="text-[11px] text-slate-500">{tr(lang, "يتم إنهاء جميع جلسات الموظف بعد إعادة التعيين.", "All of the staff member's sessions are signed out after a reset.")}</p>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
          {!loading && members.length === 0 && !error && <li className="p-4 text-slate-500">{tr(lang, "لا يوجد أعضاء بعد.", "No members yet.")}</li>}
        </ul>
      </section>
    </div>
  );
};

/* ----------------------------------------------------------------------------
 * My Rich Profile
 * ------------------------------------------------------------------------- */
export const RichProfilePanel: React.FC<{
  lang: Language;
  me: Row | null;
  onMeChange: (next: Row) => void;
  getHeaders: Headers;
  notify: Notify;
}> = ({ lang, me, onMeChange, getHeaders, notify }) => {
  const fields = ["full_name", "username", "email", "phone", "whatsapp", "city", "job_title", "bio", "preferred_lang", "preferred_currency"] as const;
  type F = (typeof fields)[number];
  const [form, setForm] = useState<Record<F, string>>(() => Object.fromEntries(fields.map((f) => [f, ""])) as Record<F, string>);
  const [currentPassword, setCurrentPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);

  useEffect(() => {
    if (me) setForm(Object.fromEntries(fields.map((f) => [f, me[f] == null ? "" : String(me[f])])) as Record<F, string>);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me]);

  if (!me) return <p className={`${card} text-slate-500`}>{tr(lang, "سجّل الدخول أولاً لعرض وتعديل الملف الشخصي.", "Sign in first to view and edit your profile.")}</p>;

  const emailChanged = form.email.trim().toLowerCase() !== String(me.email || "").toLowerCase();
  const set = (f: F) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm((c) => ({ ...c, [f]: e.target.value }));

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const body: Row = {};
    for (const f of fields) {
      const before = me[f] == null ? "" : String(me[f]);
      if (form[f] !== before) body[f] = form[f];
    }
    if (emailChanged) body.current_password = currentPassword;
    if (Object.keys(body).length === 0) {
      notify("success", tr(lang, "لا توجد تغييرات للحفظ", "No changes to save"));
      return;
    }
    setBusy(true);
    const res = await api("/api/v1/auth/me", { method: "PATCH", body: JSON.stringify(body) }, getHeaders).catch(() => null);
    setBusy(false);
    if (!res || !res.ok) {
      notify("error", tr(lang, "تعذر حفظ الملف الشخصي", "Could not save profile"), detailOf(res?.data, ""));
      return;
    }
    setCurrentPassword("");
    onMeChange(res.data);
    notify("success", tr(lang, "تم تحديث الملف الشخصي", "Profile updated"));
  };

  const uploadAvatar = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setAvatarBusy(true);
    const body = new FormData();
    body.append("file", file);
    const res = await api("/api/v1/users/me/avatar", { method: "POST", body }, getHeaders).catch(() => null);
    setAvatarBusy(false);
    if (!res || !res.ok) {
      notify("error", tr(lang, "تعذر رفع الصورة الشخصية", "Avatar upload failed"), detailOf(res?.data, ""));
      return;
    }
    onMeChange({ ...me, avatar_url: res.data.avatar_url });
  };

  return (
    <div className="space-y-4">
      <form onSubmit={save} className={card}>
        <p className="font-bold">{tr(lang, "ملفي الشخصي", "My Profile")}</p>
        <div className="flex flex-wrap items-center gap-3">
          <UserAvatar name={String(me.full_name || me.email || "User")} imageUrl={String(me.avatar_url || "") || undefined} className="w-14 h-14" />
          <label className={`${ghostBtn} cursor-pointer`}>
            {avatarBusy ? tr(lang, "جارٍ الرفع...", "Uploading...") : tr(lang, "رفع صورة شخصية", "Upload Avatar")}
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={avatarBusy} onChange={(e) => void uploadAvatar(e)} />
          </label>
          <span className="text-[11px] text-slate-500">PNG, JPEG, WEBP · 2 MB</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div><label className={label}>{tr(lang, "الاسم الكامل", "Full name")}</label><input required minLength={2} value={form.full_name} onChange={set("full_name")} className={input} /></div>
          <div><label className={label}>{tr(lang, "اسم المستخدم", "Username")}</label><input dir="ltr" value={form.username} onChange={set("username")} pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]{2,63}" className={input} /></div>
          <div><label className={label}>{tr(lang, "البريد الإلكتروني", "Email")}</label><input type="email" dir="ltr" required value={form.email} onChange={set("email")} className={input} /></div>
          {emailChanged && (
            <div><label className={label}>{tr(lang, "كلمة المرور الحالية (لتغيير البريد)", "Current password (to change email)")}</label><input type="password" required autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={input} /></div>
          )}
          <div><label className={label}>{tr(lang, "الهاتف", "Phone")}</label><input dir="ltr" type="tel" value={form.phone} onChange={set("phone")} className={input} /></div>
          <div><label className={label}>WhatsApp</label><input dir="ltr" type="tel" value={form.whatsapp} onChange={set("whatsapp")} className={input} /></div>
          <div><label className={label}>{tr(lang, "المدينة", "City")}</label><input value={form.city} onChange={set("city")} className={input} /></div>
          <div><label className={label}>{tr(lang, "المسمى الوظيفي", "Job title")}</label><input value={form.job_title} onChange={set("job_title")} className={input} /></div>
          <div>
            <label className={label}>{tr(lang, "اللغة المفضلة", "Preferred language")}</label>
            <select value={form.preferred_lang} onChange={set("preferred_lang")} className={input}><option value="ar">العربية</option><option value="en">English</option></select>
          </div>
          <div>
            <label className={label}>{tr(lang, "العملة المفضلة", "Preferred currency")}</label>
            <select value={form.preferred_currency} onChange={set("preferred_currency")} className={input}><option value="YER">YER</option><option value="SAR">SAR</option><option value="USD">USD</option></select>
          </div>
        </div>
        <div><label className={label}>{tr(lang, "نبذة", "Bio")}</label><textarea rows={3} value={form.bio} onChange={set("bio")} className={input} /></div>
        <button type="submit" disabled={busy} className={primaryBtn}><Save className="w-3.5 h-3.5" />{busy ? tr(lang, "جارٍ الحفظ...", "Saving...") : tr(lang, "حفظ الملف الشخصي", "Save Profile")}</button>
      </form>
      <ChangePasswordForm lang={lang} getHeaders={getHeaders} onDone={(message) => notify("success", tr(lang, "تم تغيير كلمة المرور", "Password changed"), message)} />
      <ActiveSessionsPanel
        lang={lang}
        getHeaders={getHeaders}
        onNotify={(message) => notify("success", tr(lang, "إدارة الجلسات", "Session Management"), message)}
      />
    </div>
  );
};
