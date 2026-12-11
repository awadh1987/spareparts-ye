import React, { useEffect, useMemo, useState } from "react";
import { useCallback } from "react";
import { StoreLogo, UserAvatar } from "../components/BrandImages.tsx";
import {
  Building2,
  Check,
  CreditCard,
  FileText,
  LayoutGrid,
  Lock,
  Plus,
  ShieldCheck,
  Menu,
  Sliders,
  UserRoundCog,
  X,
} from "lucide-react";
import { ProcessingModal, type ProcessingStatus } from "../components/ProcessingModal.tsx";
import { AuthSignInCard, ChangePasswordForm, type LoginSuccessPayload } from "../components/AuthSignInCard.tsx";
import {
  authHeaders,
  clearAuthToken,
  getAuthToken,
  getAuthTokenKind,
  setAuthToken,
  useAuthToken,
} from "../utils/authSession.ts";
import { useSpmp } from "../context/SpmpContext.tsx";
import type { Currency, PartVertical, PlanTierId } from "../types/spmp.ts";
import { formatMoney, labelPaymentMethod, labelVertical, tr } from "../utils/formatters.ts";

const ADMIN_ROLES = ["PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"];

type AdminSectionId =
  | "platform_overview"
  | "all_stores"
  | "plans_quotas"
  | "payment_approvals"
  | "audit_log";

export const PlatformAdminShell: React.FC = () => {
  const adminJobs = usePlatformAdminJobs();
  const {
    state,
    lang,
    navigateTo,
    adminLocked,
    setAdminLocked,
    createStore,
    toggleStoreActive,
    updateStoreBranding,
    updatePlanDefinition,
    reviewPaymentProof,
  } = useSpmp();

  const [section, setSection] = useState<AdminSectionId>("platform_overview");
  const authToken = useAuthToken();
  const [adminGateNotice, setAdminGateNotice] = useState("");
  const [sidebarVisible, setSidebarVisible] = useState<boolean>(true);
  const [panelOpen, setPanelOpen] = useState<boolean>(false);
  const [panelTab, setPanelTab] = useState<"user_profile" | "store_profile" | "users_cp" | "session">("user_profile");
  const [procModal, setProcModal] = useState<{
    open: boolean;
    status: ProcessingStatus;
    title: string;
    message?: string;
  }>({ open: false, status: "idle", title: "" });

  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [meData, setMeData] = useState<Record<string, unknown> | null>(null);
  const [adminUsers, setAdminUsers] = useState<Array<Record<string, unknown>>>([]);
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserName, setNewUserName] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserRole, setNewUserRole] = useState("STORE_USER");
  const [selectedStoreSlugForProfile, setSelectedStoreSlugForProfile] = useState<string>(
    state.stores[0]?.slug || "sanaa-auto-parts"
  );
  const [storeProfileForm, setStoreProfileForm] = useState<Record<string, string>>({
    brand_name_ar: "",
    brand_name_en: "",
    logo_url: "",
    city: "",
    phone: "",
    whatsapp: "",
    support_email: "",
    working_hours: "",
    tax_or_cr_number: "",
    custom_domain: "",
    subdomain_host: "",
  });
  const [avatarUploadBusy, setAvatarUploadBusy] = useState(false);
  const [logoUploadBusy, setLogoUploadBusy] = useState(false);

  const getBearerHeaders = (): Record<string, string> => authHeaders();

  const loadAccountAndUsers = async () => {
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
        // Expired password sessions are cleared (re-locks the console); static admin tokens are kept.
        if (meJson.authenticated === false && getAuthTokenKind() === "session") clearAuthToken();
        if (getAuthTokenKind() === "session") return;
      } else {
        setMeData(meJson);
        if (!ADMIN_ROLES.includes(String(meJson.platform_role || ""))) {
          setAdminGateNotice(tr(lang, "هذا الحساب لا يملك صلاحية إدارة المنصة.", "This account does not have platform administrator access."));
          setAdminLocked(true);
          return;
        }
      }
      const usersRes = await fetch("/api/v1/admin/users", { headers: hdrs });
      if (usersRes.ok) {
        const uJson = await usersRes.json();
        if (Array.isArray(uJson)) setAdminUsers(uJson);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadAccountAndUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authToken]);

  const loadSelectedStoreProfile = async (slug: string) => {
    if (!slug) return;
    try {
      const res = await fetch(`/api/v1/stores/${encodeURIComponent(slug)}/profile`);
      if (res.ok) {
        const d = await res.json();
        setStoreProfileForm({
          brand_name_ar: String(d.brand_name_ar || ""),
          brand_name_en: String(d.brand_name_en || ""),
          logo_url: String(d.logo_url || ""),
          city: String(d.city || ""),
          phone: String(d.phone || ""),
          whatsapp: String(d.whatsapp || ""),
          support_email: String(d.support_email || ""),
          working_hours: String(d.working_hours || ""),
          tax_or_cr_number: String(d.tax_or_cr_number || ""),
          custom_domain: String(d.custom_domain || ""),
          subdomain_host: String(d.subdomain_host || `${slug}.spareparts-ye.online`),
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
    setAvatarUploadBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/v1/users/me/avatar", { method: "POST", headers: getBearerHeaders(), body });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Avatar upload failed");
      setMeData((current) => current ? { ...current, avatar_url: data.avatar_url } : current);
    } catch (error) {
      setProcModal({ open: true, status: "error", title: tr(lang, "تعذر رفع الصورة الشخصية", "Avatar upload failed"), message: error instanceof Error ? error.message : undefined });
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
      const response = await fetch(`/api/v1/stores/${encodeURIComponent(selectedStoreSlugForProfile)}/logo`, {
        method: "POST",
        headers: getBearerHeaders(),
        body,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Logo upload failed");
      const logoUrl = String(data.logo_url || "");
      setStoreProfileForm((current) => ({ ...current, logo_url: logoUrl }));
      updateStoreBranding(selectedStoreSlugForProfile, { logoUrl });
    } catch (error) {
      setProcModal({ open: true, status: "error", title: tr(lang, "تعذر رفع شعار المتجر", "Store logo upload failed"), message: error instanceof Error ? error.message : undefined });
    } finally {
      setLogoUploadBusy(false);
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcModal({ open: true, status: "loading", title: tr(lang, "جاري تسجيل الدخول...", "Signing in...") });
    try {
      const res = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: authEmail.trim(), password: authPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.access_token) {
        setProcModal({
          open: true,
          status: "error",
          title: tr(lang, "فشل تسجيل الدخول", "Login failed"),
          message: typeof data?.detail === "string" ? data.detail : tr(lang, "تحقق من البريد وكلمة المرور.", "Check email and password."),
        });
        return;
      }
      setAuthToken(String(data.access_token), "session");
      setMeData(data.user || null);
      setAuthPassword("");
      await loadAccountAndUsers();
      setProcModal({
        open: true,
        status: "success",
        title: tr(lang, "تم تسجيل الدخول بنجاح", "Signed in successfully"),
        message: String(data.user?.email || authEmail),
      });
    } catch {
      setProcModal({ open: true, status: "error", title: tr(lang, "خطأ في الاتصال", "Network error") });
    }
  };

  const handlePasswordLogout = async () => {
    setProcModal({ open: true, status: "loading", title: tr(lang, "جاري تسجيل الخروج...", "Signing out...") });
    try {
      await fetch("/api/v1/auth/logout", { method: "POST", headers: getBearerHeaders() });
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
    setProcModal({ open: true, status: "loading", title: tr(lang, "جاري حفظ الملف الشخصي...", "Saving profile...") });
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
      setProcModal({ open: true, status: "success", title: tr(lang, "تم تحديث الملف الشخصي", "Profile updated") });
    } catch {
      setProcModal({ open: true, status: "error", title: tr(lang, "خطأ في الاتصال", "Network error") });
    }
  };

  const handleCreateAdminUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcModal({ open: true, status: "loading", title: tr(lang, "جاري إنشاء حساب المستخدم...", "Creating user account...") });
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

  const handleSaveStoreProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcModal({ open: true, status: "loading", title: tr(lang, "جاري حفظ ملف المتجر...", "Saving store profile...") });
    try {
      const res = await fetch(`/api/v1/stores/${encodeURIComponent(selectedStoreSlugForProfile)}/profile`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getBearerHeaders() },
        body: JSON.stringify(storeProfileForm),
      });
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
      setProcModal({
        open: true,
        status: "success",
        title: tr(lang, "تم حفظ ملف المتجر والنطاق", "Store profile & domain saved"),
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
      window.location.reload();
    } catch {
      return tr(lang, "تعذر التحقق من رمز مدير المنصة.", "The Platform Admin token could not be verified.");
    }
  };

  const handleAdminCardSignedIn = async (data: LoginSuccessPayload): Promise<string | void> => {
    const user = (data.user || {}) as Record<string, unknown>;
    setMeData(user);
    if (!ADMIN_ROLES.includes(String(user.platform_role || ""))) {
      return tr(lang, "تم تسجيل الدخول، لكن هذا الحساب لا يملك صلاحية إدارة المنصة.", "Signed in, but this account does not have platform administrator access.");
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
  const [regStatusFilter, setRegStatusFilter] = useState<"pending" | "approved" | "rejected" | "all">("pending");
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
          "X-API-Key": token,
          "X-Admin-Token": token,
        },
      });
      const data = await res.json().catch(() => []);
      if (!res.ok) {
        setRegQueueError(
          typeof data?.detail === "string"
            ? data.detail
            : tr(lang, "تعذر تحميل طلبات تسجيل التجار.", "Failed to load merchant registration requests.")
        );
        return;
      }
      setRegRequests(Array.isArray(data) ? data : []);
    } catch {
      setRegQueueError(tr(lang, "خطأ في الاتصال أثناء جلب طلبات التسجيل.", "Network error loading registration requests."));
    } finally {
      setRegLoading(false);
    }
  }, [lang, regStatusFilter]);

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
      const res = await fetch(`/api/v1/admin/merchant-registrations/${encodeURIComponent(id)}/review`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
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
      });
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
          : tr(lang, `تم رفض طلب المتجر (${data.slug}).`, `Rejected registration request (${data.slug}).`)
      );
      await loadMerchantRegistrations();
    } catch {
      setRegQueueError(tr(lang, "خطأ في الاتصال أثناء مراجعة الطلب.", "Network error during review."));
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

  // Auth gate: no token or a manual lock shows the bilingual sign-in card.
  if (adminLocked || !authToken) {
    const canContinue = !!authToken && (getAuthTokenKind() === "api" || ADMIN_ROLES.includes(String(meData?.platform_role || "")));
    return (
      <AuthSignInCard
        lang={lang}
        eyebrow={tr(lang, "بوابة مشغلي المنصة — SPMP Super-Admin", "SPMP Platform Operator Console")}
        title={tr(lang, "تسجيل دخول إدارة المنصة", "Platform Admin Sign In")}
        subtitle={tr(
          lang,
          "وحدة مستقلة لإدارة جميع المتاجر، باقات SaaS والحصص، اعتمادات سداد الاشتراكات، وسجل حوكمة المنصة.",
          "Isolated operator console for managing All Stores, SaaS Plans & Quotas, subscription payment proofs, and platform governance."
        )}
        notice={adminGateNotice || undefined}
        onSignedIn={handleAdminCardSignedIn}
        onApiToken={verifyAdminToken}
        existingSession={
          canContinue
            ? {
              label: String(meData?.full_name || meData?.email || tr(lang, "رمز API", "API token")),
              onContinue: () => setAdminLocked(false),
              onSignOut: () => void handlePasswordLogout(),
            }
            : undefined
        }
      />
    );
  }

  const handleCreateStore = (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug.trim() || !nameAr.trim()) return;
    const ok = createStore({
      slug,
      nameAr,
      nameEn: nameEn || nameAr,
      taglineAr: taglineAr || "متجر قطع غيار معتمد على منصة SPMP",
      taglineEn: taglineEn || "Verified spare parts store on SPMP",
      cityAr,
      cityEn,
      phone,
      defaultCurrency: currency,
      planTier,
      primaryVertical: vertical,
      marketplaceOptIn: mktOptIn,
    });
    if (ok) {
      setCreateModalOpen(false);
      setNameAr("");
      setNameEn("");
      setTaglineAr("");
      setTaglineEn("");
    }
  };

  const navItems: Array<{
    id: AdminSectionId;
    labelAr: string;
    labelEn: string;
    count?: number;
    icon: React.ReactNode;
  }> = [
      {
        id: "platform_overview",
        labelAr: "نظرة عامة على المنصة",
        labelEn: "Platform Overview",
        icon: <LayoutGrid className="w-4 h-4 shrink-0" />,
      },
      {
        id: "all_stores",
        labelAr: "جميع المتاجر",
        labelEn: "All Stores",
        count: state.stores.length,
        icon: <Building2 className="w-4 h-4 shrink-0" />,
      },
      {
        id: "plans_quotas",
        labelAr: "باقات SaaS والحصص",
        labelEn: "SaaS Plans & Quotas",
        count: state.plans.length,
        icon: <Sliders className="w-4 h-4 shrink-0" />,
      },
      {
        id: "payment_approvals",
        labelAr: "اعتمادات إشعارات السداد",
        labelEn: "Payment Proof Approvals",
        count: pendingSaasProofs.length || undefined,
        icon: <CreditCard className="w-4 h-4 shrink-0" />,
      },
      {
        id: "audit_log",
        labelAr: "سجل تدقيق الحوكمة",
        labelEn: "Governance Audit Log",
        count: state.auditLogs.length,
        icon: <FileText className="w-4 h-4 shrink-0" />,
      },
    ];

  const activeNav = navItems.find((n) => n.id === section) || navItems[0];

  return (
    <div className="min-h-[calc(100vh-44px)] bg-slate-50 dark:bg-[#071410] text-slate-900 dark:text-emerald-50 flex">
      {/* Isolated Platform Admin Sidebar */}
      {sidebarVisible && (
        <aside className="w-64 border-e border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] p-4 flex flex-col justify-between shrink-0 transition-all duration-200">
          <div className="space-y-4">
            <div className="pb-3 border-b border-slate-200 dark:border-[#18332a] space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>{tr(lang, "إدارة المنصة المركزية", "Platform Super-Admin")}</span>
              </div>
              <p className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "منصة قطع الغيار — SPMP", "SPMP Control Plane")}
              </p>
            </div>

            <nav className="space-y-1">
              {navItems.map((item) => {
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${active
                      ? "bg-slate-900 text-white dark:bg-emerald-600"
                      : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#112820]"
                      }`}
                  >
                    <span className="inline-flex items-center gap-2.5 truncate">
                      {item.icon}
                      <span className="truncate">{tr(lang, item.labelAr, item.labelEn)}</span>
                    </span>
                    {item.count !== undefined && (
                      <span className="font-mono text-[11px] tabular-nums opacity-80">
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-[#18332a] text-xs text-slate-500 space-y-2">
            <button
              type="button"
              onClick={() => navigateTo("landing")}
              className="w-full py-2 px-3 rounded-lg border border-slate-200 dark:border-[#214237] hover:border-emerald-600 text-slate-700 dark:text-slate-200 font-medium text-start transition-colors"
            >
              {tr(lang, "العودة لواجهة المنصة (/)", "Return to Platform Landing (/)")}
            </button>
          </div>
        </aside>
      )}

      {/* Main Operator Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Operator Top Bar */}
        <header className="border-b border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] px-3 sm:px-6 py-2.5 sm:py-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0 flex-1 basis-40">
            <span className="hidden sm:inline text-slate-500 dark:text-slate-400 truncate">
              {tr(lang, "إدارة المنصة", "Platform Admin")}
            </span>
            <span className="hidden sm:inline text-slate-400">/</span>
            <span className="font-bold text-slate-900 dark:text-emerald-50 truncate">
              {tr(lang, activeNav.labelAr, activeNav.labelEn)}
            </span>
          </div>

          {/* Mobile section switcher + Lock button */}
          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 min-w-0">
            {meData && (
              <button
                type="button"
                onClick={() => {
                  setPanelTab("user_profile");
                  setPanelOpen(true);
                  void loadAccountAndUsers();
                }}
                className="inline-flex items-center gap-2 max-w-44 shrink-0 rounded-lg border border-slate-300 dark:border-[#214237] p-0.5 lg:px-2 lg:py-1 text-xs font-semibold hover:border-emerald-600"
                title={String(meData.full_name || meData.email || "")}
                aria-label={tr(lang, "ملفي الشخصي", "My Profile")}
              >
                <UserAvatar name={String(meData.full_name || meData.email || "User")} imageUrl={String(meData.avatar_url || "") || undefined} className="w-7 h-7 shrink-0" />
                <span className="hidden lg:inline truncate">{String(meData.full_name || meData.email || "")}</span>
              </button>
            )}
            <select
              value={section}
              onChange={(e) => setSection(e.target.value as AdminSectionId)}
              className="md:hidden max-w-36 px-2 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
            >
              {navItems.map((n) => (
                <option key={n.id} value={n.id}>
                  {tr(lang, n.labelAr, n.labelEn)}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setSidebarVisible((v) => !v)}
              title={sidebarVisible ? tr(lang, "إخفاء القائمة", "Hide Sidebar") : tr(lang, "إظهار القائمة", "Show Sidebar")}
              aria-label={sidebarVisible ? tr(lang, "إخفاء القائمة", "Hide Sidebar") : tr(lang, "إظهار القائمة", "Show Sidebar")}
              className="inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 transition-all duration-200"
            >
              <Menu className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden xl:inline">{sidebarVisible ? tr(lang, "إخفاء القائمة", "Hide Sidebar") : tr(lang, "إظهار القائمة", "Show Sidebar")}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPanelOpen(true);
                void loadAccountAndUsers();
                void loadSelectedStoreProfile(selectedStoreSlugForProfile);
              }}
              title={tr(lang, "الملف والتحكم بالمستخدمين", "Profiles & Users CP")}
              className="inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap px-2.5 py-1.5 text-xs rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold transition-all duration-200"
            >
              <UserRoundCog className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{tr(lang, "الملف والتحكم بالمستخدمين", "Profiles & Users CP")}</span>
            </button>
            <button
              type="button"
              onClick={() => setAdminLocked(true)}
              title={tr(lang, "قفل اللوحة / تسجيل الدخول", "Lock console / Login")}
              className="inline-flex items-center gap-1.5 shrink-0 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden md:inline">{tr(lang, "قفل / دخول", "Lock / Login")}</span>
            </button>
          </div>
        </header>
        {(adminJobs.activeJob || adminJobs.jobError) && (
          <section data-testid="spmp-platform-admin-live-panel" className="mx-3 sm:mx-6 mt-3 rounded border p-3 space-y-2">
            <div className="text-xs font-medium">Async Admin Jobs &amp; Restore Telemetry</div>
            {adminJobs.activeJob && (
              <div className="text-xs tabular-nums">
                Job <bdi dir="ltr">{adminJobs.activeJob.jobId}</bdi>:{" "}
                <strong>{adminJobs.activeJob.status}</strong> ({adminJobs.activeJob.progressPct ?? 0}%)
              </div>
            )}
            {adminJobs.jobError && (
              <div className="text-xs text-red-600">{adminJobs.jobError}</div>
            )}
          </section>
        )}

        <main className="flex-1 p-3 sm:p-6 space-y-6 max-w-[1360px] w-full mx-auto min-w-0">
          {/* 1. PLATFORM OVERVIEW */}
          {section === "platform_overview" && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "إجمالي المتاجر المسجلة", "Total Provisioned Stores")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                    {state.stores.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {state.stores.filter((s) => s.isActive).length}{" "}
                    {tr(lang, "متاجر نشطة", "active stores")}
                  </p>
                </div>

                <div className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "إجمالي الأصناف المفهرسة في المنصة", "Indexed Platform OEM SKUs")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1">
                    {state.parts.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {state.warehouses.length} {tr(lang, "مستودعات مرتبطة", "connected warehouses")}
                  </p>
                </div>

                <div className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "إشعارات اشتراكات المتاجر المعلقة", "Pending SaaS Payment Proofs")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1">
                    {pendingSaasProofs.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {tr(lang, "بانتظار مراجعة مشغل المنصة", "Awaiting Super-Admin review")}
                  </p>
                </div>

                <div className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "سجلات التدقيق والحوكمة", "Governance Audit Events")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                    {state.auditLogs.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {tr(lang, "عبر المنصة وجميع المتاجر", "Platform & store operations")}
                  </p>
                </div>
              </div>

              {/* Stores Snapshot + Recent Platform Logs */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, "ملخص المتاجر النشطة والباقات", "Stores & Subscription Health")}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSection("all_stores")}
                      className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      {tr(lang, "إدارة جميع المتاجر", "Manage All Stores")}
                    </button>
                  </div>

                  <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl text-xs">
                    {state.stores.map((st) => (
                      <div key={st.id} className="p-3.5 flex items-center justify-between gap-3">
                        <div>
                          <p className="font-bold text-slate-900 dark:text-emerald-50">
                            {tr(lang, st.nameAr, st.nameEn)}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500">
                            /{st.slug} · {tr(lang, st.cityAr, st.cityEn)} · {st.defaultCurrency}
                          </p>
                        </div>
                        <div className="text-end font-mono">
                          <div className="font-semibold uppercase">{st.planTier}</div>
                          <div
                            className={
                              st.isActive
                                ? "text-emerald-700 dark:text-emerald-400"
                                : "text-rose-600 dark:text-rose-400"
                            }
                          >
                            {st.isActive
                              ? tr(lang, "نشط", "Active")
                              : tr(lang, "موقوف", "Suspended")}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, "آخر أحداث حوكمة المنصة", "Recent Governance Events")}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSection("audit_log")}
                      className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      {tr(lang, "السجل الكامل", "Full Log")}
                    </button>
                  </div>

                  <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl text-xs">
                    {state.auditLogs.slice(0, 5).map((log) => (
                      <div key={log.id} className="p-3 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono">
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
                </section>
              </div>
            </div>
          )}

          {/* 2. ALL STORES */}
          {section === "all_stores" && (
            <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, "إدارة جميع المتاجر على منصة SPMP", "All Provisioned Stores on SPMP")}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "إنشاء متاجر جديدة، مراجعة الباقات، أو تعليق/تفعيل ظهور المتجر في السوق الموحد.",
                      "Provision new stores, inspect store catalogs, or toggle active status across the platform."
                    )}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setCreateModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>{tr(lang, "+ إنشاء متجر جديد", "+ Provision New Store")}</span>
                </button>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#081511] p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, "طلبات تسجيل التجار والمتاجر الجديدة", "Merchant Registration Requests Queue")}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {tr(
                        lang,
                        "مراجعة طلبات المتاجر المقدمة من الواجهة العامة واعتمادها لتوليد المتجر والهوية والمستودع الرئيسي.",
                        "Review incoming merchant applications and approve to provision tenant, branding, and WH-MAIN."
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {(["pending", "approved", "rejected", "all"] as const).map((stFilter) => (
                      <button
                        key={stFilter}
                        type="button"
                        onClick={() => setRegStatusFilter(stFilter)}
                        className={`px-2.5 py-1 rounded-lg font-medium border ${regStatusFilter === stFilter
                          ? "bg-emerald-600 text-white border-emerald-600"
                          : "bg-white dark:bg-[#0e221c] border-slate-300 dark:border-[#214237] text-slate-700 dark:text-slate-200"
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
                      disabled={regLoading}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0e221c] font-medium"
                    >
                      {regLoading ? tr(lang, "تحديث...", "Loading...") : tr(lang, "تحديث القائمة", "Refresh")}
                    </button>
                  </div>
                </div>

                {regQueueError && (
                  <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 font-medium">
                    {regQueueError}
                  </p>
                )}
                {regQueueNotice && (
                  <p className="text-xs text-emerald-700 dark:text-emerald-300 font-medium">
                    {regQueueNotice}
                  </p>
                )}

                {regRequests.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {regLoading
                      ? tr(lang, "جاري تحميل الطلبات...", "Loading requests...")
                      : tr(lang, "لا توجد طلبات تسجيل ضمن هذا التصنيف.", "No registration requests in this status.")}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-[#18332a] rounded-lg border border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0b1b16]">
                    {regRequests.map((reqItem) => (
                      <div
                        key={reqItem.id}
                        className="p-3.5 flex flex-wrap items-center justify-between gap-4 text-xs"
                      >
                        <div className="space-y-1">
                          <p className="font-semibold text-slate-900 dark:text-emerald-50">
                            <span className="font-mono">{reqItem.slug}</span> ·{" "}
                            {reqItem.brand_name_ar || reqItem.name} ·{" "}
                            <span className="uppercase text-emerald-700 dark:text-emerald-400">
                              {reqItem.plan_tier} / {reqItem.billing_cycle}
                            </span>{" "}
                            · <span className="font-mono">{reqItem.default_currency}</span>
                          </p>
                          <p className="text-slate-600 dark:text-slate-300">
                            {tr(lang, "المسؤول:", "Contact:")} {reqItem.contact_name}
                            {reqItem.phone ? ` · ${reqItem.phone}` : ""}
                            {reqItem.whatsapp ? ` · WA: ${reqItem.whatsapp}` : ""}
                            {reqItem.city ? ` · ${reqItem.city}` : ""}
                          </p>
                          {reqItem.notes && (
                            <p className="text-slate-500 dark:text-slate-400">{reqItem.notes}</p>
                          )}
                        </div>

                        {reqItem.status === "pending" ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={regReviewNotes[reqItem.id] || ""}
                              onChange={(e) =>
                                setRegReviewNotes((prev) => ({
                                  ...prev,
                                  [reqItem.id]: e.target.value,
                                }))
                              }
                              placeholder={tr(lang, "ملاحظة المراجعة...", "Review note...")}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                            />
                            <button
                              type="button"
                              disabled={regActionBusyId === reqItem.id}
                              onClick={() => void handleReviewRegistration(reqItem.id, "approve")}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold"
                            >
                              {tr(lang, "اعتماد وتفعيل", "Approve")}
                            </button>
                            <button
                              type="button"
                              disabled={regActionBusyId === reqItem.id}
                              onClick={() => void handleReviewRegistration(reqItem.id, "reject")}
                              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-rose-600 dark:text-rose-400 font-semibold"
                            >
                              {tr(lang, "رفض", "Reject")}
                            </button>
                          </div>
                        ) : (
                          <div className="text-end">
                            <span className="font-semibold uppercase">{reqItem.status}</span>
                            {reqItem.provisioned_tenant_id && (
                              <p className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                                {reqItem.provisioned_tenant_id}
                              </p>
                            )}
                            {reqItem.review_notes && (
                              <p className="text-[11px] text-slate-500">{reqItem.review_notes}</p>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                    <tr>
                      <th className="py-3 px-4 text-start font-semibold">
                        {tr(lang, "المتجر والمعرّف", "Store & Slug")}
                      </th>
                      <th className="py-3 px-4 text-start font-semibold">
                        {tr(lang, "القطاع والمدينة", "Vertical & City")}
                      </th>
                      <th className="py-3 px-4 text-start font-semibold">
                        {tr(lang, "الباقة والعملة", "Plan & Currency")}
                      </th>
                      <th className="py-3 px-4 text-end font-semibold">
                        {tr(lang, "الأصناف", "SKUs")}
                      </th>
                      <th className="py-3 px-4 text-start font-semibold">
                        {tr(lang, "الحالة", "Status")}
                      </th>
                      <th className="py-3 px-4 text-end font-semibold">
                        {tr(lang, "إجراءات المنصة", "Operator Actions")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                    {state.stores.map((st) => {
                      const skuCount = state.parts.filter((p) => p.storeSlug === st.slug).length;
                      return (
                        <tr key={st.id}>
                          <td className="py-3 px-4">
                            <p className="font-bold text-slate-900 dark:text-emerald-50">
                              {tr(lang, st.nameAr, st.nameEn)}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500">/{st.slug}</p>
                          </td>
                          <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                            <div>{labelVertical(lang, st.primaryVertical)}</div>
                            <div className="text-[11px] text-slate-500">
                              {tr(lang, st.cityAr, st.cityEn)} · {st.phone}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono">
                            <span className="font-bold uppercase">{st.planTier}</span> ·{" "}
                            {st.defaultCurrency}
                          </td>
                          <td className="py-3 px-4 text-end font-mono font-semibold tabular-nums">
                            {skuCount}
                          </td>
                          <td className="py-3 px-4 font-semibold">
                            {st.isActive ? (
                              <span className="text-emerald-700 dark:text-emerald-400">
                                {tr(lang, "نشط", "Active")}
                              </span>
                            ) : (
                              <span className="text-rose-600 dark:text-rose-400">
                                {tr(lang, "موقوف", "Suspended")}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-end">
                            <div className="inline-flex items-center gap-1.5">
                              <a
                                href={`/store/${encodeURIComponent(st.slug)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2.5 py-1 rounded border border-slate-300 dark:border-[#214237] hover:border-emerald-600 whitespace-nowrap"
                              >
                                {tr(lang, "واجهة المتجر", "Storefront")}
                              </a>
                              <button
                                type="button"
                                onClick={() => toggleStoreActive(st.slug)}
                                className={`px-2.5 py-1 rounded font-semibold whitespace-nowrap ${st.isActive
                                  ? "border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400"
                                  : "bg-emerald-600 text-white"
                                  }`}
                              >
                                {st.isActive
                                  ? tr(lang, "تعليق المتجر", "Suspend")
                                  : tr(lang, "تفعيل المتجر", "Activate")}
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

          {/* 3. SAAS PLANS & QUOTAS */}
          {section === "plans_quotas" && (
            <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
              <div>
                <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                  {tr(lang, "إدارة باقات SaaS وسقوف الحصص (YER / USD / SAR)", "SaaS Plans & Store Quota Limits")}
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {tr(
                    lang,
                    "عدّل حدود الأصناف والمستودعات ومقاعد الموظفين وأسعار الباقات؛ تنعكس التغييرات فوراً في واجهة المنصة ومساحة عمل المتاجر.",
                    "Adjust SKU, warehouse, and staff quotas or multi-currency pricing across Starter, Pro, and Enterprise tiers."
                  )}
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {state.plans.map((plan) => (
                  <div
                    key={plan.id}
                    className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0e221c] space-y-4 text-xs"
                  >
                    <div>
                      <span className="font-mono text-[11px] uppercase text-emerald-700 dark:text-emerald-400 font-semibold">
                        {plan.id}
                      </span>
                      <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                        {tr(lang, plan.nameAr, plan.nameEn)}
                      </h2>
                      <p className="text-slate-500">{tr(lang, plan.audienceAr, plan.audienceEn)}</p>
                    </div>

                    <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-[#1c382f]">
                      <div>
                        <label className="block font-semibold mb-1">
                          {tr(lang, "سقف الأصناف (Max SKUs)", "Max Catalog SKUs")}
                        </label>
                        <input
                          type="number"
                          min={50}
                          value={plan.maxParts}
                          onChange={(e) =>
                            updatePlanDefinition(plan.id, {
                              maxParts: Math.max(50, Number(e.target.value) || 50),
                            })
                          }
                          className="w-full px-3 py-1.5 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713]"
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block font-semibold mb-1">
                            {tr(lang, "المستودعات", "Max Warehouses")}
                          </label>
                          <input
                            type="number"
                            min={1}
                            value={plan.maxWarehouses}
                            onChange={(e) =>
                              updatePlanDefinition(plan.id, {
                                maxWarehouses: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                            className="w-full px-3 py-1.5 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713]"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">
                            {tr(lang, "مقاعد الموظفين", "Staff Seats")}
                          </label>
                          <input
                            type="number"
                            min={1}
                            value={plan.maxStaffSeats}
                            onChange={(e) =>
                              updatePlanDefinition(plan.id, {
                                maxStaffSeats: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                            className="w-full px-3 py-1.5 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#091713]"
                          />
                        </div>
                      </div>

                      <div className="pt-2 space-y-1.5 font-mono">
                        <p className="font-sans font-semibold text-slate-700 dark:text-slate-300">
                          {tr(lang, "التسعير الشهري المعتمد:", "Monthly Multi-Currency Pricing:")}
                        </p>
                        <div className="flex justify-between">
                          <span>YER:</span>
                          <strong>{formatMoney(plan.prices.YER, "YER")}</strong>
                        </div>
                        <div className="flex justify-between">
                          <span>USD:</span>
                          <strong>{formatMoney(plan.prices.USD, "USD")}</strong>
                        </div>
                        <div className="flex justify-between">
                          <span>SAR:</span>
                          <strong>{formatMoney(plan.prices.SAR, "SAR")}</strong>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 4. PAYMENT PROOF APPROVALS */}
          {section === "payment_approvals" && (
            <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
              <div>
                <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                  {tr(lang, "اعتمادات إشعارات سداد اشتراكات المتاجر", "Store SaaS Subscription Payment Approvals")}
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {tr(
                    lang,
                    "مراجعة حوالات المتاجر لتجديد وترقية الباقات عبر الكريمي، جوالي، ون كاش، جيب، والتحويل البنكي.",
                    "Verify store subscription renewal proofs and activate upgraded SaaS plan tiers."
                  )}
                </p>
              </div>

              <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl text-xs">
                {saasPaymentProofs.map((proof) => {
                  const st = state.stores.find((s) => s.slug === proof.storeSlug);
                  return (
                    <div
                      key={proof.id}
                      className="p-4 flex flex-wrap items-center justify-between gap-4"
                    >
                      <div className="space-y-1">
                        <p className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                          {proof.referenceCode} ·{" "}
                          {st ? tr(lang, st.nameAr, st.nameEn) : proof.storeSlug} ·{" "}
                          <span className="uppercase text-emerald-700 dark:text-emerald-400">
                            {proof.planTier || "pro"}
                          </span>
                        </p>
                        <p className="text-slate-600 dark:text-slate-300">
                          {labelPaymentMethod(lang, proof.method)} ·{" "}
                          <strong className="font-mono tabular-nums">
                            {formatMoney(proof.amount, proof.currency)}
                          </strong>{" "}
                          · Ref: <span className="font-mono">{proof.transferReference}</span>
                        </p>
                        {proof.notes && <p className="text-slate-500">{proof.notes}</p>}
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
                            placeholder={tr(lang, "ملاحظة الاعتماد...", "Verification note...")}
                            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              reviewPaymentProof(
                                proof.id,
                                "approved",
                                adminReviewNotes[proof.id] || "تم التحقق وتفعيل باقة المتجر"
                              )
                            }
                            className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>{tr(lang, "اعتماد وتفعيل الباقة", "Approve & Activate")}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              reviewPaymentProof(
                                proof.id,
                                "rejected",
                                adminReviewNotes[proof.id] || "رقم المرجع غير مطابق"
                              )
                            }
                            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-rose-600 dark:text-rose-400 font-semibold"
                          >
                            {tr(lang, "رفض", "Reject")}
                          </button>
                        </div>
                      ) : (
                        <div className="text-end">
                          <span className="font-semibold">
                            {proof.status === "approved"
                              ? tr(lang, "معتمد ومفعّل", "Approved")
                              : tr(lang, "مرفوض", "Rejected")}
                          </span>
                          {proof.reviewerNote && (
                            <p className="text-[11px] text-slate-500">{proof.reviewerNote}</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 5. GOVERNANCE AUDIT LOG */}
          {section === "audit_log" && (
            <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, "سجل تدقيق وحوكمة المنصة الشامل", "Platform-Wide Governance Audit Trail")}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "توثيق غير قابل للتعديل لإجراءات إدارة المنصة واعتمادات الحوكمة داخل المتاجر.",
                      "Immutable log of Super-Admin actions, subscription approvals, and store governance decisions."
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f]">
                    {(["all", "platform", "store"] as const).map((sc) => (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => setAuditScopeFilter(sc)}
                        className={`px-3 py-1 rounded-md font-semibold ${auditScopeFilter === sc ? "bg-emerald-600 text-white" : ""
                          }`}
                      >
                        {sc === "all"
                          ? tr(lang, "الكل", "All")
                          : sc === "platform"
                            ? tr(lang, "إدارة المنصة", "Platform")
                            : tr(lang, "المتاجر", "Stores")}
                      </button>
                    ))}
                  </div>

                  <input
                    type="text"
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                    placeholder={tr(lang, "بحث في سجل التدقيق...", "Search actor, store, target...")}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                    <tr>
                      <th className="py-2.5 px-3.5 text-start font-semibold">
                        {tr(lang, "التوقيت", "Timestamp")}
                      </th>
                      <th className="py-2.5 px-3.5 text-start font-semibold">
                        {tr(lang, "النطاق / المتجر", "Scope / Store")}
                      </th>
                      <th className="py-2.5 px-3.5 text-start font-semibold">
                        {tr(lang, "المنفذ", "Actor")}
                      </th>
                      <th className="py-2.5 px-3.5 text-start font-semibold">
                        {tr(lang, "الحدث", "Action")}
                      </th>
                      <th className="py-2.5 px-3.5 text-start font-semibold">
                        {tr(lang, "الهدف والملاحظات", "Target & Notes")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                    {filteredAuditLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="py-2.5 px-3.5 font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                          {log.timestamp}
                        </td>
                        <td className="py-2.5 px-3.5 font-mono">
                          <span className="font-semibold uppercase">{log.scope}</span>
                          {log.storeSlug ? ` · ${log.storeSlug}` : ""}
                        </td>
                        <td className="py-2.5 px-3.5 font-medium">{log.actor}</td>
                        <td className="py-2.5 px-3.5">
                          {tr(lang, log.actionAr, log.actionEn)}
                        </td>
                        <td className="py-2.5 px-3.5 text-slate-500">
                          <span className="font-mono text-slate-700 dark:text-slate-300">
                            {log.target}
                          </span>{" "}
                          — {log.notes}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </main>
      </div>

      {/* + Create Store Modal */}
      {createModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "تأسيس متجر جديد على منصة SPMP", "Provision New Store on SPMP")}
              </h3>
              <button
                type="button"
                onClick={() => setCreateModalOpen(false)}
                className="p-1 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateStore} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1">
                  {tr(lang, "معرّف الرابط (Store Slug) *", "Store URL Slug *")}
                </label>
                <input
                  type="text"
                  required
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم المتجر (عربي) *", "Store Name (Arabic) *")}
                </label>
                <input
                  type="text"
                  required
                  value={nameAr}
                  onChange={(e) => setNameAr(e.target.value)}
                  placeholder="حضرموت لقطع الديزل والمولدات"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم المتجر (English)", "Store Name (English)")}
                </label>
                <input
                  type="text"
                  value={nameEn}
                  onChange={(e) => setNameEn(e.target.value)}
                  placeholder="Hadramout Diesel & Power Parts"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المدينة (عربي)", "City (Arabic)")}
                </label>
                <input
                  type="text"
                  value={cityAr}
                  onChange={(e) => setCityAr(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المدينة (English)", "City (English)")}
                </label>
                <input
                  type="text"
                  value={cityEn}
                  onChange={(e) => setCityEn(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الباقة", "SaaS Plan Tier")}
                </label>
                <select
                  value={planTier}
                  onChange={(e) => setPlanTier(e.target.value as PlanTierId)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  <option value="starter">Starter</option>
                  <option value="pro">Pro</option>
                  <option value="enterprise">Enterprise</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "العملة الافتراضية", "Default Currency")}
                </label>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as Currency)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  <option value="YER">YER</option>
                  <option value="USD">USD</option>
                  <option value="SAR">SAR</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "القطاع الرئيسي", "Primary Vertical")}
                </label>
                <select
                  value={vertical}
                  onChange={(e) => setVertical(e.target.value as PartVertical)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  <option value="auto_vehicle">
                    {tr(lang, "السيارات والمركبات", "Automotive & Vehicles")}
                  </option>
                  <option value="industrial_generator_machinery">
                    {tr(lang, "المولدات والمعدات الصناعية", "Generators & Machinery")}
                  </option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "هاتف المتجر", "Contact Phone")}
                </label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="sm:col-span-2 pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mktOptIn}
                    onChange={(e) => setMktOptIn(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>
                    {tr(lang, "تفعيل المتجر في سوق قطع الغيار الموحد", "Include Store in Standalone Marketplace")}
                  </span>
                </label>
              </div>

              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "إنشاء وتفعيل المتجر", "Create & Activate Store")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {panelOpen && (
        <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/45 backdrop-blur-xs">
          <div className="w-full max-w-xl bg-white dark:bg-[#0a1a15] border-s border-slate-200 dark:border-[#18332a] h-full overflow-y-auto p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#18332a] pb-3">
              <h2 className="text-base font-bold">{tr(lang, "لوحة الملفات الشخصية والتحكم بالمستخدمين والمتاجر", "Profiles, Users & Store Control Panel")}</h2>
              <button type="button" onClick={() => setPanelOpen(false)} className="px-2.5 py-1 rounded-lg border text-xs">
                {tr(lang, "إغلاق", "Close")}
              </button>
            </div>

            <div className="flex flex-wrap gap-2 text-xs font-semibold">
              <button type="button" onClick={() => setPanelTab("session")} className={`px-3 py-1.5 rounded-lg ${panelTab === "session" ? "bg-emerald-600 text-white" : "border"}`}>
                {tr(lang, "دخول / خروج", "Login / Logout")}
              </button>
              <button type="button" onClick={() => setPanelTab("user_profile")} className={`px-3 py-1.5 rounded-lg ${panelTab === "user_profile" ? "bg-emerald-600 text-white" : "border"}`}>
                {tr(lang, "ملفي الشخصي", "My Profile")}
              </button>
              <button type="button" onClick={() => setPanelTab("users_cp")} className={`px-3 py-1.5 rounded-lg ${panelTab === "users_cp" ? "bg-emerald-600 text-white" : "border"}`}>
                {tr(lang, "تحكم مستخدمي المنصة", "Platform Users")}
              </button>
              <button type="button" onClick={() => setPanelTab("store_profile")} className={`px-3 py-1.5 rounded-lg ${panelTab === "store_profile" ? "bg-emerald-600 text-white" : "border"}`}>
                {tr(lang, "ملف ونطاق المتجر", "Store Profile & Domain")}
              </button>
            </div>

            {panelTab === "session" && (
              <form onSubmit={handlePasswordLogin} className="rounded-xl border p-4 space-y-3 text-xs bg-slate-50 dark:bg-[#0d211b]">
                <p className="font-bold">{tr(lang, "تسجيل الدخول باسم المستخدم أو البريد", "Sign in with Username or Email")}</p>
                <input type="text" required autoComplete="username" dir="ltr" value={authEmail} onChange={(e) => setAuthEmail(e.target.value)} placeholder={tr(lang, "اسم المستخدم أو البريد الإلكتروني", "Username or Email")} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                <input type="password" required autoComplete="current-password" value={authPassword} onChange={(e) => setAuthPassword(e.target.value)} placeholder={tr(lang, "كلمة المرور", "Password")} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                <div className="flex items-center gap-2">
                  <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold">
                    {tr(lang, "تسجيل الدخول", "Login")}
                  </button>
                  <button type="button" onClick={() => void handlePasswordLogout()} className="px-4 py-2 rounded-lg border font-semibold">
                    {tr(lang, "تسجيل الخروج", "Logout")}
                  </button>
                </div>
              </form>
            )}

            {panelTab === "user_profile" && (
              <div className="space-y-4">
                <form onSubmit={handleSaveUserProfile} className="space-y-3 text-xs rounded-xl border p-4 bg-slate-50 dark:bg-[#0d211b]">
                  <p className="font-bold">{tr(lang, "الملف الشخصي القياسي للمستخدم", "Standard User Profile")}</p>
                  {meData ? (
                    <>
                      <div className="flex items-center gap-3">
                        <UserAvatar name={String(meData.full_name || meData.email || "User")} imageUrl={String(meData.avatar_url || "") || undefined} className="w-12 h-12" />
                        <label className="inline-flex cursor-pointer items-center rounded-lg border border-slate-300 dark:border-[#214237] px-3 py-2 font-semibold hover:border-emerald-600">
                          {avatarUploadBusy ? tr(lang, "جارٍ الرفع...", "Uploading...") : tr(lang, "رفع صورة شخصية", "Upload Avatar")}
                          <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={avatarUploadBusy} onChange={(event) => void handleUserAvatarUpload(event)} />
                        </label>
                        <span className="text-[11px] text-slate-500">PNG, JPEG, WEBP · 2 MB</span>
                      </div>
                      <input type="text" value={String(meData.full_name || "")} onChange={(e) => setMeData({ ...meData, full_name: e.target.value })} placeholder="Full Name" className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <div className="grid grid-cols-2 gap-2">
                        <input type="text" value={String(meData.phone || "")} onChange={(e) => setMeData({ ...meData, phone: e.target.value })} placeholder="Phone" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                        <input type="text" value={String(meData.city || "")} onChange={(e) => setMeData({ ...meData, city: e.target.value })} placeholder="City" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      </div>
                      <input type="text" value={String(meData.job_title || "")} onChange={(e) => setMeData({ ...meData, job_title: e.target.value })} placeholder="Job Title" className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <textarea value={String(meData.bio || "")} onChange={(e) => setMeData({ ...meData, bio: e.target.value })} placeholder="Bio / Notes" rows={2} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold">
                        {tr(lang, "حفظ الملف الشخصي", "Save Profile")}
                      </button>
                    </>
                  ) : (
                    <p className="text-slate-500">{tr(lang, "سجّل الدخول أولاً لعرض وتعديل الملف الشخصي.", "Sign in first to view and edit your profile.")}</p>
                  )}
                </form>
                {meData && (
                  <ChangePasswordForm
                    lang={lang}
                    getHeaders={getBearerHeaders}
                    onDone={(message) => setProcModal({ open: true, status: "success", title: tr(lang, "تم تغيير كلمة المرور", "Password changed"), message })}
                  />
                )}
              </div>
            )}

            {panelTab === "users_cp" && (
              <div className="space-y-4 text-xs">
                <form onSubmit={handleCreateAdminUser} className="rounded-xl border p-4 space-y-2.5 bg-slate-50 dark:bg-[#0d211b]">
                  <p className="font-bold">{tr(lang, "إضافة مستخدم جديد للمنصة", "Create Platform User")}</p>
                  <div className="grid grid-cols-2 gap-2">
                    <input type="email" required value={newUserEmail} onChange={(e) => setNewUserEmail(e.target.value)} placeholder="Email" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                    <input type="text" required value={newUserName} onChange={(e) => setNewUserName(e.target.value)} placeholder="Full Name" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input type="password" required value={newUserPassword} onChange={(e) => setNewUserPassword(e.target.value)} placeholder="Password (min 6)" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                    <select value={newUserRole} onChange={(e) => setNewUserRole(e.target.value)} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]">
                      <option value="STORE_USER">STORE_USER</option>
                      <option value="PLATFORM_ADMIN">PLATFORM_ADMIN</option>
                      <option value="OPS_SUPPORT">OPS_SUPPORT</option>
                    </select>
                  </div>
                  <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold">
                    {tr(lang, "إضافة المستخدم", "Create User")}
                  </button>
                </form>

                <div className="rounded-xl border divide-y dark:divide-[#18332a]">
                  {adminUsers.map((u) => (
                    <div key={String(u.user_id)} className="p-3 flex items-center justify-between gap-2">
                      <div>
                        <p className="font-bold">{String(u.full_name || "")}</p>
                        <p className="text-slate-500 font-mono">{String(u.email || "")}</p>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono">
                        {String(u.platform_role || "")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {panelTab === "store_profile" && (
              <form onSubmit={handleSaveStoreProfile} className="space-y-2.5 text-xs rounded-xl border p-4 bg-slate-50 dark:bg-[#0d211b]">
                <label className="block font-bold">{tr(lang, "اختر المتجر", "Select Store")}</label>
                <select
                  value={selectedStoreSlugForProfile}
                  onChange={(e) => {
                    setSelectedStoreSlugForProfile(e.target.value);
                    void loadSelectedStoreProfile(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]"
                >
                  {state.stores.map((s) => (
                    <option key={s.id} value={s.slug}>{s.slug} — {s.nameEn}</option>
                  ))}
                </select>
                <div className="flex items-center gap-3 rounded-lg border border-slate-200 dark:border-[#1c382f] bg-white/70 dark:bg-[#091813] p-3">
                  <StoreLogo name={storeProfileForm.brand_name_en || selectedStoreSlugForProfile} imageUrl={storeProfileForm.logo_url} className="w-12 h-12" />
                  <label className="inline-flex cursor-pointer items-center rounded-lg border border-slate-300 dark:border-[#214237] px-3 py-2 font-semibold hover:border-emerald-600">
                    {logoUploadBusy ? tr(lang, "جارٍ الرفع...", "Uploading...") : tr(lang, "رفع شعار المتجر", "Upload Store Logo")}
                    <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="sr-only" disabled={logoUploadBusy} onChange={(event) => void handleStoreLogoUpload(event)} />
                  </label>
                  <span className="text-[11px] text-slate-500">PNG, JPEG, WEBP, SVG · 2 MB</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input type="text" value={storeProfileForm.brand_name_ar} onChange={(e) => setStoreProfileForm({ ...storeProfileForm, brand_name_ar: e.target.value })} placeholder="Brand Name (AR)" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                  <input type="text" value={storeProfileForm.brand_name_en} onChange={(e) => setStoreProfileForm({ ...storeProfileForm, brand_name_en: e.target.value })} placeholder="Brand Name (EN)" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input type="text" value={storeProfileForm.city} onChange={(e) => setStoreProfileForm({ ...storeProfileForm, city: e.target.value })} placeholder="City" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                  <input type="text" value={storeProfileForm.phone} onChange={(e) => setStoreProfileForm({ ...storeProfileForm, phone: e.target.value })} placeholder="Phone" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input type="text" value={storeProfileForm.subdomain_host} onChange={(e) => setStoreProfileForm({ ...storeProfileForm, subdomain_host: e.target.value })} placeholder="<slug>.spareparts-ye.online" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813] font-mono" />
                  <input type="text" value={storeProfileForm.custom_domain} onChange={(e) => setStoreProfileForm({ ...storeProfileForm, custom_domain: e.target.value })} placeholder="Custom Domain (optional)" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813] font-mono" />
                </div>
                <input type="text" value={storeProfileForm.tax_or_cr_number} onChange={(e) => setStoreProfileForm({ ...storeProfileForm, tax_or_cr_number: e.target.value })} placeholder="CR / Tax Number" className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold">
                  {tr(lang, "حفظ ملف المتجر", "Save Store Profile")}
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
  token?: string | null,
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
  token?: string | null,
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
  const [activeJob, setActiveJob] = useState<(AdminJobPollState & { resultJson?: Record<string, unknown> }) | null>(null);
  const [polling, setPolling] = useState(false);
  const [jobError, setJobError] = useState<string | null>(null);

  const startAndPollJob = useCallback(
    async (endpoint: string, payload: Record<string, unknown>, intervalMs = 1500, maxPolls = 40) => {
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
    [token],
  );

  return {
    activeJob,
    polling,
    jobError,
    startAndPollJob,
    fetchPlatformAuditLogs,
  };
}
