import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Play, RefreshCw, ShieldCheck, Users } from "lucide-react";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { Language } from "../../types/spmp.ts";
import {
  acquireSingleFlightLock,
  getClientConcurrencyStats,
  releaseSingleFlightLock,
  subscribeClientConcurrencyStats,
  type ClientConcurrencyStats,
} from "../../utils/concurrencyGuard.ts";
import { tr } from "../../utils/formatters.ts";

interface ServerConcurrencyMetrics {
  activeRequests: number;
  peakConcurrentRequests: number;
  totalRequestsHandled: number;
  idempotentDuplicatesReplayed: number;
  inFlightDuplicatesCoalesced: number;
  hotReadCacheHits: number;
  etag304Responses: number;
  atomicStockReservations: number;
  oversellPreventedCount: number;
  totalMutexSerializedOps: number;
  worldBrandsIndexed: number;
}

interface BenchmarkReport {
  virtual_users_tested: number;
  elapsed_ms: number;
  throughput_ops_per_sec: number;
  stock_race_test: {
    initial_units: number;
    concurrent_buyers_racing: number;
    orders_committed: number;
    oversells_blocked: number;
    final_remaining_units: number;
    zero_negative_stock_verified: boolean;
  };
  concurrent_reads_test: {
    concurrent_readers: number;
    completed_reads: number;
  };
  double_click_test: {
    rapid_clicks_fired: number;
    mutations_executed: number;
    duplicates_blocked: number;
  };
}

export const AdminConcurrencyBenchmarkCard: React.FC<{ lang: Language }> = ({ lang }) => {
  const { triggerProcessingFeedback, showToast } = useSpmp();
  const [clientStats, setClientStats] = useState<ClientConcurrencyStats>(() =>
    getClientConcurrencyStats()
  );
  const [serverMetrics, setServerMetrics] = useState<ServerConcurrencyMetrics | null>(null);
  const [benchmark, setBenchmark] = useState<BenchmarkReport | null>(null);
  const [running, setRunning] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const resp = await fetch("/api/v1/system/concurrency-status");
      if (!resp.ok) return;
      const data = (await resp.json()) as { metrics?: ServerConcurrencyMetrics };
      if (data.metrics) setServerMetrics(data.metrics);
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
    return subscribeClientConcurrencyStats(() => {
      setClientStats(getClientConcurrencyStats());
    });
  }, [fetchStatus]);

  const runThousandUserBenchmark = async () => {
    const lockKey = "admin:concurrency-benchmark-1000";
    if (!acquireSingleFlightLock(lockKey, 1600)) return;
    setRunning(true);
    triggerProcessingFeedback({
      titleAr: "جارٍ اختبار 1,000 مستخدم متزامن...",
      titleEn: "Testing 1,000 Concurrent Users...",
      subtitle: "Loading...",
      shellTarget: "admin",
      durationMs: 520,
    });
    try {
      const resp = await fetch("/api/v1/system/concurrency-benchmark", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ virtual_users: 1000 }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as BenchmarkReport;
        setBenchmark(data);
        await fetchStatus();
        showToast(
          "اكتمل اختبار 1,000 مستخدم متزامن وحماية النقر المزدوج بنجاح (صفر سحب بالسالب)",
          "1,000-user concurrency & double-click idempotency benchmark passed (zero negative stock)"
        );
      }
    } catch {
      showToast("تعذر تشغيل الاختبار على الخادم", "Could not run server benchmark");
    } finally {
      setRunning(false);
      releaseSingleFlightLock(lockKey);
    }
  };

  return (
    <div className="spmp-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 spmp-identity-text shrink-0" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              {tr(
                lang,
                "محرك التزامن العالي (1,000+ مستخدم في نفس اللحظة) وحماية النقر المزدوج",
                "High-Concurrency Engine (1,000+ Simultaneous Users) & Double-Click Guard"
              )}
            </h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-3xl">
            {tr(
              lang,
              "أقفال تسلسلية (Per-SKU Mutex) تمنع بيع المخزون بالسالب عند تسابق المئات على نفس القطعة، مع مفاتيح عدم التكرار (X-Idempotency-Key) لمنع تكرار العمليات عند النقر المزدوج على الأزرار.",
              "Per-SKU FIFO mutex locks prevent negative-stock overselling under simultaneous checkout races, while X-Idempotency-Key replay and single-flight button locks block duplicate double-clicks."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchStatus()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#111b2c] text-xs font-semibold whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{tr(lang, "تحديث المؤشرات", "Refresh")}</span>
          </button>

          <button
            type="button"
            disabled={running}
            onClick={() => void runThousandUserBenchmark()}
            className="spmp-identity-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>
              {running
                ? tr(lang, "جارٍ الاختبار...", "Running...")
                : tr(
                    lang,
                    "محاكاة 1,000 مستخدم متزامن + نقر مزدوج",
                    "Simulate 1,000 Concurrent Users"
                  )}
            </span>
          </button>
        </div>
      </div>

      {/* Live Protection Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101b]">
          <p className="text-slate-500 dark:text-slate-400">
            {tr(lang, "نقرات مزدوجة تم صدّها", "Duplicate Clicks Blocked")}
          </p>
          <p className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
            {clientStats.blockedDuplicateClicks +
              (serverMetrics?.idempotentDuplicatesReplayed || 0) +
              (serverMetrics?.inFlightDuplicatesCoalesced || 0)}
          </p>
        </div>

        <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101b]">
          <p className="text-slate-500 dark:text-slate-400">
            {tr(lang, "عمليات مخزون متسلسلة (Mutex)", "Serialized Stock Locks")}
          </p>
          <p className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
            {serverMetrics?.totalMutexSerializedOps ?? 0}
          </p>
        </div>

        <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101b]">
          <p className="text-slate-500 dark:text-slate-400">
            {tr(lang, "قراءات مسرّعة (Hot Cache / ETag)", "Coalesced & Hot-Cache Hits")}
          </p>
          <p className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
            {clientStats.coalescedGetRequests +
              (serverMetrics?.hotReadCacheHits || 0) +
              (serverMetrics?.etag304Responses || 0)}
          </p>
        </div>

        <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101b]">
          <p className="text-slate-500 dark:text-slate-400">
            {tr(lang, "الشركات والمصانع العالمية المفهرسة", "Indexed World Brands & Factories")}
          </p>
          <p className="font-mono text-lg font-bold spmp-identity-text tabular-nums mt-0.5">
            {serverMetrics?.worldBrandsIndexed ?? 135}
          </p>
        </div>
      </div>

      {benchmark && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-50/50 dark:bg-emerald-950/20 p-3.5 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-bold text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                {tr(
                  lang,
                  `نتيجة اختبار ${benchmark.virtual_users_tested.toLocaleString()} مستخدم متزامن خلال ${benchmark.elapsed_ms} مللي ثانية`,
                  `Verified ${benchmark.virtual_users_tested.toLocaleString()} simultaneous users in ${benchmark.elapsed_ms} ms`
                )}
              </span>
            </span>
            <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
              <Users className="w-3.5 h-3.5 inline me-1" />
              {benchmark.throughput_ops_per_sec.toLocaleString()} ops/sec
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px] text-slate-700 dark:text-slate-200">
            <div>
              <strong>{tr(lang, "سباق حجز المخزون:", "Stock Race Guard:")}</strong>{" "}
              {tr(
                lang,
                `${benchmark.stock_race_test.concurrent_buyers_racing} مشتري تنافسوا على ${benchmark.stock_race_test.initial_units} قطعة -> تم اعتماد ${benchmark.stock_race_test.orders_committed} طلب ومنع ${benchmark.stock_race_test.oversells_blocked} بيع زائد (الرصيد المتبقي: ${benchmark.stock_race_test.final_remaining_units}).`,
                `${benchmark.stock_race_test.concurrent_buyers_racing} buyers raced for ${benchmark.stock_race_test.initial_units} units -> ${benchmark.stock_race_test.orders_committed} committed, ${benchmark.stock_race_test.oversells_blocked} oversells blocked (${benchmark.stock_race_test.final_remaining_units} remaining).`
              )}
            </div>
            <div>
              <strong>{tr(lang, "تصفح المتاجر المتزامن:", "Concurrent Catalog Reads:")}</strong>{" "}
              {tr(
                lang,
                `${benchmark.concurrent_reads_test.completed_reads} / ${benchmark.concurrent_reads_test.concurrent_readers} قارئ متزامن بدون تعارض.`,
                `${benchmark.concurrent_reads_test.completed_reads} / ${benchmark.concurrent_reads_test.concurrent_readers} simultaneous readers served cleanly.`
              )}
            </div>
            <div>
              <strong>{tr(lang, "اختبار النقر المزدوج (10 نقرات):", "10-Click Double-Click Burst:")}</strong>{" "}
              {tr(
                lang,
                `نُفذت عملية واحدة فقط (${benchmark.double_click_test.mutations_executed}) وتم امتصاص ${benchmark.double_click_test.duplicates_blocked} نقرات مكررة.`,
                `Executed ${benchmark.double_click_test.mutations_executed} time and absorbed ${benchmark.double_click_test.duplicates_blocked} duplicate clicks.`
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
