import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Check,
  Clock,
  Copy,
  Database,
  Download,
  HardDrive,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { Language } from "../../types/spmp.ts";
import { tr } from "../../utils/formatters.ts";

export interface PlatformBackupMeta {
  id: string;
  filename: string;
  kind: "DAILY" | "WEEKLY" | "MANUAL" | "PRE_RESTORE";
  status: "COMPLETED";
  note: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  expiresAt: string;
  remainingLabelAr: string;
  remainingLabelEn: string;
  isExpired: boolean;
  downloadedLocally: boolean;
  downloadedAt: string | null;
  createdBy: string;
}

interface BackupTelemetry {
  scheduleAr: string;
  scheduleEn: string;
  lastDailyAt: string;
  lastWeeklyAt: string;
  totalBytes: number;
  totalFiles: number;
  maxFiles: number;
  freeServerGb: number;
  totalServerGb: number;
  undownloadedCount: number;
  recommendedBackupId: string | null;
}

interface AdminBackupsRecoveryPanelProps {
  lang: Language;
  getBearerHeaders: () => Record<string, string>;
  onBackupRestored?: () => void;
}

function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

function formatUtcShort(iso: string): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const hh = String(d.getUTCHours()).padStart(2, "0");
    const min = String(d.getUTCMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
  } catch {
    return iso;
  }
}

export const AdminBackupsRecoveryPanel: React.FC<AdminBackupsRecoveryPanelProps> = ({
  lang,
  getBearerHeaders,
  onBackupRestored,
}) => {
  const { state, exportSnapshotJson, importSnapshotJson, showToast } = useSpmp();
  const [backups, setBackups] = useState<PlatformBackupMeta[]>([]);
  const [telemetry, setTelemetry] = useState<BackupTelemetry>({
    scheduleAr: "يومي + أسبوعي (الأحد)",
    scheduleEn: "Daily + Weekly (Sunday)",
    lastDailyAt: new Date().toISOString(),
    lastWeeklyAt: new Date().toISOString(),
    totalBytes: 959 * 1024,
    totalFiles: 3,
    maxFiles: 30,
    freeServerGb: 90.2,
    totalServerGb: 149,
    undownloadedCount: 2,
    recommendedBackupId: null,
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [backupKind, setBackupKind] = useState<"MANUAL" | "DAILY" | "WEEKLY">("MANUAL");
  const [backupNote, setBackupNote] = useState<string>("");
  const [copiedShaId, setCopiedShaId] = useState<string | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadBackups = useCallback(async () => {
    const headers = getBearerHeaders();
    if (!headers.Authorization) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/v1/admin/backups", {
        headers,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          backups?: PlatformBackupMeta[];
          telemetry?: BackupTelemetry;
        };
        if (Array.isArray(data.backups)) setBackups(data.backups);
        if (data.telemetry) setTelemetry(data.telemetry);
      }
    } catch {
      // Keep current rendered snapshot if offline
    } finally {
      setLoading(false);
    }
  }, [getBearerHeaders]);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  const handleCreateBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction("create");
    try {
      let clientParsed: Record<string, unknown> | null = null;
      try {
        clientParsed = JSON.parse(exportSnapshotJson()) as Record<string, unknown>;
      } catch {
        clientParsed = null;
      }
      const res = await fetch("/api/v1/admin/backups", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getBearerHeaders(),
        },
        body: JSON.stringify({
          kind: backupKind,
          note:
            backupNote.trim() ||
            tr(
              lang,
              `نسخة احتياطية شاملة للمنصة والمتاجر (${state.stores.length} متاجر)`,
              `Full platform & multi-store archive (${state.stores.length} stores)`
            ),
          clientStateSnapshot: clientParsed,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          backups?: PlatformBackupMeta[];
          telemetry?: BackupTelemetry;
        };
        if (Array.isArray(data.backups)) setBackups(data.backups);
        if (data.telemetry) setTelemetry(data.telemetry);
        setBackupNote("");
        showToast(
          "تم إنشاء أرشيف النسخة الاحتياطية والتحقق من بصمة SHA-256 بنجاح",
          "Created full database backup archive with verified SHA-256 digest"
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadLocal = async (backup: PlatformBackupMeta) => {
    setBusyAction(`dl-${backup.id}`);
    try {
      const res = await fetch(`/api/v1/admin/backups/${encodeURIComponent(backup.id)}/download`, {
        headers: getBearerHeaders(),
      });
      if (res.ok) {
        const text = await res.text();
        const blob = new Blob([text], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = backup.filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
        await loadBackups();
        showToast(
          `تم تنزيل الأرشيف محلياً وتوثيق الحفظ خارج الخادم: ${backup.filename}`,
          `Downloaded archive locally: ${backup.filename}`
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreBackup = async (backup: PlatformBackupMeta) => {
    setBusyAction(`rst-${backup.id}`);
    try {
      let currentClientState: Record<string, unknown> | null = null;
      try {
        currentClientState = JSON.parse(exportSnapshotJson()) as Record<string, unknown>;
      } catch {
        currentClientState = null;
      }
      const res = await fetch(`/api/v1/admin/backups/${encodeURIComponent(backup.id)}/restore`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getBearerHeaders(),
        },
        body: JSON.stringify({ currentClientState }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          backups?: PlatformBackupMeta[];
          telemetry?: BackupTelemetry;
          restoredClientState?: Record<string, unknown> | null;
        };
        if (data.restoredClientState) {
          importSnapshotJson(JSON.stringify(data.restoredClientState));
        }
        if (Array.isArray(data.backups)) setBackups(data.backups);
        if (data.telemetry) setTelemetry(data.telemetry);
        setConfirmRestoreId(null);
        onBackupRestored?.();
        showToast(
          "تم أخذ نسخة PRE_RESTORE تلقائياً واستعادة قاعدة البيانات بنجاح",
          "Auto-captured PRE_RESTORE snapshot and restored platform archive"
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePurgeExpired = async () => {
    setBusyAction("purge");
    try {
      const res = await fetch("/api/v1/admin/backups/purge-expired", {
        method: "POST",
        headers: getBearerHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          purgedCount?: number;
          backups?: PlatformBackupMeta[];
          telemetry?: BackupTelemetry;
        };
        if (Array.isArray(data.backups)) setBackups(data.backups);
        if (data.telemetry) setTelemetry(data.telemetry);
        showToast(
          `تم فحص وتنظيف النسخ المنتهية (7 أيام) — المحذوف: ${data.purgedCount ?? 0}`,
          `Purged ${data.purgedCount ?? 0} expired archive(s) older than 7 days`
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleLocalFileRestore = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const payloadToImport =
        parsed.clientStateSnapshot && typeof parsed.clientStateSnapshot === "object"
          ? JSON.stringify(parsed.clientStateSnapshot)
          : raw;
      const ok = importSnapshotJson(payloadToImport);
      if (ok) {
        showToast(
          `تم استيراد واستعادة ملف النسخة المحلية (${file.name}) بنجاح`,
          `Restored local backup archive (${file.name})`
        );
        onBackupRestored?.();
      } else {
        showToast(
          "تعذر قراءة بنية ملف النسخة الاحتياطية",
          "Backup archive schema did not match SPMP format"
        );
      }
    } catch {
      showToast("ملف JSON غير صالح", "Invalid JSON backup file");
    }
  };

  const recommendedBackup =
    backups.find((b) => b.id === telemetry.recommendedBackupId) || backups[0] || null;

  const labelKind = (kind: PlatformBackupMeta["kind"]) => {
    if (kind === "DAILY") return tr(lang, "يومي تلقائي", "DAILY AUTO");
    if (kind === "WEEKLY") return tr(lang, "أسبوعي شامل", "WEEKLY FULL");
    if (kind === "PRE_RESTORE") return tr(lang, "أمان PRE_RESTORE", "PRE_RESTORE");
    return tr(lang, "نسخة يدوية", "MANUAL");
  };

  return (
    <section className="space-y-5 text-xs">
      {/* 7-Day Off-Server Retention Reminder Banner */}
      <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.07] dark:bg-[#19160d] p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg border border-amber-500/40 bg-amber-500/10 flex items-center justify-center shrink-0 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-amber-50">
                {tr(
                  lang,
                  "تذكير الحفظ المحلي: نزّل نسختك الأسبوعية/الأخيرة قبل الحذف التلقائي بعد 7 أيام",
                  "Off-Server Retention Notice: Download your latest snapshot before automatic 7-day rotation"
                )}
              </h2>
              <span className="font-mono text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                · {telemetry.undownloadedCount}{" "}
                {tr(lang, "نسخة غير منزّلة محلياً", "not yet downloaded locally")}
              </span>
            </div>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              {tr(
                lang,
                "لحماية مساحة الخادم، يتم تشغيل النسخ التلقائي يومياً وأسبوعياً لبيانات المتاجر المعزولة وشجرة الحسابات (COA-6)، وتُحذف الأرشيفات الأقدم من 7 أيام تلقائياً. يرجى تنزيل نسخة محلية أسبوعياً على جهازك أو وحدة التخزين الخارجية.",
                "To protect server storage, automated daily and Sunday snapshots cover all isolated stores, OEM catalogs, and COA-6 ledgers, rotating archives older than 7 days. Download a local copy weekly."
              )}
            </p>
          </div>
        </div>

        {recommendedBackup && (
          <button
            type="button"
            disabled={busyAction === `dl-${recommendedBackup.id}`}
            onClick={() => void handleDownloadLocal(recommendedBackup)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl spmp-identity-btn font-bold whitespace-nowrap shrink-0 transition-colors"
          >
            <Download className="w-4 h-4" />
            <span>
              {tr(lang, "تنزيل النسخة الموصى بها الآن", "Download Recommended Snapshot")}
            </span>
          </button>
        )}
      </div>

      {/* 4 Telemetry Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span>{tr(lang, "الجدولة التلقائية", "Automated Schedule")}</span>
            <Clock className="w-4 h-4 spmp-identity-text" />
          </div>
          <p className="text-base font-bold text-slate-900 dark:text-white">
            {tr(lang, telemetry.scheduleAr, telemetry.scheduleEn)}
          </p>
          <p className="font-mono text-[11px] text-slate-500 tabular-nums" dir="ltr">
            {tr(lang, "آخر يومي:", "Last daily:")} {formatUtcShort(telemetry.lastDailyAt)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span>{tr(lang, "آخر نسخة أسبوعية", "Latest Weekly Archive")}</span>
            <Database className="w-4 h-4 spmp-identity-text" />
          </div>
          <p className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums" dir="ltr">
            {formatUtcShort(telemetry.lastWeeklyAt)}
          </p>
          <p className="text-[11px] text-slate-500">
            {tr(lang, "حذف تلقائي بعد 7 أيام", "Auto-rotates after 7 days")}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span>{tr(lang, "حجم النسخ المحفوظة", "Stored Archives Size")}</span>
            <Archive className="w-4 h-4 spmp-identity-text" />
          </div>
          <p className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {formatBytesHuman(telemetry.totalBytes)}
          </p>
          <p className="font-mono text-[11px] text-slate-500 tabular-nums">
            {telemetry.totalFiles} file(s) · max {telemetry.maxFiles}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span>{tr(lang, "المساحة الحرة على الخادم", "Server Free Storage")}</span>
            <HardDrive className="w-4 h-4 text-emerald-500" />
          </div>
          <p className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {telemetry.freeServerGb.toFixed(2)} GB
          </p>
          <p className="font-mono text-[11px] text-slate-500 tabular-nums">
            {tr(lang, "الإجمالي:", "Total:")} {telemetry.totalServerGb} GB
          </p>
        </div>
      </div>

      {/* Main Full Database Backup & Recovery Control Panel */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Database className="w-4 h-4 spmp-identity-text" />
              <span>
                {tr(
                  lang,
                  "النسخ الاحتياطي الكامل لقاعدة البيانات والتعافي",
                  "Full Database Backup & Disaster Recovery"
                )}
              </span>
            </h2>
            <p className="text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "إنشاء أرشيف موثق لقاعدة البيانات والمتاجر المعزولة والتحقق عبر SHA-256، مع أخذ نسخة أمان PRE_RESTORE تلقائياً قبل أي استعادة.",
                "Create SHA-256 verified platform & tenant archives with automatic PRE_RESTORE safety snapshotting prior to any rollback."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              onChange={(e) => void handleLocalFileRestore(e)}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 spmp-identity-border-hover font-semibold whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5 spmp-identity-text" />
              <span>{tr(lang, "استيراد نسخة محلية", "Import Local File")}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadBackups()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>{tr(lang, "تحديث", "Refresh")}</span>
            </button>
            <button
              type="button"
              disabled={busyAction === "purge"}
              onClick={() => void handlePurgeExpired()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-500/45 text-amber-700 dark:text-amber-300 font-semibold whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{tr(lang, "تنظيف المنتهي (7 أيام)", "Purge Expired (7d)")}</span>
            </button>
          </div>
        </div>

        {/* Create Snapshot Form */}
        <form
          onSubmit={(e) => void handleCreateBackup(e)}
          className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-1"
        >
          <div className="md:col-span-3">
            <select
              value={backupKind}
              onChange={(e) => setBackupKind(e.target.value as "MANUAL" | "DAILY" | "WEEKLY")}
              className="w-full px-3 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-semibold"
            >
              <option value="MANUAL">{tr(lang, "نسخة يدوية (MANUAL)", "Manual Snapshot (MANUAL)")}</option>
              <option value="DAILY">{tr(lang, "نسخة يومية كاملة (DAILY)", "Daily Full Archive (DAILY)")}</option>
              <option value="WEEKLY">{tr(lang, "نسخة أسبوعية شاملة (WEEKLY)", "Weekly Sovereign Archive (WEEKLY)")}</option>
            </select>
          </div>

          <div className="md:col-span-6">
            <input
              type="text"
              value={backupNote}
              onChange={(e) => setBackupNote(e.target.value)}
              placeholder={tr(
                lang,
                "ملاحظة اختيارية للنسخة (مثال: قبل تحديث أسعار الصرف أو ترحيل جرد المتاجر)",
                "Optional snapshot note (e.g. before Q1 FX update or fleet migration)"
              )}
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
            />
          </div>

          <div className="md:col-span-3">
            <button
              type="submit"
              disabled={busyAction === "create"}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0 transition-colors"
            >
              <Database className="w-4 h-4" />
              <span>
                {busyAction === "create"
                  ? tr(lang, "جارٍ الإنشاء...", "Creating...")
                  : tr(lang, "إنشاء نسخة احتياطية الآن", "Create Backup Now")}
              </span>
            </button>
          </div>
        </form>

        {/* Archives Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-start">
            <thead className="bg-slate-50 dark:bg-[#09101a] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-3.5 py-3 text-start">{tr(lang, "الأرشيف والنوع", "Archive & Type")}</th>
                <th className="px-3.5 py-3 text-start">{tr(lang, "الحجم وبصمة SHA-256", "Size & SHA-256")}</th>
                <th className="px-3.5 py-3 text-start">{tr(lang, "الإنشاء ومهلة الحذف (7 أيام)", "Created & 7-Day Window")}</th>
                <th className="px-3.5 py-3 text-start">{tr(lang, "التنزيل المحلي (خارج الخادم)", "Off-Server Local Copy")}</th>
                <th className="px-3.5 py-3 text-end">{tr(lang, "الإجراءات", "Actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {backups.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    {tr(lang, "لا توجد أرشيفات نسخ احتياطي حالياً.", "No backup archives recorded yet.")}
                  </td>
                </tr>
              ) : (
                backups.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                    <td className="px-3.5 py-3 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                        <span className="text-slate-700 dark:text-slate-200">{labelKind(b.kind)}</span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="font-mono text-emerald-600 dark:text-emerald-400">{b.status}</span>
                      </div>
                      <p className="font-mono text-xs font-bold text-slate-900 dark:text-white break-all" dir="ltr">
                        {b.filename}
                      </p>
                      <p className="text-[11px] text-slate-500">{b.note}</p>
                    </td>

                    <td className="px-3.5 py-3 space-y-1 font-mono tabular-nums">
                      <p className="font-bold text-slate-900 dark:text-white">
                        {formatBytesHuman(b.sizeBytes)}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(b.sha256);
                          setCopiedShaId(b.id);
                          setTimeout(() => setCopiedShaId(null), 1500);
                        }}
                        title={b.sha256}
                        className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-white"
                      >
                        <span dir="ltr">{b.sha256.slice(0, 14)}...</span>
                        {copiedShaId === b.id ? (
                          <Check className="w-3 h-3 text-emerald-500" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </td>

                    <td className="px-3.5 py-3 space-y-1 font-mono tabular-nums">
                      <p className="text-slate-800 dark:text-slate-200" dir="ltr">
                        {formatUtcShort(b.createdAt)}
                      </p>
                      <p className="text-[11px] text-amber-600 dark:text-amber-400">
                        {tr(lang, b.remainingLabelAr, b.remainingLabelEn)}
                      </p>
                    </td>

                    <td className="px-3.5 py-3">
                      {b.downloadedLocally ? (
                        <div className="space-y-0.5">
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            {tr(lang, "تم التنزيل محلياً", "Downloaded Locally")}
                          </span>
                          {b.downloadedAt && (
                            <p className="font-mono text-[11px] text-slate-500 tabular-nums" dir="ltr">
                              {formatUtcShort(b.downloadedAt)}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span className="font-semibold text-amber-700 dark:text-amber-400">
                          {tr(lang, "لم يتم التنزيل محلياً بعد", "Not downloaded locally yet")}
                        </span>
                      )}
                    </td>

                    <td className="px-3.5 py-3 text-end">
                      <div className="inline-flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={busyAction === `dl-${b.id}`}
                          onClick={() => void handleDownloadLocal(b)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{tr(lang, "تنزيل محلي", "Download")}</span>
                        </button>

                        {confirmRestoreId === b.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busyAction === `rst-${b.id}`}
                              onClick={() => void handleRestoreBackup(b)}
                              className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold whitespace-nowrap shrink-0"
                            >
                              {tr(lang, "تأكيد الاستعادة", "Confirm")}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRestoreId(null)}
                              className="px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 whitespace-nowrap shrink-0"
                            >
                              {tr(lang, "تراجع", "Cancel")}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRestoreId(b.id)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-500/50 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 font-semibold whitespace-nowrap shrink-0"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{tr(lang, "استعادة", "Restore")}</span>
                          </button>
                        )}
                      </div>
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
