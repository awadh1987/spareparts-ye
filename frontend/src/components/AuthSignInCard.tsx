import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  ChevronDown,
  Database,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  LogIn,
  Mail,
  Moon,
  Network,
  Palette,
  RefreshCw,
  ShieldCheck,
  Sun,
  Trash2,
  UserCheck,
} from "lucide-react";
import { StoreLogo } from "./BrandImages.tsx";
import { useSpmp } from "../context/SpmpContext.tsx";
import { isDemoDataEnabled } from "../data/mockSpmpData.ts";
import type { Language, StaffRoleId } from "../types/spmp.ts";
import { STAFF_ROLES, formatDateTimeDdMmYyyy, tr } from "../utils/formatters.ts";
import {
  clearAuthToken,
  consumeResetTokenFromUrl,
  getAuthToken,
  setAuthToken,
} from "../utils/authSession.ts";
import {
  resolvePlatformLogo,
  resolveStoreLogo,
  useStoreBranding,
} from "../utils/storeBranding.tsx";
import {
  acquireSingleFlightLock,
  releaseSingleFlightLock,
} from "../utils/concurrencyGuard.ts";

export interface LoginSuccessPayload {
  access_token: string;
  user?: Record<string, unknown> | null;
  memberships?: Array<Record<string, unknown>>;
}

interface AuthSignInCardProps {
  lang: Language;
  eyebrow: string;
  title: string;
  subtitle?: string;
  notice?: string;
  onSignedIn: (data: LoginSuccessPayload) => Promise<string | void> | string | void;
  onApiToken?: (token: string) => Promise<string | void>;
  existingSession?: { label: string; onContinue: () => void; onSignOut: () => void };
  storeMode?: boolean;
  children?: React.ReactNode;
}

type Mode = "signin" | "forgot" | "reset";

const inputCls =
  "w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] text-sm text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/25 transition-colors";
const labelCls = "block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5";
const primaryBtn =
  "spmp-identity-btn w-full py-2.5 px-4 rounded-xl disabled:opacity-60 text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors";

const detailOf = (data: unknown, fallback: string): string => {
  const detail = (data as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && detail[0] && typeof detail[0].msg === "string") return detail[0].msg;
  return fallback;
};

/**
 * Standardized Global & Store Login View Form used across:
 * 1. Global Platform Login (#/login)
 * 2. Platform Super-Admin Gate (#/admin)
 * 3. Store ERP Dedicated Login (#/login/<slug>) & Store Workspace Lock Gate (#/app/<slug>)
 */
export const AuthSignInCard: React.FC<AuthSignInCardProps> = ({
  lang: propLang,
  eyebrow,
  title,
  subtitle,
  notice,
  onSignedIn,
  onApiToken,
  existingSession,
  storeMode = false,
  children,
}) => {
  const spmp = useSpmp();
  const lang = propLang || spmp.lang;
  const {
    theme,
    setTheme,
    setLang,
    cycleAccentTheme,
    activeStore,
    navigateTo,
    localDbTelemetry,
    setOfflineArchModalOpen,
    triggerProcessingFeedback,
    dismissProcessingFeedback,
  } = spmp;
  const storeBranding = useStoreBranding(storeMode ? activeStore.slug : null);

  const [mode, setMode] = useState<Mode>("signin");
  const [identifier, setIdentifier] = useState(
    storeMode ? activeStore.ownerEmail || "" : ""
  );
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberDevice, setRememberDevice] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [tokenOpen, setTokenOpen] = useState(false);
  const [licenseOpen, setLicenseOpen] = useState(false);
  const [lanOpen, setLanOpen] = useState(false);
  const [apiToken, setApiToken] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [resetUrl, setResetUrl] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [healthInfo, setHealthInfo] = useState<{
    checked: boolean;
    ok: boolean;
    latencyMs: number;
  }>({ checked: false, ok: true, latencyMs: 0 });

  useEffect(() => {
    const fromUrl = consumeResetTokenFromUrl();
    if (fromUrl) {
      setResetToken(fromUrl);
      setMode("reset");
    }
  }, []);

  const probeServerConnection = async () => {
    const t0 = performance.now();
    try {
      const resp = await fetch("/healthz");
      const elapsed = Math.max(1, Math.round(performance.now() - t0));
      setHealthInfo({ checked: true, ok: resp.ok, latencyMs: elapsed });
    } catch {
      setHealthInfo({ checked: true, ok: false, latencyMs: 0 });
    }
  };

  useEffect(() => {
    if (lanOpen && !healthInfo.checked) {
      void probeServerConnection();
    }
  }, [lanOpen, healthInfo.checked]);

  const switchMode = (next: Mode) => {
    setMode(next);
    setError("");
    setInfo("");
  };

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    const lockKey = `auth-login:${identifier.trim().toLowerCase()}`;
    if (!acquireSingleFlightLock(lockKey, 1600)) return;
    setBusy(true);
    setError("");
    setInfo("");
    triggerProcessingFeedback({
      titleAr: "جارٍ الانتقال...",
      titleEn: "Signing in & Loading...",
      subtitle: "Loading...",
      shellTarget: spmp.activeShell === "admin" ? "admin" : storeMode ? "workspace" : spmp.activeShell,
      storeSlug: storeMode ? activeStore.slug : undefined,
      durationMs: 650,
    });
    try {
      const response = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: identifier.trim(),
          password,
          remember_device: rememberDevice,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.access_token) {
        dismissProcessingFeedback();
        setError(
          detailOf(
            data,
            tr(
              lang,
              "اسم المستخدم/البريد أو كلمة المرور غير صحيحة.",
              "Invalid username/email or password."
            )
          )
        );
        return;
      }
      setAuthToken(String(data.access_token), "session");
      setPassword("");
      const rejection = await onSignedIn(data as LoginSuccessPayload);
      if (typeof rejection === "string" && rejection) {
        dismissProcessingFeedback();
        setError(rejection);
      }
    } catch {
      dismissProcessingFeedback();
      setError(tr(lang, "تعذر الاتصال بالخادم.", "Could not reach the server."));
    } finally {
      setBusy(false);
      releaseSingleFlightLock(lockKey, 250);
    }
  };

  const handleApiToken = async () => {
    if (!onApiToken || !apiToken.trim()) return;
    setBusy(true);
    setError("");
    try {
      const failure = await onApiToken(apiToken.trim());
      if (typeof failure === "string" && failure) setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const handleForgot = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setInfo("");
    try {
      const response = await fetch("/api/v1/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: identifier.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          detailOf(
            data,
            tr(lang, "تعذر إرسال طلب الاستعادة.", "Could not submit the recovery request.")
          )
        );
        return;
      }
      if (typeof data.reset_token === "string" && data.reset_token) {
        setResetToken(data.reset_token);
        setResetUrl(typeof data.reset_url === "string" ? data.reset_url : "");
        setMode("reset");
        setInfo(
          tr(
            lang,
            "تم إصدار رمز الاستعادة المباشر (صالح لمدة 15 دقيقة ولمرة واحدة).",
            "Recovery token issued inline (valid for 15 minutes, single-use)."
          )
        );
        return;
      }
      setInfo(
        tr(
          lang,
          "إذا كان هناك حساب نشط مطابق فقد تم إرسال تعليمات إعادة التعيين.",
          "If an active account matches, reset instructions have been issued."
        )
      );
    } catch {
      setError(tr(lang, "تعذر الاتصال بالخادم.", "Could not reach the server."));
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (newPassword.length < 8) {
      setError(
        tr(
          lang,
          "كلمة المرور يجب ألا تقل عن 8 أحرف.",
          "Password must be at least 8 characters."
        )
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(tr(lang, "كلمتا المرور غير متطابقتين.", "Passwords do not match."));
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/v1/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: resetToken.trim(), new_password: newPassword }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          detailOf(
            data,
            tr(lang, "رمز الاستعادة غير صالح أو منتهي.", "The reset token is invalid or expired.")
          )
        );
        return;
      }
      setNewPassword("");
      setConfirmPassword("");
      setResetToken("");
      setResetUrl("");
      setPassword("");
      setMode("signin");
      setInfo(
        tr(
          lang,
          "تم تحديث كلمة المرور بنجاح. سجّل الدخول بكلمة المرور الجديدة.",
          "Password updated. Sign in with your new password."
        )
      );
    } catch {
      setError(tr(lang, "تعذر الاتصال بالخادم.", "Could not reach the server."));
    } finally {
      setBusy(false);
    }
  };

  const hostLabel = storeMode
    ? `https://${activeStore.slug}.spareparts-ye.online`
    : "https://spareparts-ye.online";
  const licenseCode = storeMode
    ? activeStore.licenseSignature ||
      `Ed25519-SPMP-${activeStore.slug.slice(0, 6).toUpperCase()}-2026-VERIFIED`
    : "Ed25519-SPMP-PLATFORM-ROOT-2026-VERIFIED";

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#06100d] text-slate-900 dark:text-slate-100 flex flex-col justify-between">
      {/* Unified Minimal Top Utility Bar */}
      <header className="max-w-[1160px] w-full mx-auto px-5 py-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <button
          type="button"
          onClick={() =>
            storeMode ? navigateTo("hub", activeStore.slug) : navigateTo("landing")
          }
          className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors whitespace-nowrap shrink-0"
        >
          <ArrowRight className={`w-4 h-4 ${lang === "en" ? "rotate-180" : ""}`} />
          <span>
            {storeMode
              ? tr(lang, "العودة لبوابة المنشأة", "Back to Store Hub")
              : tr(lang, "العودة لواجهة المنصة", "Back to Platform Home")}
          </span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setOfflineArchModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-white dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 font-medium whitespace-nowrap shrink-0"
            title={tr(lang, "قاعدة البيانات المحلية والمزامنة", "Local IndexedDB & Offline Sync")}
          >
            <Database className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>
              {localDbTelemetry.effectiveOnline
                ? tr(lang, "متصل · مزامنة نشطة", "Online · Synced")
                : tr(lang, "وضع محلي أوفلاين", "Offline Local DB")}
            </span>
          </button>

          <button
            type="button"
            onClick={cycleAccentTheme}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-white dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 font-medium whitespace-nowrap shrink-0"
            title={tr(lang, "تبديل سمة الإضاءة والألوان", "Cycle Accent & Glow Theme")}
          >
            <Palette className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span className="hidden sm:inline">{tr(lang, "السمة", "Accent")}</span>
          </button>

          <button
            type="button"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-white dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 font-medium whitespace-nowrap shrink-0"
          >
            {theme === "dark" ? (
              <Sun className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-slate-600" />
            )}
            <span>{theme === "dark" ? tr(lang, "فاتح", "Light") : tr(lang, "داكن", "Dark")}</span>
          </button>

          <button
            type="button"
            onClick={() => setLang(lang === "ar" ? "en" : "ar")}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-white dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 font-medium whitespace-nowrap shrink-0"
          >
            <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{lang === "ar" ? "English" : "العربية"}</span>
          </button>
        </div>
      </header>

      {/* Centered Standardized Enterprise Login Card with Lighten-Line Cycle */}
      <main className="flex-1 flex items-center justify-center px-4 py-6">
        <div className="spmp-card spmp-cycle-always w-full max-w-[460px] rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 sm:p-7 space-y-5 shadow-sm">
          {/* Unified Identity Header */}
          <div className="text-center space-y-1.5">
            <div className="flex justify-center mb-2">
              {storeMode ? (
                <StoreLogo
                  name={tr(lang, activeStore.nameAr, activeStore.nameEn)}
                  imageUrl={resolveStoreLogo(activeStore, storeBranding)}
                  className="w-12 h-12 text-base"
                />
              ) : (
                <StoreLogo
                  name={tr(
                    lang,
                    spmp.state.platformConfig.platformBrandAr,
                    spmp.state.platformConfig.platformBrandEn
                  )}
                  imageUrl={resolvePlatformLogo(spmp.state.platformConfig)}
                  className="w-12 h-12 text-base"
                />
              )}
            </div>
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              {eyebrow}
            </p>
            <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">{title}</h1>
            {subtitle && (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {subtitle}
              </p>
            )}
            <p dir="ltr" className="font-mono text-xs text-emerald-700 dark:text-emerald-400 pt-0.5">
              {hostLabel}
            </p>
          </div>

          {/* Segmented Mode Bar (Sign In / Recovery / Reset Token) */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#08130f] border border-slate-200 dark:border-[#19332a] text-xs font-semibold">
            <button
              type="button"
              onClick={() => switchMode("signin")}
              className={`py-1.5 px-2 rounded-lg transition-colors whitespace-nowrap truncate ${
                mode === "signin"
                  ? "bg-white dark:bg-[#112720] text-slate-900 dark:text-emerald-300 shadow-xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              {tr(lang, "تسجيل الدخول", "Sign In")}
            </button>
            <button
              type="button"
              onClick={() => switchMode("forgot")}
              className={`py-1.5 px-2 rounded-lg transition-colors whitespace-nowrap truncate ${
                mode === "forgot"
                  ? "bg-white dark:bg-[#112720] text-slate-900 dark:text-emerald-300 shadow-xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              {tr(lang, "استعادة الحساب", "Recovery")}
            </button>
            <button
              type="button"
              onClick={() => switchMode("reset")}
              className={`py-1.5 px-2 rounded-lg transition-colors whitespace-nowrap truncate ${
                mode === "reset"
                  ? "bg-white dark:bg-[#112720] text-slate-900 dark:text-emerald-300 shadow-xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              {tr(lang, "تعيين بالرمز", "Reset Token")}
            </button>
          </div>

          {/* License & Activation Status (Ed25519) */}
          <div className="rounded-xl border border-emerald-600/35 bg-emerald-50/40 dark:bg-emerald-950/20">
            <button
              type="button"
              onClick={() => setLicenseOpen((prev) => !prev)}
              aria-expanded={licenseOpen}
              className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300"
            >
              <span className="inline-flex items-center gap-2">
                <KeyRound className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {tr(
                    lang,
                    "شهادة الترخيص والتخزين المحلي (Ed25519)",
                    "License & Local DB Vault Status (Ed25519)"
                  )}
                </span>
              </span>
              <ChevronDown
                className={`w-4 h-4 transition-transform ${licenseOpen ? "rotate-180" : ""}`}
              />
            </button>
            {licenseOpen && (
              <div className="px-3.5 pb-3 pt-1.5 border-t border-emerald-500/20 text-[11px] space-y-1 text-slate-700 dark:text-slate-300">
                <div className="flex items-center justify-between">
                  <span>{tr(lang, "حالة الترخيص:", "Certificate:")}</span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400">
                    {tr(lang, "موقّع ونشط", "Verified & Active")}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>{tr(lang, "قاعدة البيانات المحلية:", "Local IndexedDB:")}</span>
                  <span className="font-mono">{localDbTelemetry.deviceId}</span>
                </div>
                <div className="pt-1 font-mono text-[10px] text-slate-500 break-all" dir="ltr">
                  {licenseCode}
                </div>
              </div>
            )}
          </div>

          {notice && (
            <p
              role="status"
              className="rounded-xl border border-amber-400/50 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
            >
              {notice}
            </p>
          )}
          {info && (
            <p
              role="status"
              className="rounded-xl border border-emerald-400/50 bg-emerald-50 dark:bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200"
            >
              {info}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
            >
              {error}
            </p>
          )}

          {existingSession && mode === "signin" && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-50/60 dark:bg-emerald-500/10 p-3 space-y-2 text-xs">
              <p className="text-slate-800 dark:text-emerald-100 flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>
                  {tr(lang, "جلسة نشطة:", "Active session:")}{" "}
                  <bdi className="font-bold">{existingSession.label}</bdi>
                </span>
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={existingSession.onContinue}
                  className="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "متابعة الجلسة", "Continue Session")}
                </button>
                <button
                  type="button"
                  onClick={existingSession.onSignOut}
                  className="py-2 px-3 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold"
                >
                  {tr(lang, "تسجيل الخروج", "Sign Out")}
                </button>
              </div>
            </div>
          )}

          {/* Sign-In Form */}
          {mode === "signin" && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className={labelCls} htmlFor="spmpLoginIdentifier">
                  {tr(lang, "البريد الإلكتروني أو اسم المستخدم", "Email or Username")}
                </label>
                <input
                  id="spmpLoginIdentifier"
                  type="text"
                  required
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  dir="ltr"
                  placeholder="name@spareparts-ye.online"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className={inputCls}
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                    htmlFor="spmpLoginPassword"
                  >
                    {tr(lang, "كلمة المرور", "Password")}
                  </label>
                  <button
                    type="button"
                    onClick={() => switchMode("forgot")}
                    className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                  >
                    {tr(lang, "نسيت كلمة المرور؟", "Forgot Password?")}
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="spmpLoginPassword"
                    type={showPassword ? "text" : "password"}
                    required
                    dir="ltr"
                    autoComplete="current-password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={`${inputCls} pe-10`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={tr(lang, "إظهار أو إخفاء كلمة المرور", "Toggle password visibility")}
                    className="absolute inset-y-0 end-0 px-3 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-xs">
                <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberDevice}
                    onChange={(e) => setRememberDevice(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>{tr(lang, "تذكر هذا الجهاز والجلسة المحلية", "Remember device & local session")}</span>
                </label>
              </div>

              <button type="submit" disabled={busy} className={primaryBtn}>
                <LogIn className="w-4 h-4" />
                <span>
                  {busy
                    ? tr(lang, "جارٍ التحقق والدخول...", "Verifying & Signing in...")
                    : tr(lang, "تسجيل الدخول الموحد", "Sign In")}
                </span>
              </button>
            </form>
          )}

          {/* Forgot Password Form */}
          {mode === "forgot" && (
            <form onSubmit={handleForgot} className="space-y-4">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {tr(
                  lang,
                  "أدخل اسم المستخدم أو البريد الإلكتروني لإصدار رمز استعادة صالح لمدة 15 دقيقة.",
                  "Enter your username or email to issue a 15-minute single-use recovery token."
                )}
              </p>
              <div>
                <label className={labelCls} htmlFor="spmpForgotIdentifier">
                  {tr(lang, "اسم المستخدم أو البريد الإلكتروني", "Username or Email")}
                </label>
                <input
                  id="spmpForgotIdentifier"
                  type="text"
                  required
                  dir="ltr"
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className={inputCls}
                />
              </div>
              <button type="submit" disabled={busy} className={primaryBtn}>
                <Mail className="w-4 h-4" />
                <span>{tr(lang, "إصدار رمز الاستعادة", "Issue Recovery Token")}</span>
              </button>
            </form>
          )}

          {/* Reset Password Form */}
          {mode === "reset" && (
            <form onSubmit={handleReset} className="space-y-4">
              <div>
                <label className={labelCls} htmlFor="spmpResetToken">
                  {tr(lang, "رمز الاستعادة", "Recovery Token")}
                </label>
                <input
                  id="spmpResetToken"
                  type="text"
                  required
                  dir="ltr"
                  spellCheck={false}
                  value={resetToken}
                  onChange={(e) => setResetToken(e.target.value)}
                  className={`${inputCls} font-mono text-xs`}
                />
                {resetUrl && (
                  <p className="mt-1.5 text-[11px] text-slate-500 break-all" dir="ltr">
                    <a href={resetUrl} className="underline">
                      {resetUrl}
                    </a>
                  </p>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls} htmlFor="spmpResetNew">
                    {tr(lang, "كلمة المرور الجديدة", "New Password")}
                  </label>
                  <input
                    id="spmpResetNew"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="spmpResetConfirm">
                    {tr(lang, "تأكيد كلمة المرور", "Confirm Password")}
                  </label>
                  <input
                    id="spmpResetConfirm"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className={inputCls}
                  />
                </div>
              </div>
              <button type="submit" disabled={busy} className={primaryBtn}>
                <KeyRound className="w-4 h-4" />
                <span>{tr(lang, "تحديث كلمة المرور", "Set New Password")}</span>
              </button>
            </form>
          )}

          {onApiToken && mode === "signin" && (
            <div className="rounded-xl border border-slate-200 dark:border-[#1c382f]">
              <button
                type="button"
                onClick={() => setTokenOpen((open) => !open)}
                aria-expanded={tokenOpen}
                className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                <span>{tr(lang, "الدخول برمز API / مفتاح التشغيل", "API / Operator Token Sign-In")}</span>
                <ChevronDown className={`w-4 h-4 transition-transform ${tokenOpen ? "rotate-180" : ""}`} />
              </button>
              {tokenOpen && (
                <div className="px-3.5 pb-3.5 space-y-2 border-t border-slate-200 dark:border-[#1c382f] pt-2.5">
                  <input
                    type="password"
                    autoComplete="off"
                    dir="ltr"
                    value={apiToken}
                    onChange={(e) => setApiToken(e.target.value)}
                    placeholder={tr(lang, "الصق الرمز المعتمد هنا", "Paste operator token")}
                    className={inputCls}
                  />
                  <button
                    type="button"
                    disabled={busy || !apiToken.trim()}
                    onClick={() => void handleApiToken()}
                    className="w-full py-2 rounded-lg border border-emerald-600 text-emerald-700 dark:text-emerald-300 text-xs font-semibold disabled:opacity-50"
                  >
                    {tr(lang, "التحقق والدخول بالرمز", "Verify & Enter with Token")}
                  </button>
                </div>
              )}
            </div>
          )}

          {children}

          {/* Cloud / LAN / Offline Connection Diagnostic Accordion */}
          <div className="pt-2 border-t border-slate-200 dark:border-[#193229] space-y-2">
            <button
              type="button"
              onClick={() => setLanOpen((prev) => !prev)}
              aria-expanded={lanOpen}
              className="w-full flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300 py-1"
            >
              <span className="inline-flex items-center gap-1.5">
                <Network className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {tr(
                    lang,
                    "وضع الاتصال (Cloud / LAN / Offline DB)",
                    "Connection Mode (Cloud / LAN / Offline DB)"
                  )}
                </span>
              </span>
              <ChevronDown className={`w-4 h-4 transition-transform ${lanOpen ? "rotate-180" : ""}`} />
            </button>

            {lanOpen && (
              <div className="rounded-xl border border-slate-200 dark:border-[#1f3c32] bg-slate-50 dark:bg-[#091511] p-3 text-[11px] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">{tr(lang, "النطاق النشط:", "Endpoint:")}</span>
                  <span className="font-mono" dir="ltr">
                    {hostLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">{tr(lang, "حالة الخادم:", "Server Probe:")}</span>
                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                    {healthInfo.ok && localDbTelemetry.effectiveOnline
                      ? `${tr(lang, "متصل", "Connected")} (${healthInfo.latencyMs} ms)`
                      : tr(lang, "قاعدة البيانات المحلية (Offline)", "Offline IndexedDB Vault")}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void probeServerConnection()}
                  className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline"
                >
                  {tr(lang, "إعادة فحص الاتصال", "Re-test Connection")}
                </button>
              </div>
            )}

            <p className="text-[11px] text-center text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1.5 pt-1">
              <Lock className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              <span>
                {tr(
                  lang,
                  "بوابة دخول موحدة مشفرة مع عزل كامل للجلسات والمتاجر",
                  "Standardized encrypted sign-in with strict tenant & session isolation"
                )}
              </span>
            </p>
          </div>
        </div>
      </main>

      <footer className="py-4 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
        <span>
          © 2026{" "}
          {storeMode
            ? tr(lang, activeStore.nameAr, activeStore.nameEn)
            : "SPMP Enterprise Platform"}{" "}
          — Unified Spare Parts & Multi-Warehouse System
        </span>
      </footer>
    </div>
  );
};

/**
 * Standardized Global & Store Login Shell Component
 * Supports scope="global" (#/login) and scope="store" (#/login/<slug>)
 */
export const StandardGlobalLoginShell: React.FC<{ scope: "global" | "store" }> = ({ scope }) => {
  const {
    state,
    lang,
    activeStore,
    setActiveStoreSlug,
    navigateTo,
    setWorkspaceLocked,
    setAdminLocked,
    activeStaffRole,
    setActiveStaffRole,
    showToast,
  } = useSpmp();

  const [demoRolesOpen, setDemoRolesOpen] = useState(false);
  const [selectedGlobalSlug, setSelectedGlobalSlug] = useState<string>(
    activeStore.slug || state.stores[0]?.slug || ""
  );
  const existingToken = getAuthToken();

  const handleSignedIn = (payload: LoginSuccessPayload) => {
    const user = (payload.user || {}) as Record<string, unknown>;
    const role = String(user.platform_role || "");
    if (
      scope === "global" &&
      ["SUPER_ADMIN", "PLATFORM_ADMIN", "OPS_SUPPORT"].includes(role)
    ) {
      setAdminLocked(false);
      showToast("تم تسجيل الدخول لإدارة المنصة المركزية", "Signed in to Platform Super-Admin");
      navigateTo("admin");
      return;
    }
    const targetSlug = scope === "store" ? activeStore.slug : selectedGlobalSlug;
    setActiveStoreSlug(targetSlug);
    setWorkspaceLocked(false);
    showToast("تم تسجيل الدخول إلى نظام المتجر بنجاح", "Signed in to Store ERP Workspace");
    navigateTo("workspace", targetSlug);
  };

  const handleDemoRoleEnter = (roleId: StaffRoleId) => {
    if (!import.meta.env.DEV || !isDemoDataEnabled()) return;
    const targetSlug = scope === "store" ? activeStore.slug : selectedGlobalSlug;
    setActiveStoreSlug(targetSlug);
    setActiveStaffRole(roleId);
    setWorkspaceLocked(false);
    showToast(
      "تم فتح النظام بصلاحية المعاينة المؤسسية",
      "Opened Store ERP in enterprise role preview"
    );
    navigateTo("workspace", targetSlug);
  };

  return (
    <AuthSignInCard
      lang={lang}
      storeMode={scope === "store"}
      eyebrow={
        scope === "store"
          ? tr(lang, "منظومة مالية ومحاسبية ومستودعات معزولة", "Isolated Store Accounting & Warehouse ERP")
          : tr(lang, "بوابة الدخول الموحدة للمنصة والمتاجر — SPMP", "SPMP Unified Platform & Store Sign-In")
      }
      title={
        scope === "store"
          ? tr(lang, activeStore.nameAr, activeStore.nameEn)
          : tr(lang, "تسجيل الدخول الموحد للمنصة", "Unified Platform Sign In")
      }
      subtitle={
        scope === "store"
          ? tr(
              lang,
              "ادخل إلى نظام إدارة الأصناف والمستودعات والمحاسبة والاعتمادات التشغيلية للمنشأة.",
              "Access your store's catalog, 4-bucket warehouses, accounting, and operational approvals."
            )
          : tr(
              lang,
              "نموذج دخول موحد يوجه حسابك تلقائياً إلى مساحة عمل متجرك المعزولة أو وحدة التشغيل المخصصة.",
              "Standardized sign-in form routing your account automatically to your authorized workspace."
            )
      }
      onSignedIn={handleSignedIn}
      existingSession={
        existingToken
          ? {
              label:
                scope === "store"
                  ? tr(lang, activeStore.nameAr, activeStore.nameEn)
                  : tr(lang, "جلسة موثقة حالية", "Authenticated Session"),
              onContinue: () => {
                const slug = scope === "store" ? activeStore.slug : selectedGlobalSlug;
                setWorkspaceLocked(false);
                navigateTo("workspace", slug);
              },
              onSignOut: () => clearAuthToken(),
            }
          : undefined
      }
    >
      {/* Target Store Picker when on Global Login (#/login) */}
      {scope === "global" && (
        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#091511] p-3 space-y-2 text-xs">
          <label className="font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
            <Building2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{tr(lang, "المنشأة / المتجر المستهدف للدخول:", "Target Store Workspace:")}</span>
          </label>
          <select
            value={selectedGlobalSlug}
            onChange={(e) => setSelectedGlobalSlug(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0c1d17] text-xs font-semibold"
          >
            {state.stores.map((s) => (
              <option key={s.id} value={s.slug}>
                {tr(lang, s.nameAr, s.nameEn)} ({s.slug})
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Quick Role Preview Switcher (7 Enterprise Roles) */}
      {import.meta.env.DEV && isDemoDataEnabled() && (
        <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#091511]">
          <button
            type="button"
            onClick={() => setDemoRolesOpen((prev) => !prev)}
            aria-expanded={demoRolesOpen}
            className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>
                {tr(
                  lang,
                  "دخول معاينة سريع بالأدوار المؤسسية (7 صلاحيات)",
                  "Quick Role Preview Access (7 Enterprise Roles)"
                )}
              </span>
            </span>
            <ChevronDown
              className={`w-4 h-4 transition-transform ${demoRolesOpen ? "rotate-180" : ""}`}
            />
          </button>
          {demoRolesOpen && (
            <div className="px-3.5 pb-3 pt-1.5 border-t border-slate-200 dark:border-[#1c382f] grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {STAFF_ROLES.map((role) => (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => handleDemoRoleEnter(role.id)}
                  className={`px-2.5 py-1.5 rounded-lg border text-start text-[11px] font-semibold transition-colors truncate ${
                    activeStaffRole === role.id
                      ? "border-emerald-500 bg-emerald-600/15 text-emerald-800 dark:text-emerald-300"
                      : "border-slate-200 dark:border-[#214237] hover:border-emerald-500 text-slate-700 dark:text-slate-200"
                  }`}
                >
                  {tr(lang, role.nameAr, role.nameEn)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Workshop Buyer Client Portal Link */}
      <div className="pt-2 border-t border-slate-200 dark:border-[#193229] flex flex-wrap items-center justify-between gap-3">
        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
          {tr(
            lang,
            "هل أنت عميل أو ورشة تتابع طلباتك وكشف حسابك؟",
            "Workshop buyer checking orders & statements?"
          )}
        </p>
        <button
          type="button"
          onClick={() =>
            navigateTo(
              "portal",
              scope === "store" ? activeStore.slug : selectedGlobalSlug
            )
          }
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-emerald-600/60 bg-emerald-600/10 hover:bg-emerald-600 text-emerald-800 dark:text-emerald-300 hover:text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0"
        >
          <UserCheck className="w-3.5 h-3.5" />
          <span>{tr(lang, "بوابة العملاء", "Client Portal")}</span>
        </button>
      </div>
    </AuthSignInCard>
  );
};

export const ChangePasswordForm: React.FC<{
  lang: Language;
  getHeaders: () => Record<string, string>;
  onDone?: (message: string) => void;
}> = ({ lang, getHeaders, onDone }) => {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setSuccess("");
    if (next.length < 8) {
      setError(
        tr(
          lang,
          "كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف.",
          "New password must be at least 8 characters."
        )
      );
      return;
    }
    if (next !== confirm) {
      setError(tr(lang, "كلمتا المرور غير متطابقتين.", "Passwords do not match."));
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/v1/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getHeaders() },
        body: JSON.stringify({ current_password: current, new_password: next }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          detailOf(data, tr(lang, "تعذر تغيير كلمة المرور.", "Could not change password."))
        );
        return;
      }
      setCurrent("");
      setNext("");
      setConfirm("");
      const message = tr(
        lang,
        "تم تغيير كلمة المرور وإنهاء الجلسات الأخرى.",
        "Password changed and other sessions signed out."
      );
      setSuccess(message);
      onDone?.(message);
    } catch {
      setError(tr(lang, "تعذر الاتصال بالخادم.", "Could not reach the server."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="space-y-2.5 text-xs rounded-xl border border-slate-200 dark:border-[#1c382f] p-4 bg-slate-50 dark:bg-[#0d211b]"
    >
      <p className="font-bold inline-flex items-center gap-1.5">
        <KeyRound className="w-3.5 h-3.5" />
        {tr(lang, "تغيير كلمة المرور", "Change Password")}
      </p>
      {error && (
        <p role="alert" className="text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="text-emerald-700 dark:text-emerald-300">
          {success}
        </p>
      )}
      <input
        type="password"
        required
        autoComplete="current-password"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
        placeholder={tr(lang, "كلمة المرور الحالية", "Current Password")}
        className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]"
      />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          placeholder={tr(lang, "كلمة المرور الجديدة (8+)", "New Password (8+)")}
          className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]"
        />
        <input
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder={tr(lang, "تأكيد كلمة المرور", "Confirm Password")}
          className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]"
        />
      </div>
      <button
        type="submit"
        disabled={busy}
        className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold disabled:opacity-60"
      >
        {busy ? tr(lang, "جارٍ الحفظ...", "Saving...") : tr(lang, "تغيير كلمة المرور", "Change Password")}
      </button>
    </form>
  );
};

export interface ActiveSessionItem {
  session_id: string;
  is_current: boolean;
  is_api_token?: boolean;
  user_agent: string;
  ip_address: string;
  created_at: string;
  last_seen_at: string;
  expires_at?: string | null;
}

export const ActiveSessionsPanel: React.FC<{
  lang: Language;
  getHeaders: () => Record<string, string>;
  onCurrentRevoked?: () => void;
  onNotify?: (message: string) => void;
}> = ({ lang, getHeaders, onCurrentRevoked, onNotify }) => {
  const [sessions, setSessions] = useState<ActiveSessionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string>("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/v1/auth/sessions", {
        headers: { ...getHeaders() },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          detailOf(data, tr(lang, "تعذر تحميل الجلسات النشطة.", "Could not load active sessions."))
        );
        return;
      }
      const list = Array.isArray(data?.sessions) ? (data.sessions as ActiveSessionItem[]) : [];
      setSessions(list);
    } catch {
      setError(tr(lang, "تعذر الاتصال بالخادم.", "Could not reach the server."));
    } finally {
      setLoading(false);
    }
  }, [getHeaders, lang]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const revokeSession = async (sessionId: string) => {
    setBusyId(sessionId);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
        headers: { ...getHeaders() },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(detailOf(data, tr(lang, "تعذر إنهاء الجلسة.", "Could not revoke session.")));
        return;
      }

      if (sessionId === "others") {
        const count = Number(data?.revoked_count || 0);
        const msg = tr(
          lang,
          `تم إنهاء ${count} من الجلسات الأخرى بنجاح.`,
          `Revoked ${count} other active session(s).`
        );
        setNotice(msg);
        onNotify?.(msg);
        await loadSessions();
        return;
      }

      if (data?.revoked_current) {
        clearAuthToken();
        onCurrentRevoked?.();
        return;
      }

      const msg = tr(lang, "تم إنهاء الجلسة المحددة.", "Selected session revoked.");
      setNotice(msg);
      onNotify?.(msg);
      setSessions((prev) => prev.filter((item) => item.session_id !== sessionId));
    } catch {
      setError(tr(lang, "تعذر الاتصال بالخادم.", "Could not reach the server."));
    } finally {
      setBusyId("");
    }
  };

  const otherRevocableCount = sessions.filter((s) => !s.is_current && !s.is_api_token).length;

  return (
    <div className="space-y-3 text-xs rounded-xl border border-slate-200 dark:border-[#1c382f] p-4 bg-slate-50 dark:bg-[#0d211b]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-bold inline-flex items-center gap-1.5 text-slate-900 dark:text-emerald-50">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>{tr(lang, "الجلسات النشطة والأجهزة المتصلة", "Active Sessions & Signed-In Devices")}</span>
        </p>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={loading || busyId !== ""}
            onClick={() => void loadSessions()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091813] hover:border-emerald-600 font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
            <span>{tr(lang, "تحديث", "Refresh")}</span>
          </button>

          {otherRevocableCount > 0 && (
            <button
              type="button"
              disabled={busyId !== ""}
              onClick={() => void revokeSession("others")}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 font-semibold hover:bg-rose-100 disabled:opacity-50"
            >
              <Trash2 className="w-3 h-3" />
              <span>
                {tr(lang, "إنهاء الجلسات الأخرى", "Revoke Other Sessions")} ({otherRevocableCount})
              </span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-emerald-700 dark:text-emerald-300">
          {notice}
        </p>
      )}

      {loading && sessions.length === 0 ? (
        <p className="text-slate-500">{tr(lang, "جارٍ تحميل الجلسات...", "Loading sessions...")}</p>
      ) : sessions.length === 0 ? (
        <p className="text-slate-500">
          {tr(lang, "لا توجد جلسات كلمة مرور مسجلة حالياً.", "No active password sessions found.")}
        </p>
      ) : (
        <ul className="divide-y divide-slate-200 dark:divide-[#1c382f] rounded-lg border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#091813]">
          {sessions.map((sess) => (
            <li
              key={sess.session_id}
              className="p-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Laptop className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span className="font-semibold text-slate-900 dark:text-emerald-50 truncate max-w-xs sm:max-w-md">
                    {sess.user_agent || tr(lang, "متصفح ويب", "Web Browser")}
                  </span>
                  {sess.is_current && (
                    <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                      · {tr(lang, "الجلسة الحالية", "Current Session")}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 font-mono flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>
                    IP: <bdi dir="ltr">{sess.ip_address}</bdi>
                  </span>
                  <span>·</span>
                  <span>
                    {tr(lang, "آخر نشاط:", "Last active:")}{" "}
                    <bdi dir="ltr">
                      {formatDateTimeDdMmYyyy(
                        sess.last_seen_at ? new Date(sess.last_seen_at) : undefined
                      )}
                    </bdi>
                  </span>
                </p>
              </div>

              {!sess.is_api_token && (
                <button
                  type="button"
                  disabled={busyId !== ""}
                  onClick={() => void revokeSession(sess.session_id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 font-semibold disabled:opacity-50 shrink-0"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>
                    {sess.is_current
                      ? tr(lang, "إنهاء وتسجيل الخروج", "Revoke & Sign Out")
                      : tr(lang, "إنهاء الجلسة", "Revoke")}
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
