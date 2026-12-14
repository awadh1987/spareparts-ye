import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Ban,
  Building,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Landmark,
  Lock,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { LiveApiError, requestLiveJson } from "../../api/liveState.ts";
import { useSpmp } from "../../context/SpmpContext.tsx";
import type { Currency } from "../../types/spmp.ts";
import { formatMoney, tr } from "../../utils/formatters.ts";
import { RbacReadOnlyBanner } from "./RbacLockBadge.tsx";

type SubViewTab = "ias16_assets" | "ifrs16_leases";
type AssetCategory =
  | "EQUIPMENT"
  | "VEHICLE"
  | "WAREHOUSE_FIXTURE"
  | "IT_HARDWARE"
  | "GENERATOR"
  | "OTHER";

interface CostCenterOption {
  id: string;
  code: string;
  name_ar: string;
  name_en: string;
  is_active: boolean;
}

interface DepreciationRunRow {
  id: string;
  period_code: string;
  posting_date: string;
  depreciation_amount: string;
  accumulated_depreciation_after: string;
  net_book_value_after: string;
  journal_entry_id: string;
}

interface FixedAssetRow {
  id: string;
  asset_code: string;
  name_ar: string;
  name_en: string;
  asset_category: AssetCategory;
  acquisition_date: string;
  currency_code: Currency;
  acquisition_cost: string;
  salvage_value: string;
  depreciable_base: string;
  useful_life_months: number;
  monthly_depreciation: string;
  accumulated_depreciation: string;
  net_book_value: string;
  cost_center_id: string | null;
  cost_center_code: string | null;
  status: "ACTIVE" | "FULLY_DEPRECIATED" | "DISPOSED";
  disposed_at?: string | null;
  disposal_period?: string | null;
  disposal_proceeds?: string | null;
  disposal_gain_loss?: string | null;
  disposal_settlement_account_code?: string | null;
  disposal_journal_entry_id?: string | null;
  disposal_notes?: string | null;
  recent_runs: DepreciationRunRow[];
}

interface LeaseScheduleLine {
  id: string;
  installment_no: number;
  period_code: string;
  due_date: string;
  opening_liability: string;
  payment_amount: string;
  interest_amount: string;
  principal_amount: string;
  closing_liability: string;
  rou_amortization_amount: string;
  rou_nbv_after: string;
  status: "SCHEDULED" | "POSTED" | "CANCELLED";
  journal_entry_id: string | null;
}

interface LeaseContractRow {
  id: string;
  lease_code: string;
  name_ar: string;
  name_en: string;
  lessor_name: string;
  commencement_date: string;
  term_months: number;
  currency_code: Currency;
  monthly_payment: string;
  annual_discount_rate_pct: string;
  initial_direct_costs: string;
  initial_lease_liability: string;
  initial_rou_asset: string;
  remaining_lease_liability: string;
  rou_accumulated_amortization: string;
  rou_net_book_value: string;
  cost_center_code: string | null;
  status: "ACTIVE" | "COMPLETED" | "TERMINATED";
  remeasurement_count?: number;
  last_remeasured_at?: string | null;
  terminated_at?: string | null;
  termination_period?: string | null;
  termination_penalty?: string | null;
  termination_gain_loss?: string | null;
  schedule: LeaseScheduleLine[];
}

const ASSET_CATEGORIES: Array<{ value: AssetCategory; labelAr: string; labelEn: string }> = [
  { value: "EQUIPMENT", labelAr: "معدات ورافعات", labelEn: "Equipment & Forklifts" },
  { value: "VEHICLE", labelAr: "مركبات وتوصيل", labelEn: "Delivery Vehicles" },
  { value: "WAREHOUSE_FIXTURE", labelAr: "تجهيزات مستودعات", labelEn: "Warehouse Fixtures" },
  { value: "GENERATOR", labelAr: "مولدات طاقة", labelEn: "Power Generators" },
  { value: "IT_HARDWARE", labelAr: "أجهزة وأنظمة", labelEn: "IT Hardware" },
  { value: "OTHER", labelAr: "أصول أخرى", labelEn: "Other Assets" },
];

export const FixedAssetsAndLeasesView: React.FC = () => {
  const { lang, activeStore, canCurrentRole } = useSpmp();
  const canAccounting = canCurrentRole("manage_treasury_accounting");

  const [tab, setTab] = useState<SubViewTab>("ias16_assets");
  const [loading, setLoading] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [okMsg, setOkMsg] = useState<string>("");

  const [costCenters, setCostCenters] = useState<CostCenterOption[]>([]);
  const [assets, setAssets] = useState<FixedAssetRow[]>([]);
  const [leases, setLeases] = useState<LeaseContractRow[]>([]);
  const [expandedLeaseId, setExpandedLeaseId] = useState<string | null>(null);

  // IAS 16 batch depreciation period
  const [deprPeriod, setDeprPeriod] = useState<string>(() => new Date().toISOString().slice(0, 7));

  // New Fixed Asset form
  const [assetCode, setAssetCode] = useState<string>("");
  const [assetNameAr, setAssetNameAr] = useState<string>("");
  const [assetNameEn, setAssetNameEn] = useState<string>("");
  const [assetCategory, setAssetCategory] = useState<AssetCategory>("EQUIPMENT");
  const [acqDate, setAcqDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [acqCost, setAcqCost] = useState<string>("");
  const [salvageVal, setSalvageVal] = useState<string>("0");
  const [lifeMonths, setLifeMonths] = useState<string>("36");
  const [assetCurr, setAssetCurr] = useState<Currency>(activeStore.defaultCurrency);
  const [assetCcId, setAssetCcId] = useState<string>("");
  const [postAcqGl, setPostAcqGl] = useState<boolean>(false);

  // New Lease Contract form
  const [leaseCode, setLeaseCode] = useState<string>("");
  const [leaseNameAr, setLeaseNameAr] = useState<string>("");
  const [leaseNameEn, setLeaseNameEn] = useState<string>("");
  const [lessorName, setLessorName] = useState<string>("");
  const [leaseStartDate, setLeaseStartDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [leaseTermMonths, setLeaseTermMonths] = useState<string>("12");
  const [leaseMonthlyPmt, setLeaseMonthlyPmt] = useState<string>("");
  const [leaseRatePct, setLeaseRatePct] = useState<string>("12");
  const [leaseDirectCosts, setLeaseDirectCosts] = useState<string>("0");
  const [leaseCurr, setLeaseCurr] = useState<Currency>(activeStore.defaultCurrency);
  const [leaseCcId, setLeaseCcId] = useState<string>("");

  // Asset disposal state
  const [disposeTarget, setDisposeTarget] = useState<FixedAssetRow | null>(null);
  const [disposeDate, setDisposeDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [disposeProceeds, setDisposeProceeds] = useState<string>("0");
  const [disposeSettleAcct, setDisposeSettleAcct] = useState<string>("111111");
  const [disposeNotes, setDisposeNotes] = useState<string>("");

  // Lease remeasurement & termination state
  const [leaseActionMode, setLeaseActionMode] = useState<{
    leaseId: string;
    mode: "remeasure" | "terminate";
  } | null>(null);
  const [remeasureDate, setRemeasureDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [remeasurePmt, setRemeasurePmt] = useState<string>("");
  const [remeasureTerm, setRemeasureTerm] = useState<string>("");
  const [remeasureRate, setRemeasureRate] = useState<string>("12");
  const [remeasureNotes, setRemeasureNotes] = useState<string>("");

  const [termDate, setTermDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [termPenalty, setTermPenalty] = useState<string>("0");
  const [termSettleAcct, setTermSettleAcct] = useState<string>("214111");
  const [termNotes, setTermNotes] = useState<string>("");

  useEffect(() => {
    setAssetCurr(activeStore.defaultCurrency);
    setLeaseCurr(activeStore.defaultCurrency);
  }, [activeStore.defaultCurrency]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg("");
    const slugEnc = encodeURIComponent(activeStore.slug);
    try {
      const [assetRows, leaseRows, ccRows] = await Promise.all([
        requestLiveJson<FixedAssetRow[]>(
          `/api/v1/stores/${slugEnc}/erp/fixed-assets`,
          "GET",
          undefined,
          activeStore.slug
        ),
        requestLiveJson<LeaseContractRow[]>(
          `/api/v1/stores/${slugEnc}/erp/leases`,
          "GET",
          undefined,
          activeStore.slug
        ),
        requestLiveJson<CostCenterOption[]>(
          `/api/v1/stores/${slugEnc}/erp/cost-centers`,
          "GET",
          undefined,
          activeStore.slug
        ).catch(() => []),
      ]);
      setAssets(assetRows);
      setLeases(leaseRows);
      setCostCenters(ccRows);
      if (leaseRows.length > 0) {
        setExpandedLeaseId((prev) => prev || leaseRows[0].id);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof LiveApiError
          ? err.message
          : tr(lang, "تعذر تحميل بيانات الأصول وعقود الإيجار", "Failed to load fixed assets and leases")
      );
    } finally {
      setLoading(false);
    }
  }, [activeStore.slug, lang]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Client-side live straight-line preview
  const previewMonthlyDepr = useMemo(() => {
    const cost = Number(acqCost);
    const salvage = Number(salvageVal || 0);
    const life = Number(lifeMonths);
    if (!Number.isFinite(cost) || cost <= 0 || !Number.isFinite(life) || life < 1) return 0;
    const base = Math.max(0, cost - (Number.isFinite(salvage) ? salvage : 0));
    return Math.round((base / life) * 100) / 100;
  }, [acqCost, salvageVal, lifeMonths]);

  // Client-side live IFRS 16 PV & Month-1 preview
  const leasePreview = useMemo(() => {
    const pmt = Number(leaseMonthlyPmt);
    const n = Number(leaseTermMonths);
    const annual = Number(leaseRatePct || 0);
    const idc = Number(leaseDirectCosts || 0);
    if (!Number.isFinite(pmt) || pmt <= 0 || !Number.isFinite(n) || n < 1) {
      return null;
    }
    const r = Math.max(0, annual) / 100 / 12;
    const pv = r === 0 ? pmt * n : (pmt * (1 - Math.pow(1 + r, -n))) / r;
    const pvRound = Math.round(pv * 100) / 100;
    const rouRound = Math.round((pvRound + (Number.isFinite(idc) ? Math.max(0, idc) : 0)) * 100) / 100;
    const m1Interest = Math.round(pvRound * r * 100) / 100;
    const m1Principal = Math.round((pmt - m1Interest) * 100) / 100;
    const monthlyAmort = Math.round((rouRound / n) * 100) / 100;
    return { pv: pvRound, rou: rouRound, m1Interest, m1Principal, monthlyAmort };
  }, [leaseMonthlyPmt, leaseTermMonths, leaseRatePct, leaseDirectCosts]);

  const handleCreateAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAccounting || busy) return;
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const created = await requestLiveJson<FixedAssetRow>(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/erp/fixed-assets`,
        "POST",
        {
          asset_code: assetCode.trim().toUpperCase(),
          name_ar: assetNameAr.trim(),
          name_en: assetNameEn.trim(),
          asset_category: assetCategory,
          acquisition_date: acqDate,
          currency_code: assetCurr,
          acquisition_cost: acqCost,
          salvage_value: salvageVal || "0",
          useful_life_months: Number(lifeMonths),
          cost_center_id: assetCcId || null,
          post_acquisition_journal: postAcqGl,
        },
        activeStore.slug
      );
      setAssetCode("");
      setAssetNameAr("");
      setAssetNameEn("");
      setAcqCost("");
      setOkMsg(
        tr(
          lang,
          `تم تسجيل الأصل الثابت ${created.asset_code} بنجاح`,
          `Registered fixed asset ${created.asset_code}`
        )
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr(lang, "فشل تسجيل الأصل", "Failed to register fixed asset"));
    } finally {
      setBusy(false);
    }
  };

  const handleRunDepreciation = async () => {
    if (!canAccounting || busy || !deprPeriod) return;
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const res = await requestLiveJson<{
        posted_count: number;
        skipped_count: number;
        total_depreciation_amount: string;
      }>(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/erp/fixed-assets/depreciate?period=${encodeURIComponent(deprPeriod)}`,
        "POST",
        {},
        activeStore.slug
      );
      setOkMsg(
        tr(
          lang,
          `ترحيل إهلاك ${deprPeriod}: تم ترحيل ${res.posted_count} أصل (تجاوز ${res.skipped_count} مُرحّل مسبقاً) بإجمالي ${res.total_depreciation_amount}`,
          `Depreciation ${deprPeriod}: posted ${res.posted_count} asset(s), skipped ${res.skipped_count}, total ${res.total_depreciation_amount}`
        )
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr(lang, "فشل ترحيل الإهلاك", "Failed to run depreciation"));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateLease = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAccounting || busy) return;
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const created = await requestLiveJson<LeaseContractRow>(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/erp/leases`,
        "POST",
        {
          lease_code: leaseCode.trim().toUpperCase(),
          name_ar: leaseNameAr.trim(),
          name_en: leaseNameEn.trim(),
          lessor_name: lessorName.trim(),
          commencement_date: leaseStartDate,
          term_months: Number(leaseTermMonths),
          currency_code: leaseCurr,
          monthly_payment: leaseMonthlyPmt,
          annual_discount_rate_pct: leaseRatePct || "0",
          initial_direct_costs: leaseDirectCosts || "0",
          cost_center_id: leaseCcId || null,
        },
        activeStore.slug
      );
      setLeaseCode("");
      setLeaseNameAr("");
      setLeaseNameEn("");
      setLessorName("");
      setLeaseMonthlyPmt("");
      setExpandedLeaseId(created.id);
      setOkMsg(
        tr(
          lang,
          `تم إثبات عقد الإيجار ${created.lease_code} وفق IFRS 16 وإنشاء جدول ${created.term_months} شهراً`,
          `Recognized IFRS 16 lease ${created.lease_code} with ${created.term_months}-month schedule`
        )
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr(lang, "فشل إنشاء عقد الإيجار", "Failed to create lease contract"));
    } finally {
      setBusy(false);
    }
  };

  const handlePostLeasePeriod = async (leaseId: string, periodCode: string) => {
    if (!canAccounting || busy) return;
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const res = await requestLiveJson<{ lease_code: string; period: string; already_posted: boolean }>(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/erp/leases/${encodeURIComponent(leaseId)}/post-period?period=${encodeURIComponent(periodCode)}`,
        "POST",
        {},
        activeStore.slug
      );
      setOkMsg(
        res.already_posted
          ? tr(lang, `الفترة ${res.period} للعقد ${res.lease_code} مرحلة مسبقاً`, `Period ${res.period} already posted`)
          : tr(lang, `تم ترحيل قسط وإطفاء ${res.lease_code} (${res.period}) بنجاح`, `Posted IFRS 16 period ${res.period} for ${res.lease_code}`)
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr(lang, "فشل ترحيل قسط الإيجار", "Failed to post lease period"));
    } finally {
      setBusy(false);
    }
  };

  const openDisposeAsset = (asset: FixedAssetRow) => {
    setDisposeTarget(asset);
    setDisposeDate(new Date().toISOString().slice(0, 10));
    setDisposeProceeds("0");
    setDisposeSettleAcct("111111");
    setDisposeNotes("");
    setErrorMsg("");
    setOkMsg("");
  };

  const handleDisposeAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAccounting || busy || !disposeTarget) return;
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const res = await requestLiveJson<{
        asset_code: string;
        gain_loss_amount: string;
        disposal_period: string;
      }>(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/erp/fixed-assets/${encodeURIComponent(disposeTarget.id)}/dispose`,
        "POST",
        {
          disposal_date: disposeDate,
          proceeds_amount: disposeProceeds || "0",
          settlement_account_code: disposeSettleAcct,
          notes: disposeNotes.trim() || null,
        },
        activeStore.slug
      );
      setDisposeTarget(null);
      setOkMsg(
        tr(
          lang,
          `تم استبعاد الأصل ${res.asset_code} في ${res.disposal_period} (الربح/الخسارة: ${res.gain_loss_amount})`,
          `Disposed asset ${res.asset_code} in ${res.disposal_period} (Gain/Loss: ${res.gain_loss_amount})`
        )
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr(lang, "فشل استبعاد الأصل", "Failed to dispose fixed asset"));
    } finally {
      setBusy(false);
    }
  };

  const openLeaseAction = (lc: LeaseContractRow, mode: "remeasure" | "terminate") => {
    setExpandedLeaseId(lc.id);
    setLeaseActionMode({ leaseId: lc.id, mode });
    setErrorMsg("");
    setOkMsg("");
    if (mode === "remeasure") {
      const remainingCount = lc.schedule.filter((s) => s.status === "SCHEDULED").length || lc.term_months;
      setRemeasureDate(new Date().toISOString().slice(0, 10));
      setRemeasurePmt(lc.monthly_payment);
      setRemeasureTerm(String(remainingCount));
      setRemeasureRate(String(Number(lc.annual_discount_rate_pct)));
      setRemeasureNotes("");
    } else {
      setTermDate(new Date().toISOString().slice(0, 10));
      setTermPenalty("0");
      setTermSettleAcct("214111");
      setTermNotes("");
    }
  };

  const handleRemeasureLease = async (e: React.FormEvent, lc: LeaseContractRow) => {
    e.preventDefault();
    if (!canAccounting || busy) return;
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const res = await requestLiveJson<{
        lease_code: string;
        new_remaining_liability: string;
        liability_delta: string;
      }>(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/erp/leases/${encodeURIComponent(lc.id)}/remeasure`,
        "POST",
        {
          effective_date: remeasureDate,
          new_monthly_payment: remeasurePmt,
          new_remaining_term_months: Number(remeasureTerm),
          new_annual_discount_rate_pct: remeasureRate || "0",
          notes: remeasureNotes.trim() || null,
        },
        activeStore.slug
      );
      setLeaseActionMode(null);
      setOkMsg(
        tr(
          lang,
          `تمت إعادة قياس العقد ${res.lease_code}: الالتزام الجديد ${res.new_remaining_liability} (التغير ${res.liability_delta})`,
          `Remeasured lease ${res.lease_code}: new liability ${res.new_remaining_liability} (delta ${res.liability_delta})`
        )
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr(lang, "فشل إعادة قياس العقد", "Failed to remeasure lease"));
    } finally {
      setBusy(false);
    }
  };

  const handleTerminateLease = async (e: React.FormEvent, lc: LeaseContractRow) => {
    e.preventDefault();
    if (!canAccounting || busy) return;
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const res = await requestLiveJson<{
        lease_code: string;
        gain_loss_amount: string;
        cancelled_installments: number;
      }>(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/erp/leases/${encodeURIComponent(lc.id)}/terminate`,
        "POST",
        {
          termination_date: termDate,
          termination_penalty: termPenalty || "0",
          settlement_account_code: termSettleAcct,
          notes: termNotes.trim() || null,
        },
        activeStore.slug
      );
      setLeaseActionMode(null);
      setOkMsg(
        tr(
          lang,
          `تم إنهاء العقد ${res.lease_code} وإلغاء ${res.cancelled_installments} قسطاً (الربح/الخسارة: ${res.gain_loss_amount})`,
          `Terminated lease ${res.lease_code}, cancelled ${res.cancelled_installments} installments (Gain/Loss: ${res.gain_loss_amount})`
        )
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : tr(lang, "فشل إنهاء العقد", "Failed to terminate lease"));
    } finally {
      setBusy(false);
    }
  };

  const disposeGainLossPreview = useMemo(() => {
    if (!disposeTarget) return null;
    const proceeds = Number(disposeProceeds || 0);
    const nbv = Number(disposeTarget.net_book_value);
    if (!Number.isFinite(proceeds) || proceeds < 0) return null;
    return Math.round((proceeds - nbv) * 100) / 100;
  }, [disposeTarget, disposeProceeds]);

  const remeasurePreview = useMemo(() => {
    if (!leaseActionMode || leaseActionMode.mode !== "remeasure") return null;
    const lc = leases.find((x) => x.id === leaseActionMode.leaseId);
    const pmt = Number(remeasurePmt);
    const n = Number(remeasureTerm);
    const annual = Number(remeasureRate || 0);
    if (!lc || !Number.isFinite(pmt) || pmt <= 0 || !Number.isFinite(n) || n < 1) return null;
    const r = Math.max(0, annual) / 100 / 12;
    const newPv = r === 0 ? pmt * n : (pmt * (1 - Math.pow(1 + r, -n))) / r;
    const newPvRound = Math.round(newPv * 100) / 100;
    const delta = Math.round((newPvRound - Number(lc.remaining_lease_liability)) * 100) / 100;
    return { newPv: newPvRound, delta, currency: lc.currency_code };
  }, [leaseActionMode, leases, remeasurePmt, remeasureTerm, remeasureRate]);

  const assetKpis = useMemo(() => {
    const nonDisposed = assets.filter((a) => a.status !== "DISPOSED");
    const gross = nonDisposed.reduce((s, a) => s + Number(a.acquisition_cost), 0);
    const accum = nonDisposed.reduce((s, a) => s + Number(a.accumulated_depreciation), 0);
    const nbv = nonDisposed.reduce((s, a) => s + Number(a.net_book_value), 0);
    const activeCount = assets.filter((a) => a.status === "ACTIVE").length;
    return { gross, accum, nbv, activeCount };
  }, [assets]);

  const leaseKpis = useMemo(() => {
    const initRou = leases.reduce((s, l) => s + Number(l.initial_rou_asset), 0);
    const rouNbv = leases.reduce((s, l) => s + Number(l.rou_net_book_value), 0);
    const remLiab = leases.reduce((s, l) => s + Number(l.remaining_lease_liability), 0);
    const activeCount = leases.filter((l) => l.status === "ACTIVE").length;
    return { initRou, rouNbv, remLiab, activeCount };
  }, [leases]);

  const storeCurr = activeStore.defaultCurrency;

  return (
    <div className="space-y-6">
      <RbacReadOnlyBanner permission="manage_treasury_accounting" />

      {/* Header & Switcher */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-2">
              <Landmark className="w-5 h-5 text-emerald-600" />
              {tr(
                lang,
                "الأصول الثابتة (IAS 16) وعقود الإيجار التمويلية (IFRS 16)",
                "Fixed Assets (IAS 16) & Leases (IFRS 16)"
              )}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {tr(
                lang,
                "إدارة سجل الأصول والإهلاك الشهري بالقسط الثابت وإثبات أصول حق الاستخدام والتزامات الإيجار في الأستاذ العام.",
                "Manage PPE register, idempotent monthly straight-line depreciation, and IFRS 16 ROU assets & lease liability schedules."
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-xs font-semibold hover:bg-slate-50 dark:hover:bg-[#132b23]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            {tr(lang, "تحديث", "Refresh")}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] w-fit text-xs">
          <button
            type="button"
            onClick={() => setTab("ias16_assets")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors ${
              tab === "ias16_assets"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "الأصول الثابتة والإهلاك (IAS 16)", "Fixed Assets & Depreciation (IAS 16)")} ({assets.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("ifrs16_leases")}
            className={`px-3.5 py-1.5 rounded-md font-semibold transition-colors ${
              tab === "ifrs16_leases"
                ? "bg-white dark:bg-[#16332a] text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            {tr(lang, "عقود الإيجار وحق الاستخدام (IFRS 16)", "Leases & ROU Schedules (IFRS 16)")} ({leases.length})
          </button>
        </div>

        {errorMsg && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 dark:border-rose-900/60 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}
        {okMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-950/30 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            {okMsg}
          </div>
        )}
      </section>

      {tab === "ias16_assets" && (
        <div className="space-y-6">
          {/* IAS 16 KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
              <p className="text-[11px] font-semibold text-slate-500">
                {tr(lang, "التكلفة الدفترية الإجمالية", "Gross Acquisition Cost")}
              </p>
              <p className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-emerald-50">
                {formatMoney(assetKpis.gross, storeCurr)}
              </p>
            </div>
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
              <p className="text-[11px] font-semibold text-slate-500">
                {tr(lang, "مجمع الإهلاك المتراكم", "Accumulated Depreciation")}
              </p>
              <p className="mt-1 text-base font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                {formatMoney(assetKpis.accum, storeCurr)}
              </p>
            </div>
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
              <p className="text-[11px] font-semibold text-slate-500">
                {tr(lang, "صافي القيمة الدفترية (NBV)", "Net Book Value (NBV)")}
              </p>
              <p className="mt-1 text-base font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                {formatMoney(assetKpis.nbv, storeCurr)}
              </p>
            </div>
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
              <p className="text-[11px] font-semibold text-slate-500">
                {tr(lang, "الأصول النشطة", "Active Depreciable Assets")}
              </p>
              <p className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-emerald-50">
                {assetKpis.activeCount} / {assets.length}
              </p>
            </div>
          </div>

          {/* Monthly Depreciation Batch Bar */}
          <section className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-[#0e221c] p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div>
              <h2 className="font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-1.5">
                <CalendarClock className="w-4 h-4 text-emerald-600" />
                {tr(lang, "ترحيل الإهلاك الشهري (قسط ثابت IAS 16)", "Run Monthly Straight-Line Depreciation (IAS 16)")}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {tr(
                  lang,
                  "يترحّل قيد متوازن (611116 مدين / 121112 دائن) مع حماية ضد التكرار والتحقق من انفتاح الفترة.",
                  "Posts balanced GL entries (DR 611116 / CR 121112) idempotently after verifying an open accounting period."
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="month"
                value={deprPeriod}
                onChange={(e) => setDeprPeriod(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono tabular-nums"
              />
              <button
                type="button"
                disabled={!canAccounting || busy || !deprPeriod}
                onClick={() => void handleRunDepreciation()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
              >
                <Play className="w-3.5 h-3.5" />
                {tr(lang, "ترحيل إهلاك الشهر", "Post Monthly Depreciation")}
              </button>
            </div>
          </section>

          {/* Register Fixed Asset Form */}
          <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "تسجيل أصل ثابت جديد", "Register New Fixed Asset")}
              </h3>
              {!canAccounting && (
                <span className="inline-flex items-center gap-1 text-[11px] text-amber-600">
                  <Lock className="w-3.5 h-3.5" />
                  {tr(lang, "للقراءة فقط", "Read-only")}
                </span>
              )}
            </div>

            <form onSubmit={handleCreateAsset} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "رمز الأصل", "Asset Code")}</label>
                <input
                  type="text"
                  required
                  disabled={!canAccounting || busy}
                  value={assetCode}
                  onChange={(e) => setAssetCode(e.target.value)}
                  placeholder="FA-FORKLIFT-01"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono uppercase"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "الاسم بالعربية", "Arabic Name")}</label>
                <input
                  type="text"
                  required
                  disabled={!canAccounting || busy}
                  value={assetNameAr}
                  onChange={(e) => setAssetNameAr(e.target.value)}
                  placeholder="رافعة شوكية كهربائية"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "الاسم بالإنجليزية", "English Name")}</label>
                <input
                  type="text"
                  required
                  disabled={!canAccounting || busy}
                  value={assetNameEn}
                  onChange={(e) => setAssetNameEn(e.target.value)}
                  placeholder="Electric Forklift 3T"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "التصنيف", "Category")}</label>
                <select
                  disabled={!canAccounting || busy}
                  value={assetCategory}
                  onChange={(e) => setAssetCategory(e.target.value as AssetCategory)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
                >
                  {ASSET_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {tr(lang, c.labelAr, c.labelEn)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "تاريخ الاقتناء", "Acquisition Date")}</label>
                <input
                  type="date"
                  required
                  disabled={!canAccounting || busy}
                  value={acqDate}
                  onChange={(e) => setAcqDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block font-semibold mb-1">{tr(lang, "تكلفة الاقتناء", "Cost")}</label>
                  <input
                    type="number"
                    min={0.01}
                    step="0.01"
                    required
                    disabled={!canAccounting || busy}
                    value={acqCost}
                    onChange={(e) => setAcqCost(e.target.value)}
                    placeholder="1200000"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">{tr(lang, "العملة", "CCY")}</label>
                  <select
                    disabled={!canAccounting || busy}
                    value={assetCurr}
                    onChange={(e) => setAssetCurr(e.target.value as Currency)}
                    className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono"
                  >
                    <option value="YER">YER</option>
                    <option value="USD">USD</option>
                    <option value="SAR">SAR</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "القيمة التخريدية", "Salvage Value")}</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canAccounting || busy}
                  value={salvageVal}
                  onChange={(e) => setSalvageVal(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "العمر الإنتاجي (أشهر)", "Useful Life (Months)")}</label>
                <input
                  type="number"
                  min={1}
                  max={1200}
                  required
                  disabled={!canAccounting || busy}
                  value={lifeMonths}
                  onChange={(e) => setLifeMonths(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "مركز التكلفة (اختياري)", "Cost Center (Optional)")}</label>
                <select
                  disabled={!canAccounting || busy}
                  value={assetCcId}
                  onChange={(e) => setAssetCcId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
                >
                  <option value="">{tr(lang, "بدون مركز تكلفة", "None")}</option>
                  {costCenters
                    .filter((c) => c.is_active)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} — {tr(lang, c.name_ar, c.name_en)}
                      </option>
                    ))}
                </select>
              </div>
              <div className="sm:col-span-2 flex items-center gap-2 pt-5">
                <input
                  id="post-acq-gl"
                  type="checkbox"
                  disabled={!canAccounting || busy}
                  checked={postAcqGl}
                  onChange={(e) => setPostAcqGl(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <label htmlFor="post-acq-gl" className="font-medium text-slate-700 dark:text-slate-200">
                  {tr(
                    lang,
                    "ترحيل قيد رسملة الاقتناء (121111 مدين / 214111 دائن)",
                    "Post acquisition capitalization journal (DR 121111 / CR 214111)"
                  )}
                </label>
              </div>
              <div className="flex items-center justify-between sm:justify-end gap-3 pt-4">
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {tr(lang, "إهلاك شهري متوقع:", "Est. Monthly:")}{" "}
                  <strong>{formatMoney(previewMonthlyDepr, assetCurr)}</strong>
                </span>
                <button
                  type="submit"
                  disabled={!canAccounting || busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {tr(lang, "تسجيل الأصل", "Register Asset")}
                </button>
              </div>
            </form>
          </section>

          {/* Asset Disposal Modal / Inline Panel (IAS 16) */}
          {disposeTarget && (
            <section className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-[#1a1114] p-5 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-rose-900 dark:text-rose-200 flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-rose-600" />
                  {tr(lang, "استبعاد أصل ثابت (IAS 16):", "Dispose Fixed Asset (IAS 16):")}{" "}
                  <span className="font-mono">{disposeTarget.asset_code}</span> —{" "}
                  {tr(lang, disposeTarget.name_ar, disposeTarget.name_en)}
                </h3>
                <button
                  type="button"
                  onClick={() => setDisposeTarget(null)}
                  className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-[#214237] text-[11px] font-semibold"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
              </div>
              <form onSubmit={handleDisposeAsset} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold mb-1">{tr(lang, "تاريخ الاستبعاد", "Disposal Date")}</label>
                  <input
                    type="date"
                    required
                    disabled={busy}
                    value={disposeDate}
                    onChange={(e) => setDisposeDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "متحصلات البيع / الاستبعاد", "Disposal Proceeds")} ({disposeTarget.currency_code})
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    disabled={busy}
                    value={disposeProceeds}
                    onChange={(e) => setDisposeProceeds(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">{tr(lang, "حساب التحصيل", "Settlement Account")}</label>
                  <select
                    disabled={busy}
                    value={disposeSettleAcct}
                    onChange={(e) => setDisposeSettleAcct(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono"
                  >
                    <option value="111111">111111 — {tr(lang, "الصندوق النقدي الرئيسي", "Cash on hand")}</option>
                    <option value="111215">111215 — {tr(lang, "الحساب البنكي التجاري", "Corporate Bank Account")}</option>
                    <option value="111311">111311 — {tr(lang, "حساب التحصيل والمقاصة", "Payment Clearing")}</option>
                    <option value="214111">214111 — {tr(lang, "مقاصة مستحقات", "Accrued Settlement")}</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">{tr(lang, "ملاحظات", "Notes")}</label>
                  <input
                    type="text"
                    disabled={busy}
                    value={disposeNotes}
                    onChange={(e) => setDisposeNotes(e.target.value)}
                    placeholder={tr(lang, "سبب الاستبعاد أو البيع", "Sale / retirement reason")}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
                  />
                </div>
                <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="font-mono tabular-nums text-[11px] flex flex-wrap items-center gap-3">
                    <span>
                      {tr(lang, "صافي القيمة الدفترية (NBV):", "Carrying NBV:")}{" "}
                      <strong>{formatMoney(Number(disposeTarget.net_book_value), disposeTarget.currency_code)}</strong>
                    </span>
                    {disposeGainLossPreview !== null && (
                      <span
                        className={
                          disposeGainLossPreview >= 0
                            ? "text-emerald-700 dark:text-emerald-400 font-bold"
                            : "text-rose-700 dark:text-rose-400 font-bold"
                        }
                      >
                        {disposeGainLossPreview >= 0
                          ? tr(lang, "ربح الاستبعاد المتوقع (421115):", "Est. Gain (421115):")
                          : tr(lang, "خسارة الاستبعاد المتوقعة (611119):", "Est. Loss (611119):")}{" "}
                        {formatMoney(Math.abs(disposeGainLossPreview), disposeTarget.currency_code)}
                      </span>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={!canAccounting || busy}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-45 text-white font-semibold"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {tr(lang, "تأكيد الاستبعاد وترحيل القيد", "Confirm Disposal & Post GL")}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Fixed Assets Register Table */}
          <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="py-2.5 px-3 text-start">{tr(lang, "الأصل", "Asset")}</th>
                    <th className="py-2.5 px-3 text-start">{tr(lang, "تاريخ الاقتناء / العمر", "Acq. Date / Life")}</th>
                    <th className="py-2.5 px-3 text-end">{tr(lang, "التكلفة", "Cost")}</th>
                    <th className="py-2.5 px-3 text-end">{tr(lang, "الإهلاك الشهري", "Monthly")}</th>
                    <th className="py-2.5 px-3 text-end">{tr(lang, "مجمع الإهلاك", "Accum. Depr")}</th>
                    <th className="py-2.5 px-3 text-end">{tr(lang, "صافي القيمة (NBV)", "Net Book Value")}</th>
                    <th className="py-2.5 px-3 text-start">{tr(lang, "الحالة", "Status")}</th>
                    <th className="py-2.5 px-3 text-end">{tr(lang, "الإجراء", "Action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#152d25]">
                  {assets.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">
                        {tr(lang, "لا توجد أصول ثابتة مسجلة بعد.", "No fixed assets registered yet.")}
                      </td>
                    </tr>
                  ) : (
                    assets.map((a) => (
                      <tr key={a.id} className="hover:bg-slate-50/70 dark:hover:bg-[#0e221c]/60">
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900 dark:text-emerald-50">
                            <span className="font-mono text-emerald-700 dark:text-emerald-400 me-1.5">
                              {a.asset_code}
                            </span>
                            {tr(lang, a.name_ar, a.name_en)}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {a.asset_category}
                            {a.cost_center_code ? ` · CC: ${a.cost_center_code}` : ""}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          <div>{a.acquisition_date}</div>
                          <div className="text-[10px] text-slate-500">
                            {a.useful_life_months} {tr(lang, "شهر", "mo")} · {a.recent_runs.length}{" "}
                            {tr(lang, "قسط", "runs")}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                          {formatMoney(Number(a.acquisition_cost), a.currency_code)}
                        </td>
                        <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                          {formatMoney(Number(a.monthly_depreciation), a.currency_code)}
                        </td>
                        <td className="py-2.5 px-3 text-end font-mono tabular-nums text-amber-600 dark:text-amber-400">
                          {formatMoney(Number(a.accumulated_depreciation), a.currency_code)}
                        </td>
                        <td className="py-2.5 px-3 text-end font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
                          {formatMoney(Number(a.net_book_value), a.currency_code)}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              a.status === "DISPOSED"
                                ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                                : a.status === "FULLY_DEPRECIATED"
                                  ? "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                                  : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            }`}
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            {a.status}
                          </span>
                          {a.status === "DISPOSED" && a.disposed_at && (
                            <div className="text-[10px] font-mono tabular-nums text-slate-500 mt-0.5">
                              {a.disposed_at} · {tr(lang, "عائد", "Proc:")}{" "}
                              {a.disposal_proceeds} · G/L {a.disposal_gain_loss}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-end">
                          {a.status !== "DISPOSED" ? (
                            <button
                              type="button"
                              disabled={!canAccounting || busy}
                              onClick={() => openDisposeAsset(a)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40 disabled:opacity-40 text-[11px] font-semibold"
                            >
                              <Trash2 className="w-3 h-3" />
                              {tr(lang, "استبعاد", "Dispose")}
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {tab === "ifrs16_leases" && (
        <div className="space-y-6">
          {/* IFRS 16 KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
              <p className="text-[11px] font-semibold text-slate-500">
                {tr(lang, "أصول حق الاستخدام الأولية", "Initial ROU Assets")}
              </p>
              <p className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-emerald-50">
                {formatMoney(leaseKpis.initRou, storeCurr)}
              </p>
            </div>
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
              <p className="text-[11px] font-semibold text-slate-500">
                {tr(lang, "صافي قيمة حق الاستخدام", "Current ROU Net Book Value")}
              </p>
              <p className="mt-1 text-base font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                {formatMoney(leaseKpis.rouNbv, storeCurr)}
              </p>
            </div>
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
              <p className="text-[11px] font-semibold text-slate-500">
                {tr(lang, "التزامات الإيجار المتبقية", "Remaining Lease Liabilities")}
              </p>
              <p className="mt-1 text-base font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
                {formatMoney(leaseKpis.remLiab, storeCurr)}
              </p>
            </div>
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
              <p className="text-[11px] font-semibold text-slate-500">
                {tr(lang, "عقود الإيجار النشطة", "Active Lease Contracts")}
              </p>
              <p className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-emerald-50">
                {leaseKpis.activeCount} / {leases.length}
              </p>
            </div>
          </div>

          {/* Create Lease Contract Form */}
          <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-2">
              <Building className="w-4 h-4 text-emerald-600" />
              {tr(lang, "إثبات عقد إيجار تمويلي جديد (IFRS 16)", "Recognize New Lease Contract (IFRS 16)")}
            </h3>

            <form onSubmit={handleCreateLease} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "رمز العقد", "Lease Code")}</label>
                <input
                  type="text"
                  required
                  disabled={!canAccounting || busy}
                  value={leaseCode}
                  onChange={(e) => setLeaseCode(e.target.value)}
                  placeholder="LSE-WH-2026"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono uppercase"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "الاسم بالعربية", "Arabic Title")}</label>
                <input
                  type="text"
                  required
                  disabled={!canAccounting || busy}
                  value={leaseNameAr}
                  onChange={(e) => setLeaseNameAr(e.target.value)}
                  placeholder="عقد إيجار المستودع المركزي"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "الاسم بالإنجليزية", "English Title")}</label>
                <input
                  type="text"
                  required
                  disabled={!canAccounting || busy}
                  value={leaseNameEn}
                  onChange={(e) => setLeaseNameEn(e.target.value)}
                  placeholder="Central Warehouse Lease"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "المؤجر", "Lessor")}</label>
                <input
                  type="text"
                  required
                  disabled={!canAccounting || busy}
                  value={lessorName}
                  onChange={(e) => setLessorName(e.target.value)}
                  placeholder="Al-Amal Real Estate"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "تاريخ البدء", "Commencement Date")}</label>
                <input
                  type="date"
                  required
                  disabled={!canAccounting || busy}
                  value={leaseStartDate}
                  onChange={(e) => setLeaseStartDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "المدة (أشهر)", "Term (Months)")}</label>
                <input
                  type="number"
                  min={1}
                  max={600}
                  required
                  disabled={!canAccounting || busy}
                  value={leaseTermMonths}
                  onChange={(e) => setLeaseTermMonths(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block font-semibold mb-1">{tr(lang, "القسط الشهري", "Monthly Payment")}</label>
                  <input
                    type="number"
                    min={0.01}
                    step="0.01"
                    required
                    disabled={!canAccounting || busy}
                    value={leaseMonthlyPmt}
                    onChange={(e) => setLeaseMonthlyPmt(e.target.value)}
                    placeholder="1000"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">{tr(lang, "العملة", "CCY")}</label>
                  <select
                    disabled={!canAccounting || busy}
                    value={leaseCurr}
                    onChange={(e) => setLeaseCurr(e.target.value as Currency)}
                    className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono"
                  >
                    <option value="YER">YER</option>
                    <option value="USD">USD</option>
                    <option value="SAR">SAR</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "معدل الخصم السنوي %", "Annual Discount Rate %")}</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.0001"
                  disabled={!canAccounting || busy}
                  value={leaseRatePct}
                  onChange={(e) => setLeaseRatePct(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "تكاليف مباشرة أولية", "Initial Direct Costs")}</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canAccounting || busy}
                  value={leaseDirectCosts}
                  onChange={(e) => setLeaseDirectCosts(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{tr(lang, "مركز التكلفة", "Cost Center")}</label>
                <select
                  disabled={!canAccounting || busy}
                  value={leaseCcId}
                  onChange={(e) => setLeaseCcId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c]"
                >
                  <option value="">{tr(lang, "بدون مركز تكلفة", "None")}</option>
                  {costCenters
                    .filter((c) => c.is_active)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} — {tr(lang, c.name_ar, c.name_en)}
                      </option>
                    ))}
                </select>
              </div>
              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 pt-4">
                {leasePreview ? (
                  <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    PV: <strong>{formatMoney(leasePreview.pv, leaseCurr)}</strong> · ROU:{" "}
                    <strong>{formatMoney(leasePreview.rou, leaseCurr)}</strong> · M1 Int/Prin:{" "}
                    <strong>
                      {leasePreview.m1Interest.toFixed(2)} / {leasePreview.m1Principal.toFixed(2)}
                    </strong>
                  </div>
                ) : (
                  <span className="text-[11px] text-slate-400">
                    {tr(lang, "أدخل القسط والمدة لمعاينة القيمة الحالية", "Enter payment & term to preview PV")}
                  </span>
                )}
                <button
                  type="submit"
                  disabled={!canAccounting || busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {tr(lang, "إثبات العقد والجدول", "Recognize Lease")}
                </button>
              </div>
            </form>
          </section>

          {/* Lease Contracts & Amortization Schedules */}
          <div className="space-y-4">
            {leases.length === 0 ? (
              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-8 text-center text-xs text-slate-500">
                {tr(lang, "لا توجد عقود إيجار مسجلة بعد.", "No IFRS 16 lease contracts registered yet.")}
              </div>
            ) : (
              leases.map((lc) => {
                const isOpen = expandedLeaseId === lc.id;
                return (
                  <section
                    key={lc.id}
                    className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedLeaseId(isOpen ? null : lc.id)}
                      className="w-full px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-start hover:bg-slate-50/70 dark:hover:bg-[#0e221c]/60"
                    >
                      <div>
                        <div className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                          <span className="font-mono text-emerald-700 dark:text-emerald-400 me-2">
                            {lc.lease_code}
                          </span>
                          {tr(lang, lc.name_ar, lc.name_en)}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                          {lc.lessor_name} · {lc.commencement_date} · {lc.term_months}m @{" "}
                          {Number(lc.annual_discount_rate_pct).toFixed(2)}% · {lc.status}
                        </div>
                      </div>
                      <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
                        <div>
                          <span className="text-[10px] text-slate-500 block">
                            {tr(lang, "صافي حق الاستخدام", "ROU NBV")}
                          </span>
                          <strong className="text-emerald-600 dark:text-emerald-400">
                            {formatMoney(Number(lc.rou_net_book_value), lc.currency_code)}
                          </strong>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-500 block">
                            {tr(lang, "الالتزام المتبقي", "Rem. Liability")}
                          </span>
                          <strong className="text-rose-600 dark:text-rose-400">
                            {formatMoney(Number(lc.remaining_lease_liability), lc.currency_code)}
                          </strong>
                        </div>
                        {isOpen ? (
                          <ChevronUp className="w-4 h-4 text-slate-400" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                    </button>

                    {isOpen && (
                      <div className="border-t border-slate-200 dark:border-[#1c382f] overflow-x-auto">
                        {/* Lease Remeasurement / Termination Toolbar */}
                        {lc.status === "ACTIVE" ? (
                          <div className="px-5 py-3 bg-slate-50/70 dark:bg-[#0e221c]/70 border-b border-slate-200 dark:border-[#1c382f] space-y-3 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                                {lc.remeasurement_count && lc.remeasurement_count > 0
                                  ? tr(
                                      lang,
                                      `عدد مرات إعادة القياس: ${lc.remeasurement_count} (${lc.last_remeasured_at ?? ""})`,
                                      `Remeasurements: ${lc.remeasurement_count} (${lc.last_remeasured_at ?? ""})`
                                    )
                                  : tr(lang, "تعديلات العقد وفق IFRS 16", "IFRS 16 Lease Modifications")}
                              </span>
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={!canAccounting || busy}
                                  onClick={() => openLeaseAction(lc, "remeasure")}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-400 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300 dark:hover:bg-emerald-950/40 disabled:opacity-40 text-[11px] font-semibold"
                                >
                                  <SlidersHorizontal className="w-3 h-3" />
                                  {tr(lang, "إعادة قياس العقد", "Remeasure Lease")}
                                </button>
                                <button
                                  type="button"
                                  disabled={!canAccounting || busy}
                                  onClick={() => openLeaseAction(lc, "terminate")}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40 disabled:opacity-40 text-[11px] font-semibold"
                                >
                                  <Ban className="w-3 h-3" />
                                  {tr(lang, "إنهاء العقد", "Terminate Lease")}
                                </button>
                              </div>
                            </div>

                            {leaseActionMode?.leaseId === lc.id && leaseActionMode.mode === "remeasure" && (
                              <form
                                onSubmit={(e) => void handleRemeasureLease(e, lc)}
                                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-200 dark:border-[#1c382f]"
                              >
                                <div>
                                  <label className="block font-semibold mb-1">{tr(lang, "تاريخ السريان", "Effective Date")}</label>
                                  <input
                                    type="date"
                                    required
                                    disabled={busy}
                                    value={remeasureDate}
                                    onChange={(e) => setRemeasureDate(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono tabular-nums"
                                  />
                                </div>
                                <div>
                                  <label className="block font-semibold mb-1">{tr(lang, "القسط الجديد", "New Payment")}</label>
                                  <input
                                    type="number"
                                    min={0.01}
                                    step="0.01"
                                    required
                                    disabled={busy}
                                    value={remeasurePmt}
                                    onChange={(e) => setRemeasurePmt(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono tabular-nums"
                                  />
                                </div>
                                <div>
                                  <label className="block font-semibold mb-1">{tr(lang, "المدة المتبقية (أشهر)", "Remaining Months")}</label>
                                  <input
                                    type="number"
                                    min={1}
                                    max={600}
                                    required
                                    disabled={busy}
                                    value={remeasureTerm}
                                    onChange={(e) => setRemeasureTerm(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono tabular-nums"
                                  />
                                </div>
                                <div>
                                  <label className="block font-semibold mb-1">{tr(lang, "معدل الخصم %", "Discount Rate %")}</label>
                                  <input
                                    type="number"
                                    min={0}
                                    max={100}
                                    step="0.0001"
                                    required
                                    disabled={busy}
                                    value={remeasureRate}
                                    onChange={(e) => setRemeasureRate(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono tabular-nums"
                                  />
                                </div>
                                <div>
                                  <label className="block font-semibold mb-1">{tr(lang, "ملاحظات", "Notes")}</label>
                                  <input
                                    type="text"
                                    disabled={busy}
                                    value={remeasureNotes}
                                    onChange={(e) => setRemeasureNotes(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                                  />
                                </div>
                                <div className="sm:col-span-2 lg:col-span-5 flex flex-wrap items-center justify-between gap-2">
                                  <div className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                                    {remeasurePreview && (
                                      <>
                                        {tr(lang, "الالتزام الجديد:", "New Liability:")}{" "}
                                        <strong>{formatMoney(remeasurePreview.newPv, remeasurePreview.currency)}</strong> ·{" "}
                                        {tr(lang, "التغير:", "Delta:")}{" "}
                                        <strong>
                                          {remeasurePreview.delta >= 0 ? "+" : ""}
                                          {formatMoney(remeasurePreview.delta, remeasurePreview.currency)}
                                        </strong>
                                      </>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setLeaseActionMode(null)}
                                      className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-[#214237] text-[11px]"
                                    >
                                      {tr(lang, "إلغاء", "Cancel")}
                                    </button>
                                    <button
                                      type="submit"
                                      disabled={!canAccounting || busy}
                                      className="px-3 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-[11px] font-semibold"
                                    >
                                      {tr(lang, "اعتماد إعادة القياس", "Confirm Remeasurement")}
                                    </button>
                                  </div>
                                </div>
                              </form>
                            )}

                            {leaseActionMode?.leaseId === lc.id && leaseActionMode.mode === "terminate" && (
                              <form
                                onSubmit={(e) => void handleTerminateLease(e, lc)}
                                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2 border-t border-rose-200 dark:border-rose-900/50"
                              >
                                <div>
                                  <label className="block font-semibold mb-1">{tr(lang, "تاريخ الإنهاء", "Termination Date")}</label>
                                  <input
                                    type="date"
                                    required
                                    disabled={busy}
                                    value={termDate}
                                    onChange={(e) => setTermDate(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono tabular-nums"
                                  />
                                </div>
                                <div>
                                  <label className="block font-semibold mb-1">{tr(lang, "غرامة الإنهاء المبكر", "Termination Penalty")}</label>
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    required
                                    disabled={busy}
                                    value={termPenalty}
                                    onChange={(e) => setTermPenalty(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono tabular-nums"
                                  />
                                </div>
                                <div>
                                  <label className="block font-semibold mb-1">{tr(lang, "حساب تسوية الغرامة", "Penalty Account")}</label>
                                  <select
                                    disabled={busy}
                                    value={termSettleAcct}
                                    onChange={(e) => setTermSettleAcct(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] font-mono"
                                  >
                                    <option value="214111">214111 — {tr(lang, "مصروفات مستحقة", "Accrued Expenses")}</option>
                                    <option value="111111">111111 — {tr(lang, "الصندوق الرئيسي", "Cash on hand")}</option>
                                    <option value="111215">111215 — {tr(lang, "الحساب البنكي", "Bank Account")}</option>
                                  </select>
                                </div>
                                <div>
                                  <label className="block font-semibold mb-1">{tr(lang, "ملاحظات", "Notes")}</label>
                                  <input
                                    type="text"
                                    disabled={busy}
                                    value={termNotes}
                                    onChange={(e) => setTermNotes(e.target.value)}
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                                  />
                                </div>
                                <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-2">
                                  <div className="font-mono tabular-nums text-[11px]">
                                    {(() => {
                                      const gl =
                                        Math.round(
                                          (Number(lc.remaining_lease_liability) -
                                            Number(lc.rou_net_book_value) -
                                            Number(termPenalty || 0)) *
                                            100
                                        ) / 100;
                                      return (
                                        <span className={gl >= 0 ? "text-emerald-700 dark:text-emerald-400 font-bold" : "text-rose-700 dark:text-rose-400 font-bold"}>
                                          {gl >= 0
                                            ? tr(lang, "ربح إنهاء العقد المتوقع (421115):", "Est. Termination Gain (421115):")
                                            : tr(lang, "خسارة إنهاء العقد المتوقعة (611119):", "Est. Termination Loss (611119):")}{" "}
                                          {formatMoney(Math.abs(gl), lc.currency_code)}
                                        </span>
                                      );
                                    })()}
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setLeaseActionMode(null)}
                                      className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-[#214237] text-[11px]"
                                    >
                                      {tr(lang, "إلغاء", "Cancel")}
                                    </button>
                                    <button
                                      type="submit"
                                      disabled={!canAccounting || busy}
                                      className="px-3 py-1 rounded-md bg-rose-600 hover:bg-rose-700 disabled:opacity-45 text-white text-[11px] font-semibold"
                                    >
                                      {tr(lang, "تأكيد الإنهاء المبكر", "Confirm Early Termination")}
                                    </button>
                                  </div>
                                </div>
                              </form>
                            )}
                          </div>
                        ) : lc.status === "TERMINATED" ? (
                          <div className="px-5 py-2.5 bg-rose-50/50 dark:bg-rose-950/20 border-b border-rose-200 dark:border-rose-900/50 text-[11px] font-mono tabular-nums text-rose-800 dark:text-rose-300">
                            {tr(lang, "عقد منتهٍ في", "Terminated on")} {lc.terminated_at ?? lc.termination_period} ·{" "}
                            {tr(lang, "الغرامة:", "Penalty:")} {lc.termination_penalty ?? "0.00"} ·{" "}
                            {tr(lang, "الربح/الخسارة:", "Gain/Loss:")} {lc.termination_gain_loss ?? "0.00"}
                          </div>
                        ) : null}

                        <table className="w-full text-[11px]">
                          <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] text-slate-600 dark:text-slate-300">
                            <tr>
                              <th className="py-2 px-3 text-start"># / {tr(lang, "الفترة", "Period")}</th>
                              <th className="py-2 px-3 text-end">{tr(lang, "الرصيد الافتتاحي", "Opening Liab.")}</th>
                              <th className="py-2 px-3 text-end">{tr(lang, "القسط", "Payment")}</th>
                              <th className="py-2 px-3 text-end">{tr(lang, "الفائدة", "Interest")}</th>
                              <th className="py-2 px-3 text-end">{tr(lang, "الأصل المسدد", "Principal")}</th>
                              <th className="py-2 px-3 text-end">{tr(lang, "الرصيد الختامي", "Closing Liab.")}</th>
                              <th className="py-2 px-3 text-end">{tr(lang, "إطفاء ROU", "ROU Amort.")}</th>
                              <th className="py-2 px-3 text-end">{tr(lang, "ROU NBV", "ROU NBV")}</th>
                              <th className="py-2 px-3 text-end">{tr(lang, "الإجراء", "Action")}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#152d25] font-mono tabular-nums">
                            {lc.schedule.map((line, idx) => {
                              const prevPosted = idx === 0 || lc.schedule[idx - 1].status === "POSTED";
                              return (
                                <tr key={line.id}>
                                  <td className="py-2 px-3">
                                    #{line.installment_no} · {line.period_code}
                                  </td>
                                  <td className="py-2 px-3 text-end">{line.opening_liability}</td>
                                  <td className="py-2 px-3 text-end">{line.payment_amount}</td>
                                  <td className="py-2 px-3 text-end text-amber-600">{line.interest_amount}</td>
                                  <td className="py-2 px-3 text-end">{line.principal_amount}</td>
                                  <td className="py-2 px-3 text-end font-semibold">{line.closing_liability}</td>
                                  <td className="py-2 px-3 text-end">{line.rou_amortization_amount}</td>
                                  <td className="py-2 px-3 text-end">{line.rou_nbv_after}</td>
                                  <td className="py-2 px-3 text-end font-sans">
                                    {line.status === "POSTED" ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                                        <CheckCircle2 className="w-3 h-3" />
                                        {tr(lang, "مرحّل", "Posted")}
                                      </span>
                                    ) : line.status === "CANCELLED" ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                        <Ban className="w-3 h-3" />
                                        {tr(lang, "ملغى", "Cancelled")}
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={!canAccounting || busy || !prevPosted || lc.status !== "ACTIVE"}
                                        onClick={() => void handlePostLeasePeriod(lc.id, line.period_code)}
                                        className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-[10px] font-semibold"
                                      >
                                        {tr(lang, "ترحيل الشهر", "Post Period")}
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
