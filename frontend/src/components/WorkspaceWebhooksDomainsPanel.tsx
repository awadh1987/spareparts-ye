import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  Globe,
  History,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlink,
  Webhook,
  X,
} from "lucide-react";
import type { Language } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";

interface WebhookItem {
  id: string;
  name: string;
  description: string;
  url: string;
  events: string[];
  maskedSecret: string;
  plainSecret?: string;
  isEnabled: boolean;
}

interface DeliveryItem {
  id: string;
  deliveryId: string;
  webhookId: string;
  eventType: string;
  responseStatus: number | null;
  latencyMs: number | null;
  errorMessage: string;
  attemptCount: number;
  status: string;
}

interface DomainItem {
  id: string;
  domain: string;
  verificationToken: string;
  status: string;
  sslStatus: string;
  dnsRecords: Array<{ type: string; host: string; value: string; ttl: string }>;
  nginxNote: string;
}

interface AuditItem {
  id: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  createdAt: string | null;
}

const SPMP_EVENTS = [
  { id: "order.created", ar: "إنشاء طلب", en: "Order Created" },
  { id: "order.shipped", ar: "شحن طلب", en: "Order Shipped" },
  { id: "rfq.created", ar: "طلب تسعيرة RFQ", en: "RFQ Created" },
  { id: "rfq.quoted", ar: "تسعير RFQ", en: "RFQ Quoted" },
  { id: "invoice.posted", ar: "ترحيل فاتورة", en: "Invoice Posted" },
  { id: "payment.received", ar: "استلام دفعة", en: "Payment Received" },
  { id: "stock.low", ar: "تنبيه مخزون منخفض", en: "Low Stock" },
];

export const WorkspaceWebhooksDomainsPanel: React.FC<{
  lang: Language;
  slug: string;
  getHeaders: () => Record<string, string>;
  notify: (kind: "success" | "error", title: string, message?: string) => void;
}> = ({ lang, slug, getHeaders, notify }) => {
  const [tab, setTab] = useState<"webhooks" | "domains" | "audit">("webhooks");
  const [loading, setLoading] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [domains, setDomains] = useState<DomainItem[]>([]);
  const [subdomain, setSubdomain] = useState("");
  const [auditLogs, setAuditLogs] = useState<AuditItem[]>([]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["order.created", "rfq.created"]);
  const [isEnabled, setIsEnabled] = useState(true);
  const [savingWh, setSavingWh] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [oneTimeSecret, setOneTimeSecret] = useState<{ label: string; secret: string } | null>(null);
  const [rotateConfirm, setRotateConfirm] = useState<WebhookItem | null>(null);

  const [domainInput, setDomainInput] = useState("");
  const [linkingDom, setLinkingDom] = useState(false);
  const [verifyingDomId, setVerifyingDomId] = useState<string | null>(null);
  const [unlinkConfirm, setUnlinkConfirm] = useState<DomainItem | null>(null);

  const hdrs = useCallback(
    (json = false) => ({ ...(json ? { "Content-Type": "application/json" } : {}), ...getHeaders() }),
    [getHeaders]
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const base = `/api/workspaces/${encodeURIComponent(slug)}`;
      const [wRes, dRes, aRes] = await Promise.all([
        fetch(`${base}/webhooks`, { headers: hdrs() }),
        fetch(`${base}/domains`, { headers: hdrs() }),
        fetch(`${base}/audit-logs?limit=30`, { headers: hdrs() }),
      ]);
      if (wRes.status === 403 || dRes.status === 403) {
        setBlocked(true);
        return;
      }
      setBlocked(false);
      if (wRes.ok) {
        const wd = await wRes.json();
        setWebhooks(Array.isArray(wd.webhooks) ? wd.webhooks : []);
        setDeliveries(Array.isArray(wd.deliveries) ? wd.deliveries : []);
      }
      if (dRes.ok) {
        const dd = await dRes.json();
        setDomains(Array.isArray(dd.domains) ? dd.domains : []);
        if (dd.subdomain) setSubdomain(dd.subdomain);
      }
      if (aRes.ok) {
        const ad = await aRes.json();
        setAuditLogs(Array.isArray(ad.logs) ? ad.logs : []);
      }
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, [hdrs, slug]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const copyText = (k: string, val: string) => {
    navigator.clipboard?.writeText(val).catch(() => {});
    setCopiedKey(k);
    setTimeout(() => setCopiedKey((p) => (p === k ? null : p)), 1800);
  };

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setDescription("");
    setUrl("");
    setEvents(["order.created", "rfq.created"]);
    setIsEnabled(true);
  };

  const handleSaveWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setSavingWh(true);
    try {
      const base = `/api/workspaces/${encodeURIComponent(slug)}/webhooks`;
      const res = await fetch(editingId ? `${base}/${encodeURIComponent(editingId)}` : base, {
        method: editingId ? "PATCH" : "POST",
        headers: hdrs(true),
        body: JSON.stringify({ name: name.trim(), description: description.trim(), url: url.trim(), events, isEnabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify("error", tr(lang, "تعذر الحفظ", "Save Failed"), data.detail || "Error");
        return;
      }
      if (!editingId && data.webhook?.plainSecret) {
        setOneTimeSecret({ label: data.webhook.name, secret: data.webhook.plainSecret });
      }
      notify("success", editingId ? tr(lang, "تم تحديث الويب هوك", "Webhook Updated") : tr(lang, "تم إنشاء الويب هوك", "Webhook Created"));
      resetForm();
      await loadAll();
    } finally {
      setSavingWh(false);
    }
  };

  const handleRotate = async (wh: WebhookItem) => {
    setRotateConfirm(null);
    const res = await fetch(`/api/workspaces/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(wh.id)}/rotate`, {
      method: "POST",
      headers: hdrs(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      notify("error", tr(lang, "تعذر التدوير", "Rotate Failed"), data.detail);
      return;
    }
    if (data.webhook?.plainSecret) setOneTimeSecret({ label: wh.name, secret: data.webhook.plainSecret });
    notify("success", tr(lang, "تم تدوير مفتاح التوقيع", "Secret Rotated"));
    await loadAll();
  };

  const handleTest = async (wh: WebhookItem) => {
    setTestingId(wh.id);
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(wh.id)}/test`, {
        method: "POST",
        headers: hdrs(),
      });
      const data = await res.json().catch(() => ({}));
      if (data.delivered) {
        notify("success", tr(lang, "نجح الاختبار", "Test Delivered"), `HTTP ${data.delivery?.responseStatus} · ${data.delivery?.latencyMs}ms`);
      } else {
        notify("error", tr(lang, "فشل الاختبار", "Test Failed"), data.delivery?.errorMessage || data.detail);
      }
      await loadAll();
    } finally {
      setTestingId(null);
    }
  };

  const handleRetry = async (d: DeliveryItem) => {
    setRetryingId(d.id);
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(d.webhookId)}/deliveries/${encodeURIComponent(d.deliveryId)}/retry`,
        { method: "POST", headers: hdrs() }
      );
      const data = await res.json().catch(() => ({}));
      notify(data.delivered ? "success" : "error", data.delivered ? tr(lang, "نجحت إعادة المحاولة", "Retry Delivered") : tr(lang, "فشلت إعادة المحاولة", "Retry Failed"));
      await loadAll();
    } finally {
      setRetryingId(null);
    }
  };

  const handleLinkDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!domainInput.trim()) return;
    setLinkingDom(true);
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(slug)}/domains`, {
        method: "POST",
        headers: hdrs(true),
        body: JSON.stringify({ domain: domainInput.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify("error", tr(lang, "تعذر ربط النطاق", "Domain Link Failed"), data.detail);
        return;
      }
      setDomainInput("");
      notify("success", tr(lang, "تم ربط النطاق المخصص", "Custom Domain Linked"));
      await loadAll();
    } finally {
      setLinkingDom(false);
    }
  };

  const handleVerifyDomain = async (dom: DomainItem) => {
    setVerifyingDomId(dom.id);
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(slug)}/domains/${encodeURIComponent(dom.id)}/verify`, {
        method: "POST",
        headers: hdrs(),
      });
      const data = await res.json().catch(() => ({}));
      notify(data.verified ? "success" : "error", tr(lang, "نتيجة فحص DNS", "DNS Check"), data.note || data.detail);
      await loadAll();
    } finally {
      setVerifyingDomId(null);
    }
  };

  const handleUnlinkDomain = async (dom: DomainItem) => {
    setUnlinkConfirm(null);
    const res = await fetch(`/api/workspaces/${encodeURIComponent(slug)}/domains/${encodeURIComponent(dom.id)}`, {
      method: "DELETE",
      headers: hdrs(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      notify("error", tr(lang, "تعذر فك الربط", "Unlink Failed"), data.detail);
      return;
    }
    notify("success", tr(lang, "تم فك ربط النطاق بأمان", "Domain Unlinked"));
    await loadAll();
  };

  return (
    <div dir={lang === "ar" ? "rtl" : "ltr"} className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0d211b] p-4 space-y-4 text-xs mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#1c382f]">
        <div className="flex items-center gap-2">
          <Webhook className="w-4 h-4 text-emerald-600" />
          <div>
            <h4 className="font-bold text-sm">{tr(lang, "إدارة الويب هوك والنطاق المخصص لمساحة المتجر", "Workspace Webhooks & Custom Domain Link/Unlink")}</h4>
            <p className="text-[11px] text-slate-500">{tr(lang, "توقيع HMAC-SHA256، حماية SSRF، توثيق DNS، وعزل صارم عن المدير العام للمنصة.", "HMAC-SHA256 signing, SSRF protection, DNS verification, and strict isolation from Platform Super Admin.")}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" onClick={() => setTab("webhooks")} className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 ${tab === "webhooks" ? "bg-emerald-700 text-white" : "border border-slate-300 dark:border-[#214237]"}`}>
            <Webhook className="w-3.5 h-3.5" /><span>{tr(lang, `الويب هوك (${webhooks.length})`, `Webhooks (${webhooks.length})`)}</span>
          </button>
          <button type="button" onClick={() => setTab("domains")} className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 ${tab === "domains" ? "bg-emerald-700 text-white" : "border border-slate-300 dark:border-[#214237]"}`}>
            <Globe className="w-3.5 h-3.5" /><span>{tr(lang, `النطاق المخصص (${domains.length})`, `Custom Domain (${domains.length})`)}</span>
          </button>
          <button type="button" onClick={() => setTab("audit")} className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 ${tab === "audit" ? "bg-emerald-700 text-white" : "border border-slate-300 dark:border-[#214237]"}`}>
            <History className="w-3.5 h-3.5" /><span>{tr(lang, `التدقيق (${auditLogs.length})`, `Audit (${auditLogs.length})`)}</span>
          </button>
          <button type="button" onClick={() => void loadAll()} disabled={loading} className="p-1.5 rounded-lg border border-slate-300 dark:border-[#214237]">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {blocked ? (
        <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 flex items-start gap-2 text-amber-900 dark:text-amber-200">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <p dir="auto" style={{ unicodeBidi: "plaintext" }}>
            {tr(lang, "عزل صارم: لا يملك المدير العام للمنصة صلاحية الوصول لمفاتيح الويب هوك أو النطاقات المخصصة لهذا المتجر.", "Strict isolation enforced: Platform Super Admin cannot view or manage store webhooks, signing secrets, or custom domain bindings.")}
          </p>
        </div>
      ) : (
        <>
          {oneTimeSecret && (
            <div className="rounded-lg border-2 border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 p-3 space-y-2">
              <div className="flex items-center justify-between font-bold text-emerald-900 dark:text-emerald-200">
                <span>{tr(lang, `مفتاح HMAC السري (يُعرض مرة واحدة) — ${oneTimeSecret.label}`, `One-Time HMAC Secret — ${oneTimeSecret.label}`)}</span>
                <button type="button" onClick={() => setOneTimeSecret(null)}><X className="w-3.5 h-3.5" /></button>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-2 py-1.5 rounded bg-white dark:bg-[#091813] font-mono text-[11px] break-all">{oneTimeSecret.secret}</code>
                <button type="button" onClick={() => copyText("sec", oneTimeSecret.secret)} className="px-2.5 py-1.5 rounded bg-emerald-700 text-white font-bold inline-flex items-center gap-1">
                  {copiedKey === "sec" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === "sec" ? tr(lang, "تم", "Copied") : tr(lang, "نسخ", "Copy")}</span>
                </button>
              </div>
            </div>
          )}

          {tab === "webhooks" && (
            <div className="space-y-4">
              <form onSubmit={handleSaveWebhook} className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#091813]">
                <div className="md:col-span-4">
                  <label className="block font-semibold mb-1">{tr(lang, "الاسم", "Name")}</label>
                  <input type="text" dir="auto" required value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-transparent" />
                </div>
                <div className="md:col-span-5">
                  <label className="block font-semibold mb-1">{tr(lang, "رابط الاستقبال (HTTPS)", "Target URL (Public HTTPS)")}</label>
                  <input type="url" dir="ltr" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hooks.example.com/spmp" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-transparent font-mono" />
                </div>
                <div className="md:col-span-3">
                  <label className="block font-semibold mb-1">{tr(lang, "الوصف", "Description")}</label>
                  <input type="text" dir="auto" value={description} onChange={(e) => setDescription(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-transparent" />
                </div>
                <div className="md:col-span-12 flex flex-wrap gap-1.5">
                  {SPMP_EVENTS.map((ev) => {
                    const on = events.includes(ev.id);
                    return (
                      <button key={ev.id} type="button" onClick={() => setEvents((p) => (p.includes(ev.id) ? p.filter((x) => x !== ev.id) : [...p, ev.id]))} className={`px-2 py-1 rounded border text-[11px] font-semibold ${on ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-300 dark:border-[#214237]"}`}>
                        {tr(lang, ev.ar, ev.en)}
                      </button>
                    );
                  })}
                </div>
                <div className="md:col-span-12 flex items-center justify-between">
                  <label className="inline-flex items-center gap-2"><input type="checkbox" checked={isEnabled} onChange={(e) => setIsEnabled(e.target.checked)} /><span>{tr(lang, "مفعّل", "Enabled")}</span></label>
                  <div className="flex gap-2">
                    {editingId && <button type="button" onClick={resetForm} className="px-3 py-1.5 rounded border font-bold">{tr(lang, "إلغاء", "Cancel")}</button>}
                    <button type="submit" disabled={savingWh} className="px-4 py-1.5 rounded-lg bg-emerald-700 text-white font-bold inline-flex items-center gap-1">
                      {savingWh ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : editingId ? <ShieldCheck className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                      <span>{editingId ? tr(lang, "حفظ", "Update") : tr(lang, "إضافة ويب هوك", "Add Webhook")}</span>
                    </button>
                  </div>
                </div>
              </form>

              <div className="space-y-2">
                {webhooks.map((wh) => (
                  <div key={wh.id} className="p-3 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#091813] space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="font-bold">{wh.name}</div>
                        <div className="font-mono text-[11px] text-slate-500 break-all">{wh.url}</div>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        <button type="button" disabled={testingId === wh.id} onClick={() => void handleTest(wh)} className="px-2 py-1 rounded bg-emerald-700 text-white font-bold inline-flex items-center gap-1"><Send className="w-3 h-3" /><span>{tr(lang, "اختبار", "Test")}</span></button>
                        <button type="button" onClick={() => setRotateConfirm(wh)} className="px-2 py-1 rounded border font-bold inline-flex items-center gap-1"><KeyRound className="w-3 h-3" /><span>{tr(lang, "تدوير", "Rotate")}</span></button>
                        <button type="button" onClick={() => { setEditingId(wh.id); setName(wh.name); setDescription(wh.description); setUrl(wh.url); setEvents(wh.events); setIsEnabled(wh.isEnabled); }} className="p-1.5 rounded border"><Edit3 className="w-3 h-3" /></button>
                        <button type="button" onClick={async () => { await fetch(`/api/workspaces/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(wh.id)}`, { method: "DELETE", headers: hdrs() }); await loadAll(); }} className="p-1.5 rounded border border-rose-300 text-rose-600"><Trash2 className="w-3 h-3" /></button>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-500">{tr(lang, "المفتاح:", "Secret:")} <code className="font-mono">{wh.maskedSecret}</code></div>
                  </div>
                ))}
              </div>

              {deliveries.length > 0 && (
                <div className="space-y-2">
                  <div className="font-bold flex items-center gap-1"><Clock className="w-3.5 h-3.5 text-emerald-600" /><span>{tr(lang, "آخر التسليمات", "Recent Deliveries")}</span></div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                      <tbody>
                        {deliveries.slice(0, 8).map((d) => (
                          <tr key={d.id} className="border-t border-slate-200 dark:border-[#1c382f]">
                            <td className="py-1.5 font-mono">{d.eventType}</td>
                            <td className="py-1.5">{d.responseStatus ? `HTTP ${d.responseStatus}` : d.status}</td>
                            <td className="py-1.5 font-mono">{d.latencyMs !== null ? `${d.latencyMs}ms` : "—"}</td>
                            <td className="py-1.5 text-rose-500 truncate max-w-[140px]">{d.errorMessage || "—"}</td>
                            <td className="py-1.5 text-end">
                              <button type="button" disabled={retryingId === d.id} onClick={() => void handleRetry(d)} className="px-2 py-0.5 rounded border inline-flex items-center gap-1 font-bold">
                                <RotateCcw className={`w-3 h-3 ${retryingId === d.id ? "animate-spin" : ""}`} /><span>{tr(lang, "إعادة", "Retry")}</span>
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "domains" && (
            <div className="space-y-4">
              {subdomain && (
                <div className="p-2.5 rounded-lg bg-white dark:bg-[#091813] border border-slate-200 dark:border-[#214237]">
                  <span className="text-slate-500">{tr(lang, "النطاق الفرعي المحمي الافتراضي:", "Protected Default Subdomain:")}</span>{" "}
                  <code className="font-mono font-bold text-emerald-700 dark:text-emerald-300">{subdomain}</code>
                </div>
              )}
              <form onSubmit={handleLinkDomain} className="flex flex-wrap gap-2">
                <input type="text" dir="ltr" value={domainInput} onChange={(e) => setDomainInput(e.target.value)} placeholder="parts.yourdomain.com" className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091813] font-mono" />
                <button type="submit" disabled={linkingDom || !domainInput.trim()} className="px-4 py-2 rounded-lg bg-emerald-700 text-white font-bold inline-flex items-center gap-1.5 disabled:opacity-60">
                  {linkingDom ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                  <span>{tr(lang, "ربط النطاق المخصص", "Link Custom Domain")}</span>
                </button>
              </form>
              <div className="space-y-3">
                {domains.map((dom) => (
                  <div key={dom.id} className="p-3 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#091813] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <code className="font-mono font-bold">{dom.domain}</code>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">{dom.status} · {dom.sslStatus}</span>
                      </div>
                      <div className="flex gap-1.5">
                        <button type="button" disabled={verifyingDomId === dom.id} onClick={() => void handleVerifyDomain(dom)} className="px-2.5 py-1 rounded border border-emerald-600 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1">
                          {verifyingDomId === dom.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
                          <span>{tr(lang, "فحص DNS", "Verify DNS")}</span>
                        </button>
                        <button type="button" onClick={() => setUnlinkConfirm(dom)} className="px-2.5 py-1 rounded border border-rose-300 text-rose-600 font-bold inline-flex items-center gap-1">
                          <Unlink className="w-3 h-3" /><span>{tr(lang, "فك الربط", "Unlink")}</span>
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2" dir="ltr">
                      {dom.dnsRecords.map((rec) => (
                        <div key={`${dom.id}_${rec.type}`} className="p-2 rounded bg-slate-50 dark:bg-[#0d211b] border border-slate-200 dark:border-[#214237] flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[10px] font-bold text-emerald-700">{rec.type} · {rec.host}</div>
                            <div className="font-mono text-[10px] truncate">{rec.value}</div>
                          </div>
                          <button type="button" onClick={() => copyText(`${dom.id}_${rec.type}`, rec.value)} className="p-1 rounded border shrink-0">
                            {copiedKey === `${dom.id}_${rec.type}` ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          </button>
                        </div>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500">{dom.nginxNote}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "audit" && (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <tbody>
                  {auditLogs.map((l) => (
                    <tr key={l.id} className="border-t border-slate-200 dark:border-[#1c382f]">
                      <td className="py-1.5 font-mono text-slate-500">{l.createdAt ? new Date(l.createdAt).toLocaleString() : "—"}</td>
                      <td className="py-1.5 font-mono font-bold text-emerald-700 dark:text-emerald-300">{l.action}</td>
                      <td className="py-1.5">{l.actorEmail} ({l.actorRole})</td>
                      <td className="py-1.5 font-mono text-slate-500">{l.resourceType}:{l.resourceId}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {rotateConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0d211b] border p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2 font-bold text-sm"><AlertTriangle className="w-4 h-4 text-amber-500" /><span>{tr(lang, "تأكيد تدوير المفتاح", "Confirm Secret Rotation")}</span></div>
            <p className="text-xs">{tr(lang, `سيتم إلغاء المفتاح السابق لنقطة "${rotateConfirm.name}" فوراً.`, `Rotating secret for "${rotateConfirm.name}" immediately invalidates the old secret.`)}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRotateConfirm(null)} className="px-3 py-1.5 rounded border font-bold">{tr(lang, "إلغاء", "Cancel")}</button>
              <button type="button" onClick={() => void handleRotate(rotateConfirm)} className="px-3 py-1.5 rounded bg-amber-600 text-white font-bold">{tr(lang, "تدوير", "Rotate")}</button>
            </div>
          </div>
        </div>
      )}

      {unlinkConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0d211b] border p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2 font-bold text-sm"><Unlink className="w-4 h-4 text-rose-500" /><span>{tr(lang, "تأكيد فك ربط النطاق", "Confirm Unlink Domain")}</span></div>
            <p className="text-xs">{tr(lang, `سيتم فك ربط "${unlinkConfirm.domain}" والعودة إلى النطاق الفرعي الافتراضي بأمان.`, `Detach "${unlinkConfirm.domain}" and fall back to your protected subdomain.`)}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setUnlinkConfirm(null)} className="px-3 py-1.5 rounded border font-bold">{tr(lang, "إلغاء", "Cancel")}</button>
              <button type="button" onClick={() => void handleUnlinkDomain(unlinkConfirm)} className="px-3 py-1.5 rounded bg-rose-600 text-white font-bold">{tr(lang, "فك الربط", "Unlink")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
