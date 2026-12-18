import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Building2,
  Check,
  ChevronDown,
  ChevronLeft,
  ClipboardCheck,
  Compass,
  CreditCard,
  Database,
  FileText,
  Globe,
  HardDrive,
  Home,
  KeyRound,
  LayoutGrid,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  TrendingUp,
  UserRoundCog,
  Users,
  X,
} from "lucide-react";
import {
  ActiveSessionsPanel,
  AuthSignInCard,
  ChangePasswordForm,
  type LoginSuccessPayload,
} from "../components/AuthSignInCard.tsx";
import { AdminBackupsRecoveryPanel } from "../components/admin/AdminBackupsRecoveryPanel.tsx";
import { AdminCommunicationsHub } from "../components/admin/AdminCommunicationsHub.tsx";
import { AdminConcurrencyBenchmarkCard } from "../components/admin/AdminConcurrencyBenchmarkCard.tsx";
import { AdminOnboardingAndWorkspacesHub } from "../components/admin/AdminOnboardingAndWorkspacesHub.tsx";
import { StoreLogo, UserAvatar } from "../components/BrandImages.tsx";
import { NotificationCenterBell, type NotificationFeedItem } from "../components/NotificationCenterBell.tsx";
import { ProcessingModal, type ProcessingStatus } from "../components/ProcessingModal.tsx";
import { SpmpGoogleMapsHub } from "../components/SpmpGoogleMapsHub.tsx";
import {
  HeaderStandaloneAndThemeControls,
  StandaloneOfflineAndNativeAppsHub,
  UnifiedApprovalsAndDraftsCenter,
  UniversalFormOpsBar,
} from "../components/UniversalOperationsKit.tsx";
import { useSpmp } from "../context/SpmpContext.tsx";
import { isDemoDataEnabled } from "../data/mockSpmpData.ts";
import type {
  AccentThemeId,
  Currency,
  GlowIntensityId,
  PartVertical,
  PlanTierId,
  PlatformStudioConfig,
} from "../types/spmp.ts";
import {
  authHeaders,
  clearAuthToken,
  getAuthToken,
  getAuthTokenKind,
  setAuthToken,
  useAuthToken,
} from "../utils/authSession.ts";
import { HoverRevealSidebar } from "../components/HoverRevealSidebar.tsx";
import {
  formatDateTimeDdMmYyyy,
  formatMoney,
  labelPaymentMethod,
  labelVertical,
  tr,
} from "../utils/formatters.ts";
import {
  refreshStoreBranding,
  resolvePlatformFavicon,
  resolvePlatformLogo,
  WhatsAppBrandPreviewCard,
} from "../utils/storeBranding.tsx";
import { storeBrandAssetUrl } from "../utils/brandUrls.ts";
import { buildPlatformPublicOrigin, buildStorePublicOrigin } from "../utils/whatsappShare.ts";
import {
  IdentityThemeSelector,
  getIdentityThemeMeta,
  normalizeIdentityTheme,
} from "../utils/identityThemes.ts";

const ADMIN_ROLES = ["PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"];

type AdminSectionId =
  | "platform_overview"
  | "all_stores"
  | "approvals_drafts"
  | "platform_users"
  | "plans_quotas"
  | "communications_logs"
  | "backups_recovery"
  | "landing_studio"
  | "geo_maps"
  | "offline_native_arch"
  | "audit_log"
  | "my_profile_security"
  | "onboarding_workspaces";

const TAB_QUERY_MAP: Record<string, AdminSectionId> = {
  OVERVIEW: "platform_overview",
  STORES: "all_stores",
  APPROVALS: "approvals_drafts",
  USERS: "platform_users",
  BILLING: "plans_quotas",
  COMMUNICATIONS: "communications_logs",
  BACKUPS: "backups_recovery",
  STUDIO: "landing_studio",
  MAPS: "geo_maps",
  OFFLINE: "offline_native_arch",
  AUDIT: "audit_log",
  PROFILE: "my_profile_security",
  ONBOARDING: "onboarding_workspaces",
};

const SECTION_TO_TAB_QUERY: Record<AdminSectionId, string> = {
  platform_overview: "OVERVIEW",
  all_stores: "STORES",
  approvals_drafts: "APPROVALS",
  platform_users: "USERS",
  plans_quotas: "BILLING",
  communications_logs: "COMMUNICATIONS",
  backups_recovery: "BACKUPS",
  landing_studio: "STUDIO",
  geo_maps: "MAPS",
  offline_native_arch: "OFFLINE",
  audit_log: "AUDIT",
  my_profile_security: "PROFILE",
  onboarding_workspaces: "ONBOARDING",
};

interface GlobalSessionRow {
  session_id: string;
  user_id?: string;
  email?: string;
  full_name?: string;
  platform_role?: string;
  ip_address: string;
  user_agent: string;
  created_at: string;
  last_seen_at: string;
  is_current?: boolean;
}

export const PlatformAdminShell: React.FC = () => {
  const authToken = useAuthToken();
  const adminJobs = usePlatformAdminJobs(authToken);
  const {
    state,
    lang,
    setLang,
    theme,
    setTheme,
    navigateTo,
    setActiveStoreSlug,
    adminLocked,
    setAdminLocked,
    createStore,
    toggleStoreActive,
    updateStoreBranding,
    updatePlanDefinition,
    reviewPaymentProof,
    resetSampleData,
    adminAccentTheme,
    setAdminAccentTheme,
    setPlatformAccentTheme,
    setStoreAccentTheme,
    glowIntensity,
    setGlowIntensity,
    updatePlatformStudioConfig,
    resetPlatformStudioConfig,
    localDbTelemetry,
    showToast,
  } = useSpmp();

  const [section, setSectionState] = useState<AdminSectionId>(() => {
    if (typeof window !== "undefined") {
      const q = new URLSearchParams(window.location.search).get("tab")?.toUpperCase();
      if (q && TAB_QUERY_MAP[q]) return TAB_QUERY_MAP[q];
    }
    return "all_stores";
  });

  const setSection = useCallback((next: AdminSectionId) => {
    setSectionState(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", SECTION_TO_TAB_QUERY[next]);
      window.history.replaceState({}, "", `${url.pathname}?${url.searchParams.toString()}`);
    }
  }, []);

  const [adminGateNotice, setAdminGateNotice] = useState("");
  const [sidebarPinned, setSidebarPinned] = useState<boolean>(() => {
    try {
      return localStorage.getItem("spmp_admin_sidebar_pinned") === "1";
    } catch {
      return false;
    }
  });
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false);
  const [secondaryGroupOpen, setSecondaryGroupOpen] = useState<boolean>(true);
  const [userMenuOpen, setUserMenuOpen] = useState<boolean>(false);
  const [notifOpen, setNotifOpen] = useState<boolean>(false);
  const [quickJumpOpen, setQuickJumpOpen] = useState<boolean>(false);
  const [quickJumpQuery, setQuickJumpQuery] = useState<string>("");
  const [panelOpen, setPanelOpen] = useState<boolean>(false);
  const [panelTab, setPanelTab] = useState<"user_profile" | "store_profile">("user_profile");
  const [procModal, setProcModal] = useState<{
    open: boolean;
    status: ProcessingStatus;
    title: string;
    message?: string;
  }>({ open: false, status: "idle", title: "" });

  useEffect(() => {
    try {
      localStorage.setItem("spmp_admin_sidebar_pinned", sidebarPinned ? "1" : "0");
    } catch {
      // ignore storage quota errors
    }
  }, [sidebarPinned]);

  useEffect(() => {
    const onApiError = (ev: Event) => {
      const detail = (ev as CustomEvent<{ status?: number; message?: string }>).detail;
      const errMsg = detail?.message || tr(lang, "تعذر تنفيذ العملية على الخادم", "Server operation failed");
      setProcModal((prev) =>
        prev.open && prev.status === "loading"
          ? {
              open: true,
              status: "error",
              title: tr(lang, "فشلت العملية", "Operation Failed"),
              message: errMsg,
            }
          : prev
      );
    };
    window.addEventListener("spmp-api-error", onApiError);
    return () => window.removeEventListener("spmp-api-error", onApiError);
  }, [lang]);

  const [meData, setMeData] = useState<Record<string, unknown> | null>(null);
  const [adminNotifications, setAdminNotifications] = useState<
    Array<{
      id: string;
      tenant_slug?: string | null;
      recipient_scope: string;
      category: string;
      severity?: string;
      target_route?: string | null;
      entity_type?: string | null;
      entity_id?: string | null;
      title_en: string;
      title_ar: string;
      body_en: string;
      body_ar: string;
      is_read: boolean;
      created_at: string;
    }>
  >([]);
  const [adminUnreadCount, setAdminUnreadCount] = useState<number>(0);
  const [adminUsers, setAdminUsers] = useState<Array<Record<string, unknown>>>([]);
  const [globalSessions, setGlobalSessions] = useState<GlobalSessionRow[]>([]);
  const [usersSearch, setUsersSearch] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserName, setNewUserName] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserRole, setNewUserRole] = useState("STORE_USER");
  const [tempResetPwByUser, setTempResetPwByUser] = useState<Record<string, string>>({});

  // Store Profile & Subdomain Drawer
  const [selectedStoreSlugForProfile, setSelectedStoreSlugForProfile] = useState<string>(
    state.stores[0]?.slug || ""
  );
  const [storeProfileForm, setStoreProfileForm] = useState<Record<string, string>>({
    brand_name_ar: "",
    brand_name_en: "",
    logo_url: "",
    favicon_url: "",
    city: "",
    phone: "",
    whatsapp: "",
    support_email: "",
    working_hours: "",
    tax_or_cr_number: "",
    custom_domain: "",
    subdomain_host: "",
    accent_theme: "emerald",
    primary_color: "#059669",
    secondary_color: "#0a1914",
  });
  const [avatarUploadBusy, setAvatarUploadBusy] = useState(false);
  const [logoUploadBusy, setLogoUploadBusy] = useState(false);
  const [faviconUploadBusy, setFaviconUploadBusy] = useState(false);
  const [platformBrandUploadBusy, setPlatformBrandUploadBusy] = useState<"" | "logo" | "favicon">("");

  // Landing Studio local working form synced with state.platformConfig
  const [studioForm, setStudioForm] = useState<PlatformStudioConfig>(state.platformConfig);
  useEffect(() => {
    setStudioForm(state.platformConfig);
  }, [state.platformConfig]);

  const getBearerHeaders = useCallback((): Record<string, string> => authHeaders(), []);
  // Static API admin tokens are not user sessions: avatar upload and server logout need a real login.
  const apiTokenMode = !!authToken && getAuthTokenKind() === "api";

  const loadAccountAndUsers = useCallback(async () => {
    const hdrs = getBearerHeaders();
    if (!hdrs.Authorization) {
      setMeData(null);
      return;
    }
    try {
      const meRes = await fetch("/api/v1/auth/me", { headers: hdrs });
      const meJson = await meRes.json().catch(() => ({}));
      if (!meRes.ok || meJson.authenticated === false) {
        setMeData(null);
        if (meJson.authenticated === false && getAuthTokenKind() === "session") {
          clearAuthToken();
        }
        if (getAuthTokenKind() === "session") return;
      } else {
        setMeData(meJson);
        if (!ADMIN_ROLES.includes(String(meJson.platform_role || ""))) {
          setAdminGateNotice(
            tr(
              lang,
              "هذا الحساب لا يملك صلاحية إدارة المنصة.",
              "This account does not have platform administrator access."
            )
          );
          setAdminLocked(true);
          return;
        }
      }
      // /admin/users and /admin/global-sessions are user-session endpoints; the static API token gets 401 there.
      if (getAuthTokenKind() === "api") return;
      const [usersRes, sessRes] = await Promise.all([
        fetch("/api/v1/admin/users", { headers: hdrs }),
        fetch("/api/v1/admin/global-sessions", { headers: hdrs }),
      ]);
      if (usersRes.ok) {
        const uJson = await usersRes.json().catch(() => []);
        if (Array.isArray(uJson)) setAdminUsers(uJson);
      }
      if (sessRes.ok) {
        const sJson = await sessRes.json().catch(() => ({}));
        if (Array.isArray(sJson?.sessions)) {
          setGlobalSessions(sJson.sessions as GlobalSessionRow[]);
        }
      }
    } catch {
      // offline fallback
    }
  }, [getBearerHeaders, lang, setAdminLocked]);

  const loadAdminNotifications = useCallback(async () => {
    const hdrs = getBearerHeaders();
    if (!hdrs.Authorization) return;
    try {
      const [listRes, countRes] = await Promise.all([
        fetch("/api/v1/admin/notifications?limit=25", { headers: hdrs }),
        fetch("/api/v1/admin/notifications/unread-count", { headers: hdrs }),
      ]);
      if (listRes.ok) {
        const rows = await listRes.json().catch(() => null);
        if (Array.isArray(rows)) setAdminNotifications(rows);
      }
      if (countRes.ok) {
        const cnt = await countRes.json().catch(() => null);
        if (cnt && typeof cnt.unread_count === "number") {
          setAdminUnreadCount(cnt.unread_count);
        }
      }
    } catch {
      // Keep current alerts when offline
    }
  }, [getBearerHeaders]);

  const handleMarkAdminNotificationRead = async (notificationId: string) => {
    const hdrs = getBearerHeaders();
    if (!hdrs.Authorization) return;
    try {
      const res = await fetch(
        `/api/v1/admin/notifications/${encodeURIComponent(notificationId)}/read`,
        { method: "PATCH", headers: hdrs }
      );
      if (!res.ok) {
        showToast("تعذر تحديث حالة التنبيه", "Failed to mark alert as read");
        return;
      }
      setAdminNotifications((prev) =>
        prev.map((n) => (n.id === notificationId ? { ...n, is_read: true } : n))
      );
      setAdminUnreadCount((prev) => Math.max(0, prev - 1));
    } catch {
      showToast("تعذر الاتصال بالخادم", "Could not mark alert as read");
    }
  };

  const handleMarkAllAdminNotificationsRead = async () => {
    const hdrs = getBearerHeaders();
    if (!hdrs.Authorization) return;
    try {
      const res = await fetch("/api/v1/admin/notifications/read-all", {
        method: "POST",
        headers: hdrs,
      });
      if (!res.ok) {
        showToast("تعذر تحديد التنبيهات كمقروءة", "Failed to mark all alerts read");
        return;
      }
      setAdminNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setAdminUnreadCount(0);
    } catch {
      showToast("تعذر الاتصال بالخادم", "Could not mark all alerts read");
    }
  };

  const handleArchiveReadAdminNotifications = async () => {
    const hdrs = getBearerHeaders();
    if (!hdrs.Authorization) return;
    try {
      const res = await fetch("/api/v1/admin/notifications/archive-read", {
        method: "POST",
        headers: hdrs,
      });
      if (!res.ok) {
        showToast("تعذر أرشفة التنبيهات المقروءة", "Failed to archive read alerts");
        return;
      }
      setAdminNotifications((prev) => prev.filter((n) => !n.is_read));
    } catch {
      showToast("تعذر الاتصال بالخادم", "Could not archive read alerts");
    }
  };

  const adminNotificationItems = useMemo<NotificationFeedItem[]>(
    () =>
      adminNotifications.map((n) => ({
        id: n.id,
        category: n.category,
        severity: n.severity || "info",
        titleAr: n.title_ar,
        titleEn: n.title_en,
        bodyAr: n.body_ar,
        bodyEn: n.body_en,
        targetRoute: n.target_route || undefined,
        entityType: n.entity_type || undefined,
        entityId: n.entity_id || undefined,
        isRead: n.is_read,
        createdAt: n.created_at,
      })),
    [adminNotifications]
  );

  useEffect(() => {
    void loadAccountAndUsers();
    void loadAdminNotifications();
  }, [authToken, loadAccountAndUsers, loadAdminNotifications]);

  useEffect(() => {
    if (notifOpen) void loadAdminNotifications();
  }, [notifOpen, loadAdminNotifications]);

  const loadSelectedStoreProfile = async (slugToLoad: string) => {
    if (!slugToLoad) return;
    const localStore = state.stores.find((s) => s.slug === slugToLoad);
    const localMeta = getIdentityThemeMeta(
      localStore?.accentTheme,
      "emerald",
      localStore?.primaryColor
    );
    try {
      const res = await fetch(`/api/v1/stores/${encodeURIComponent(slugToLoad)}/profile`);
      if (res.ok) {
        const d = await res.json();
        const resolvedTheme = normalizeIdentityTheme(
          typeof d.accent_theme === "string" ? d.accent_theme : localMeta.id,
          localMeta.id,
          typeof d.primary_color === "string" ? d.primary_color : localStore?.primaryColor
        );
        const resolvedMeta = getIdentityThemeMeta(resolvedTheme);
        setStoreProfileForm({
          brand_name_ar: String(d.brand_name_ar || ""),
          brand_name_en: String(d.brand_name_en || ""),
          logo_url: String(d.logo_url || storeBrandAssetUrl(slugToLoad, "logo.svg")),
          favicon_url: String(d.favicon_url || storeBrandAssetUrl(slugToLoad, "favicon.svg")),
          city: String(d.city || ""),
          phone: String(d.phone || ""),
          whatsapp: String(d.whatsapp || ""),
          support_email: String(d.support_email || ""),
          working_hours: String(d.working_hours || ""),
          tax_or_cr_number: String(d.tax_or_cr_number || ""),
          custom_domain: String(d.custom_domain || ""),
          subdomain_host: String(d.subdomain_host || `${slugToLoad}.spareparts-ye.online`),
          accent_theme: resolvedTheme,
          primary_color: String(d.primary_color || resolvedMeta.primaryHex),
          secondary_color: String(d.secondary_color || resolvedMeta.secondaryHex),
        });
      }
    } catch {
      // ignore
    }
  };

  const handleUserAvatarUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (getAuthTokenKind() === "api") {
      setProcModal({
        open: true,
        status: "error",
        title: tr(lang, "يلزم تسجيل الدخول بحساب مستخدم", "User sign-in required"),
        message: tr(
          lang,
          "أنت متصل برمز API الإداري. سجّل الدخول بالبريد وكلمة المرور لرفع صورتك الشخصية.",
          "You are signed in with the admin API token. Sign in with your email and password to upload an avatar."
        ),
      });
      return;
    }
    setAvatarUploadBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/v1/users/me/avatar", {
        method: "POST",
        headers: getBearerHeaders(),
        body,
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401 && getAuthTokenKind() === "session") {
        clearAuthToken();
        throw new Error(tr(lang, "انتهت الجلسة — سجّل الدخول مجدداً", "Session expired — please sign in again"));
      }
      if (!response.ok) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Avatar upload failed");
      }
      setMeData((current) => (current ? { ...current, avatar_url: data.avatar_url } : current));
    } catch (error) {
      setProcModal({
        open: true,
        status: "error",
        title: tr(lang, "تعذر رفع الصورة الشخصية", "Avatar upload failed"),
        message: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setAvatarUploadBusy(false);
    }
  };

  const handleStoreLogoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setLogoUploadBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch(
        `/api/v1/stores/${encodeURIComponent(selectedStoreSlugForProfile)}/logo`,
        {
          method: "POST",
          headers: getBearerHeaders(),
          body,
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Logo upload failed");
      }
      const logoUrl = String(data.logo_url || "");
      setStoreProfileForm((current) => ({ ...current, logo_url: logoUrl }));
      updateStoreBranding(selectedStoreSlugForProfile, { logoUrl });
      refreshStoreBranding(selectedStoreSlugForProfile);
    } catch (error) {
      setProcModal({
        open: true,
        status: "error",
        title: tr(lang, "تعذر رفع شعار المتجر", "Store logo upload failed"),
        message: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setLogoUploadBusy(false);
    }
  };

  const handleStoreFaviconUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setFaviconUploadBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch(
        `/api/v1/stores/${encodeURIComponent(selectedStoreSlugForProfile)}/favicon`,
        {
          method: "POST",
          headers: getBearerHeaders(),
          body,
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Favicon upload failed");
      }
      const faviconUrl = String(data.favicon_url || "");
      setStoreProfileForm((current) => ({ ...current, favicon_url: faviconUrl }));
      updateStoreBranding(selectedStoreSlugForProfile, { faviconUrl });
      refreshStoreBranding(selectedStoreSlugForProfile);
      showToast("تم تحديث أيقونة المتجر (Favicon) وبطاقة واتساب", "Store browser tab favicon & WhatsApp card updated");
    } catch (error) {
      setProcModal({
        open: true,
        status: "error",
        title: tr(lang, "تعذر رفع أيقونة المتجر", "Store favicon upload failed"),
        message: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setFaviconUploadBusy(false);
    }
  };

  const handlePlatformBrandUpload = async (
    kind: "logo" | "favicon",
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPlatformBrandUploadBusy(kind);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch(`/api/v1/platform/brand/${kind}`, {
        method: "POST",
        headers: getBearerHeaders(),
        body,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Platform brand upload failed");
      }
      if (kind === "logo") {
        const nextUrl = String(data.logo_url || "");
        setStudioForm((prev) => ({ ...prev, platformLogoUrl: nextUrl }));
        updatePlatformStudioConfig({ platformLogoUrl: nextUrl });
        showToast("تم تحديث الشعار الرسمي للمنصة", "Platform official logo updated");
      } else {
        const nextUrl = String(data.favicon_url || "");
        setStudioForm((prev) => ({ ...prev, platformFaviconUrl: nextUrl }));
        updatePlatformStudioConfig({ platformFaviconUrl: nextUrl });
        showToast("تم تحديث أيقونة تبويب المنصة وبطاقة واتساب", "Platform browser tab favicon & WhatsApp card updated");
      }
    } catch (error) {
      setProcModal({
        open: true,
        status: "error",
        title:
          kind === "logo"
            ? tr(lang, "تعذر رفع شعار المنصة", "Platform logo upload failed")
            : tr(lang, "تعذر رفع أيقونة المنصة", "Platform favicon upload failed"),
        message: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setPlatformBrandUploadBusy("");
    }
  };

  const handlePasswordLogout = async () => {
    setProcModal({
      open: true,
      status: "loading",
      title: tr(lang, "جاري تسجيل الخروج...", "Signing out..."),
    });
    try {
      // Only user sessions exist server-side; an API token has nothing to revoke.
      if (getAuthTokenKind() === "session") {
        await fetch("/api/v1/auth/logout", { method: "POST", headers: getBearerHeaders() });
      }
    } catch {
      // ignore
    }
    clearAuthToken();
    setMeData(null);
    setPanelOpen(false);
    setProcModal({ open: true, status: "success", title: tr(lang, "تم تسجيل الخروج", "Signed out") });
  };

  const handleSaveUserProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meData) return;
    setProcModal({
      open: true,
      status: "loading",
      title: tr(lang, "جاري حفظ الملف الشخصي...", "Saving profile..."),
    });
    try {
      const res = await fetch("/api/v1/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getBearerHeaders() },
        body: JSON.stringify({
          full_name: String(meData.full_name || ""),
          phone: String(meData.phone || ""),
          whatsapp: String(meData.whatsapp || ""),
          city: String(meData.city || ""),
          job_title: String(meData.job_title || ""),
          bio: String(meData.bio || ""),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProcModal({
          open: true,
          status: "error",
          title: tr(lang, "تعذر حفظ الملف الشخصي", "Could not save profile"),
          message: typeof data?.detail === "string" ? data.detail : undefined,
        });
        return;
      }
      setMeData(data);
      setProcModal({
        open: true,
        status: "success",
        title: tr(lang, "تم تحديث الملف الشخصي", "Profile updated"),
      });
    } catch {
      setProcModal({ open: true, status: "error", title: tr(lang, "خطأ في الاتصال", "Network error") });
    }
  };

  const handleCreateAdminUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcModal({
      open: true,
      status: "loading",
      title: tr(lang, "جاري إنشاء حساب المستخدم...", "Creating user account..."),
    });
    try {
      const res = await fetch("/api/v1/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getBearerHeaders() },
        body: JSON.stringify({
          email: newUserEmail.trim(),
          full_name: newUserName.trim(),
          password: newUserPassword,
          platform_role: newUserRole,
          is_active: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProcModal({
          open: true,
          status: "error",
          title: tr(lang, "تعذر إنشاء المستخدم", "Failed to create user"),
          message: typeof data?.detail === "string" ? data.detail : undefined,
        });
        return;
      }
      setNewUserEmail("");
      setNewUserName("");
      setNewUserPassword("");
      await loadAccountAndUsers();
      setProcModal({
        open: true,
        status: "success",
        title: tr(lang, "تم إنشاء المستخدم بنجاح", "User created"),
        message: String(data.email || ""),
      });
    } catch {
      setProcModal({ open: true, status: "error", title: tr(lang, "خطأ في الاتصال", "Network error") });
    }
  };

  const handlePatchPlatformUser = async (
    userId: string,
    patch: { platform_role?: string; is_active?: boolean; new_password?: string }
  ) => {
    try {
      const res = await fetch(`/api/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getBearerHeaders() },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(
          typeof data?.detail === "string" ? data.detail : "تعذر تحديث المستخدم",
          typeof data?.detail === "string" ? data.detail : "Failed to update user"
        );
        return;
      }
      if (patch.new_password) {
        setTempResetPwByUser((prev) => ({ ...prev, [userId]: "" }));
      }
      showToast("تم تحديث صلاحيات/حالة المستخدم بنجاح", "Updated platform user settings");
      await loadAccountAndUsers();
    } catch {
      showToast("تعذر الاتصال بالخادم", "Server unreachable");
    }
  };

  const handleRevokeGlobalSession = async (sessionId: string) => {
    try {
      const res = await fetch(
        `/api/v1/admin/global-sessions/${encodeURIComponent(sessionId)}`,
        {
          method: "DELETE",
          headers: getBearerHeaders(),
        }
      );
      if (res.ok) {
        showToast("تم إنهاء الجلسة عن بُعد بنجاح", "Revoked active session remotely");
        await loadAccountAndUsers();
      }
    } catch {
      // ignore
    }
  };

  const handleSaveStoreProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcModal({
      open: true,
      status: "loading",
      title: tr(lang, "جاري حفظ ملف المتجر...", "Saving store profile..."),
    });
    try {
      const res = await fetch(
        `/api/v1/stores/${encodeURIComponent(selectedStoreSlugForProfile)}/profile`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...getBearerHeaders() },
          body: JSON.stringify(storeProfileForm),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProcModal({
          open: true,
          status: "error",
          title: tr(lang, "تعذر حفظ ملف المتجر", "Failed to save store profile"),
          message: typeof data?.detail === "string" ? data.detail : undefined,
        });
        return;
      }
      const savedTheme = normalizeIdentityTheme(
        storeProfileForm.accent_theme,
        "emerald",
        storeProfileForm.primary_color
      );
      const savedMeta = getIdentityThemeMeta(savedTheme);
      updateStoreBranding(selectedStoreSlugForProfile, {
        nameAr: storeProfileForm.brand_name_ar || undefined,
        nameEn: storeProfileForm.brand_name_en || undefined,
        phone: storeProfileForm.phone || undefined,
        accentTheme: savedTheme,
        primaryColor: storeProfileForm.primary_color || savedMeta.primaryHex,
        secondaryColor: storeProfileForm.secondary_color || savedMeta.secondaryHex,
      });
      setStoreAccentTheme(
        selectedStoreSlugForProfile,
        savedTheme,
        storeProfileForm.primary_color || savedMeta.primaryHex,
        storeProfileForm.secondary_color || savedMeta.secondaryHex
      );
      refreshStoreBranding(selectedStoreSlugForProfile);
      setProcModal({
        open: true,
        status: "success",
        title: tr(lang, "تم حفظ ملف المتجر والهوية والنطاق", "Store profile, theme & domain saved"),
        message: `${selectedStoreSlugForProfile} · ${String(data.subdomain_host || "")}`,
      });
    } catch {
      setProcModal({ open: true, status: "error", title: tr(lang, "خطأ في الاتصال", "Network error") });
    }
  };

  const verifyAdminToken = async (token: string): Promise<string | void> => {
    try {
      const response = await fetch("/api/v1/auth/verify?require_admin=true", {
        headers: { "X-Admin-Token": token },
      });
      if (!response.ok) throw new Error("invalid");
      setAuthToken(token, "api");
      setAdminGateNotice("");
      setAdminLocked(false);
    } catch {
      return tr(
        lang,
        "تعذر التحقق من رمز مدير المنصة.",
        "The Platform Admin token could not be verified."
      );
    }
  };

  const handleAdminCardSignedIn = async (data: LoginSuccessPayload): Promise<string | void> => {
    const user = (data.user || {}) as Record<string, unknown>;
    setMeData(user);
    if (!ADMIN_ROLES.includes(String(user.platform_role || ""))) {
      return tr(
        lang,
        "تم تسجيل الدخول، لكن هذا الحساب لا يملك صلاحية إدارة المنصة.",
        "Signed in, but this account does not have platform administrator access."
      );
    }
    setAdminGateNotice("");
    setAdminLocked(false);
    await loadAccountAndUsers();
  };

  // Create Store Modal state
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [slug, setSlug] = useState("hadramout-diesel-parts");
  const [nameAr, setNameAr] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [taglineAr, setTaglineAr] = useState("");
  const [taglineEn, setTaglineEn] = useState("");
  const [cityAr, setCityAr] = useState("المكلا");
  const [cityEn, setCityEn] = useState("Mukalla");
  const [phone, setPhone] = useState("+967 773 880 120");
  const [currency, setCurrency] = useState<Currency>("SAR");
  const [planTier, setPlanTier] = useState<PlanTierId>("pro");
  const [vertical, setVertical] = useState<PartVertical>("industrial_generator_machinery");
  const [mktOptIn, setMktOptIn] = useState<boolean>(true);
  const [newStoreAccentTheme, setNewStoreAccentTheme] = useState<AccentThemeId>("emerald");
  const [storeSearchQuery, setStoreSearchQuery] = useState("");

  // Payment proof review notes
  const [adminReviewNotes, setAdminReviewNotes] = useState<Record<string, string>>({});

  // Merchant registration requests state
  interface MerchantRegistrationItem {
    id: string;
    slug: string;
    name: string;
    brand_name_ar?: string | null;
    brand_name_en?: string | null;
    contact_name: string;
    contact_email?: string | null;
    city?: string | null;
    phone?: string | null;
    whatsapp?: string | null;
    default_currency: string;
    plan_tier: string;
    billing_cycle: string;
    payment_method: string;
    marketplace_opt_in: boolean;
    notes?: string | null;
    status: "pending" | "approved" | "rejected" | string;
    review_notes?: string | null;
    provisioned_tenant_id?: string | null;
    created_at?: string;
  }

  const [regRequests, setRegRequests] = useState<MerchantRegistrationItem[]>([]);
  const [regStatusFilter, setRegStatusFilter] = useState<
    "pending" | "approved" | "rejected" | "all"
  >("pending");
  const [regLoading, setRegLoading] = useState(false);
  const [regActionBusyId, setRegActionBusyId] = useState<string | null>(null);
  const [regQueueError, setRegQueueError] = useState("");
  const [regQueueNotice, setRegQueueNotice] = useState("");
  const [regReviewNotes, setRegReviewNotes] = useState<Record<string, string>>({});

  const loadMerchantRegistrations = useCallback(async () => {
    const token = getAuthToken();
    if (!token) return;
    setRegLoading(true);
    setRegQueueError("");
    try {
      const qs =
        regStatusFilter === "all" ? "" : `?status_filter=${encodeURIComponent(regStatusFilter)}`;
      const res = await fetch(`/api/v1/admin/merchant-registrations${qs}`, {
        headers: {
          ...getBearerHeaders(),
          "X-API-Key": token,
          "X-Admin-Token": token,
        },
      });
      const data = await res.json().catch(() => []);
      if (!res.ok) {
        setRegQueueError(
          typeof data?.detail === "string"
            ? data.detail
            : tr(
              lang,
              "تعذر تحميل طلبات تسجيل التجار.",
              "Failed to load merchant registration requests."
            )
        );
        return;
      }
      setRegRequests(Array.isArray(data) ? data : []);
    } catch {
      setRegQueueError(
        tr(
          lang,
          "خطأ في الاتصال أثناء جلب طلبات التسجيل.",
          "Network error loading registration requests."
        )
      );
    } finally {
      setRegLoading(false);
    }
  }, [getBearerHeaders, lang, regStatusFilter]);

  useEffect(() => {
    if (!adminLocked && section === "all_stores") {
      void loadMerchantRegistrations();
    }
  }, [adminLocked, section, loadMerchantRegistrations]);

  const handleReviewRegistration = async (id: string, decision: "approve" | "reject") => {
    const token = getAuthToken();
    if (!token) return;
    setRegActionBusyId(id);
    setRegQueueError("");
    setRegQueueNotice("");
    try {
      const res = await fetch(
        `/api/v1/admin/merchant-registrations/${encodeURIComponent(id)}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getBearerHeaders(),
            "X-API-Key": token,
            "X-Admin-Token": token,
          },
          body: JSON.stringify({
            decision,
            review_notes:
              (regReviewNotes[id] || "").trim() ||
              (decision === "approve"
                ? tr(lang, "تمت الموافقة وتفعيل المتجر", "Approved and provisioned store")
                : tr(lang, "تم رفض الطلب", "Rejected registration request")),
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRegQueueError(
          typeof data?.detail === "string"
            ? data.detail
            : tr(lang, "تعذر مراجعة طلب التسجيل.", "Failed to review registration request.")
        );
        return;
      }
      setRegQueueNotice(
        decision === "approve"
          ? tr(
            lang,
            `تم اعتماد المتجر (${data.slug}) وتجهيز المستودع الرئيسي.`,
            `Approved store (${data.slug}) and provisioned main warehouse.`
          )
          : tr(
            lang,
            `تم رفض طلب المتجر (${data.slug}).`,
            `Rejected registration request (${data.slug}).`
          )
      );
      await loadMerchantRegistrations();
    } catch {
      setRegQueueError(
        tr(lang, "خطأ في الاتصال أثناء مراجعة الطلب.", "Network error during review.")
      );
    } finally {
      setRegActionBusyId(null);
    }
  };

  // Audit Log filter
  const [auditScopeFilter, setAuditScopeFilter] = useState<"all" | "platform" | "store">("all");
  const [auditQuery, setAuditQuery] = useState("");

  const saasPaymentProofs = useMemo(
    () => state.paymentProofs.filter((p) => p.scope === "store_subscription"),
    [state.paymentProofs]
  );

  const pendingSaasProofs = useMemo(
    () => saasPaymentProofs.filter((p) => p.status === "pending"),
    [saasPaymentProofs]
  );

  const pendingOpsApprovalsCount = useMemo(
    () => state.operationalApprovals.filter((a) => a.status === "pending_approval").length,
    [state.operationalApprovals]
  );

  const totalInventoryValuationYer = useMemo(() => {
    let sum = 0;
    for (const b of state.stockBuckets) {
      const p = state.parts.find((x) => x.id === b.partId);
      if (!p) continue;
      const cost = p.unitCost ?? 0;
      const fx = p.currency === "USD" ? 535 : p.currency === "SAR" ? 142 : 1;
      sum += b.onHand * cost * fx;
    }
    return Math.round(sum);
  }, [state.parts, state.stockBuckets]);

  const totalPlatformGmvYer = useMemo(() => {
    let sum = 0;
    for (const ord of state.orders) {
      if (ord.status === "cancelled") continue;
      if (typeof ord.baseTotalAmount === "number" && Number.isFinite(ord.baseTotalAmount)) {
        sum += ord.baseTotalAmount;
      } else {
        const fx =
          typeof ord.fxRateToBase === "number" && ord.fxRateToBase > 0
            ? ord.fxRateToBase
            : ord.currency === "USD"
              ? 535
              : ord.currency === "SAR"
                ? 142
                : 1;
        sum += (ord.totalAmount || 0) * fx;
      }
    }
    return Math.round(sum);
  }, [state.orders]);

  const activeStoresCount = useMemo(
    () => state.stores.filter((s) => s.isActive).length,
    [state.stores]
  );

  const verifiedCnameCount = useMemo(
    () => state.stores.filter((s) => Boolean(s.cnameVerified || s.customDomain?.trim())).length,
    [state.stores]
  );

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        setQuickJumpOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const filteredStores = useMemo(() => {
    const q = storeSearchQuery.trim().toLowerCase();
    if (!q) return state.stores;
    return state.stores.filter(
      (s) =>
        s.slug.toLowerCase().includes(q) ||
        s.nameAr.toLowerCase().includes(q) ||
        s.nameEn.toLowerCase().includes(q) ||
        s.cityAr.toLowerCase().includes(q) ||
        s.cityEn.toLowerCase().includes(q)
    );
  }, [state.stores, storeSearchQuery]);

  const filteredUsers = useMemo(() => {
    const q = usersSearch.trim().toLowerCase();
    if (!q) return adminUsers;
    return adminUsers.filter(
      (u) =>
        String(u.email || "").toLowerCase().includes(q) ||
        String(u.full_name || "").toLowerCase().includes(q) ||
        String(u.platform_role || "").toLowerCase().includes(q)
    );
  }, [adminUsers, usersSearch]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    return state.auditLogs.filter((log) => {
      if (auditScopeFilter !== "all" && log.scope !== auditScopeFilter) return false;
      if (!q) return true;
      return (
        log.actor.toLowerCase().includes(q) ||
        log.actionAr.toLowerCase().includes(q) ||
        log.actionEn.toLowerCase().includes(q) ||
        log.target.toLowerCase().includes(q) ||
        (log.storeSlug && log.storeSlug.toLowerCase().includes(q))
      );
    });
  }, [state.auditLogs, auditScopeFilter, auditQuery]);

  // Standardized Auth Gate
  if (adminLocked || !authToken) {
    const canContinue =
      !!authToken &&
      (getAuthTokenKind() === "api" || ADMIN_ROLES.includes(String(meData?.platform_role || "")));
    return (
      <AuthSignInCard
        lang={lang}
        eyebrow={tr(
          lang,
          "بوابة مشغلي المنصة المركزية — SPMP Super-Admin",
          "SPMP Next-Gen Platform Super-Admin Console"
        )}
        title={tr(lang, "تسجيل دخول إدارة المنصة", "Platform Super-Admin Sign In")}
        subtitle={tr(
          lang,
          "مركز قيادة موحد لإدارة المتاجر والمستخدمين واستوديو الصفحة الرئيسية والاعتمادات التشغيلية والمزامنة.",
          "Unified command plane for Stores Fleet, Users & Sessions, Landing Page Studio, Operational Approvals, and Offline Sync."
        )}
        notice={adminGateNotice || undefined}
        onSignedIn={handleAdminCardSignedIn}
        onApiToken={verifyAdminToken}
        existingSession={
          canContinue
            ? {
              label: String(
                meData?.full_name || meData?.email || tr(lang, "رمز مشغل المنصة", "Operator Token")
              ),
              onContinue: () => setAdminLocked(false),
              onSignOut: () => void handlePasswordLogout(),
            }
            : undefined
        }
      />
    );
  }

  const buildNewStorePayload = () => {
    const newThemeMeta = getIdentityThemeMeta(newStoreAccentTheme);
    return {
      slug: slug.trim(),
      nameAr: nameAr.trim(),
      nameEn: (nameEn || nameAr).trim(),
      taglineAr: taglineAr || "متجر قطع غيار معتمد على منصة SPMP",
      taglineEn: taglineEn || "Verified spare parts store on SPMP",
      cityAr,
      cityEn,
      phone,
      defaultCurrency: currency,
      planTier,
      primaryVertical: vertical,
      marketplaceOptIn: mktOptIn,
      accentTheme: newThemeMeta.id,
      primaryColor: newThemeMeta.primaryHex,
      secondaryColor: newThemeMeta.secondaryHex,
    };
  };

  const handleCreateStoreDirect = (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug.trim() || !nameAr.trim()) return;
    const ok = createStore(buildNewStorePayload());
    if (ok) {
      setCreateModalOpen(false);
      setNameAr("");
      setNameEn("");
      setTaglineAr("");
      setTaglineEn("");
    }
  };

  const handlePublishLandingStudio = async () => {
    const nextAdminTheme = studioForm.adminAccentTheme || adminAccentTheme;
    const mergedStudio: PlatformStudioConfig = {
      ...studioForm,
      adminAccentTheme: nextAdminTheme,
    };
    updatePlatformStudioConfig(mergedStudio);
    setAdminAccentTheme(nextAdminTheme);
    setPlatformAccentTheme(mergedStudio.defaultAccentTheme);
    setGlowIntensity(mergedStudio.defaultGlowIntensity);
    try {
      await fetch("/api/v1/platform/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getBearerHeaders() },
        body: JSON.stringify(mergedStudio),
      });
    } catch {
      // local IndexedDB state already updated
    }
    showToast(
      "تم نشر إعدادات استوديو المنصة وهوية الإدارة العليا والسمات مباشرة",
      "Published Platform Studio, Super Admin Identity & theme settings live"
    );
  };

  const coreNavItems: Array<{
    id: AdminSectionId;
    labelAr: string;
    labelEn: string;
    tabLabelAr: string;
    tabLabelEn: string;
    count?: number;
    icon: React.ReactNode;
  }> = [
      {
        id: "all_stores",
        labelAr: "دليل المتاجر والمنشآت",
        labelEn: "Stores Directory",
        tabLabelAr: "دليل المتاجر",
        tabLabelEn: "Stores Fleet",
        count: state.stores.length,
        icon: <Building2 className="w-4 h-4 shrink-0" />,
      },
      {
        id: "approvals_drafts",
        labelAr: "اعتمادات الحوكمة",
        labelEn: "Governance Approvals",
        tabLabelAr: "اعتمادات المنصة",
        tabLabelEn: "Approvals",
        count: pendingOpsApprovalsCount + pendingSaasProofs.length || undefined,
        icon: <ShieldCheck className="w-4 h-4 shrink-0" />,
      },
      {
        id: "platform_users",
        labelAr: "مستخدمو المنصة",
        labelEn: "Platform Users",
        tabLabelAr: "مستخدمو المنصة والمستأجرون",
        tabLabelEn: "Platform & Store Workspace Users",
        count: adminUsers.length || undefined,
        icon: <Users className="w-4 h-4 shrink-0" />,
      },
      {
        id: "plans_quotas",
        labelAr: "طرق الدفع وفوترة المنصة",
        labelEn: "Billing & Payment Methods",
        tabLabelAr: "طرق دفع وفوترة المنصة",
        tabLabelEn: "Billing & SaaS Plans",
        icon: <CreditCard className="w-4 h-4 shrink-0" />,
      },
      {
        id: "backups_recovery",
        labelAr: "النسخ الاحتياطي والتعافي",
        labelEn: "Backup & Disaster Recovery",
        tabLabelAr: "النسخ الاحتياطي والتعافي",
        tabLabelEn: "Backups & Recovery",
        icon: <HardDrive className="w-4 h-4 shrink-0" />,
      },
    ];

  const secondaryNavItems: Array<{
    id: AdminSectionId;
    labelAr: string;
    labelEn: string;
    tabLabelAr: string;
    tabLabelEn: string;
    count?: number;
    icon: React.ReactNode;
  }> = [
      {
        id: "communications_logs",
        labelAr: "قنوات التواصل والسجلات",
        labelEn: "Communications & Logs",
        tabLabelAr: "بوابات التواصل والسجلات",
        tabLabelEn: "Comms & Dispatch Logs",
        icon: <MessageSquare className="w-4 h-4 shrink-0" />,
      },
      {
        id: "audit_log",
        labelAr: "سجل التدقيق السيادي",
        labelEn: "Sovereign Audit Log",
        tabLabelAr: "سجل التدقيق السيادي",
        tabLabelEn: "Sovereign Audit",
        count: state.auditLogs.length,
        icon: <FileText className="w-4 h-4 shrink-0" />,
      },
      {
        id: "my_profile_security",
        labelAr: "ملفي الشخصي والأمان",
        labelEn: "My Profile & Security",
        tabLabelAr: "ملفي الشخصي والأمان",
        tabLabelEn: "Profile & Security",
        icon: <UserRoundCog className="w-4 h-4 shrink-0" />,
      },
      {
        id: "onboarding_workspaces",
        labelAr: "تسجيل وتفعيل متجر جديد",
        labelEn: "Store Workspaces & Onboarding",
        tabLabelAr: "مساحات المتاجر والتفعيل الفوري",
        tabLabelEn: "Workspaces & Onboarding",
        icon: <Sparkles className="w-4 h-4 shrink-0" />,
      },
      {
        id: "landing_studio",
        labelAr: "استوديو واجهة المنصة",
        labelEn: "Landing Page Studio",
        tabLabelAr: "استوديو الواجهة",
        tabLabelEn: "Landing Studio",
        icon: <Palette className="w-4 h-4 shrink-0" />,
      },
      {
        id: "geo_maps",
        labelAr: "الخريطة الجغرافية والتوريد",
        labelEn: "Geo Maps & Logistics",
        tabLabelAr: "الخريطة والتوريد",
        tabLabelEn: "Maps & Routes",
        icon: <Compass className="w-4 h-4 shrink-0" />,
      },
      {
        id: "offline_native_arch",
        labelAr: "العمل أوفلاين و APK / EXE",
        labelEn: "Offline DB & APK/EXE",
        tabLabelAr: "أوفلاين و APK/EXE",
        tabLabelEn: "Offline & Native",
        count: localDbTelemetry.queuedCount || undefined,
        icon: <Database className="w-4 h-4 shrink-0" />,
      },
      {
        id: "platform_overview",
        labelAr: "مركز القيادة والمؤشرات",
        labelEn: "Executive Overview",
        tabLabelAr: "المؤشرات التنفيذية",
        tabLabelEn: "Executive Overview",
        icon: <LayoutGrid className="w-4 h-4 shrink-0" />,
      },
    ];

  const navItems = [...coreNavItems, ...secondaryNavItems];
  const horizontalTabOrder: AdminSectionId[] = [
    "all_stores",
    "approvals_drafts",
    "platform_users",
    "plans_quotas",
    "communications_logs",
    "backups_recovery",
    "audit_log",
    "my_profile_security",
    "onboarding_workspaces",
    "landing_studio",
    "geo_maps",
    "platform_overview",
  ];

  const adminDisplayName = String(
    meData?.full_name || "SPMP Platform Super Admin"
  );
  const adminPhoneDisplay = String(
    meData?.phone || state.platformConfig.supportPhone || "+967777120340"
  );
  const totalNotificationsCount =
    pendingOpsApprovalsCount +
    pendingSaasProofs.length +
    regRequests.filter((r) => r.status === "pending").length +
    adminUnreadCount;

  const platformLogoUrl = resolvePlatformLogo(studioForm);
  const platformFaviconUrl = resolvePlatformFavicon(studioForm);

  const handleHeaderMenuToggle = () => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileSidebarOpen((v) => !v);
    } else {
      setSidebarPinned((v) => !v);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#070d17] text-slate-900 dark:text-slate-100 flex">
      {/* Sovereign Super-Admin Hover-Reveal & Mobile Off-Canvas Sidebar */}
      <HoverRevealSidebar
        lang={lang}
        variant="amber"
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        pinned={sidebarPinned}
        onTogglePin={() => setSidebarPinned((v) => !v)}
        railContent={
          <div className="flex flex-col items-center justify-between h-full w-full gap-2">
            <div className="flex flex-col items-center gap-1.5 w-full">
              <StoreLogo
                name={tr(lang, studioForm.platformBrandAr, studioForm.platformBrandEn)}
                imageUrl={platformLogoUrl}
                className="w-9 h-9 mb-1 spmp-identity-border"
              />
              {navItems.map((item) => {
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={tr(lang, item.labelAr, item.labelEn)}
                    onClick={() => setSection(item.id)}
                    className={`relative w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${active
                        ? "spmp-identity-btn shadow-xs"
                        : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60"
                      }`}
                  >
                    {item.icon}
                    {item.count !== undefined && item.count > 0 && (
                      <span className="absolute -top-0.5 -end-0.5 min-w-4 h-4 px-1 rounded-full spmp-identity-badge font-mono text-[9px] font-bold flex items-center justify-center tabular-nums">
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => void handlePasswordLogout()}
              title={tr(lang, "تسجيل الخروج", "Sign Out")}
              className="w-10 h-10 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        }
      >
        <div className="p-3.5 space-y-4 overflow-y-auto flex-1">
          {/* Top Brand Identity Card */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0f1828] p-3 flex items-center justify-between gap-2.5">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                {tr(lang, "إدارة منصة SPMP", "SPMP Platform Admin")}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                spareparts-ye.online · Super Admin
              </p>
            </div>
            <StoreLogo
              name={tr(lang, studioForm.platformBrandAr, studioForm.platformBrandEn)}
              imageUrl={platformLogoUrl}
              className="w-9 h-9 shrink-0 spmp-identity-border"
            />
          </div>

          {/* Group 1: Core Platform Administration */}
          <div className="space-y-1">
            <p className="px-2.5 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
              {tr(lang, "إدارة المنصة الأساسية", "Core Platform Administration")}
            </p>
            <nav className="space-y-1">
              {coreNavItems.map((item) => {
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSection(item.id);
                      setMobileSidebarOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${active
                        ? "spmp-identity-btn shadow-xs"
                        : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60"
                      }`}
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      {item.icon}
                      <span className="truncate">{tr(lang, item.labelAr, item.labelEn)}</span>
                    </span>
                    {item.count !== undefined && (
                      <span className="font-mono text-[11px] tabular-nums opacity-85 shrink-0">
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Group 2: Communications, Sovereign Audit & Account */}
          <div className="space-y-1 pt-2 border-t border-slate-200 dark:border-slate-800/80">
            <button
              type="button"
              onClick={() => setSecondaryGroupOpen((v) => !v)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[11px] font-semibold spmp-identity-text hover:bg-slate-100 dark:hover:bg-slate-800/50"
            >
              <span>
                {tr(lang, "التواصل والتدقيق والحساب", "Comms, Audit & Workspaces")}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${secondaryGroupOpen ? "" : "-rotate-90"
                  }`}
              />
            </button>

            {secondaryGroupOpen && (
              <nav className="space-y-1">
                {secondaryNavItems.map((item) => {
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSection(item.id);
                        setMobileSidebarOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${active
                          ? "spmp-identity-btn shadow-xs"
                          : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60"
                        }`}
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        {item.icon}
                        <span className="truncate">{tr(lang, item.labelAr, item.labelEn)}</span>
                      </span>
                      {item.count !== undefined && (
                        <span className="font-mono text-[11px] tabular-nums opacity-85 shrink-0">
                          {item.count}
                        </span>
                      )}
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => {
                    setMobileSidebarOpen(false);
                    navigateTo("landing");
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60 whitespace-nowrap"
                >
                  <Home className="w-4 h-4 shrink-0" />
                  <span>{tr(lang, "الصفحة الرئيسية", "Main Platform Home")}</span>
                </button>
              </nav>
            )}
          </div>
        </div>

        {/* Sidebar Bottom Actions: Sign Out */}
        <div className="p-3.5 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs space-y-2 shrink-0">
          <button
            type="button"
            onClick={() => void handlePasswordLogout()}
            className="w-full py-2.5 px-3 rounded-xl border border-rose-500/40 bg-rose-500/[0.06] hover:bg-rose-500/15 text-rose-600 dark:text-rose-400 font-bold flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{tr(lang, "تسجيل الخروج", "Sign Out")}</span>
          </button>
        </div>
      </HoverRevealSidebar>

      {/* Main Super-Admin Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Executive Command Bar */}
        <header className="border-b border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#0b121e] px-3 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2.5 relative z-30">
          {/* Brand + Quick Navigation Links */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleHeaderMenuToggle}
              aria-expanded={sidebarPinned}
              className={`min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border spmp-identity-border-hover transition-all duration-150 shrink-0 ${
                sidebarPinned
                  ? "spmp-identity-border spmp-identity-soft-bg shadow-xs"
                  : "border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f1828]"
              }`}
              title={
                sidebarPinned
                  ? tr(lang, "طي القائمة الجانبية", "Collapse Sidebar")
                  : tr(lang, "فتح / تثبيت القائمة الجانبية", "Expand & Pin Sidebar")
              }
              aria-label={tr(lang, "فتح أو طي القائمة الجانبية", "Toggle Navigation Menu")}
            >
              <Menu className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setSection("all_stores")}
              className="inline-flex items-center gap-2 text-start whitespace-nowrap shrink-0"
            >
              <StoreLogo
                name={tr(lang, studioForm.platformBrandAr, studioForm.platformBrandEn)}
                imageUrl={platformLogoUrl}
                className="w-7 h-7 spmp-identity-border"
              />
              <span className="font-bold text-sm text-slate-900 dark:text-white">
                SPMP <span className="spmp-identity-text">SpareParts-YE</span>
              </span>
            </button>

            <nav className="hidden xl:flex items-center gap-5 ms-3 text-xs font-medium text-slate-600 dark:text-slate-300">
              <button
                type="button"
                onClick={() => setSection("onboarding_workspaces")}
                className="spmp-identity-text-hover transition-colors whitespace-nowrap shrink-0"
              >
                {tr(lang, "المتاجر النشطة", "Active Stores")}
              </button>
              <button
                type="button"
                onClick={() => navigateTo("marketplace")}
                className="spmp-identity-text-hover transition-colors whitespace-nowrap shrink-0"
              >
                {tr(lang, "السوق الموحد", "Unified Marketplace")}
              </button>
              <button
                type="button"
                onClick={() => setSection("backups_recovery")}
                className="spmp-identity-text-hover transition-colors whitespace-nowrap shrink-0"
              >
                {tr(lang, "النسخ الاحتياطي", "DB Backups")}
              </button>
              <button
                type="button"
                onClick={() => setSection("communications_logs")}
                className="spmp-identity-text-hover transition-colors whitespace-nowrap shrink-0"
              >
                {tr(lang, "بوابات التواصل", "Comms Gateways")}
              </button>
            </nav>
          </div>

          {/* Right Controls: Quick Jump, Alerts, Theme, Lang, Super-Admin Profile Dropdown */}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {/* Mobile Section Jump */}
            <select
              value={section}
              onChange={(e) => setSection(e.target.value as AdminSectionId)}
              className="md:hidden max-w-40 px-2 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0f1828]"
            >
              {navItems.map((n) => (
                <option key={n.id} value={n.id}>
                  {tr(lang, n.labelAr, n.labelEn)}
                </option>
              ))}
            </select>

            {/* Quick Jump Button (Ctrl+K) */}
            <button
              type="button"
              onClick={() => setQuickJumpOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f1828] spmp-identity-border-hover text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Search className="w-3.5 h-3.5 spmp-identity-text" />
              <span>{tr(lang, "انتقال سريع", "Quick Jump")}</span>
            </button>

            <HeaderStandaloneAndThemeControls />

            {/* Notifications Bell Popover */}
            <NotificationCenterBell
              lang={lang}
              titleAr="تنبيهات الحوكمة والتشغيل"
              titleEn="Governance & Ops Alerts"
              items={adminNotificationItems}
              unreadCount={adminUnreadCount}
              extraBadgeCount={
                pendingOpsApprovalsCount +
                pendingSaasProofs.length +
                regRequests.filter((r) => r.status === "pending").length
              }
              open={notifOpen}
              onOpenChange={(next) => {
                setNotifOpen(next);
                if (next) setUserMenuOpen(false);
              }}
              onRefresh={loadAdminNotifications}
              onMarkRead={handleMarkAdminNotificationRead}
              onMarkAllRead={handleMarkAllAdminNotificationsRead}
              onArchiveRead={handleArchiveReadAdminNotifications}
              onNavigate={(item) => {
                if (item.entityType === "tenant") setSection("all_stores");
                else if (item.targetRoute === "backups") setSection("backups_recovery");
                else if (item.targetRoute === "plans") setSection("plans_quotas");
                else setSection("approvals_drafts");
              }}
              buttonClassName="relative p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f1828] spmp-identity-border-hover shrink-0"
              quickLinks={[
                {
                  id: "approvals",
                  labelAr: "اعتمادات وسندات اشتراك معلقة",
                  labelEn: "Pending Approvals & Proofs",
                  badge: pendingOpsApprovalsCount + pendingSaasProofs.length,
                  onClick: () => setSection("approvals_drafts"),
                },
                {
                  id: "stores",
                  labelAr: "طلبات تسجيل متاجر جديدة",
                  labelEn: "Merchant Store Applications",
                  badge: regRequests.filter((r) => r.status === "pending").length,
                  onClick: () => setSection("all_stores"),
                },
                {
                  id: "backups",
                  labelAr: "فحص النسخ الاحتياطي المحلي (7 أيام)",
                  labelEn: "7-Day Backup Retention Check",
                  icon: <HardDrive className="w-3.5 h-3.5 spmp-identity-text" />,
                  onClick: () => setSection("backups_recovery"),
                },
              ]}
            />

            {/* Theme Light/Dark */}
            <button
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              title={tr(lang, "تبديل المظهر", "Toggle Light/Dark")}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f1828] spmp-identity-border-hover shrink-0"
            >
              {theme === "dark" ? (
                <Sun className="w-3.5 h-3.5 spmp-identity-text" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-slate-600" />
              )}
            </button>

            {/* Language Switcher */}
            <button
              type="button"
              onClick={() => setLang(lang === "ar" ? "en" : "ar")}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f1828] spmp-identity-border-hover text-xs font-bold whitespace-nowrap shrink-0"
            >
              <Globe className="w-3.5 h-3.5 spmp-identity-text" />
              <span>{lang === "ar" ? "EN" : "ع"}</span>
            </button>

            {/* Super-Admin Account Profile Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setUserMenuOpen((v) => !v);
                  setNotifOpen(false);
                }}
                className="inline-flex items-center gap-2 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#111b2c] ps-2.5 pe-1.5 py-1 text-xs font-semibold spmp-identity-border-hover transition-colors shrink-0"
              >
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                <span className="hidden sm:inline max-w-36 truncate text-slate-900 dark:text-white">
                  {adminDisplayName}
                </span>
                <span className="font-mono text-[10px] font-bold spmp-identity-text">
                  ADMIN
                </span>
                <UserAvatar
                  name={adminDisplayName}
                  imageUrl={String(meData?.avatar_url || "") || undefined}
                  className="w-7 h-7 shrink-0"
                />
              </button>

              {userMenuOpen && (
                <div className="absolute end-0 mt-2 w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#101929] shadow-2xl p-3 text-xs z-50 space-y-2">
                  {/* Profile Header */}
                  <div className="flex items-center justify-between gap-3 p-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-bold text-sm text-slate-900 dark:text-white truncate">
                        {adminDisplayName}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 truncate" dir="ltr">
                        {adminPhoneDisplay}
                      </p>
                      <p className="text-[11px] font-semibold spmp-identity-text">
                        {tr(lang, "مدير المنصة السيادي", "Platform Super Admin")}
                      </p>
                    </div>
                    <UserAvatar
                      name={adminDisplayName}
                      imageUrl={String(meData?.avatar_url || "") || undefined}
                      className="w-11 h-11 shrink-0"
                    />
                  </div>

                  {/* Menu Actions */}
                  <div className="space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        setPanelTab("user_profile");
                        setPanelOpen(true);
                        void loadAccountAndUsers();
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/70 font-semibold text-slate-800 dark:text-slate-200"
                    >
                      <span>{tr(lang, "الملف الشخصي السريع والصورة", "Quick Profile & Avatar")}</span>
                      <UserRoundCog className="w-4 h-4 spmp-identity-text" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        setSection("my_profile_security");
                        void loadAccountAndUsers();
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/70 font-semibold text-slate-800 dark:text-slate-200"
                    >
                      <span>{tr(lang, "تغيير / استعادة كلمة المرور", "Change / Reset Password")}</span>
                      <KeyRound className="w-4 h-4 spmp-identity-text" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        setSection("my_profile_security");
                        void loadAccountAndUsers();
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/70 font-semibold text-slate-800 dark:text-slate-200"
                    >
                      <span>{tr(lang, "إعدادات الحساب والسمات الكاملة", "Full Account, Themes & Sessions")}</span>
                      <Sliders className="w-4 h-4 spmp-identity-text" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        setPanelTab("store_profile");
                        setPanelOpen(true);
                        void loadSelectedStoreProfile(selectedStoreSlugForProfile);
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/70 font-semibold text-slate-800 dark:text-slate-200"
                    >
                      <span>{tr(lang, "هوية المتاجر ونطاقات CNAME", "Store Branding & CNAME")}</span>
                      <Building2 className="w-4 h-4 spmp-identity-text" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        setAdminLocked(true);
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/70 font-semibold text-slate-700 dark:text-slate-300"
                    >
                      <span>{tr(lang, "قفل شاشة المشغل", "Lock Operator Console")}</span>
                      <Lock className="w-4 h-4 text-slate-400" />
                    </button>
                  </div>

                  <div className="pt-1 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        void handlePasswordLogout();
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-rose-500/10 text-rose-600 dark:text-rose-400 font-bold"
                    >
                      <span>{tr(lang, "تسجيل الخروج", "Sign Out")}</span>
                      <LogOut className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {(adminJobs.activeJob || adminJobs.jobError) && (
          <section
            data-testid="spmp-platform-admin-live-panel"
            className="mx-4 sm:mx-6 mt-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-3 space-y-1.5"
          >
            <div className="text-xs font-semibold">Async Fleet Provisioning &amp; Migration Job</div>
            {adminJobs.activeJob && (
              <div className="text-xs font-mono tabular-nums">
                Job <bdi dir="ltr">{adminJobs.activeJob.jobId}</bdi>:{" "}
                <strong>{adminJobs.activeJob.status}</strong> ({adminJobs.activeJob.progressPct ?? 0}
                %)
              </div>
            )}
            {adminJobs.jobError && <div className="text-xs text-rose-600">{adminJobs.jobError}</div>}
          </section>
        )}

        <main className="flex-1 p-4 sm:p-6 space-y-6 max-w-[1420px] w-full mx-auto min-w-0">
          {/* Persistent Sovereign Executive Title + 4 Hero KPIs + Underline Tab Bar */}
          <section className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                  {tr(
                    lang,
                    "لوحة تحكم مدير المنصة والمستأجرين",
                    "Platform & Multi-Store Super-Admin Command Center"
                  )}
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {tr(
                    lang,
                    "إدارة المتاجر المشتركة، الباقات، الحصص، نطاقات CNAME، بوابات الدفع والتواصل، النسخ الاحتياطي، وحسابات الملاك.",
                    "Manage isolated spare-parts stores, 3-currency SaaS plans, CNAME domains, payment & comms gateways, SHA-256 backups, and owners."
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigateTo("landing")}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] spmp-identity-border-hover text-xs font-bold whitespace-nowrap shrink-0 transition-colors"
                >
                  {tr(lang, "صفحة المنصة الرئيسية", "Main Platform Page")}
                </button>
                {import.meta.env.DEV && isDemoDataEnabled() && (
                  <button
                    type="button"
                    onClick={resetSampleData}
                    title={tr(lang, "استعادة البيانات النموذجية", "Reset Demo Dataset")}
                    className="p-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d1522] spmp-identity-border-hover text-slate-500 shrink-0"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* 4 Hero KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <button
                type="button"
                onClick={() => setSection("all_stores")}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] spmp-identity-border-hover p-4 text-start transition-colors space-y-2"
              >
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>{tr(lang, "المتاجر النشطة", "Active Stores")}</span>
                  <Building2 className="w-4 h-4 spmp-identity-text" />
                </div>
                <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                  {activeStoresCount} / {state.stores.length}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setSection("platform_overview")}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] spmp-identity-border-hover p-4 text-start transition-colors space-y-2"
              >
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>{tr(lang, "إجمالي GMV المنصة (YER)", "Total Platform GMV (YER)")}</span>
                  <TrendingUp className="w-4 h-4 spmp-identity-text" />
                </div>
                <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                  {totalPlatformGmvYer.toLocaleString()}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setSection("all_stores")}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] spmp-identity-border-hover p-4 text-start transition-colors space-y-2"
              >
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>{tr(lang, "إجمالي الأصناف والطلبات", "Indexed SKUs & Orders")}</span>
                  <Check className="w-4 h-4 spmp-identity-text" />
                </div>
                <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                  {state.parts.length + state.orders.length}
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setPanelTab("store_profile");
                  setPanelOpen(true);
                  void loadSelectedStoreProfile(selectedStoreSlugForProfile);
                }}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] spmp-identity-border-hover p-4 text-start transition-colors space-y-2"
              >
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>{tr(lang, "نطاقات CNAME الموثقة", "Verified CNAME Domains")}</span>
                  <Globe className="w-4 h-4 spmp-identity-text" />
                </div>
                <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                  {verifiedCnameCount}
                </p>
              </button>
            </div>

            {/* Clean Horizontal Underline Sub-Navigation Tab Bar */}
            <div className="border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
              <div className="flex items-center gap-6 min-w-max">
                {horizontalTabOrder.map((tabId) => {
                  const item = navItems.find((n) => n.id === tabId);
                  if (!item) return null;
                  const active = section === tabId;
                  return (
                    <button
                      key={tabId}
                      type="button"
                      onClick={() => setSection(tabId)}
                      className={`pb-3 text-xs font-bold border-b-2 transition-colors whitespace-nowrap shrink-0 ${active
                          ? "spmp-identity-underline text-slate-900 dark:text-white"
                          : "border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                        }`}
                    >
                      {tr(lang, item.tabLabelAr, item.tabLabelEn)}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
          {/* ================================================================
              1. EXECUTIVE PLATFORM OVERVIEW
             ================================================================ */}
          {section === "platform_overview" && (
            <section className="space-y-6">
              <UniversalFormOpsBar
                scope="platform"
                module="platform_stores"
                formKey="super_admin_executive_overview"
                titleAr="التقرير التنفيذي الموحد لمنصة قطع الغيار والمستودعات (SPMP)"
                titleEn="SPMP Executive Platform & Multi-Store Fleet Report"
              />

              <div className="grid grid-cols-2 lg:grid-cols-6 gap-3.5">
                <div className="spmp-card p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "المتاجر المسجلة", "Provisioned Stores")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                    {state.stores.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {state.stores.filter((s) => s.isActive).length}{" "}
                    {tr(lang, "نشطة", "active")}
                  </p>
                </div>

                <div className="spmp-card p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "الأصناف المفهرسة OEM", "Indexed OEM SKUs")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1">
                    {state.parts.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {state.warehouses.length} {tr(lang, "مستودعات", "warehouses")}
                  </p>
                </div>

                <div className="spmp-card p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "تقييم المخزون الإجمالي", "Fleet Stock Valuation")}
                  </p>
                  <p className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums mt-1.5">
                    {formatMoney(totalInventoryValuationYer, "YER")}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {tr(lang, "معادل بالريال", "YER equivalent")}
                  </p>
                </div>

                <div className="spmp-card p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "الاعتمادات التشغيلية", "Pending Approvals")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1">
                    {pendingOpsApprovalsCount + pendingSaasProofs.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {state.operationalDrafts.length} {tr(lang, "مسودات محفوظة", "saved drafts")}
                  </p>
                </div>

                <div className="spmp-card p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "المستخدمون والجلسات", "Users & Sessions")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                    {adminUsers.length || state.stores.length + 2}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    {globalSessions.length} {tr(lang, "جلسة حية", "live sessions")}
                  </p>
                </div>

                <div className="spmp-card p-4 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "قاعدة البيانات المحلية", "Local IndexedDB")}
                  </p>
                  <p className="font-mono text-xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1">
                    v{localDbTelemetry.serverVectorClock}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {localDbTelemetry.effectiveOnline
                      ? tr(lang, "متصل ومزامن", "Online & Synced")
                      : tr(lang, "وضع أوفلاين", "Offline Queue")}
                  </p>
                </div>
              </div>

              {/* Quick Command Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 text-xs">
                <button
                  type="button"
                  onClick={() => setSection("landing_studio")}
                  className="spmp-card spmp-cycle-always rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 text-start space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {tr(lang, "استوديو الصفحة الرئيسية والسمات", "Landing Page Studio & Themes")}
                    </span>
                    <Palette className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <p className="text-slate-500 dark:text-slate-400">
                    {tr(
                      lang,
                      "تحكم مباشر بنصوص الواجهة، حسابات التسوية، والألوان وإضاءة الحواف.",
                      "Edit live landing copy, settlement accounts, accent palette, and glow cycle."
                    )}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSection("platform_users")}
                  className="spmp-card rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 text-start space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {tr(lang, "مركز المستخدمين والجلسات", "Platform Users & Sessions CP")}
                    </span>
                    <Users className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <p className="text-slate-500 dark:text-slate-400">
                    {tr(
                      lang,
                      "إدارة الأدوار، تجميد الحسابات، إعادة تعيين كلمات المرور، وإنهاء الجلسات.",
                      "Manage platform roles, suspend accounts, reset passwords, and revoke sessions."
                    )}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSection("approvals_drafts")}
                  className="spmp-card rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 text-start space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {tr(lang, "طابور الاعتمادات والمسودات", "Approvals & Drafts Engine")}
                    </span>
                    <ClipboardCheck className="w-4 h-4 text-amber-500" />
                  </div>
                  <p className="text-slate-500 dark:text-slate-400">
                    {tr(
                      lang,
                      "مراجعة واعتماد أو إرجاع العمليات الحساسة وإشعارات سداد الاشتراكات.",
                      "Approve, return to draft, or reject platform & store maker-checker operations."
                    )}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSection("geo_maps")}
                  className="spmp-card rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 text-start space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {tr(lang, "خريطة المستودعات والتوريد", "Google Maps Fleet & Routes")}
                    </span>
                    <Compass className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <p className="text-slate-500 dark:text-slate-400">
                    {tr(
                      lang,
                      "استعراض مراكز قطع الغيار والمستودعات وحساب مسارات التوصيل بين المدن.",
                      "Search regional spare-parts hubs and compute live driving routes & ETAs."
                    )}
                  </p>
                </button>
              </div>

              {/* Stores Fleet Health Table + Recent Audit Feed */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 spmp-card rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, "حالة أسطول المتاجر والباقات", "Stores Fleet & Subscription Health")}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSection("all_stores")}
                      className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      {tr(lang, "إدارة جميع المتاجر", "Manage All Stores")}
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-start">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-[#1c382f] text-slate-500">
                          <th className="py-2 text-start">{tr(lang, "المتجر", "Store")}</th>
                          <th className="py-2 text-start">{tr(lang, "المدينة", "City")}</th>
                          <th className="py-2 text-start">{tr(lang, "الباقة", "Plan")}</th>
                          <th className="py-2 text-end">{tr(lang, "الأصناف", "SKUs")}</th>
                          <th className="py-2 text-end">{tr(lang, "الحالة", "Status")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                        {state.stores.map((st) => {
                          const skuCount = state.parts.filter((p) => p.storeSlug === st.slug).length;
                          return (
                            <tr key={st.id} className="hover:bg-slate-50/70 dark:hover:bg-[#0e221c]">
                              <td className="py-2.5 font-semibold text-slate-900 dark:text-white">
                                {tr(lang, st.nameAr, st.nameEn)}
                                <span className="block font-mono text-[11px] text-slate-500">
                                  {st.slug}
                                </span>
                              </td>
                              <td className="py-2.5">{tr(lang, st.cityAr, st.cityEn)}</td>
                              <td className="py-2.5 font-mono uppercase">
                                {st.planTier} · {st.defaultCurrency}
                              </td>
                              <td className="py-2.5 text-end font-mono tabular-nums">{skuCount}</td>
                              <td className="py-2.5 text-end font-semibold">
                                <span
                                  className={
                                    st.isActive
                                      ? "text-emerald-700 dark:text-emerald-400"
                                      : "text-rose-600 dark:text-rose-400"
                                  }
                                >
                                  {st.isActive
                                    ? tr(lang, "نشط", "Active")
                                    : tr(lang, "موقوف", "Suspended")}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="lg:col-span-5 spmp-card rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, "آخر أحداث حوكمة المنصة", "Recent Governance Events")}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSection("audit_log")}
                      className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      {tr(lang, "السجل الكامل", "Full Audit Log")}
                    </button>
                  </div>

                  <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl text-xs">
                    {state.auditLogs.slice(0, 6).map((log) => (
                      <div key={log.id} className="p-3 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                          <span>{log.scope.toUpperCase()}</span>
                          <span>{log.timestamp}</span>
                        </div>
                        <p className="font-semibold text-slate-800 dark:text-emerald-50">
                          {tr(lang, log.actionAr, log.actionEn)}
                        </p>
                        <p className="text-slate-500">
                          {log.actor} · {log.target}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* 1,000+ Concurrent Users & Double-Click Protection Live Monitor + Stress Test */}
              <AdminConcurrencyBenchmarkCard lang={lang} />
            </section>
          )}

          {/* ================================================================
              2. ALL STORES FLEET & PROVISIONING
             ================================================================ */}
          {section === "all_stores" && (
            <section className="spmp-card rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 sm:p-6 space-y-5">
              <UniversalFormOpsBar
                scope="platform"
                module="platform_stores"
                formKey="platform_stores_fleet_registry"
                titleAr="سجل أسطول المتاجر المعزولة والباقات والنطاقات الفرعية"
                titleEn="SPMP Isolated Stores Fleet, Plans & Subdomains Registry"
              />

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-white">
                    {tr(lang, "إدارة جميع المتاجر على منصة SPMP", "All Provisioned Stores on SPMP")}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "إنشاء متاجر جديدة، تعديل الباقات والعملات، تخصيص سمة الهوية لكل متجر، وضبط النطاقات الفرعية.",
                      "Provision new stores, edit plans & currencies, customize per-store identity themes, and configure subdomains."
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={storeSearchQuery}
                    onChange={(e) => setStoreSearchQuery(e.target.value)}
                    placeholder={tr(lang, "بحث باسم المتجر أو المعرّف...", "Search store or slug...")}
                    className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setCreateModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl spmp-identity-btn text-xs font-bold whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{tr(lang, "تأسيس متجر جديد", "Provision New Store")}</span>
                  </button>
                </div>
              </div>

              {/* Merchant Registration Queue */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                      {tr(
                        lang,
                        "طلبات تسجيل التجار والمتاجر الجديدة",
                        "Merchant Registration Applications Queue"
                      )}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {tr(
                        lang,
                        "مراجعة طلبات المتاجر المقدمة واعتمادها لتوليد المتجر والهوية والمستودع الرئيسي.",
                        "Review incoming merchant applications and approve to provision store workspace & WH-MAIN."
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {(["pending", "approved", "rejected", "all"] as const).map((stFilter) => (
                      <button
                        key={stFilter}
                        type="button"
                        onClick={() => setRegStatusFilter(stFilter)}
                        className={`px-2.5 py-1 rounded-lg font-semibold border whitespace-nowrap ${regStatusFilter === stFilter
                            ? "spmp-identity-btn border-transparent"
                            : "bg-white dark:bg-[#111b2c] border-slate-300 dark:border-slate-700"
                          }`}
                      >
                        {stFilter === "pending"
                          ? tr(lang, "قيد المراجعة", "Pending")
                          : stFilter === "approved"
                            ? tr(lang, "معتمد", "Approved")
                            : stFilter === "rejected"
                              ? tr(lang, "مرفوض", "Rejected")
                              : tr(lang, "الكل", "All")}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => void loadMerchantRegistrations()}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111b2c] font-semibold"
                    >
                      {tr(lang, "تحديث", "Refresh")}
                    </button>
                  </div>
                </div>

                {regQueueError && <p className="text-xs text-rose-600">{regQueueError}</p>}
                {regQueueNotice && (
                  <p className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold">
                    {regQueueNotice}
                  </p>
                )}

                {regLoading ? (
                  <p className="text-xs text-slate-500">
                    {tr(lang, "جارٍ تحميل الطلبات...", "Loading requests...")}
                  </p>
                ) : regRequests.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    {tr(
                      lang,
                      "لا توجد طلبات تسجيل ضمن هذا التصنيف.",
                      "No registration requests in this filter."
                    )}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] text-xs">
                    {regRequests.map((req) => (
                      <div
                        key={req.id}
                        className="p-3.5 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <p className="font-bold text-slate-900 dark:text-white">
                            {req.brand_name_ar || req.name}{" "}
                            <span className="font-mono text-slate-500">({req.slug})</span>
                          </p>
                          <p className="text-slate-500">
                            {req.contact_name} · {req.phone || req.contact_email || "—"} ·{" "}
                            <span className="font-mono uppercase">
                              {req.plan_tier} ({req.default_currency})
                            </span>
                          </p>
                        </div>
                        {req.status === "pending" ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={regReviewNotes[req.id] || ""}
                              onChange={(e) =>
                                setRegReviewNotes((prev) => ({
                                  ...prev,
                                  [req.id]: e.target.value,
                                }))
                              }
                              placeholder={tr(lang, "ملاحظة المراجعة...", "Review note...")}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                            />
                            <button
                              type="button"
                              disabled={regActionBusyId === req.id}
                              onClick={() => void handleReviewRegistration(req.id, "approve")}
                              className="px-3 py-1.5 rounded-lg spmp-identity-btn font-bold"
                            >
                              {tr(lang, "اعتماد وتفعيل", "Approve")}
                            </button>
                            <button
                              type="button"
                              disabled={regActionBusyId === req.id}
                              onClick={() => void handleReviewRegistration(req.id, "reject")}
                              className="px-3 py-1.5 rounded-lg border border-rose-400 text-rose-600 font-bold"
                            >
                              {tr(lang, "رفض", "Reject")}
                            </button>
                          </div>
                        ) : (
                          <span className="font-mono font-bold uppercase">{req.status}</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Provisioned Stores Fleet Table */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-xs text-start">
                  <thead className="bg-slate-50 dark:bg-[#09101a] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-3.5 py-3 text-start">{tr(lang, "المتجر والمعرّف والهوية", "Store, Slug & Theme")}</th>
                      <th className="px-3.5 py-3 text-start">{tr(lang, "القطاع والمدينة", "Vertical & City")}</th>
                      <th className="px-3.5 py-3 text-start">{tr(lang, "الباقة والعملة", "Plan & Currency")}</th>
                      <th className="px-3.5 py-3 text-center">{tr(lang, "السوق الموحد", "Marketplace")}</th>
                      <th className="px-3.5 py-3 text-end">{tr(lang, "الأصناف", "SKUs")}</th>
                      <th className="px-3.5 py-3 text-center">{tr(lang, "الحالة", "Status")}</th>
                      <th className="px-3.5 py-3 text-end">{tr(lang, "إجراءات التحكم", "Platform Controls")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredStores.map((st) => {
                      const skuCount = state.parts.filter((p) => p.storeSlug === st.slug).length;
                      const stTheme = getIdentityThemeMeta(st.accentTheme, "emerald", st.primaryColor);
                      return (
                        <tr key={st.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                          <td className="px-3.5 py-3">
                            <div className="flex items-center gap-2.5">
                              <StoreLogo
                                name={tr(lang, st.nameAr, st.nameEn)}
                                imageUrl={st.logoUrl}
                                className="w-8 h-8 shrink-0"
                              />
                              <div>
                                <p className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                                  <span>{tr(lang, st.nameAr, st.nameEn)}</span>
                                  <span
                                    className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-black/10 dark:ring-white/20"
                                    style={{ backgroundColor: stTheme.accentHex }}
                                    title={tr(lang, stTheme.labelAr, stTheme.labelEn)}
                                  />
                                </p>
                                <p className="font-mono text-[11px] text-slate-500" dir="ltr">
                                  {st.slug}.spareparts-ye.online · {stTheme.id}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="px-3.5 py-3">
                            <p className="font-medium">{labelVertical(lang, st.primaryVertical)}</p>
                            <p className="text-[11px] text-slate-500">
                              {tr(lang, st.cityAr, st.cityEn)} · <bdi dir="ltr">{st.phone}</bdi>
                            </p>
                          </td>
                          <td className="px-3.5 py-3">
                            <div className="flex items-center gap-1.5">
                              <select
                                value={st.planTier}
                                onChange={(e) =>
                                  updateStoreBranding(st.slug, {
                                    planTier: e.target.value as PlanTierId,
                                  })
                                }
                                className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a] font-mono uppercase text-[11px]"
                              >
                                <option value="starter">STARTER</option>
                                <option value="pro">PRO</option>
                                <option value="enterprise">ENTERPRISE</option>
                              </select>
                              <select
                                value={st.defaultCurrency}
                                onChange={(e) =>
                                  updateStoreBranding(st.slug, {
                                    defaultCurrency: e.target.value as Currency,
                                  })
                                }
                                className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a] font-mono text-[11px]"
                              >
                                <option value="YER">YER</option>
                                <option value="SAR">SAR</option>
                                <option value="USD">USD</option>
                              </select>
                            </div>
                          </td>
                          <td className="px-3.5 py-3 text-center">
                            <input
                              type="checkbox"
                              checked={st.marketplaceOptIn}
                              onChange={(e) =>
                                updateStoreBranding(st.slug, {
                                  marketplaceOptIn: e.target.checked,
                                })
                              }
                              className="w-4 h-4 cursor-pointer"
                            />
                          </td>
                          <td className="px-3.5 py-3 text-end font-mono font-bold tabular-nums">
                            {skuCount}
                          </td>
                          <td className="px-3.5 py-3 text-center font-semibold">
                            <span
                              className={
                                st.isActive
                                  ? "text-emerald-700 dark:text-emerald-400"
                                  : "text-rose-600 dark:text-rose-400"
                              }
                            >
                              {st.isActive
                                ? tr(lang, "نشط", "Active")
                                : tr(lang, "موقوف", "Suspended")}
                            </span>
                          </td>
                          <td className="px-3.5 py-3 text-end">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  updateStoreBranding(st.slug, {
                                    cnameVerified: !st.cnameVerified,
                                  })
                                }
                                className={`px-2.5 py-1 rounded-lg border font-semibold whitespace-nowrap ${st.cnameVerified
                                    ? "spmp-identity-border spmp-identity-text"
                                    : "border-slate-300 dark:border-slate-700 text-slate-500"
                                  }`}
                                title={tr(lang, "توثيق نطاق CNAME", "Toggle Verified CNAME")}
                              >
                                {st.cnameVerified ? "CNAME ✓" : "CNAME"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedStoreSlugForProfile(st.slug);
                                  setPanelTab("store_profile");
                                  setPanelOpen(true);
                                  void loadSelectedStoreProfile(st.slug);
                                }}
                                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 spmp-identity-border-hover font-semibold whitespace-nowrap"
                              >
                                {tr(lang, "الهوية والسمة", "Branding & Theme")}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveStoreSlug(st.slug);
                                  navigateTo("workspace", st.slug);
                                }}
                                className="px-2.5 py-1 rounded-lg spmp-identity-btn font-bold whitespace-nowrap"
                              >
                                {tr(lang, "ERP المتجر", "Store ERP")}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveStoreSlug(st.slug);
                                  navigateTo("hub", st.slug);
                                }}
                                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 spmp-identity-border-hover font-semibold whitespace-nowrap"
                              >
                                {tr(lang, "بوابة المتجر", "Store Hub")}
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleStoreActive(st.slug)}
                                className={`px-2.5 py-1 rounded-lg border font-semibold whitespace-nowrap ${st.isActive
                                    ? "border-rose-400/70 text-rose-600 dark:text-rose-400"
                                    : "border-emerald-500 text-emerald-700 dark:text-emerald-300"
                                  }`}
                              >
                                {st.isActive
                                  ? tr(lang, "تعليق", "Suspend")
                                  : tr(lang, "تفعيل", "Activate")}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* ================================================================
              3. PLATFORM USERS & GLOBAL SESSIONS CONTROL PANEL
             ================================================================ */}
          {section === "platform_users" && (
            <section className="space-y-5">
              <UniversalFormOpsBar
                scope="platform"
                module="platform_users"
                formKey="platform_users_and_sessions"
                titleAr="سجل مستخدمي المنصة والأدوار والجلسات النشطة"
                titleEn="Platform Users, Roles & Active Global Sessions Register"
              />

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Create Platform User Form */}
                <form
                  onSubmit={handleCreateAdminUser}
                  className="lg:col-span-4 spmp-card rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-3 text-xs"
                >
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Plus className="w-4 h-4 text-emerald-600" />
                    <span>{tr(lang, "إنشاء مستخدم جديد على المنصة", "Create Platform User")}</span>
                  </h2>
                  <div>
                    <label className="block font-semibold mb-1">
                      {tr(lang, "الاسم الكامل", "Full Name")}
                    </label>
                    <input
                      type="text"
                      required
                      value={newUserName}
                      onChange={(e) => setNewUserName(e.target.value)}
                      placeholder={tr(lang, "م. سالم العولقي", "Eng. Salem Al-Awlaqi")}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">
                      {tr(lang, "البريد الإلكتروني", "Email Address")}
                    </label>
                    <input
                      type="email"
                      required
                      dir="ltr"
                      value={newUserEmail}
                      onChange={(e) => setNewUserEmail(e.target.value)}
                      placeholder="operator@spareparts-ye.online"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">
                      {tr(lang, "كلمة المرور الأولية", "Initial Password")}
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={newUserPassword}
                      onChange={(e) => setNewUserPassword(e.target.value)}
                      placeholder="********"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">
                      {tr(lang, "الدور والصلاحية", "Platform Role")}
                    </label>
                    <select
                      value={newUserRole}
                      onChange={(e) => setNewUserRole(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                    >
                      <option value="SUPER_ADMIN">SUPER_ADMIN</option>
                      <option value="PLATFORM_ADMIN">PLATFORM_ADMIN</option>
                      <option value="OPS_SUPPORT">OPS_SUPPORT</option>
                      <option value="MERCHANT">MERCHANT</option>
                      <option value="STORE_USER">STORE_USER</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    className="w-full py-2.5 rounded-xl spmp-identity-btn font-bold"
                  >
                    {tr(lang, "إضافة وتفعيل المستخدم", "Create & Activate User")}
                  </button>
                </form>

                {/* Users Management Table */}
                <div className="lg:col-span-8 spmp-card rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                      {tr(lang, "إدارة الحسابات والأدوار وكلمات المرور", "Platform Accounts & Role Matrix")}
                    </h2>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={usersSearch}
                        onChange={(e) => setUsersSearch(e.target.value)}
                        placeholder={tr(lang, "بحث بالاسم أو البريد...", "Filter users...")}
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                      />
                      <button
                        type="button"
                        onClick={() => void loadAccountAndUsers()}
                        className="p-2 rounded-xl border border-slate-300 dark:border-[#214237]"
                        title={tr(lang, "تحديث", "Refresh")}
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#1c382f]">
                    <table className="w-full text-start">
                      <thead className="bg-slate-50 dark:bg-[#081511] border-b border-slate-200 dark:border-[#1c382f]">
                        <tr>
                          <th className="px-3 py-2.5 text-start">{tr(lang, "المستخدم", "User")}</th>
                          <th className="px-3 py-2.5 text-start">{tr(lang, "الدور", "Role")}</th>
                          <th className="px-3 py-2.5 text-center">{tr(lang, "الحالة", "Status")}</th>
                          <th className="px-3 py-2.5 text-end">{tr(lang, "إعادة تعيين كلمة المرور / التحكم", "Password Reset & Actions")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                        {filteredUsers.map((u) => {
                          const uid = String(u.user_id || u.email);
                          const isActive = u.is_active !== false;
                          return (
                            <tr key={uid}>
                              <td className="px-3 py-2.5">
                                <p className="font-bold text-slate-900 dark:text-white">
                                  {String(u.full_name || "—")}
                                </p>
                                <p className="font-mono text-[11px] text-slate-500" dir="ltr">
                                  {String(u.email || "")}
                                </p>
                              </td>
                              <td className="px-3 py-2.5">
                                <select
                                  value={String(u.platform_role || "STORE_USER")}
                                  onChange={(e) =>
                                    void handlePatchPlatformUser(uid, {
                                      platform_role: e.target.value,
                                    })
                                  }
                                  className="px-2 py-1 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091813] font-mono text-[11px]"
                                >
                                  <option value="SUPER_ADMIN">SUPER_ADMIN</option>
                                  <option value="PLATFORM_ADMIN">PLATFORM_ADMIN</option>
                                  <option value="OPS_SUPPORT">OPS_SUPPORT</option>
                                  <option value="MERCHANT">MERCHANT</option>
                                  <option value="STORE_USER">STORE_USER</option>
                                </select>
                              </td>
                              <td className="px-3 py-2.5 text-center font-semibold">
                                <span
                                  className={
                                    isActive
                                      ? "text-emerald-700 dark:text-emerald-400"
                                      : "text-rose-600 dark:text-rose-400"
                                  }
                                >
                                  {isActive
                                    ? tr(lang, "نشط", "Active")
                                    : tr(lang, "موقوف", "Suspended")}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-end">
                                <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                  <input
                                    type="password"
                                    value={tempResetPwByUser[uid] || ""}
                                    onChange={(e) =>
                                      setTempResetPwByUser((prev) => ({
                                        ...prev,
                                        [uid]: e.target.value,
                                      }))
                                    }
                                    placeholder={tr(lang, "كلمة مرور جديدة...", "New password...")}
                                    className="w-28 px-2 py-1 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                                  />
                                  <button
                                    type="button"
                                    disabled={(tempResetPwByUser[uid] || "").length < 6}
                                    onClick={() =>
                                      void handlePatchPlatformUser(uid, {
                                        new_password: tempResetPwByUser[uid],
                                      })
                                    }
                                    className="px-2 py-1 rounded-lg border border-emerald-600 text-emerald-700 dark:text-emerald-300 font-semibold disabled:opacity-40"
                                  >
                                    <KeyRound className="w-3.5 h-3.5 inline" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handlePatchPlatformUser(uid, { is_active: !isActive })
                                    }
                                    className={`px-2.5 py-1 rounded-lg border font-semibold ${isActive
                                        ? "border-rose-400 text-rose-600"
                                        : "border-emerald-500 text-emerald-700"
                                      }`}
                                  >
                                    {isActive
                                      ? tr(lang, "تجميد", "Suspend")
                                      : tr(lang, "تفعيل", "Activate")}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Global Active Sessions Across Platform */}
              <div className="spmp-card rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    {tr(
                      lang,
                      "مراقبة الجلسات النشطة عبر المنصة والمتاجر",
                      "Global Active Sessions Across Platform & Stores"
                    )}
                  </h2>
                  <span className="font-mono text-slate-500 tabular-nums">
                    {globalSessions.length} {tr(lang, "جلسات متصلة", "active sessions")}
                  </span>
                </div>
                {globalSessions.length === 0 ? (
                  <p className="text-slate-500">
                    {tr(
                      lang,
                      "لا توجد جلسات كلمات مرور مفتوحة حالياً.",
                      "No active user password sessions found."
                    )}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-[#1c382f] rounded-xl border border-slate-200 dark:border-[#1c382f]">
                    {globalSessions.map((sess) => (
                      <div
                        key={sess.session_id}
                        className="p-3 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div>
                          <p className="font-bold text-slate-900 dark:text-white">
                            {sess.full_name || sess.email || sess.user_id}{" "}
                            <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                              · {sess.platform_role || "USER"}
                            </span>
                          </p>
                          <p className="font-mono text-[11px] text-slate-500">
                            IP: <bdi dir="ltr">{sess.ip_address}</bdi> ·{" "}
                            {formatDateTimeDdMmYyyy(
                              sess.last_seen_at ? new Date(sess.last_seen_at) : undefined
                            )}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRevokeGlobalSession(sess.session_id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-300 font-semibold"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{tr(lang, "إنهاء الجلسة", "Revoke Session")}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* ================================================================
              4. PLATFORM LANDING PAGE STUDIO & GLOBAL THEME ENGINE
             ================================================================ */}
          {section === "landing_studio" && (
            <section className="spmp-card rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 sm:p-6 space-y-6 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Sparkles className="w-5 h-5 spmp-identity-text" />
                    <span>
                      {tr(
                        lang,
                        "استوديو واجهة المنصة والسمات اللونية المتعددة (Identity & Theme Studio)",
                        "Platform Landing Studio & Multi-Color Identity Theme Engine"
                      )}
                    </span>
                  </h1>
                  <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "تحكم مستقل في هوية لوحة الإدارة العليا (Super-Admin) وهوية الصفحة الرئيسية العامة للمنصة (7 سمات لونية موحدة).",
                      "Independent multi-color identity control for the unified Super-Admin Portal and the Public Landing / Unified Marketplace."
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handlePublishLandingStudio()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl spmp-identity-btn font-bold"
                  >
                    <Check className="w-4 h-4" />
                    <span>{tr(lang, "نشر مباشر على الواجهة", "Publish Live")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={resetPlatformStudioConfig}
                    className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-500"
                  >
                    {tr(lang, "استعادة الافتراضي", "Reset")}
                  </button>
                </div>
              </div>

              {/* 1. Unified Super-Admin Portal Multi-Color Identity Theme Picker */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <Palette className="w-4 h-4 spmp-identity-text" />
                      <span>
                        {tr(
                          lang,
                          "1. هوية لوحة الإدارة العليا الموحدة (Super-Admin Portal Identity Theme)",
                          "1. Super-Admin Portal Unified Multi-Color Identity Theme"
                        )}
                      </span>
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "توحّد هذه السمة جميع القوائم الجانبية، التبويبات، الأزرار الرئيسية، وحواف البطاقات عبر لوحة مدير المنصة بالكامل.",
                        "Unifies all sidebars, underline tabs, primary CTA buttons, and card accents across the entire Super-Admin Portal."
                      )}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] font-bold spmp-identity-text uppercase">
                    {adminAccentTheme}
                  </span>
                </div>

                <IdentityThemeSelector
                  lang={lang}
                  value={adminAccentTheme}
                  onChange={(themeDef) => {
                    setAdminAccentTheme(themeDef.id);
                    setStudioForm((prev) => ({ ...prev, adminAccentTheme: themeDef.id }));
                  }}
                />
              </div>

              {/* 2. Public Platform Landing & Unified Marketplace Default Identity Theme Picker */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <Globe className="w-4 h-4 spmp-identity-text" />
                      <span>
                        {tr(
                          lang,
                          "2. السمة الافتراضية للصفحة الرئيسية والسوق الموحد (Public Platform Theme)",
                          "2. Public Landing & Unified Marketplace Default Identity Theme"
                        )}
                      </span>
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "تطبق على الصفحة الرئيسية للمنصة والسوق الموحد (مع احتفاظ كل متجر معزول بسمته اللونية الخاصة من إعدادات المتجر).",
                        "Applies to the public platform landing and unified marketplace (while each isolated store keeps its own store theme)."
                      )}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] font-bold spmp-identity-text uppercase">
                    {studioForm.defaultAccentTheme}
                  </span>
                </div>

                <IdentityThemeSelector
                  lang={lang}
                  value={studioForm.defaultAccentTheme}
                  onChange={(themeDef) => {
                    setStudioForm((prev) => ({ ...prev, defaultAccentTheme: themeDef.id }));
                    setPlatformAccentTheme(themeDef.id);
                  }}
                />
              </div>

              {/* Platform Official Logo, Browser Tab Favicon & WhatsApp Link Preview */}
              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#081511] p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <StoreLogo
                      name={tr(lang, studioForm.platformBrandAr, studioForm.platformBrandEn)}
                      imageUrl={platformLogoUrl}
                      className="w-12 h-12 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white">
                        {tr(
                          lang,
                          "الشعار الرسمي للمنصة وأيقونة تبويب المتصفح وبطاقة رابط واتساب",
                          "Platform Official Logo, Browser Tab Favicon & WhatsApp Link Preview"
                        )}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(
                          lang,
                          "يظهر هذا الشعار وFavicon في تبويب المتصفح وعند مشاركة رابط المنصة الرسمي في واتساب.",
                          "Displayed in browser tabs and when sharing the official platform URL on WhatsApp."
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] hover:border-emerald-600 font-semibold">
                      {platformBrandUploadBusy === "logo"
                        ? tr(lang, "جارٍ الرفع...", "Uploading...")
                        : tr(lang, "رفع شعار المنصة", "Upload Platform Logo")}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        className="sr-only"
                        disabled={platformBrandUploadBusy !== ""}
                        onChange={(e) => void handlePlatformBrandUpload("logo", e)}
                      />
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] hover:border-emerald-600 font-semibold">
                      {platformBrandUploadBusy === "favicon"
                        ? tr(lang, "جارٍ الرفع...", "Uploading...")
                        : tr(lang, "رفع أيقونة المتصفح (Favicon)", "Upload Platform Favicon")}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        className="sr-only"
                        disabled={platformBrandUploadBusy !== ""}
                        onChange={(e) => void handlePlatformBrandUpload("favicon", e)}
                      />
                    </label>
                  </div>
                </div>

                <WhatsAppBrandPreviewCard
                  lang={lang}
                  title={tr(lang, studioForm.platformBrandAr, studioForm.platformBrandEn)}
                  description={tr(lang, studioForm.heroDescriptionAr, studioForm.heroDescriptionEn)}
                  shareUrl={buildPlatformPublicOrigin("/")}
                  logoUrl={platformLogoUrl}
                  faviconUrl={platformFaviconUrl}
                  whatsappPhone={studioForm.supportWhatsapp || studioForm.supportPhone}
                  accentColor="#059669"
                />
              </div>

              {/* Brand & Hero Editorial Copy */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "اسم المنصة (عربي)", "Platform Brand Title (AR)")}
                  </label>
                  <input
                    type="text"
                    value={studioForm.platformBrandAr}
                    onChange={(e) =>
                      setStudioForm({ ...studioForm, platformBrandAr: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "اسم المنصة (English)", "Platform Brand Title (EN)")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={studioForm.platformBrandEn}
                    onChange={(e) =>
                      setStudioForm({ ...studioForm, platformBrandEn: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "العنوان الرئيسي للواجهة (Hero AR)", "Hero Headline (AR)")}
                  </label>
                  <input
                    type="text"
                    value={studioForm.heroTitleAr}
                    onChange={(e) => setStudioForm({ ...studioForm, heroTitleAr: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "العنوان الرئيسي للواجهة (Hero EN)", "Hero Headline (EN)")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={studioForm.heroTitleEn}
                    onChange={(e) => setStudioForm({ ...studioForm, heroTitleEn: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "الوصف التفصيلي (AR)", "Hero Description (AR)")}
                  </label>
                  <textarea
                    rows={2}
                    value={studioForm.heroDescriptionAr}
                    onChange={(e) =>
                      setStudioForm({ ...studioForm, heroDescriptionAr: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "الوصف التفصيلي (EN)", "Hero Description (EN)")}
                  </label>
                  <textarea
                    rows={2}
                    dir="ltr"
                    value={studioForm.heroDescriptionEn}
                    onChange={(e) =>
                      setStudioForm({ ...studioForm, heroDescriptionEn: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                  />
                </div>
              </div>

              {/* Optional Announcement Banner */}
              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#081511] p-4 space-y-3">
                <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={studioForm.announcementEnabled}
                    onChange={(e) =>
                      setStudioForm({ ...studioForm, announcementEnabled: e.target.checked })
                    }
                    className="accent-emerald-600 w-4 h-4"
                  />
                  <span>
                    {tr(
                      lang,
                      "تفعيل شريط التنويه الرسمي أعلى الصفحة الرئيسية",
                      "Enable Official Top Announcement Banner on Landing Page"
                    )}
                  </span>
                </label>
                {studioForm.announcementEnabled && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={studioForm.announcementAr}
                      onChange={(e) =>
                        setStudioForm({ ...studioForm, announcementAr: e.target.value })
                      }
                      placeholder={tr(lang, "نص التنويه بالعربية...", "Arabic announcement...")}
                      className="px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                    />
                    <input
                      type="text"
                      dir="ltr"
                      value={studioForm.announcementEn}
                      onChange={(e) =>
                        setStudioForm({ ...studioForm, announcementEn: e.target.value })
                      }
                      placeholder="English announcement..."
                      className="px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16]"
                    />
                  </div>
                )}
              </div>

              {/* Settlement Accounts, Support Contacts & App Versions */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "حساب بنك الكريمي الموحد", "Kuraimi Corporate Account")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={studioForm.kuraimiAccount}
                    onChange={(e) =>
                      setStudioForm({ ...studioForm, kuraimiAccount: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "رقم التاجر للمحافظ الإلكترونية", "E-Wallet Merchant ID")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={studioForm.ewalletMerchantId}
                    onChange={(e) =>
                      setStudioForm({ ...studioForm, ewalletMerchantId: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "هاتف الدعم / واتساب المؤسسة", "Support Phone / WhatsApp")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={studioForm.supportPhone}
                    onChange={(e) =>
                      setStudioForm({
                        ...studioForm,
                        supportPhone: e.target.value,
                        supportWhatsapp: e.target.value.replace(/[^0-9]/g, ""),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "إصدار حزمة ويندوز (.exe)", "Windows Desktop .exe Version")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={studioForm.winExeVersion}
                    onChange={(e) =>
                      setStudioForm({ ...studioForm, winExeVersion: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "إصدار تطبيق أندرويد (.apk)", "Android Field .apk Version")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={studioForm.androidApkVersion}
                    onChange={(e) =>
                      setStudioForm({ ...studioForm, androidApkVersion: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "شدة إضاءة الحواف المتحركة (Line-Cycle)", "Default Lighten-Line Cycle")}
                  </label>
                  <select
                    value={studioForm.defaultGlowIntensity}
                    onChange={(e) => {
                      const val = e.target.value as GlowIntensityId;
                      setStudioForm({ ...studioForm, defaultGlowIntensity: val });
                      setGlowIntensity(val);
                    }}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-semibold"
                  >
                    <option value="subtle">Subtle ({glowIntensity === "subtle" ? "★" : ""})</option>
                    <option value="balanced">Balanced</option>
                    <option value="dynamic">Dynamic</option>
                    <option value="off">Off</option>
                  </select>
                </div>
              </div>

              {/* Section Visibility Matrix */}
              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#081511] p-4 space-y-3">
                <p className="font-bold text-slate-900 dark:text-white">
                  {tr(lang, "إظهار / إخفاء أقسام الصفحة الرئيسية", "Landing Page Section Visibility")}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {(
                    [
                      ["showQrVerifier", "بطاقة التحقق من الفواتير QR", "QR Voucher Verifier"],
                      ["showOemQuickSearch", "البحث الفوري بأرقام OEM", "Cross-Store OEM Search"],
                      ["showActivePortals", "دليل بوابات المنشآت النشطة", "Active Store Portals Grid"],
                      ["showInstantProvisioning", "الاشتراك والتفعيل الفوري", "Instant Store Provisioning"],
                      ["showLiveKpis", "شريط المؤشرات المالية والمخزنية", "Live Platform KPIs Strip"],
                      ["showOfficialApps", "قسم تطبيقات ويندوز وأندرويد", "Official EXE & APK Section"],
                    ] as const
                  ).map(([fieldKey, labelAr, labelEn]) => (
                    <label
                      key={fieldKey}
                      className="inline-flex items-center gap-2 cursor-pointer font-medium"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(studioForm[fieldKey])}
                        onChange={(e) =>
                          setStudioForm({ ...studioForm, [fieldKey]: e.target.checked })
                        }
                        className="accent-emerald-600 w-4 h-4"
                      />
                      <span>{tr(lang, labelAr, labelEn)}</span>
                    </label>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* ================================================================
              5. SAAS PLANS & QUOTAS (3 CURRENCIES)
             ================================================================ */}
          {section === "plans_quotas" && (
            <section className="space-y-5">
              <UniversalFormOpsBar
                scope="platform"
                module="platform_plans"
                formKey="saas_plans_3ccy_matrix"
                titleAr="طرق دفع وفوترة المنصة ومصفوفة باقات اشتراك المتاجر بثلاث عملات"
                titleEn="Official Platform Billing Gateways & 3-Currency SaaS Plans Matrix"
              />

              {/* Official Platform Payment & Settlement Methods Configuration */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <CreditCard className="w-4 h-4 spmp-identity-text" />
                      <span>
                        {tr(
                          lang,
                          "حسابات وطرق السداد الرسمية لتحصيل اشتراكات المنصة",
                          "Official Platform Subscription Billing & Settlement Accounts"
                        )}
                      </span>
                    </h2>
                    <p className="text-slate-500 mt-0.5">
                      {tr(
                        lang,
                        "تظهر هذه الحسابات تلقائياً للتجار عند تسجيل متجر جديد أو تجديد باقات الاشتراك.",
                        "Displayed automatically to merchants during store onboarding and SaaS plan renewals."
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePublishLandingStudio()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0"
                  >
                    <Check className="w-4 h-4" />
                    <span>{tr(lang, "حفظ طرق دفع المنصة", "Save Billing Accounts")}</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block font-bold mb-1">
                      {tr(lang, "بنك الكريمي (YER / SAR / USD)", "Al-Kuraimi Bank Accounts")}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={studioForm.kuraimiAccount}
                      onChange={(e) =>
                        setStudioForm({ ...studioForm, kuraimiAccount: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold mb-1">
                      {tr(lang, "محفظة جيب (Jeeb Merchant)", "Jeeb Merchant Wallet")}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={studioForm.jeebWallet ?? studioForm.ewalletMerchantId}
                      onChange={(e) =>
                        setStudioForm({
                          ...studioForm,
                          jeebWallet: e.target.value,
                          ewalletMerchantId: e.target.value,
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold mb-1">
                      {tr(lang, "محفظة جوالي (Jawali)", "Jawali Merchant ID")}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={studioForm.jawaliWallet ?? "JAWALI-990441"}
                      onChange={(e) =>
                        setStudioForm({ ...studioForm, jawaliWallet: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold mb-1">
                      {tr(lang, "محفظة ون كاش (OneCash)", "OneCash Merchant ID")}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={studioForm.onecashWallet ?? "ONECASH-774120"}
                      onChange={(e) =>
                        setStudioForm({ ...studioForm, onecashWallet: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block font-bold mb-1">
                      {tr(lang, "حوالة بنكية دولية (USD / SAR IBAN)", "International Bank Wire (USD / SAR IBAN)")}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={studioForm.bankIbanAccount ?? "YE49 KURM 0000 0030 0488 1250"}
                      onChange={(e) =>
                        setStudioForm({ ...studioForm, bankIbanAccount: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                {state.plans.map((plan) => (
                  <div
                    key={plan.id}
                    className="spmp-card rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4 text-xs"
                  >
                    <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-[#1c382f]">
                      <div>
                        <h2 className="text-base font-bold text-slate-900 dark:text-white">
                          {tr(lang, plan.nameAr, plan.nameEn)}
                        </h2>
                        <p className="font-mono text-[11px] uppercase text-emerald-700 dark:text-emerald-400">
                          TIER: {plan.id}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      <p className="font-bold text-slate-700 dark:text-slate-200">
                        {tr(lang, "التسعير الشهري بالعملات الثلاث", "Monthly Pricing (3 Currencies)")}
                      </p>
                      {(["USD", "SAR", "YER"] as Currency[]).map((ccy) => (
                        <div key={ccy} className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold">{ccy}</span>
                          <input
                            type="number"
                            min={0}
                            value={plan.prices[ccy]}
                            onChange={(e) =>
                              updatePlanDefinition(plan.id, {
                                prices: {
                                  ...plan.prices,
                                  [ccy]: Math.max(0, Number(e.target.value) || 0),
                                },
                              })
                            }
                            className="w-36 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono text-end tabular-nums"
                          />
                        </div>
                      ))}
                    </div>

                    <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-[#1c382f]">
                      <p className="font-bold text-slate-700 dark:text-slate-200">
                        {tr(lang, "الحصص التشغيلية للباقة", "Operational Quotas")}
                      </p>
                      <div className="flex items-center justify-between gap-2">
                        <span>{tr(lang, "الحد الأقصى للأصناف (SKUs)", "Max SKUs")}</span>
                        <input
                          type="number"
                          min={10}
                          value={plan.maxParts}
                          onChange={(e) =>
                            updatePlanDefinition(plan.id, {
                              maxParts: Math.max(10, Number(e.target.value) || 10),
                            })
                          }
                          className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono text-end tabular-nums"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>{tr(lang, "المستودعات والفروع", "Max Warehouses")}</span>
                        <input
                          type="number"
                          min={1}
                          value={plan.maxWarehouses}
                          onChange={(e) =>
                            updatePlanDefinition(plan.id, {
                              maxWarehouses: Math.max(1, Number(e.target.value) || 1),
                            })
                          }
                          className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono text-end tabular-nums"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>{tr(lang, "مقاعد الموظفين", "Max Staff Seats")}</span>
                        <input
                          type="number"
                          min={1}
                          value={plan.maxStaffSeats}
                          onChange={(e) =>
                            updatePlanDefinition(plan.id, {
                              maxStaffSeats: Math.max(1, Number(e.target.value) || 1),
                            })
                          }
                          className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono text-end tabular-nums"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* ================================================================
              6. OPERATIONAL APPROVALS, DRAFTS & SAAS PAYMENT PROOFS
             ================================================================ */}
          {section === "approvals_drafts" && (
            <div className="space-y-6">
              <UnifiedApprovalsAndDraftsCenter scope="platform" />

              {/* SaaS Subscription Payment Proofs Verification */}
              <section className="spmp-card rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4 text-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <CreditCard className="w-4 h-4 text-emerald-600" />
                    <span>
                      {tr(
                        lang,
                        "اعتمادات إشعارات سداد اشتراكات المتاجر (SaaS Payment Proofs)",
                        "Store Subscription Payment Proof Approvals"
                      )}
                    </span>
                  </h2>
                  <span className="font-mono text-slate-500 tabular-nums">
                    {pendingSaasProofs.length} {tr(lang, "بانتظار الاعتماد", "pending")}
                  </span>
                </div>

                {saasPaymentProofs.length === 0 ? (
                  <p className="text-slate-500">
                    {tr(
                      lang,
                      "لا توجد إشعارات سداد اشتراكات مسجلة.",
                      "No subscription payment proofs recorded."
                    )}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-[#1c382f] rounded-xl border border-slate-200 dark:border-[#1c382f]">
                    {saasPaymentProofs.map((proof) => (
                      <div
                        key={proof.id}
                        className="p-4 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <p className="font-bold text-slate-900 dark:text-white">
                            {proof.payerName} ·{" "}
                            <span className="font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                              {formatMoney(proof.amount, proof.currency)}
                            </span>
                          </p>
                          <p className="text-slate-500 font-mono">
                            {proof.storeSlug} · {labelPaymentMethod(lang, proof.method)} · Ref:{" "}
                            {proof.transferReference || proof.referenceCode}
                          </p>
                        </div>

                        {proof.status === "pending" ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={adminReviewNotes[proof.id] || ""}
                              onChange={(e) =>
                                setAdminReviewNotes((prev) => ({
                                  ...prev,
                                  [proof.id]: e.target.value,
                                }))
                              }
                              placeholder={tr(lang, "ملاحظة الاعتماد...", "Review note...")}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                reviewPaymentProof(
                                  proof.id,
                                  "approved",
                                  adminReviewNotes[proof.id] || "Approved by Super-Admin"
                                )
                              }
                              className="px-3 py-1.5 rounded-lg spmp-identity-btn font-bold"
                            >
                              {tr(lang, "اعتماد السداد", "Approve")}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                reviewPaymentProof(
                                  proof.id,
                                  "rejected",
                                  adminReviewNotes[proof.id] || "Rejected by Super-Admin"
                                )
                              }
                              className="px-3 py-1.5 rounded-lg border border-rose-400 text-rose-600 font-bold"
                            >
                              {tr(lang, "رفض", "Reject")}
                            </button>
                          </div>
                        ) : (
                          <span className="font-mono font-bold uppercase">{proof.status}</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* ================================================================
              7. GOOGLE MAPS GEO-FLEET & LOGISTICS CORRIDORS
             ================================================================ */}
          {section === "geo_maps" && (
            <SpmpGoogleMapsHub
              scope="platform"
              titleAr="خريطة قيادة المنصة: مراكز قطع الغيار والمستودعات ومسارات التوريد بين المدن"
              titleEn="Super-Admin Geo Command: Regional Spare Parts Hubs, Warehouses & Logistics Routes"
            />
          )}

          {/* ================================================================
              8. STANDALONE, LOCAL DB, OFFLINE SYNC & APK/.EXE ARCHITECTURE
             ================================================================ */}
          {section === "offline_native_arch" && <StandaloneOfflineAndNativeAppsHub embedded />}

          {/* ================================================================
              9. GOVERNANCE AUDIT TRAIL
             ================================================================ */}
          {section === "audit_log" && (
            <section className="spmp-card rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 sm:p-6 space-y-4 text-xs">
              <UniversalFormOpsBar
                scope="platform"
                module="platform_stores"
                formKey="platform_governance_audit_log"
                titleAr="سجل التدقيق والحوكمة المركزي للمنصة والمتاجر"
                titleEn="SPMP Centralized Platform & Multi-Store Governance Audit Log"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5">
                  {(["all", "platform", "store"] as const).map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => setAuditScopeFilter(sc)}
                      className={`px-3 py-1.5 rounded-lg border font-semibold ${auditScopeFilter === sc
                          ? "spmp-identity-btn border-transparent"
                          : "border-slate-300 dark:border-slate-700"
                        }`}
                    >
                      {sc === "all"
                        ? tr(lang, "كل الأحداث", "All Scopes")
                        : sc === "platform"
                          ? tr(lang, "المنصة المركزية", "Platform")
                          : tr(lang, "المتاجر المعزولة", "Stores")}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={auditQuery}
                  onChange={(e) => setAuditQuery(e.target.value)}
                  placeholder={tr(
                    lang,
                    "بحث بالمنفذ أو الإجراء أو المتجر...",
                    "Filter actor, action, target..."
                  )}
                  className="w-full sm:w-72 px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                />
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#1c382f]">
                <table className="w-full text-start">
                  <thead className="bg-slate-50 dark:bg-[#081511] border-b border-slate-200 dark:border-[#1c382f]">
                    <tr>
                      <th className="px-3 py-2.5 text-start">{tr(lang, "التوقيت", "Timestamp")}</th>
                      <th className="px-3 py-2.5 text-start">{tr(lang, "النطاق", "Scope")}</th>
                      <th className="px-3 py-2.5 text-start">{tr(lang, "المنفذ", "Actor")}</th>
                      <th className="px-3 py-2.5 text-start">{tr(lang, "العملية", "Action")}</th>
                      <th className="px-3 py-2.5 text-start">{tr(lang, "الهدف / التفاصيل", "Target & Notes")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                    {filteredAuditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-[#0e221c]">
                        <td className="px-3 py-2.5 font-mono tabular-nums whitespace-nowrap">
                          {log.timestamp}
                        </td>
                        <td className="px-3 py-2.5 font-mono uppercase">
                          {log.scope}
                          {log.storeSlug ? ` · ${log.storeSlug}` : ""}
                        </td>
                        <td className="px-3 py-2.5 font-semibold">{log.actor}</td>
                        <td className="px-3 py-2.5 font-bold text-slate-900 dark:text-white">
                          {tr(lang, log.actionAr, log.actionEn)}
                        </td>
                        <td className="px-3 py-2.5 text-slate-500">
                          {log.target} {log.notes ? `— ${log.notes}` : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* ================================================================
              10. FULL DATABASE BACKUP & DISASTER RECOVERY (SHA-256 + PRE_RESTORE)
             ================================================================ */}
          {section === "backups_recovery" && (
            <AdminBackupsRecoveryPanel
              lang={lang}
              getBearerHeaders={getBearerHeaders}
              onBackupRestored={() => void loadAccountAndUsers()}
            />
          )}

          {/* ================================================================
              11. OFFICIAL COMMUNICATIONS GATEWAYS & GLOBAL OUTBOUND LOGS
             ================================================================ */}
          {section === "communications_logs" && (
            <AdminCommunicationsHub
              lang={lang}
              getBearerHeaders={getBearerHeaders}
            />
          )}

          {/* ================================================================
              12. STORE WORKSPACES SWITCHER & INSTANT STORE ONBOARDING HUB
             ================================================================ */}
          {section === "onboarding_workspaces" && (
            <AdminOnboardingAndWorkspacesHub
              lang={lang}
              getBearerHeaders={getBearerHeaders}
              onStoreCreated={() => void loadAccountAndUsers()}
            />
          )}

          {/* ================================================================
              13. MY PROFILE, AVATAR, PASSWORD & ACTIVE SECURITY SESSIONS
             ================================================================ */}
          {section === "my_profile_security" && (
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
              <form
                onSubmit={handleSaveUserProfile}
                className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5 space-y-4"
              >
                <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <UserRoundCog className="w-4 h-4 spmp-identity-text" />
                  <span>{tr(lang, "ملفي الشخصي وصورة المشغل", "Operator Profile & Avatar")}</span>
                </h2>

                <div className="flex items-center gap-4 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#09101a]">
                  <UserAvatar
                    name={adminDisplayName}
                    imageUrl={String(meData?.avatar_url || "") || undefined}
                    className="w-14 h-14 shrink-0"
                  />
                  <div className="space-y-1.5">
                    <p className="font-bold text-slate-900 dark:text-white">{adminDisplayName}</p>
                    <label className="inline-flex cursor-pointer items-center rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 font-semibold spmp-identity-border-hover">
                      {avatarUploadBusy
                        ? tr(lang, "جارٍ الرفع...", "Uploading...")
                        : tr(lang, "تحديث الصورة الشخصية", "Upload New Avatar")}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        disabled={avatarUploadBusy || apiTokenMode}
                        onChange={(event) => void handleUserAvatarUpload(event)}
                      />
                    </label>

                    {apiTokenMode && (
                      <p className="text-amber-600 dark:text-amber-400">
                        {tr(
                          lang,
                          "رفع الصورة يتطلب تسجيل الدخول بالبريد وكلمة المرور (وليس رمز API).",
                          "Avatar upload needs an email/password sign-in (not the API token)."
                        )}
                      </p>
                    )}
                  </div>
                </div>

                {meData ? (
                  <>
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "الاسم الكامل", "Full Name")}
                      </label>
                      <input
                        type="text"
                        value={String(meData.full_name || "")}
                        onChange={(e) => setMeData({ ...meData, full_name: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold mb-1">
                          {tr(lang, "رقم الجوال", "Phone")}
                        </label>
                        <input
                          type="text"
                          dir="ltr"
                          value={String(meData.phone || "")}
                          onChange={(e) => setMeData({ ...meData, phone: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold mb-1">
                          {tr(lang, "المدينة", "City")}
                        </label>
                        <input
                          type="text"
                          value={String(meData.city || "")}
                          onChange={(e) => setMeData({ ...meData, city: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "المسمى الوظيفي", "Job Title")}
                      </label>
                      <input
                        type="text"
                        value={String(meData.job_title || "SPMP Platform Super Admin")}
                        onChange={(e) => setMeData({ ...meData, job_title: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                      />
                    </div>
                    <button
                      type="submit"
                      className="px-5 py-2.5 rounded-lg spmp-identity-btn font-bold"
                    >
                      {tr(lang, "حفظ بيانات الحساب", "Save Account Details")}
                    </button>
                  </>
                ) : (
                  <p className="text-slate-500">
                    {tr(
                      lang,
                      "أنت متصل حالياً برمز مشغل المنصة (API Token). سجّل الدخول بحساب البريد وكلمة المرور لتعديل الملف الشخصي.",
                      "Signed in via operator API token. Sign in with user credentials to edit personal profile fields."
                    )}
                  </p>
                )}

                {/* Unified Super-Admin Portal Identity Theme Quick Selector */}
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                      <Palette className="w-3.5 h-3.5 spmp-identity-text" />
                      <span>
                        {tr(lang, "سمة هوية لوحة الإدارة العليا", "Super-Admin Portal Identity Theme")}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] spmp-identity-text uppercase">
                      {adminAccentTheme}
                    </span>
                  </div>
                  <IdentityThemeSelector
                    lang={lang}
                    value={adminAccentTheme}
                    compact
                    onChange={(themeDef) => {
                      setAdminAccentTheme(themeDef.id);
                      setStudioForm((prev) => ({ ...prev, adminAccentTheme: themeDef.id }));
                    }}
                  />
                </div>
              </form>

              <div className="lg:col-span-7 space-y-5">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5">
                  <ChangePasswordForm
                    lang={lang}
                    getHeaders={getBearerHeaders}
                    onDone={(message) =>
                      setProcModal({
                        open: true,
                        status: "success",
                        title: tr(lang, "تم تحديث كلمة المرور", "Password Updated"),
                        message,
                      })
                    }
                  />
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-5">
                  <ActiveSessionsPanel
                    lang={lang}
                    getHeaders={getBearerHeaders}
                    onCurrentRevoked={() => {
                      setMeData(null);
                      setAdminLocked(true);
                    }}
                  />
                </div>
              </div>
            </section>
          )}
        </main>
      </div>

      {/* Quick Jump Command Palette Modal (Ctrl+K) */}
      {quickJumpOpen && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs p-4 pt-16 flex items-start justify-center">
          <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0f1828] shadow-2xl overflow-hidden text-xs">
            <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2.5">
              <Search className="w-4 h-4 spmp-identity-text shrink-0" />
              <input
                type="text"
                autoFocus
                value={quickJumpQuery}
                onChange={(e) => setQuickJumpQuery(e.target.value)}
                placeholder={tr(
                  lang,
                  "انتقال سريع إلى قسم إداري أو متجر معزول (Ctrl+K)...",
                  "Jump to Super-Admin tab or isolated store ERP (Ctrl+K)..."
                )}
                className="flex-1 bg-transparent outline-none text-slate-900 dark:text-white"
              />
              <button
                type="button"
                onClick={() => setQuickJumpOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto p-3 space-y-3">
              <div>
                <p className="px-2 pb-1.5 text-[11px] font-semibold text-slate-400">
                  {tr(lang, "أقسام إدارة المنصة", "Super-Admin Modules")}
                </p>
                <div className="space-y-1">
                  {navItems
                    .filter((item) => {
                      const q = quickJumpQuery.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        item.labelAr.toLowerCase().includes(q) ||
                        item.labelEn.toLowerCase().includes(q)
                      );
                    })
                    .map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSection(item.id);
                          setQuickJumpOpen(false);
                          setQuickJumpQuery("");
                        }}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800/70 font-semibold text-start"
                      >
                        <span className="inline-flex items-center gap-2">
                          {item.icon}
                          <span>{tr(lang, item.labelAr, item.labelEn)}</span>
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {SECTION_TO_TAB_QUERY[item.id]}
                        </span>
                      </button>
                    ))}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                <p className="px-2 pb-1.5 text-[11px] font-semibold text-slate-400">
                  {tr(lang, "الدخول المباشر لنظام ERP المتاجر", "Direct Store ERP Workspaces")}
                </p>
                <div className="space-y-1">
                  {state.stores
                    .filter((st) => {
                      const q = quickJumpQuery.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        st.slug.toLowerCase().includes(q) ||
                        st.nameAr.toLowerCase().includes(q) ||
                        st.nameEn.toLowerCase().includes(q)
                      );
                    })
                    .map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => {
                          setQuickJumpOpen(false);
                          setActiveStoreSlug(st.slug);
                          navigateTo("workspace", st.slug);
                        }}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800/70 font-semibold text-start"
                      >
                        <span>{tr(lang, st.nameAr, st.nameEn)}</span>
                        <span className="font-mono text-[11px] spmp-identity-text" dir="ltr">
                          /workspace/{st.slug}
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Provision New Store Modal (Direct / Save Draft / Submit Approval) */}
      {createModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs p-4 flex items-center justify-center overflow-y-auto">
          <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1522] p-6 space-y-4 text-xs shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {tr(lang, "تأسيس متجر معزول جديد على المنصة", "Provision New Isolated Store")}
              </h2>
              <button
                type="button"
                onClick={() => setCreateModalOpen(false)}
                className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateStoreDirect} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "اسم المتجر (عربي) *", "Store Name (AR) *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={nameAr}
                    onChange={(e) => setNameAr(e.target.value)}
                    placeholder="شركة حضرموت لقطع الديزل"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "اسم المتجر (English)", "Store Name (EN)")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={nameEn}
                    onChange={(e) => setNameEn(e.target.value)}
                    placeholder="Hadramout Diesel Parts"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "النطاق الفرعي (Slug) *", "Subdomain Slug *")}
                  </label>
                  <input
                    type="text"
                    required
                    dir="ltr"
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    {tr(lang, "الهاتف / واتساب", "Phone / WhatsApp")}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">{tr(lang, "المدينة (AR)", "City (AR)")}</label>
                  <input
                    type="text"
                    value={cityAr}
                    onChange={(e) => setCityAr(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">{tr(lang, "المدينة (EN)", "City (EN)")}</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={cityEn}
                    onChange={(e) => setCityEn(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">{tr(lang, "الباقة", "Plan Tier")}</label>
                  <select
                    value={planTier}
                    onChange={(e) => setPlanTier(e.target.value as PlanTierId)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                  >
                    <option value="starter">Starter</option>
                    <option value="pro">Pro</option>
                    <option value="enterprise">Enterprise</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold mb-1">{tr(lang, "العملة الأساسية", "Base Currency")}</label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value as Currency)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a] font-mono"
                  >
                    <option value="YER">YER</option>
                    <option value="SAR">SAR</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold mb-1">{tr(lang, "القطاع التخصصي", "Primary Vertical")}</label>
                <select
                  value={vertical}
                  onChange={(e) => setVertical(e.target.value as PartVertical)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#09101a]"
                >
                  <option value="auto_vehicle">
                    {tr(lang, "السيارات والمركبات", "Automotive & Vehicles")}
                  </option>
                  <option value="industrial_generator_machinery">
                    {tr(lang, "المولدات والمعدات الثقيلة", "Generators & Heavy Machinery")}
                  </option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block font-bold">
                  {tr(lang, "هوية المتجر اللونية المعزولة (7 سمات)", "Isolated Store Identity Theme")}
                </label>
                <IdentityThemeSelector
                  lang={lang}
                  value={newStoreAccentTheme}
                  compact
                  onChange={(themeDef) => setNewStoreAccentTheme(themeDef.id)}
                />
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={mktOptIn}
                  onChange={(e) => setMktOptIn(e.target.checked)}
                  className="w-4 h-4"
                />
                <span>
                  {tr(
                    lang,
                    "تفعيل النشر الاختياري في السوق الموحد للمنصة",
                    "Enable optional publishing to Platform Unified Marketplace"
                  )}
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setCreateModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-semibold"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl spmp-identity-btn font-bold"
                >
                  {tr(lang, "تأسيس وتفعيل فوري", "Provision Immediately")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Slide-Over Operator Profile & Store Branding/Domain Drawer */}
      {panelOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex justify-end">
          <div className="w-full max-w-lg bg-white dark:bg-[#0b121e] h-full overflow-y-auto p-5 space-y-4 border-s border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setPanelTab("user_profile")}
                  className={`px-3 py-1.5 rounded-lg ${panelTab === "user_profile"
                      ? "spmp-identity-btn"
                      : "border border-slate-300 dark:border-slate-700"
                    }`}
                >
                  {tr(lang, "ملفي والجلسات", "My Profile & Sessions")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPanelTab("store_profile");
                    void loadSelectedStoreProfile(selectedStoreSlugForProfile);
                  }}
                  className={`px-3 py-1.5 rounded-lg ${panelTab === "store_profile"
                      ? "spmp-identity-btn"
                      : "border border-slate-300 dark:border-slate-700"
                    }`}
                >
                  {tr(lang, "هوية ونطاق المتجر", "Store Branding & Theme")}
                </button>
              </div>
              <button
                type="button"
                onClick={() => setPanelOpen(false)}
                className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {panelTab === "user_profile" && (
              <div className="space-y-4">
                <form
                  onSubmit={handleSaveUserProfile}
                  className="space-y-3 text-xs rounded-xl border border-slate-200 dark:border-[#1c382f] p-4 bg-slate-50 dark:bg-[#0d211b]"
                >
                  <p className="font-bold">
                    {tr(lang, "الملف الشخصي لمشغل المنصة", "Operator Profile")}
                  </p>
                  {meData ? (
                    <>
                      <div className="flex items-center gap-3">
                        <UserAvatar
                          name={String(meData.full_name || meData.email || "Admin")}
                          imageUrl={String(meData.avatar_url || "") || undefined}
                          className="w-12 h-12"
                        />
                        <label className="inline-flex cursor-pointer items-center rounded-lg border border-slate-300 dark:border-[#214237] px-3 py-2 font-semibold">
                          {avatarUploadBusy
                            ? tr(lang, "جارٍ الرفع...", "Uploading...")
                            : tr(lang, "رفع صورة شخصية", "Upload Avatar")}
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            className="sr-only"
                            disabled={avatarUploadBusy || apiTokenMode}
                            onChange={(event) => void handleUserAvatarUpload(event)}
                          />
                        </label>
                      </div>
                      <input
                        type="text"
                        value={String(meData.full_name || "")}
                        onChange={(e) => setMeData({ ...meData, full_name: e.target.value })}
                        placeholder="Full Name"
                        className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={String(meData.phone || "")}
                          onChange={(e) => setMeData({ ...meData, phone: e.target.value })}
                          placeholder="Phone"
                          className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]"
                        />
                        <input
                          type="text"
                          value={String(meData.city || "")}
                          onChange={(e) => setMeData({ ...meData, city: e.target.value })}
                          placeholder="City"
                          className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]"
                        />
                      </div>
                      <button
                        type="submit"
                        className="px-4 py-2 rounded-lg spmp-identity-btn font-bold"
                      >
                        {tr(lang, "حفظ الملف الشخصي", "Save Profile")}
                      </button>
                    </>
                  ) : (
                    <p className="text-slate-500">
                      {tr(lang, "سجّل الدخول بحساب مستخدم لعرض الملف.", "Sign in with a user account.")}
                    </p>
                  )}
                </form>

                {meData && (
                  <>
                    <ChangePasswordForm
                      lang={lang}
                      getHeaders={getBearerHeaders}
                      onDone={(message) =>
                        setProcModal({
                          open: true,
                          status: "success",
                          title: tr(lang, "تم تغيير كلمة المرور", "Password changed"),
                          message,
                        })
                      }
                    />
                    <ActiveSessionsPanel
                      lang={lang}
                      getHeaders={getBearerHeaders}
                      onCurrentRevoked={() => {
                        setMeData(null);
                        setPanelOpen(false);
                        setAdminLocked(true);
                      }}
                    />
                  </>
                )}
              </div>
            )}

            {panelTab === "store_profile" && (
              <form
                onSubmit={handleSaveStoreProfile}
                className="space-y-3 text-xs rounded-xl border border-slate-200 dark:border-slate-800 p-4 bg-slate-50 dark:bg-[#0d1522]"
              >
                <label className="block font-bold">{tr(lang, "اختر المتجر", "Select Store")}</label>
                <select
                  value={selectedStoreSlugForProfile}
                  onChange={(e) => {
                    setSelectedStoreSlugForProfile(e.target.value);
                    void loadSelectedStoreProfile(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a]"
                >
                  {state.stores.map((s) => (
                    <option key={s.id} value={s.slug}>
                      {s.slug} — {tr(lang, s.nameAr, s.nameEn)}
                    </option>
                  ))}
                </select>

                {/* Per-Store Multi-Color Identity Theme Setup inside Super-Admin Drawer */}
                <div className="space-y-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#09101a] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-bold inline-flex items-center gap-1.5">
                      <Palette className="w-3.5 h-3.5 spmp-identity-text" />
                      <span>
                        {tr(lang, "سمة هوية المتجر اللونية (7 سمات)", "Store Multi-Color Identity Theme")}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-500" dir="ltr">
                      {storeProfileForm.primary_color || "#059669"}
                    </span>
                  </div>
                  <IdentityThemeSelector
                    lang={lang}
                    value={normalizeIdentityTheme(
                      storeProfileForm.accent_theme,
                      "emerald",
                      storeProfileForm.primary_color
                    )}
                    compact
                    onChange={(themeDef) => {
                      setStoreProfileForm((prev) => ({
                        ...prev,
                        accent_theme: themeDef.id,
                        primary_color: themeDef.primaryHex,
                        secondary_color: themeDef.secondaryHex,
                      }));
                      setStoreAccentTheme(
                        selectedStoreSlugForProfile,
                        themeDef.id,
                        themeDef.primaryHex,
                        themeDef.secondaryHex
                      );
                    }}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-[#09101a] p-3">
                  <StoreLogo
                    name={storeProfileForm.brand_name_en || selectedStoreSlugForProfile}
                    imageUrl={storeProfileForm.logo_url}
                    className="w-12 h-12"
                  />
                  <StoreLogo
                    name={storeProfileForm.brand_name_en || selectedStoreSlugForProfile}
                    imageUrl={storeProfileForm.favicon_url || storeProfileForm.logo_url}
                    className="w-7 h-7 rounded-md"
                  />
                  <label className="inline-flex cursor-pointer items-center rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 font-semibold">
                    {logoUploadBusy
                      ? tr(lang, "جارٍ الرفع...", "Uploading...")
                      : tr(lang, "رفع شعار المتجر", "Upload Store Logo")}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      className="sr-only"
                      disabled={logoUploadBusy}
                      onChange={(event) => void handleStoreLogoUpload(event)}
                    />
                  </label>
                  <label className="inline-flex cursor-pointer items-center rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 font-semibold">
                    {faviconUploadBusy
                      ? tr(lang, "جارٍ الرفع...", "Uploading...")
                      : tr(lang, "رفع Favicon المتجر", "Upload Store Favicon")}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      className="sr-only"
                      disabled={faviconUploadBusy}
                      onChange={(event) => void handleStoreFaviconUpload(event)}
                    />
                  </label>
                </div>

                <WhatsAppBrandPreviewCard
                  lang={lang}
                  title={
                    tr(lang, storeProfileForm.brand_name_ar, storeProfileForm.brand_name_en) ||
                    selectedStoreSlugForProfile
                  }
                  description={
                    storeProfileForm.subdomain_host ||
                    `${selectedStoreSlugForProfile}.spareparts-ye.online`
                  }
                  shareUrl={buildStorePublicOrigin(selectedStoreSlugForProfile, "store")}
                  logoUrl={
                    storeProfileForm.logo_url ||
                    storeBrandAssetUrl(selectedStoreSlugForProfile, "logo.svg")
                  }
                  faviconUrl={
                    storeProfileForm.favicon_url ||
                    storeBrandAssetUrl(selectedStoreSlugForProfile, "favicon.svg")
                  }
                  whatsappPhone={storeProfileForm.whatsapp || storeProfileForm.phone}
                  accentColor={storeProfileForm.primary_color || "#059669"}
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={storeProfileForm.brand_name_ar}
                    onChange={(e) =>
                      setStoreProfileForm({ ...storeProfileForm, brand_name_ar: e.target.value })
                    }
                    placeholder="Brand Name (AR)"
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a]"
                  />
                  <input
                    type="text"
                    value={storeProfileForm.brand_name_en}
                    onChange={(e) =>
                      setStoreProfileForm({ ...storeProfileForm, brand_name_en: e.target.value })
                    }
                    placeholder="Brand Name (EN)"
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a]"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={storeProfileForm.city}
                    onChange={(e) =>
                      setStoreProfileForm({ ...storeProfileForm, city: e.target.value })
                    }
                    placeholder="City"
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a]"
                  />
                  <input
                    type="text"
                    value={storeProfileForm.phone}
                    onChange={(e) =>
                      setStoreProfileForm({ ...storeProfileForm, phone: e.target.value })
                    }
                    placeholder="Phone"
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a]"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={storeProfileForm.subdomain_host}
                    onChange={(e) =>
                      setStoreProfileForm({ ...storeProfileForm, subdomain_host: e.target.value })
                    }
                    placeholder="<slug>.spareparts-ye.online"
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a] font-mono"
                  />
                  <input
                    type="text"
                    value={storeProfileForm.custom_domain}
                    onChange={(e) =>
                      setStoreProfileForm({ ...storeProfileForm, custom_domain: e.target.value })
                    }
                    placeholder="Custom Domain (optional)"
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a] font-mono"
                  />
                </div>
                <input
                  type="text"
                  value={storeProfileForm.tax_or_cr_number}
                  onChange={(e) =>
                    setStoreProfileForm({ ...storeProfileForm, tax_or_cr_number: e.target.value })
                  }
                  placeholder="CR / Tax Number"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#09101a]"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg spmp-identity-btn font-bold"
                >
                  {tr(lang, "حفظ ملف المتجر والهوية والنطاق", "Save Store Profile, Theme & Domain")}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      <ProcessingModal
        open={procModal.open}
        status={procModal.status}
        title={procModal.title}
        message={procModal.message}
        actionHint={tr(
          lang,
          "تحقق من صحة البيانات أو حالة جلسة المشرف العام ثم أعد المحاولة.",
          "Verify the submitted values or Super-Admin session and try again."
        )}
        onClose={() => setProcModal((m) => ({ ...m, open: false }))}
      />
    </div>
  );
};

export interface AdminJobPollState {
  jobId: string;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "PARTIAL_FAILED" | "FAILED";
  progressPct: number;
  errorMessage?: string | null;
}

export function isTerminalAdminJobStatus(status: AdminJobPollState["status"]): boolean {
  return status === "SUCCEEDED" || status === "PARTIAL_FAILED" || status === "FAILED";
}

export async function dispatchAdminJob(
  endpoint: "/api/v1/admin/stores/provision" | "/api/v1/admin/fleet-migrations" | string,
  payload: Record<string, unknown>,
  token?: string | null
): Promise<{ jobId: string }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (res.status !== 202 && !res.ok) {
    throw new Error(`Admin job dispatch failed (${res.status})`);
  }
  const data = await res.json();
  return { jobId: String(data.jobId ?? data.job_id) };
}

export async function pollAdminAsyncJob(
  jobId: string,
  token?: string | null
): Promise<AdminJobPollState & { resultJson?: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api/v1/admin/jobs/${encodeURIComponent(jobId)}`, { headers });
  if (!res.ok) {
    throw new Error(`Admin job poll failed (${res.status})`);
  }
  const data = await res.json();
  return {
    jobId: String(data.jobId ?? data.job_id ?? jobId),
    status: data.status,
    progressPct: Number(data.progressPct ?? data.progress_pct ?? 0),
    errorMessage: data.errorMessage ?? data.error_message ?? null,
    resultJson: data.resultJson ?? data.result_json ?? {},
  };
}

export async function fetchPlatformAuditLogs(token?: string | null) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch("/api/v1/admin/audit-logs", { headers });
  if (!res.ok) return [];
  return res.json();
}

export function usePlatformAdminJobs(token?: string | null) {
  const [activeJob, setActiveJob] = useState<
    (AdminJobPollState & { resultJson?: Record<string, unknown> }) | null
  >(null);
  const [polling, setPolling] = useState(false);
  const [jobError, setJobError] = useState<string | null>(null);

  const startAndPollJob = useCallback(
    async (
      endpoint: string,
      payload: Record<string, unknown>,
      intervalMs = 1500,
      maxPolls = 40
    ) => {
      setPolling(true);
      setJobError(null);
      try {
        const { jobId } = await dispatchAdminJob(endpoint, payload, token);
        let latest = await pollAdminAsyncJob(jobId, token);
        setActiveJob(latest);
        let attempts = 0;
        while (!isTerminalAdminJobStatus(latest.status) && attempts < maxPolls) {
          await new Promise((r) => setTimeout(r, intervalMs));
          latest = await pollAdminAsyncJob(jobId, token);
          setActiveJob(latest);
          attempts += 1;
        }
        return latest;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Async admin job failed";
        setJobError(msg);
        return null;
      } finally {
        setPolling(false);
      }
    },
    [token]
  );

  return {
    activeJob,
    polling,
    jobError,
    startAndPollJob,
    fetchPlatformAuditLogs,
  };
}
