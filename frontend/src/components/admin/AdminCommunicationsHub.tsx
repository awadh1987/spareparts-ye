import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  Check,
  Mail,
  MessageSquare,
  Phone,
  RefreshCw,
  Send,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { Language } from "../../types/spmp.ts";
import { tr } from "../../utils/formatters.ts";

type CommChannel = "WHATSAPP" | "SMS" | "EMAIL" | "IN_APP";
type CommStatus = "SENT" | "DELIVERED" | "SIMULATED" | "FAILED";

interface PlatformCommConfig {
  whatsappEnabled: boolean;
  smsEnabled: boolean;
  emailSmtpEnabled: boolean;
  inAppAlertsEnabled: boolean;
  whatsappSender: string;
  whatsappPhoneId: string;
  whatsappTokenConfigured: boolean;
  whatsappTokenMask: string;
  smsSenderId: string;
  smsGatewayUrl: string;
  smsApiKeyConfigured: boolean;
  smsApiKeyMask: string;
  smtpSenderEmail: string;
  smtpHost: string;
  smtpPort: string;
  smtpPasswordConfigured: boolean;
  smtpPasswordMask: string;
  updatedAt: string;
}

interface OutboundCommLogEntry {
  id: string;
  scopeType: "PLATFORM" | "STORE";
  storeSlug: string;
  storeNameAr: string;
  channel: CommChannel;
  recipient: string;
  senderLabel: string;
  titleAr: string;
  titleEn: string;
  eventCode: string;
  status: CommStatus;
  createdAt: string;
}

interface CommStats {
  total: number;
  sent: number;
  delivered: number;
  simulated: number;
  failed: number;
}

interface AdminCommunicationsHubProps {
  lang: Language;
  getBearerHeaders: () => Record<string, string>;
}

export const AdminCommunicationsHub: React.FC<AdminCommunicationsHubProps> = ({
  lang,
  getBearerHeaders,
}) => {
  const { state, showToast } = useSpmp();

  const [config, setConfig] = useState<PlatformCommConfig>({
    whatsappEnabled: true,
    smsEnabled: true,
    emailSmtpEnabled: true,
    inAppAlertsEnabled: true,
    whatsappSender: "+967777120340",
    whatsappPhoneId: "895446843648333",
    whatsappTokenConfigured: false,
    whatsappTokenMask: "",
    smsSenderId: "SPMP-YE",
    smsGatewayUrl: "https://sms.gateway.spareparts-ye.online/v1/send",
    smsApiKeyConfigured: false,
    smsApiKeyMask: "",
    smtpSenderEmail: "noreply@spareparts-ye.online",
    smtpHost: "smtp.spareparts-ye.online",
    smtpPort: "587",
    smtpPasswordConfigured: false,
    smtpPasswordMask: "",
    updatedAt: new Date().toISOString(),
  });

  const [whatsappTokenInput, setWhatsappTokenInput] = useState("");
  const [smsApiKeyInput, setSmsApiKeyInput] = useState("");
  const [smtpPasswordInput, setSmtpPasswordInput] = useState("");

  const [logs, setLogs] = useState<OutboundCommLogEntry[]>([]);
  const [stats, setStats] = useState<CommStats>({
    total: 0,
    sent: 0,
    delivered: 0,
    simulated: 0,
    failed: 0,
  });

  const [testChannel, setTestChannel] = useState<CommChannel>("WHATSAPP");
  const [testRecipient, setTestRecipient] = useState<string>("");
  const [testMessage, setTestMessage] = useState<string>("");
  const [scopeFilter, setScopeFilter] = useState<string>("all");
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [savingConfig, setSavingConfig] = useState<boolean>(false);
  const [sendingTest, setSendingTest] = useState<boolean>(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const loadCommunications = useCallback(async () => {
    const headers = getBearerHeaders();
    if (!headers.Authorization) return;
    try {
      const res = await fetch("/api/v1/admin/communications", {
        headers,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          config?: PlatformCommConfig;
          logs?: OutboundCommLogEntry[];
          stats?: CommStats;
        };
        if (data.config) setConfig(data.config);
        if (Array.isArray(data.logs)) setLogs(data.logs);
        if (data.stats) setStats(data.stats);
      }
    } catch {
      // Keep current local state if offline
    }
  }, [getBearerHeaders]);

  useEffect(() => {
    void loadCommunications();
  }, [loadCommunications]);

  const handleSaveGateways = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      const res = await fetch("/api/v1/admin/communications/config", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...getBearerHeaders(),
        },
        body: JSON.stringify({
          ...config,
          whatsappAccessToken: whatsappTokenInput.trim() || undefined,
          smsApiKey: smsApiKeyInput.trim() || undefined,
          smtpPassword: smtpPasswordInput.trim() || undefined,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          config?: PlatformCommConfig;
          logs?: OutboundCommLogEntry[];
          stats?: CommStats;
        };
        if (data.config) setConfig(data.config);
        if (Array.isArray(data.logs)) setLogs(data.logs);
        if (data.stats) setStats(data.stats);
        setWhatsappTokenInput("");
        setSmsApiKeyInput("");
        setSmtpPasswordInput("");
        showToast(
          "تم حفظ إعدادات بوابات التواصل الرسمية للمنصة (WhatsApp · SMS · SMTP)",
          "Saved official platform communication gateway settings"
        );
      } else {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        showToast(
          err.detail || "تعذر حفظ إعدادات البوابة",
          err.detail || "Failed to save gateway configuration"
        );
      }
    } finally {
      setSavingConfig(false);
    }
  };

  const handleDispatchTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testRecipient.trim()) return;
    setSendingTest(true);
    try {
      const res = await fetch("/api/v1/admin/communications/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getBearerHeaders(),
        },
        body: JSON.stringify({
          channel: testChannel,
          recipient: testRecipient.trim(),
          message: testMessage.trim() || undefined,
          storeSlug: scopeFilter !== "all" && scopeFilter !== "platform" ? scopeFilter : "platform",
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          logs?: OutboundCommLogEntry[];
          stats?: CommStats;
        };
        if (Array.isArray(data.logs)) setLogs(data.logs);
        if (data.stats) setStats(data.stats);
        setTestMessage("");
        showToast(
          `تم إرسال رسالة الاختبار عبر ${testChannel} وتوثيقها في سجل المنصة العام`,
          `Dispatched ${testChannel} test message and logged event`
        );
      }
    } finally {
      setSendingTest(false);
    }
  };

  const handleRetryLog = async (logId: string) => {
    setRetryingId(logId);
    try {
      const res = await fetch(`/api/v1/admin/communications/logs/${encodeURIComponent(logId)}/retry`, {
        method: "POST",
        headers: getBearerHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          logs?: OutboundCommLogEntry[];
          stats?: CommStats;
        };
        if (Array.isArray(data.logs)) setLogs(data.logs);
        if (data.stats) setStats(data.stats);
        showToast(
          "تمت إعادة إرسال الإشعار بنجاح",
          "Re-dispatched outbound notification"
        );
      }
    } finally {
      setRetryingId(null);
    }
  };

  const filteredLogs = useMemo(() => {
    return logs.filter((entry) => {
      if (scopeFilter === "platform" && entry.scopeType !== "PLATFORM") return false;
      if (scopeFilter !== "all" && scopeFilter !== "platform" && entry.storeSlug !== scopeFilter) {
        return false;
      }
      if (channelFilter !== "all" && entry.channel !== channelFilter) return false;
      return true;
    });
  }, [logs, scopeFilter, channelFilter]);

  return (
    <section className="space-y-5 text-xs">
      {/* Panel 1: Official Platform Communication Gateways */}
      <form
        onSubmit={(e) => void handleSaveGateways(e)}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <MessageSquare className="w-4 h-4 spmp-identity-text" />
            <span>
              {tr(
                lang,
                "بوابات التواصل الرسمية لمنصة قطع الغيار SPMP (WhatsApp · SMS · Email)",
                "Official SPMP Platform Communication Gateways (WhatsApp · SMS · Email)"
              )}
            </span>
          </h2>
          <span className="font-mono text-[11px] text-slate-500 tabular-nums" dir="ltr">
            spareparts-ye.online
          </span>
        </div>

        {/* 4 Channel Activation Checkboxes */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] cursor-pointer font-semibold">
            <span className="inline-flex items-center gap-2">
              <Phone className="w-3.5 h-3.5 text-emerald-500" />
              <span>WhatsApp</span>
            </span>
            <input
              type="checkbox"
              checked={config.whatsappEnabled}
              onChange={(e) => setConfig({ ...config, whatsappEnabled: e.target.checked })}
              className="w-4 h-4 accent-emerald-600"
            />
          </label>

          <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] cursor-pointer font-semibold">
            <span className="inline-flex items-center gap-2">
              <MessageSquare className="w-3.5 h-3.5 text-sky-500" />
              <span>SMS</span>
            </span>
            <input
              type="checkbox"
              checked={config.smsEnabled}
              onChange={(e) => setConfig({ ...config, smsEnabled: e.target.checked })}
              className="w-4 h-4 accent-emerald-600"
            />
          </label>

          <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] cursor-pointer font-semibold">
            <span className="inline-flex items-center gap-2">
              <Mail className="w-3.5 h-3.5 text-amber-500" />
              <span>Email / SMTP</span>
            </span>
            <input
              type="checkbox"
              checked={config.emailSmtpEnabled}
              onChange={(e) => setConfig({ ...config, emailSmtpEnabled: e.target.checked })}
              className="w-4 h-4 accent-emerald-600"
            />
          </label>

          <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] cursor-pointer font-semibold">
            <span className="inline-flex items-center gap-2">
              <Bell className="w-3.5 h-3.5 text-emerald-500" />
              <span>In-App Alerts</span>
            </span>
            <input
              type="checkbox"
              checked={config.inAppAlertsEnabled}
              onChange={(e) => setConfig({ ...config, inAppAlertsEnabled: e.target.checked })}
              className="w-4 h-4 accent-emerald-600"
            />
          </label>
        </div>

        {/* 3 Gateway Credential Cards */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* WhatsApp Gateway */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-[#09101a] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-emerald-700 dark:text-emerald-400">
                {tr(lang, "واتساب المنصة (WhatsApp API)", "Platform WhatsApp API")}
              </h3>
              <span className="text-[11px] text-slate-500">
                {config.whatsappTokenConfigured
                  ? tr(lang, "مفتاح محفوظ", "Key Set")
                  : tr(lang, "وضع المحاكاة", "Sim Mode")}
              </span>
            </div>
            <input
              type="text"
              dir="ltr"
              value={config.whatsappSender}
              onChange={(e) => setConfig({ ...config, whatsappSender: e.target.value })}
              placeholder="+967777120340"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono"
            />
            <input
              type="text"
              dir="ltr"
              value={config.whatsappPhoneId}
              onChange={(e) => setConfig({ ...config, whatsappPhoneId: e.target.value })}
              placeholder="Phone Number ID"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono"
            />
            <input
              type="password"
              dir="ltr"
              value={whatsappTokenInput}
              onChange={(e) => setWhatsappTokenInput(e.target.value)}
              placeholder={
                config.whatsappTokenMask ||
                tr(lang, "رمز وصول WhatsApp Cloud API", "WhatsApp Cloud Access Token")
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono"
            />
          </div>

          {/* SMS Gateway */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-[#09101a] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sky-700 dark:text-sky-400">
                {tr(lang, "بوابة SMS للمنصة", "Platform SMS Gateway")}
              </h3>
              <span className="text-[11px] text-slate-500">
                {config.smsApiKeyConfigured
                  ? tr(lang, "مفتاح محفوظ", "Key Set")
                  : tr(lang, "وضع المحاكاة", "Sim Mode")}
              </span>
            </div>
            <input
              type="text"
              dir="ltr"
              value={config.smsSenderId}
              onChange={(e) => setConfig({ ...config, smsSenderId: e.target.value })}
              placeholder="SPMP-YE"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono"
            />
            <input
              type="url"
              dir="ltr"
              value={config.smsGatewayUrl}
              onChange={(e) => setConfig({ ...config, smsGatewayUrl: e.target.value })}
              placeholder="https://sms.provider.example/send"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono"
            />
            <input
              type="password"
              dir="ltr"
              value={smsApiKeyInput}
              onChange={(e) => setSmsApiKeyInput(e.target.value)}
              placeholder={config.smsApiKeyMask || "SMS API Key"}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono"
            />
          </div>

          {/* Email & SMTP Gateway */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-[#09101a] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-amber-700 dark:text-amber-400">
                {tr(lang, "بريد و SMTP المنصة", "Platform Email & SMTP")}
              </h3>
              <span className="text-[11px] text-slate-500">
                {config.smtpPasswordConfigured
                  ? tr(lang, "مفتاح محفوظ", "Key Set")
                  : tr(lang, "وضع المحاكاة", "Sim Mode")}
              </span>
            </div>
            <input
              type="email"
              dir="ltr"
              value={config.smtpSenderEmail}
              onChange={(e) => setConfig({ ...config, smtpSenderEmail: e.target.value })}
              placeholder="noreply@spareparts-ye.online"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                dir="ltr"
                value={config.smtpHost}
                onChange={(e) => setConfig({ ...config, smtpHost: e.target.value })}
                placeholder="SMTP Host"
                className="sm:col-span-2 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono"
              />
              <input
                type="text"
                dir="ltr"
                value={config.smtpPort}
                onChange={(e) => setConfig({ ...config, smtpPort: e.target.value })}
                placeholder="587"
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono text-center"
              />
            </div>
            <input
              type="password"
              dir="ltr"
              value={smtpPasswordInput}
              onChange={(e) => setSmtpPasswordInput(e.target.value)}
              placeholder={config.smtpPasswordMask || "SMTP Password"}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] font-mono"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingConfig}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0 transition-colors"
          >
            <Check className="w-4 h-4" />
            <span>
              {savingConfig
                ? tr(lang, "جارٍ الحفظ...", "Saving...")
                : tr(lang, "حفظ إعدادات بوابات المنصة", "Save Platform Gateways")}
            </span>
          </button>
        </div>
      </form>

      {/* Panel 2: Live Dispatch Tester & Global Outbound Communications Log */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Send className="w-4 h-4 spmp-identity-text" />
            <span>
              {tr(
                lang,
                "اختبار إرسال المنصة + سجل الإرسال العام",
                "Platform Dispatch Test & Global Outbound Logs"
              )}
            </span>
          </h2>
          <button
            type="button"
            onClick={() => void loadCommunications()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{tr(lang, "تحديث السجل", "Refresh Log")}</span>
          </button>
        </div>

        {/* Live Test Sender Form */}
        <form
          onSubmit={(e) => void handleDispatchTest(e)}
          className="grid grid-cols-1 md:grid-cols-12 gap-3"
        >
          <div className="md:col-span-2">
            <select
              value={testChannel}
              onChange={(e) => setTestChannel(e.target.value as CommChannel)}
              className="w-full px-3 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-semibold"
            >
              <option value="WHATSAPP">WhatsApp</option>
              <option value="SMS">SMS</option>
              <option value="EMAIL">Email / SMTP</option>
              <option value="IN_APP">In-App Alert</option>
            </select>
          </div>

          <div className="md:col-span-4">
            <input
              type="text"
              required
              dir="ltr"
              value={testRecipient}
              onChange={(e) => setTestRecipient(e.target.value)}
              placeholder={tr(
                lang,
                "جهة الاختبار (+96777... أو بريد إلكتروني)",
                "Test recipient (+96777... or email)"
              )}
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
            />
          </div>

          <div className="md:col-span-4">
            <input
              type="text"
              value={testMessage}
              onChange={(e) => setTestMessage(e.target.value)}
              placeholder={tr(
                lang,
                "نص رسالة الاختبار (اختياري)",
                "Optional test message text"
              )}
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
            />
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={sendingTest}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{tr(lang, "إرسال اختبار", "Send Test")}</span>
            </button>
          </div>
        </form>

        {/* Scope / Channel Filters & Telemetry Totals */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-semibold"
            >
              <option value="all">{tr(lang, "كل النطاقات والمتاجر", "All Scopes & Stores")}</option>
              <option value="platform">{tr(lang, "المنصة المركزية فقط", "Platform Core Only")}</option>
              {state.stores.map((st) => (
                <option key={st.id} value={st.slug}>
                  {tr(lang, st.nameAr, st.nameEn)} ({st.slug})
                </option>
              ))}
            </select>

            <select
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-semibold"
            >
              <option value="all">{tr(lang, "كل القنوات", "All Channels")}</option>
              <option value="WHATSAPP">WhatsApp</option>
              <option value="SMS">SMS</option>
              <option value="EMAIL">Email</option>
              <option value="IN_APP">In-App</option>
            </select>
          </div>

          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            Total: <strong className="text-slate-900 dark:text-white">{stats.total}</strong> · Sent:{" "}
            <strong className="text-emerald-600 dark:text-emerald-400">{stats.sent}</strong> · Delivered:{" "}
            <strong className="text-sky-600 dark:text-sky-400">{stats.delivered}</strong> · Sim:{" "}
            <strong>{stats.simulated}</strong> · Failed:{" "}
            <strong className="text-rose-600 dark:text-rose-400">{stats.failed}</strong>
          </div>
        </div>

        {/* Outbound Logs Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-start">
            <thead className="bg-slate-50 dark:bg-[#09101a] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-3.5 py-3 text-start">{tr(lang, "النطاق والمتجر", "Scope & Store")}</th>
                <th className="px-3.5 py-3 text-start">{tr(lang, "القناة والمستلم", "Channel & Recipient")}</th>
                <th className="px-3.5 py-3 text-start">{tr(lang, "العنوان والحالة", "Subject & Status")}</th>
                <th className="px-3.5 py-3 text-end">{tr(lang, "تحكم", "Control")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                    {tr(lang, "لا توجد سجلات إرسال مطابقة للفلتر.", "No communication logs match this filter.")}
                  </td>
                </tr>
              ) : (
                filteredLogs.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                    <td className="px-3.5 py-3 space-y-0.5">
                      <p className="font-mono text-[11px] font-bold text-slate-800 dark:text-slate-200">
                        {entry.scopeType === "PLATFORM" ? "PLATFORM" : "TENANT"}
                      </p>
                      <p className="font-mono text-[11px] spmp-identity-text" dir="ltr">
                        {entry.storeSlug}/
                      </p>
                    </td>

                    <td className="px-3.5 py-3 space-y-0.5">
                      <p className="font-mono font-bold text-slate-900 dark:text-white" dir="ltr">
                        {entry.channel} → {entry.recipient}
                      </p>
                      <p className="text-[11px] text-slate-500">{entry.senderLabel}</p>
                    </td>

                    <td className="px-3.5 py-3 space-y-0.5">
                      <p className="font-bold text-slate-900 dark:text-white">
                        {tr(lang, entry.titleAr, entry.titleEn)}
                      </p>
                      <p className="font-mono text-[11px]">
                        <span
                          className={
                            entry.status === "FAILED"
                              ? "text-rose-600 dark:text-rose-400 font-bold"
                              : entry.status === "DELIVERED"
                                ? "text-emerald-600 dark:text-emerald-400 font-bold"
                                : "text-sky-600 dark:text-sky-400 font-bold"
                          }
                        >
                          {entry.status}
                        </span>{" "}
                        <span className="text-slate-400">·</span>{" "}
                        <span className="text-slate-500">{entry.eventCode}</span>
                      </p>
                    </td>

                    <td className="px-3.5 py-3 text-end">
                      {entry.channel === "IN_APP" ? (
                        <span className="font-mono text-[11px] text-slate-500">IN_APP</span>
                      ) : (
                        <button
                          type="button"
                          disabled={retryingId === entry.id}
                          onClick={() => void handleRetryLog(entry.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 spmp-identity-border-hover font-semibold whitespace-nowrap shrink-0"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${retryingId === entry.id ? "animate-spin" : ""}`}
                          />
                          <span>{tr(lang, "إعادة", "Retry")}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
