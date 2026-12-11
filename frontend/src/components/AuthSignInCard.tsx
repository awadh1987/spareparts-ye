import React, { useEffect, useState } from "react";
import { ChevronDown, KeyRound, LogIn, Mail } from "lucide-react";
import type { Language } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";
import { consumeResetTokenFromUrl, setAuthToken } from "../utils/authSession.ts";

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
  /** Optional explanation shown above the form (e.g. "session expired"). */
  notice?: string;
  /** Called after the password login succeeded and the token was persisted. Return an error string to reject. */
  onSignedIn: (data: LoginSuccessPayload) => Promise<string | void> | string | void;
  /** Verifies and stores a raw API / workspace token. Return an error string on failure. */
  onApiToken?: (token: string) => Promise<string | void>;
  /** Optional "continue existing session" action shown when the screen was locked manually. */
  existingSession?: { label: string; onContinue: () => void; onSignOut: () => void };
  children?: React.ReactNode;
}

type Mode = "signin" | "forgot" | "reset";

const inputCls =
  "w-full px-3 py-2.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-sm text-slate-900 dark:text-emerald-50 focus:outline-none focus:ring-2 focus:ring-emerald-500/50";
const labelCls = "block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5";
const primaryBtn =
  "w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors";

const detailOf = (data: unknown, fallback: string): string => {
  const detail = (data as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && detail[0] && typeof detail[0].msg === "string") return detail[0].msg;
  return fallback;
};

export const AuthSignInCard: React.FC<AuthSignInCardProps> = ({
  lang,
  eyebrow,
  title,
  subtitle,
  notice,
  onSignedIn,
  onApiToken,
  existingSession,
  children,
}) => {
  const [mode, setMode] = useState<Mode>("signin");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [tokenOpen, setTokenOpen] = useState(false);
  const [apiToken, setApiToken] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [resetUrl, setResetUrl] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  useEffect(() => {
    const fromUrl = consumeResetTokenFromUrl();
    if (fromUrl) {
      setResetToken(fromUrl);
      setMode("reset");
    }
  }, []);

  const switchMode = (next: Mode) => {
    setMode(next);
    setError("");
    setInfo("");
  };

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setInfo("");
    try {
      const response = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: identifier.trim(), password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.access_token) {
        setError(detailOf(data, tr(lang, "اسم المستخدم/البريد أو كلمة المرور غير صحيحة.", "Invalid username/email or password.")));
        return;
      }
      setAuthToken(String(data.access_token), "session");
      setPassword("");
      const rejection = await onSignedIn(data as LoginSuccessPayload);
      if (typeof rejection === "string" && rejection) setError(rejection);
    } catch {
      setError(tr(lang, "تعذر الاتصال بالخادم.", "Could not reach the server."));
    } finally {
      setBusy(false);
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
        setError(detailOf(data, tr(lang, "تعذر إرسال طلب الاستعادة.", "Could not submit the recovery request.")));
        return;
      }
      if (typeof data.reset_token === "string" && data.reset_token) {
        setResetToken(data.reset_token);
        setResetUrl(typeof data.reset_url === "string" ? data.reset_url : "");
        setMode("reset");
        setInfo(
          tr(
            lang,
            "البريد غير مُهيأ على الخادم، لذا تم إصدار رمز الاستعادة هنا مباشرة. صالح لمدة 15 دقيقة ولمرة واحدة.",
            "SMTP is not configured, so the recovery token was issued inline. It is valid for 15 minutes and can be used once.",
          ),
        );
        return;
      }
      setInfo(
        tr(
          lang,
          "إذا كان هناك حساب نشط مطابق فقد تم إرسال تعليمات إعادة التعيين. تحقق من بريدك ثم الصق الرمز أدناه.",
          "If an active account matches, reset instructions have been sent. Check your e-mail, then paste the token below.",
        ),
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
      setError(tr(lang, "كلمة المرور يجب ألا تقل عن 8 أحرف.", "Password must be at least 8 characters."));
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
        setError(detailOf(data, tr(lang, "رمز الاستعادة غير صالح أو منتهي.", "The reset token is invalid or expired.")));
        return;
      }
      setNewPassword("");
      setConfirmPassword("");
      setResetToken("");
      setResetUrl("");
      setPassword("");
      setMode("signin");
      setInfo(tr(lang, "تم تحديث كلمة المرور. سجّل الدخول بكلمة المرور الجديدة.", "Password updated. Sign in with your new password."));
    } catch {
      setError(tr(lang, "تعذر الاتصال بالخادم.", "Could not reach the server."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-44px)] bg-slate-50 dark:bg-[#071410] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 sm:p-7 space-y-5 shadow-sm">
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">{eyebrow}</p>
          <h1 className="text-xl font-bold text-slate-900 dark:text-emerald-50">{title}</h1>
          {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>}
        </div>

        {notice && (
          <p role="status" className="rounded-lg border border-amber-400/50 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            {notice}
          </p>
        )}
        {info && (
          <p role="status" className="rounded-lg border border-emerald-400/50 bg-emerald-50 dark:bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
            {info}
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/25 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </p>
        )}

        {existingSession && mode === "signin" && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-50/60 dark:bg-emerald-500/5 p-3 space-y-2 text-xs">
            <p className="text-slate-700 dark:text-slate-200">
              {tr(lang, "جلسة نشطة:", "Active session:")} <bdi className="font-semibold">{existingSession.label}</bdi>
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={existingSession.onContinue} className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold">
                {tr(lang, "متابعة الجلسة", "Continue session")}
              </button>
              <button type="button" onClick={existingSession.onSignOut} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold">
                {tr(lang, "تسجيل الخروج", "Sign out")}
              </button>
            </div>
          </div>
        )}

        {mode === "signin" && (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className={labelCls} htmlFor="spmpLoginIdentifier">
                {tr(lang, "اسم المستخدم أو البريد الإلكتروني", "Username or Email")}
              </label>
              <input
                id="spmpLoginIdentifier"
                type="text"
                required
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                dir="ltr"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300" htmlFor="spmpLoginPassword">
                  {tr(lang, "كلمة المرور", "Password")}
                </label>
                <button type="button" onClick={() => switchMode("forgot")} className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline">
                  {tr(lang, "نسيت كلمة المرور؟", "Forgot Password?")}
                </button>
              </div>
              <input
                id="spmpLoginPassword"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={inputCls}
              />
            </div>
            <button type="submit" disabled={busy} className={primaryBtn}>
              <LogIn className="w-4 h-4" />
              <span>{busy ? tr(lang, "جارٍ تسجيل الدخول...", "Signing in...") : tr(lang, "تسجيل الدخول", "Sign In")}</span>
            </button>
          </form>
        )}

        {mode === "forgot" && (
          <form onSubmit={handleForgot} className="space-y-4">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {tr(lang, "أدخل اسم المستخدم أو البريد الإلكتروني لإصدار رمز استعادة صالح لمدة 15 دقيقة.", "Enter your username or email to issue a 15-minute recovery token.")}
            </p>
            <div>
              <label className={labelCls} htmlFor="spmpForgotIdentifier">
                {tr(lang, "اسم المستخدم أو البريد الإلكتروني", "Username or Email")}
              </label>
              <input id="spmpForgotIdentifier" type="text" required dir="ltr" autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} className={inputCls} />
            </div>
            <button type="submit" disabled={busy} className={primaryBtn}>
              <Mail className="w-4 h-4" />
              <span>{tr(lang, "إرسال رمز الاستعادة", "Send Recovery Token")}</span>
            </button>
            <div className="flex flex-wrap justify-between gap-2 text-xs font-semibold">
              <button type="button" onClick={() => switchMode("reset")} className="text-emerald-700 dark:text-emerald-400 hover:underline">
                {tr(lang, "لدي رمز استعادة", "I already have a token")}
              </button>
              <button type="button" onClick={() => switchMode("signin")} className="text-slate-600 dark:text-slate-300 hover:underline">
                {tr(lang, "العودة لتسجيل الدخول", "Back to Sign In")}
              </button>
            </div>
          </form>
        )}

        {mode === "reset" && (
          <form onSubmit={handleReset} className="space-y-4">
            <div>
              <label className={labelCls} htmlFor="spmpResetToken">{tr(lang, "رمز الاستعادة", "Recovery Token")}</label>
              <input id="spmpResetToken" type="text" required dir="ltr" spellCheck={false} value={resetToken} onChange={(e) => setResetToken(e.target.value)} className={`${inputCls} font-mono text-xs`} />
              {resetUrl && (
                <p className="mt-1.5 text-[11px] text-slate-500 break-all" dir="ltr">
                  <a href={resetUrl} className="underline">{resetUrl}</a>
                </p>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls} htmlFor="spmpResetNew">{tr(lang, "كلمة المرور الجديدة", "New Password")}</label>
                <input id="spmpResetNew" type="password" required minLength={8} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls} htmlFor="spmpResetConfirm">{tr(lang, "تأكيد كلمة المرور", "Confirm Password")}</label>
                <input id="spmpResetConfirm" type="password" required minLength={8} autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className={inputCls} />
              </div>
            </div>
            <button type="submit" disabled={busy} className={primaryBtn}>
              <KeyRound className="w-4 h-4" />
              <span>{tr(lang, "تعيين كلمة المرور", "Set New Password")}</span>
            </button>
            <div className="text-xs font-semibold text-end">
              <button type="button" onClick={() => switchMode("signin")} className="text-slate-600 dark:text-slate-300 hover:underline">
                {tr(lang, "العودة لتسجيل الدخول", "Back to Sign In")}
              </button>
            </div>
          </form>
        )}

        {onApiToken && mode === "signin" && (
          <div className="rounded-xl border border-slate-200 dark:border-[#1c382f]">
            <button
              type="button"
              onClick={() => setTokenOpen((open) => !open)}
              aria-expanded={tokenOpen}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              <span>{tr(lang, "رمز API / مساحة العمل", "API / Workspace Token")}</span>
              <ChevronDown className={`w-4 h-4 transition-transform ${tokenOpen ? "rotate-180" : ""}`} />
            </button>
            {tokenOpen && (
              <div className="px-3 pb-3 space-y-2">
                <input
                  type="password"
                  autoComplete="off"
                  dir="ltr"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder={tr(lang, "الصق الرمز هنا", "Paste token")}
                  className={inputCls}
                />
                <button type="button" disabled={busy || !apiToken.trim()} onClick={() => void handleApiToken()} className="w-full py-2 rounded-lg border border-emerald-600 text-emerald-700 dark:text-emerald-300 text-xs font-semibold disabled:opacity-50">
                  {tr(lang, "التحقق والدخول بالرمز", "Verify & Enter with Token")}
                </button>
              </div>
            )}
          </div>
        )}

        {children}
      </div>
    </div>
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
      setError(tr(lang, "كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف.", "New password must be at least 8 characters."));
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
        setError(detailOf(data, tr(lang, "تعذر تغيير كلمة المرور.", "Could not change password.")));
        return;
      }
      setCurrent("");
      setNext("");
      setConfirm("");
      const message = tr(lang, "تم تغيير كلمة المرور وإنهاء الجلسات الأخرى.", "Password changed and other sessions signed out.");
      setSuccess(message);
      onDone?.(message);
    } catch {
      setError(tr(lang, "تعذر الاتصال بالخادم.", "Could not reach the server."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-2.5 text-xs rounded-xl border border-slate-200 dark:border-[#1c382f] p-4 bg-slate-50 dark:bg-[#0d211b]">
      <p className="font-bold inline-flex items-center gap-1.5">
        <KeyRound className="w-3.5 h-3.5" />
        {tr(lang, "تغيير كلمة المرور", "Change Password")}
      </p>
      {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
      {success && <p role="status" className="text-emerald-700 dark:text-emerald-300">{success}</p>}
      <input type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} placeholder={tr(lang, "كلمة المرور الحالية", "Current Password")} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input type="password" required minLength={8} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} placeholder={tr(lang, "كلمة المرور الجديدة (8+)", "New Password (8+)")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
        <input type="password" required minLength={8} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={tr(lang, "تأكيد كلمة المرور", "Confirm Password")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
      </div>
      <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold disabled:opacity-60">
        {busy ? tr(lang, "جارٍ الحفظ...", "Saving...") : tr(lang, "تغيير كلمة المرور", "Change Password")}
      </button>
    </form>
  );
};
