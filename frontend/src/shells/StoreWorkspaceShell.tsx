import React, { useEffect, useMemo, useState } from "react";
import { evaluateActionLock } from "../components/workspace/RbacLockBadge.tsx";
import type { StorePermission, StoreWorkspaceContext } from "../types/spmp.ts";
import { useCallback } from "react";
import { StoreLogo, UserAvatar } from "../components/BrandImages.tsx";
import {
  ArrowLeftRight,
  Bell,
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  CreditCard,
  LayoutDashboard,
  Lock,
  Menu,
  PackagePlus,
  Printer,
  Send,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Truck,
  UserRoundCog,
  Wallet,
  Wrench,
  X,
} from "lucide-react";
import { PartSchematicSvg } from "../components/PartSchematicSvg.tsx";
import { InboundProcurementView } from "../components/workspace/InboundProcurementView.tsx";
import { OutboundDispatchPodView } from "../components/workspace/OutboundDispatchPodView.tsx";
import { RbacAndBackupView } from "../components/workspace/RbacAndBackupView.tsx";
import { RbacReadOnlyBanner } from "../components/workspace/RbacLockBadge.tsx";
import { TreasuryAndStatementsView } from "../components/workspace/TreasuryAndStatementsView.tsx";
import { ProcessingModal, type ProcessingStatus } from "../components/ProcessingModal.tsx";
import { AuthSignInCard, ChangePasswordForm, type LoginSuccessPayload } from "../components/AuthSignInCard.tsx";
import {
  authHeaders,
  clearAuthToken,
  getAuthTokenKind,
  setAuthToken,
  useAuthToken,
} from "../utils/authSession.ts";
import { useSpmp } from "../context/SpmpContext.tsx";
import type {
  ConditionGrade,
  Currency,
  OrderRecord,
  PartVertical,
  PaymentMethod,
  PlanTierId,
  RfqRecord,
  SchematicKind,
  StaffRoleId,
} from "../types/spmp.ts";
import {
  STAFF_ROLES,
  computeAvailableBucket,
  formatDateDdMmYyyy,
  formatMoney,
  labelCondition,
  labelOrderStatus,
  labelPaymentMethod,
  labelStaffRole,
  labelTripStatus,
  normalizePartCode,
  tr,
} from "../utils/formatters.ts";

type WorkspaceSectionId =
  | "overview"
  | "catalog"
  | "sales_rfqs"
  | "procurement"
  | "warehouses"
  | "dispatch_pod"
  | "treasury_accounting"
  | "governance"
  | "rbac_settings";

interface NavGroup {
  groupLabelAr: string;
  groupLabelEn: string;
  items: Array<{
    id: WorkspaceSectionId;
    labelAr: string;
    labelEn: string;
    badge?: number;
    icon: React.ReactNode;
  }>;
}

export const StoreWorkspaceShell: React.FC = () => {
  const {
    state,
    lang,
    activeStore,
    setActiveStoreSlug,
    navigateTo,
    workspaceLocked,
    setWorkspaceLocked,
    activeStaffRole,
    setActiveStaffRole,
    canCurrentRole,
    getPartStockTotals,
    addPart,
    respondToRfq,
    sendOrderMessage,
    transitionOrderStatus,
    submitPaymentProof,
    simulateStockOperation,
    submitGovernanceDraft,
    reviewGovernanceItem,
    updateStoreBranding,
    markStoreNotificationsRead,
  } = useSpmp();
  const authToken = useAuthToken();
  const workspaceSession = useStoreWorkspaceSession(activeStore?.id, authToken);

  const [section, setSection] = useState<WorkspaceSectionId>("overview");
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [sidebarVisible, setSidebarVisible] = useState<boolean>(true);
  const [swProcModal, setSwProcModal] = useState<{
    open: boolean;
    status: ProcessingStatus;
    title: string;
    message?: string;
  }>({ open: false, status: "idle", title: "" });
  const [notifDrawerOpen, setNotifDrawerOpen] = useState<boolean>(false);
  const [panelOpen, setPanelOpen] = useState<boolean>(false);
  const [panelTab, setPanelTab] = useState<"session" | "user_profile" | "users_cp" | "store_profile">("user_profile");
  const [panelError, setPanelError] = useState("");
  const [meData, setMeData] = useState<Record<string, unknown> | null>(null);
  const [panelUsers, setPanelUsers] = useState<Array<Record<string, unknown>>>([]);
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserName, setNewUserName] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserRole, setNewUserRole] = useState("STORE_USER");
  const [memberUserId, setMemberUserId] = useState("");
  const [memberRole, setMemberRole] = useState("STORE_MANAGER");
  const [memberTitle, setMemberTitle] = useState("");
  const [storeProfile, setStoreProfile] = useState<Record<string, string>>({
    brand_name_ar: "",
    brand_name_en: "",
    city: "",
    phone: "",
    whatsapp: "",
    logo_url: "",
    support_email: "",
    working_hours: "",
    tax_or_cr_number: "",
    custom_domain: "",
    subdomain_host: "",
  });
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [avatarUploadBusy, setAvatarUploadBusy] = useState(false);
  const [logoUploadBusy, setLogoUploadBusy] = useState(false);

  const getBearerHeaders = (): Record<string, string> => authHeaders();

  const loadWorkspaceAccount = async () => {
    setPanelError("");
    const headers = getBearerHeaders();
    if (!headers.Authorization) {
      setMeData(null);
      setPanelUsers([]);
      return;
    }
    try {
      const meResponse = await fetch("/api/v1/auth/me", { headers });
      const meJson = await meResponse.json().catch(() => ({}));
      if (!meResponse.ok || meJson.authenticated === false) {
        setMeData(null);
        setPanelUsers([]);
        // A dead password session is cleared so the sign-in card appears; static API tokens are kept.
        if (meJson.authenticated === false && getAuthTokenKind() === "session") clearAuthToken();
        return;
      }
      setMeData(meJson);
      const isPlatformAdmin = ["PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"].includes(String(meJson.platform_role || ""));
      const usersUrl = isPlatformAdmin
        ? "/api/v1/admin/users"
        : `/api/v1/stores/${encodeURIComponent(activeStore?.slug || "sanaa-auto-parts")}/members`;
      const usersResponse = await fetch(usersUrl, { headers });
      const usersJson = await usersResponse.json().catch(() => []);
      if (usersResponse.ok && Array.isArray(usersJson)) setPanelUsers(usersJson);
      else if (!usersResponse.ok) setPanelError(typeof usersJson.detail === "string" ? usersJson.detail : tr(lang, "تعذر تحميل المستخدمين.", "Could not load users."));
    } catch {
      setPanelError(tr(lang, "خطأ في الاتصال بالخادم.", "Could not connect to the server."));
    }
  };

  useEffect(() => {
    if (authToken) void loadWorkspaceAccount();
    else {
      setMeData(null);
      setPanelUsers([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authToken]);

  const loadWorkspaceStoreProfile = async () => {
    const profileSlug = activeStore?.slug || "sanaa-auto-parts";
    try {
      const response = await fetch(`/api/v1/stores/${encodeURIComponent(profileSlug)}/profile`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setPanelError(typeof data.detail === "string" ? data.detail : tr(lang, "تعذر تحميل ملف المتجر.", "Could not load store profile."));
        return;
      }
      setStoreProfile({
        brand_name_ar: String(data.brand_name_ar || ""),
        brand_name_en: String(data.brand_name_en || ""),
        city: String(data.city || ""),
        phone: String(data.phone || ""),
        whatsapp: String(data.whatsapp || ""),
        logo_url: String(data.logo_url || ""),
        support_email: String(data.support_email || ""),
        working_hours: String(data.working_hours || ""),
        tax_or_cr_number: String(data.tax_or_cr_number || ""),
        custom_domain: String(data.custom_domain || ""),
        subdomain_host: String(data.subdomain_host || `${profileSlug}.spareparts-ye.online`),
      });
    } catch {
      setPanelError(tr(lang, "خطأ في الاتصال بالخادم.", "Could not connect to the server."));
    }
  };

  const handleWorkspaceAvatarUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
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
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : tr(lang, "تعذر رفع الصورة.", "Avatar upload failed."));
      setMeData((current) => current ? { ...current, avatar_url: data.avatar_url } : current);
    } catch (error) {
      setSwProcModal({ open: true, status: "error", title: tr(lang, "تعذر رفع الصورة الشخصية", "Avatar upload failed"), message: error instanceof Error ? error.message : undefined });
    } finally {
      setAvatarUploadBusy(false);
    }
  };

  const handleWorkspaceLogoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setLogoUploadBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch(`/api/v1/stores/${encodeURIComponent(profileStoreSlug)}/logo`, {
        method: "POST",
        headers: getBearerHeaders(),
        body,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : tr(lang, "تعذر رفع الشعار.", "Logo upload failed."));
      const logoUrl = String(data.logo_url || "");
      setStoreProfile((current) => ({ ...current, logo_url: logoUrl }));
      updateStoreBranding(profileStoreSlug, { logoUrl });
    } catch (error) {
      setSwProcModal({ open: true, status: "error", title: tr(lang, "تعذر رفع شعار المتجر", "Store logo upload failed"), message: error instanceof Error ? error.message : undefined });
    } finally {
      setLogoUploadBusy(false);
    }
  };

  const openProfilesPanel = () => {
    setPanelOpen(true);
    setPanelError("");
    void loadWorkspaceAccount();
    void loadWorkspaceStoreProfile();
  };

  const handleProfileLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setSwProcModal({ open: true, status: "loading", title: tr(lang, "جاري تسجيل الدخول...", "Signing in...") });
    try {
      const response = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: authEmail.trim(), password: authPassword }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.access_token) {
        setSwProcModal({ open: true, status: "error", title: tr(lang, "فشل تسجيل الدخول", "Login failed"), message: typeof data.detail === "string" ? data.detail : undefined });
        return;
      }
      setAuthToken(String(data.access_token), "session");
      setMeData(data.user || null);
      setAuthPassword("");
      await loadWorkspaceAccount();
      setSwProcModal({ open: true, status: "success", title: tr(lang, "تم تسجيل الدخول", "Signed in"), message: String(data.user?.email || "") });
    } catch {
      setSwProcModal({ open: true, status: "error", title: tr(lang, "خطأ في الاتصال", "Network error") });
    }
  };

  const handleProfileLogout = async () => {
    try {
      await fetch("/api/v1/auth/logout", { method: "POST", headers: getBearerHeaders() });
    } catch {
      // Clear the local session even when the network is unavailable.
    }
    clearAuthToken();
    setMeData(null);
    setPanelUsers([]);
    setPanelOpen(false);
    setSwProcModal({ open: true, status: "success", title: tr(lang, "تم تسجيل الخروج", "Signed out") });
  };

  const handleSaveWorkspaceUserProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!meData) return;
    try {
      const response = await fetch("/api/v1/auth/me", {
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
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Profile update failed");
      setMeData(data);
      setSwProcModal({ open: true, status: "success", title: tr(lang, "تم تحديث الملف الشخصي", "Profile updated") });
    } catch (error) {
      setSwProcModal({ open: true, status: "error", title: tr(lang, "تعذر حفظ الملف الشخصي", "Could not save profile"), message: error instanceof Error ? error.message : undefined });
    }
  };

  const handleCreateWorkspaceUser = async (event: React.FormEvent) => {
    event.preventDefault();
    const isPlatformAdmin = ["PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"].includes(String(meData?.platform_role || ""));
    try {
      const response = await fetch(
        isPlatformAdmin ? "/api/v1/admin/users" : `/api/v1/stores/${encodeURIComponent(activeStore?.slug || "sanaa-auto-parts")}/members`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getBearerHeaders() },
          body: JSON.stringify(isPlatformAdmin
            ? { email: newUserEmail.trim(), full_name: newUserName.trim(), password: newUserPassword, platform_role: newUserRole, is_active: true }
            : { user_id: memberUserId.trim(), role_code: memberRole, title_label: memberTitle.trim() || null, permissions: [], is_active: true }),
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : tr(lang, "تعذر حفظ المستخدم.", "Could not save user."));
      setNewUserEmail("");
      setNewUserName("");
      setNewUserPassword("");
      setMemberUserId("");
      setMemberTitle("");
      await loadWorkspaceAccount();
      setSwProcModal({ open: true, status: "success", title: tr(lang, "تم حفظ المستخدم", "User saved") });
    } catch (error) {
      setSwProcModal({ open: true, status: "error", title: tr(lang, "تعذر حفظ المستخدم", "Could not save user"), message: error instanceof Error ? error.message : undefined });
    }
  };

  const handleSaveWorkspaceStoreProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    const profileSlug = activeStore?.slug || "sanaa-auto-parts";
    try {
      const response = await fetch(`/api/v1/stores/${encodeURIComponent(profileSlug)}/profile`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getBearerHeaders() },
        body: JSON.stringify(storeProfile),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : tr(lang, "تعذر حفظ ملف المتجر.", "Could not save store profile."));
      setStoreProfile((current) => ({ ...current, subdomain_host: String(data.subdomain_host || current.subdomain_host) }));
      setSwProcModal({ open: true, status: "success", title: tr(lang, "تم حفظ ملف المتجر والنطاق", "Store profile and domain saved"), message: String(data.subdomain_host || "") });
    } catch (error) {
      setSwProcModal({ open: true, status: "error", title: tr(lang, "تعذر حفظ ملف المتجر", "Could not save store profile"), message: error instanceof Error ? error.message : undefined });
    }
  };

  const verifyWorkspaceToken = async (token: string): Promise<string | void> => {
    try {
      const response = await fetch("/api/v1/auth/verify", {
        headers: { "X-API-Key": token },
      });
      if (!response.ok) throw new Error("invalid");
      setAuthToken(token, "api");
      // Static API tokens unlock server-side data loaded at boot, so reload once.
      window.location.reload();
    } catch {
      return tr(lang, "تعذر التحقق من رمز دخول المتجر.", "The Store access token could not be verified.");
    }
  };

  const handleCardSignedIn = async (data: LoginSuccessPayload) => {
    setMeData((data.user as Record<string, unknown>) || null);
    const memberships = Array.isArray(data.memberships) ? data.memberships : [];
    const memberSlugs = memberships.map((m) => String(m.slug || "")).filter(Boolean);
    if (memberSlugs.length && !memberSlugs.includes(activeStore.slug)) {
      const target = memberSlugs.find((slug) => state.stores.some((s) => s.slug === slug));
      if (target) setActiveStoreSlug(target);
    }
    setWorkspaceLocked(false);
    await loadWorkspaceAccount();
    // Workspace context reloads automatically because the auth token changed.
  };

  // Catalog & Add Part Modal state
  const [catalogSearch, setCatalogSearch] = useState("");
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newSku, setNewSku] = useState("SAN-FLT-905");
  const [newOem, setNewOem] = useState("90915-YZZD4");
  const [newInterchange, setNewInterchange] = useState("90915-20004, W712/83");
  const [newBrand, setNewBrand] = useState("Toyota Genuine");
  const [newNameAr, setNewNameAr] = useState("");
  const [newNameEn, setNewNameEn] = useState("");
  const [newVertical, setNewVertical] = useState<PartVertical>(activeStore.primaryVertical);
  const [newCondition, setNewCondition] = useState<ConditionGrade>("oem");
  const [newPrice, setNewPrice] = useState<string>("12500");
  const [newCurrency, setNewCurrency] = useState<Currency>(activeStore.defaultCurrency);
  const [newSchematic, setNewSchematic] = useState<SchematicKind>("spin_filter");
  const [newCustomImg, setNewCustomImg] = useState<string | undefined>(undefined);
  const [newMake, setNewMake] = useState("Toyota");
  const [newModel, setNewModel] = useState("Hilux / Prado");
  const [newYearFrom, setNewYearFrom] = useState<number>(2016);
  const [newYearTo, setNewYearTo] = useState<number>(2025);
  const [newKva, setNewKva] = useState<string>("");
  const [newInitStock, setNewInitStock] = useState<number>(20);
  const [newWhId, setNewWhId] = useState<string>("");

  // Sales, Orders & RFQ modal state
  const [selectedOrderForChat, setSelectedOrderForChat] = useState<OrderRecord | null>(null);
  const [sellerReplyText, setSellerReplyText] = useState("");
  const [quotingRfq, setQuotingRfq] = useState<RfqRecord | null>(null);
  const [quoteAmount, setQuoteAmount] = useState<string>("");
  const [quoteCurrency, setQuoteCurrency] = useState<Currency>(activeStore.defaultCurrency);
  const [quoteNote, setQuoteNote] = useState("");

  // Warehouse Simulator state
  const [simMode, setSimMode] = useState<"adjust" | "transfer">("adjust");
  const [simSourceWh, setSimSourceWh] = useState<string>("");
  const [simTargetWh, setSimTargetWh] = useState<string>("");
  const [simPartId, setSimPartId] = useState<string>("");
  const [simQty, setSimQty] = useState<number>(5);
  const [simReason, setSimReason] = useState("تسوية جرد دوري للمستودع");
  const [simRequireApproval, setSimRequireApproval] = useState<boolean>(false);

  // Printable Invoice Modal state
  const [invoiceOrder, setInvoiceOrder] = useState<OrderRecord | null>(null);

  // Governance Reviewer Notes state
  const [govNotesMap, setGovNotesMap] = useState<Record<string, string>>({});

  // Store Settings & Branding form state
  const [brandNameAr, setBrandNameAr] = useState(activeStore.nameAr);
  const [brandNameEn, setBrandNameEn] = useState(activeStore.nameEn);
  const [brandTagAr, setBrandTagAr] = useState(activeStore.taglineAr);
  const [brandTagEn, setBrandTagEn] = useState(activeStore.taglineEn);
  const [brandCityAr, setBrandCityAr] = useState(activeStore.cityAr);
  const [brandCityEn, setBrandCityEn] = useState(activeStore.cityEn);
  const [brandPhone, setBrandPhone] = useState(activeStore.phone);
  const [brandCurrency, setBrandCurrency] = useState<Currency>(activeStore.defaultCurrency);
  const [brandMktOptIn, setBrandMktOptIn] = useState<boolean>(activeStore.marketplaceOptIn);

  // SaaS Subscription Proof form inside Billing
  const [subPlanTier, setSubPlanTier] = useState<PlanTierId>(activeStore.planTier);
  const [subMethod, setSubMethod] = useState<PaymentMethod>("kuraimi");
  const [subTransferRef, setSubTransferRef] = useState("");

  useEffect(() => {
    setBrandNameAr(activeStore.nameAr);
    setBrandNameEn(activeStore.nameEn);
    setBrandTagAr(activeStore.taglineAr);
    setBrandTagEn(activeStore.taglineEn);
    setBrandCityAr(activeStore.cityAr);
    setBrandCityEn(activeStore.cityEn);
    setBrandPhone(activeStore.phone);
    setBrandCurrency(activeStore.defaultCurrency);
    setBrandMktOptIn(activeStore.marketplaceOptIn);
    setNewCurrency(activeStore.defaultCurrency);
    setQuoteCurrency(activeStore.defaultCurrency);
    setSubPlanTier(activeStore.planTier);
  }, [activeStore]);

  const canCatalog = canCurrentRole("manage_catalog");
  const canSales = canCurrentRole("manage_sales_rfqs");
  const canWarehouse = canCurrentRole("manage_warehouse_stock");
  const canGovernance = canCurrentRole("manage_governance");
  const canSettings = canCurrentRole("manage_settings_backup");

  const storeWarehouses = useMemo(
    () => state.warehouses.filter((w) => w.storeSlug === activeStore.slug),
    [state.warehouses, activeStore.slug]
  );

  const storeParts = useMemo(
    () => state.parts.filter((p) => p.storeSlug === activeStore.slug),
    [state.parts, activeStore.slug]
  );

  const filteredStoreParts = useMemo(() => {
    const raw = catalogSearch.trim().toLowerCase();
    const norm = normalizePartCode(catalogSearch);
    if (!raw) return storeParts;
    return storeParts.filter(
      (p) =>
        p.nameAr.toLowerCase().includes(raw) ||
        p.nameEn.toLowerCase().includes(raw) ||
        p.brand.toLowerCase().includes(raw) ||
        (norm.length > 0 &&
          (normalizePartCode(p.sku).includes(norm) ||
            normalizePartCode(p.oemNumber).includes(norm) ||
            p.interchangeNumbers.some((ic) => normalizePartCode(ic).includes(norm))))
    );
  }, [storeParts, catalogSearch]);

  const storeBuckets = useMemo(
    () => state.stockBuckets.filter((b) => b.storeSlug === activeStore.slug),
    [state.stockBuckets, activeStore.slug]
  );

  const storeMovements = useMemo(
    () => state.stockMovements.filter((m) => m.storeSlug === activeStore.slug),
    [state.stockMovements, activeStore.slug]
  );

  const storeOrders = useMemo(
    () => state.orders.filter((o) => o.storeSlug === activeStore.slug),
    [state.orders, activeStore.slug]
  );

  const storeRfqs = useMemo(
    () => state.rfqs.filter((r) => r.storeSlug === activeStore.slug),
    [state.rfqs, activeStore.slug]
  );

  const storePurchaseOrders = useMemo(
    () => state.purchaseOrders.filter((p) => p.storeSlug === activeStore.slug),
    [state.purchaseOrders, activeStore.slug]
  );

  const storeVendorBills = useMemo(
    () => state.vendorBills.filter((b) => b.storeSlug === activeStore.slug),
    [state.vendorBills, activeStore.slug]
  );

  const storeTrips = useMemo(
    () => state.dispatchTrips.filter((t) => t.storeSlug === activeStore.slug),
    [state.dispatchTrips, activeStore.slug]
  );

  const storeBuyerProofs = useMemo(
    () =>
      state.paymentProofs.filter(
        (p) => p.storeSlug === activeStore.slug && p.scope === "buyer_order"
      ),
    [state.paymentProofs, activeStore.slug]
  );

  const storeGovernance = useMemo(
    () => state.governanceItems.filter((g) => g.storeSlug === activeStore.slug),
    [state.governanceItems, activeStore.slug]
  );

  const storeAuditLogs = useMemo(
    () =>
      state.auditLogs.filter(
        (a) => a.storeSlug === activeStore.slug || (a.scope === "store" && !a.storeSlug)
      ),
    [state.auditLogs, activeStore.slug]
  );

  const storeNotifications = useMemo(
    () => state.notifications.filter((n) => n.storeSlug === activeStore.slug),
    [state.notifications, activeStore.slug]
  );

  const unreadNotifCount = useMemo(
    () => storeNotifications.filter((n) => !n.isRead).length,
    [storeNotifications]
  );

  const stockAggregate = useMemo(() => {
    let onHand = 0;
    let reserved = 0;
    let staged = 0;
    for (const b of storeBuckets) {
      onHand += b.onHand;
      reserved += b.reserved;
      staged += b.staged;
    }
    return {
      onHand,
      reserved,
      staged,
      available: Math.max(0, onHand - reserved - staged),
    };
  }, [storeBuckets]);

  const currentPlan = useMemo(
    () => state.plans.find((p) => p.id === activeStore.planTier) || state.plans[0],
    [state.plans, activeStore.planTier]
  );
  const profileStoreSlug = activeStore?.slug || "sanaa-auto-parts";
  const profileStoreHost = (storeProfile.subdomain_host || `${profileStoreSlug}.spareparts-ye.online`)
    .replace(/^https?:\/\//i, "")
    .split(/[/?#]/, 1)[0];
  const profileStorefrontUrl = `https://${profileStoreHost}/`;
  const profilePortalUrl = `https://${profileStoreHost}/portal/${encodeURIComponent(profileStoreSlug)}`;

  // Auth gate: no token, a 401 from workspace context, or a manual lock shows the sign-in card.
  const authKind = getAuthTokenKind();
  const sessionRejected = authKind === "session" && workspaceSession.unauthorized;
  const needsSignIn = !authToken || sessionRejected;
  if (workspaceLocked || needsSignIn) {
    return (
      <AuthSignInCard
        lang={lang}
        eyebrow={tr(lang, "مساحة عمل المتجر — SPMP", "SPMP Store Workspace")}
        title={tr(lang, "تسجيل الدخول إلى مساحة عمل المتجر", "Sign In to Store Workspace")}
        subtitle={tr(
          lang,
          "سجّل الدخول باسم المستخدم أو البريد الإلكتروني وكلمة المرور للوصول إلى الكتالوج والمشتريات والمستودعات والخزينة.",
          "Sign in with your username or email and password to access catalog, procurement, warehouses and treasury."
        )}
        notice={
          sessionRejected && authToken
            ? tr(lang, "انتهت صلاحية الجلسة أو لا تملك صلاحية لهذا المتجر. يرجى تسجيل الدخول مجدداً.", "Your session expired or has no access to this store. Please sign in again.")
            : undefined
        }
        onSignedIn={handleCardSignedIn}
        onApiToken={verifyWorkspaceToken}
        existingSession={
          !needsSignIn
            ? {
              label: String(meData?.full_name || meData?.email || tr(lang, "رمز API", "API token")),
              onContinue: () => setWorkspaceLocked(false),
              onSignOut: () => void handleProfileLogout(),
            }
            : undefined
        }
      >
        <div className="space-y-3 text-xs border-t border-slate-200 dark:border-[#1c382f] pt-4">
          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5" htmlFor="workspaceTargetStore">
              {tr(lang, "المتجر", "Target Store")}
            </label>
            <select
              id="workspaceTargetStore"
              value={activeStore.slug}
              onChange={(e) => setActiveStoreSlug(e.target.value)}
              className="w-full px-3 py-2.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] font-medium"
            >
              {state.stores.map((s) => (
                <option key={s.id} value={s.slug}>
                  {tr(lang, s.nameAr, s.nameEn)} ({s.defaultCurrency})
                </option>
              ))}
            </select>
          </div>
          <details className="rounded-lg border border-slate-200 dark:border-[#1c382f] px-3 py-2">
            <summary className="cursor-pointer font-semibold text-slate-700 dark:text-slate-300">
              {tr(lang, "الدور الوظيفي للمعاينة (6 أدوار RBAC)", "Staff Role Persona (6 RBAC Roles)")}
            </summary>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
              {STAFF_ROLES.map((role) => (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => setActiveStaffRole(role.id)}
                  className={`py-2 px-3 rounded-lg border font-semibold text-start transition-colors ${activeStaffRole === role.id
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    }`}
                >
                  {tr(lang, role.nameAr, role.nameEn)}
                </button>
              ))}
            </div>
          </details>
        </div>
      </AuthSignInCard>
    );
  }

  const handleImageFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setNewCustomImg(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleAddPartSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCatalog || !newSku.trim() || !newNameAr.trim()) return;
    const targetWh = newWhId || storeWarehouses[0]?.id || "wh-san-01";
    const parsedKva = newKva.trim() ? Number(newKva.trim()) : undefined;

    addPart({
      storeSlug: activeStore.slug,
      sku: newSku,
      oemNumber: newOem || newSku,
      interchangeRaw: newInterchange,
      brand: newBrand,
      nameAr: newNameAr,
      nameEn: newNameEn || newNameAr,
      vertical: newVertical,
      condition: newCondition,
      unitLabelAr: "قطعة",
      unitLabelEn: "piece",
      currency: newCurrency,
      unitPrice: Math.max(1, Number(newPrice) || 100),
      warrantyAr: "ضمان مطابقة المواصفات الفنية",
      warrantyEn: "Verified technical fitment warranty",
      schematic: newSchematic,
      customImageUrl: newCustomImg,
      make: newMake,
      model: newModel,
      yearFrom: newYearFrom,
      yearTo: newYearTo,
      kvaRating: Number.isFinite(parsedKva) ? parsedKva : undefined,
      initialOnHand: newInitStock,
      warehouseId: targetWh,
    });

    setAddModalOpen(false);
    setNewNameAr("");
    setNewNameEn("");
    setNewCustomImg(undefined);
  };

  const handleStockSimSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWarehouse) return;
    const srcWh = simSourceWh || storeWarehouses[0]?.id;
    const dstWh =
      simTargetWh || storeWarehouses.find((w) => w.id !== srcWh)?.id || storeWarehouses[0]?.id;
    const targetPart = simPartId || storeParts[0]?.id;
    if (!srcWh || !targetPart || simQty === 0) return;

    simulateStockOperation({
      mode: simMode,
      storeSlug: activeStore.slug,
      sourceWarehouseId: srcWh,
      targetWarehouseId: simMode === "transfer" ? dstWh : undefined,
      partId: targetPart,
      quantity: simQty,
      reason: simReason,
      requireApproval: simRequireApproval,
    });
  };

  const handleQuoteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quotingRfq || !canSales) return;
    const price = Number(quoteAmount);
    if (!Number.isFinite(price) || price <= 0) return;
    respondToRfq(quotingRfq.id, price, quoteCurrency, quoteNote);
    setQuotingRfq(null);
    setQuoteAmount("");
    setQuoteNote("");
  };

  const handleSaveBranding = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSettings) return;
    updateStoreBranding(activeStore.slug, {
      nameAr: brandNameAr.trim() || activeStore.nameAr,
      nameEn: brandNameEn.trim() || activeStore.nameEn,
      taglineAr: brandTagAr.trim(),
      taglineEn: brandTagEn.trim(),
      cityAr: brandCityAr.trim(),
      cityEn: brandCityEn.trim(),
      phone: brandPhone.trim(),
      defaultCurrency: brandCurrency,
      marketplaceOptIn: brandMktOptIn,
    });
  };

  const handleSubmitSaasSubscriptionProof = (e: React.FormEvent) => {
    e.preventDefault();
    if (!subTransferRef.trim()) return;
    const selectedPlan = state.plans.find((p) => p.id === subPlanTier) || currentPlan;
    const currency = activeStore.defaultCurrency;
    submitPaymentProof({
      scope: "store_subscription",
      storeSlug: activeStore.slug,
      planTier: selectedPlan.id,
      payerName: tr(lang, activeStore.nameAr, activeStore.nameEn),
      method: subMethod,
      amount: selectedPlan.prices[currency],
      currency,
      transferReference: subTransferRef,
      notes: `Upgrade / Renewal for ${selectedPlan.nameEn}`,
    });
    setSubTransferRef("");
  };

  const navGroups: NavGroup[] = [
    {
      groupLabelAr: "التجارة والمبيعات",
      groupLabelEn: "Commercial & Sales",
      items: [
        {
          id: "overview",
          labelAr: "نظرة عامة والتنبيهات",
          labelEn: "Overview & Alerts",
          badge: unreadNotifCount || undefined,
          icon: <LayoutDashboard className="w-4 h-4 shrink-0" />,
        },
        {
          id: "catalog",
          labelAr: "الكتالوج والتوافق",
          labelEn: "Catalog & Fitment",
          badge: storeParts.length,
          icon: <Wrench className="w-4 h-4 shrink-0" />,
        },
        {
          id: "sales_rfqs",
          labelAr: "المبيعات والطلبات وRFQ",
          labelEn: "Sales, Orders & RFQs",
          badge:
            storeOrders.filter((o) => o.status === "submitted").length +
            storeRfqs.filter((r) => r.status === "open").length || undefined,
          icon: <ShoppingCart className="w-4 h-4 shrink-0" />,
        },
      ],
    },
    {
      groupLabelAr: "التوريد والمستودعات والتوصيل",
      groupLabelEn: "Supply Chain & Dispatch",
      items: [
        {
          id: "procurement",
          labelAr: "المشتريات (PO / GRN / الفواتير)",
          labelEn: "Procurement (PO / GRN / Bills)",
          badge:
            storePurchaseOrders.filter((p) => p.status !== "grn_posted").length +
            storeVendorBills.filter((b) => b.status !== "paid").length || undefined,
          icon: <ClipboardList className="w-4 h-4 shrink-0" />,
        },
        {
          id: "warehouses",
          labelAr: "المستودعات والأرصدة الأربعة",
          labelEn: "Warehouses & 4-Bucket Stock",
          icon: <Boxes className="w-4 h-4 shrink-0" />,
        },
        {
          id: "dispatch_pod",
          labelAr: "التحضير والتوصيل (POD)",
          labelEn: "Pick/Pack & Dispatch (POD)",
          badge:
            storeOrders.filter((o) => o.status === "confirmed").length +
            storeTrips.filter((t) => t.status === "trip_planned" || t.status === "in_transit")
              .length || undefined,
          icon: <Truck className="w-4 h-4 shrink-0" />,
        },
      ],
    },
    {
      groupLabelAr: "الخزينة والحوكمة والصلاحيات",
      groupLabelEn: "Treasury, Governance & RBAC",
      items: [
        {
          id: "treasury_accounting",
          labelAr: "الخزائن والقوائم المالية",
          labelEn: "Treasury & GL Statements",
          badge: storeBuyerProofs.filter((p) => p.status === "pending").length || undefined,
          icon: <Wallet className="w-4 h-4 shrink-0" />,
        },
        {
          id: "governance",
          labelAr: "الحوكمة والاعتمادات",
          labelEn: "Governance & Approvals",
          badge:
            storeGovernance.filter((g) => g.status === "pending_approval").length || undefined,
          icon: <ShieldAlert className="w-4 h-4 shrink-0" />,
        },
        {
          id: "rbac_settings",
          labelAr: "الصلاحيات والإعدادات والنسخ",
          labelEn: "RBAC, Settings & Backup",
          icon: <Settings className="w-4 h-4 shrink-0" />,
        },
      ],
    },
  ];

  const allNavItems = navGroups.flatMap((g) => g.items);
  const activeNavObj = allNavItems.find((n) => n.id === section) || allNavItems[0];
  const CollapseIcon =
    (lang === "ar" && !sidebarCollapsed) || (lang === "en" && sidebarCollapsed)
      ? ChevronRight
      : ChevronLeft;

  return (
    <div className="min-h-[calc(100vh-44px)] bg-slate-50 dark:bg-[#071410] text-slate-900 dark:text-emerald-50 flex">
      {/* Collapsible Grouped trading-ye ERP Sidebar */}
      {sidebarVisible && (
        <aside
          className={`no-print border-e border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] flex flex-col justify-between shrink-0 transition-all duration-150 ${sidebarCollapsed ? "w-18" : "w-68"
            }`}
        >
          <div className="p-3 space-y-4">
            {/* Store Title & Collapse Button */}
            <div className="flex items-center justify-between gap-2 px-1.5 py-1 border-b border-slate-200 dark:border-[#18332a] pb-3">
              {!sidebarCollapsed && (
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 truncate">
                    {tr(lang, "مساحة عمل المتجر", "Store ERP Workspace")}
                  </p>
                  <p className="text-sm font-bold text-slate-900 dark:text-emerald-50 truncate">
                    {tr(lang, activeStore.nameAr, activeStore.nameEn)}
                  </p>
                </div>
              )}
              <button
                type="button"
                onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
                title={tr(lang, "طي / توسيع القائمة الجانبية", "Collapse / Expand Sidebar")}
                className="p-2 rounded-lg border border-slate-200 dark:border-[#214237] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#112820] mx-auto"
              >
                <CollapseIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Grouped Navigation Sections */}
            <nav className="space-y-4">
              {navGroups.map((group, gIdx) => (
                <div key={gIdx} className="space-y-1">
                  {!sidebarCollapsed && (
                    <p className="px-3 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                      {tr(lang, group.groupLabelAr, group.groupLabelEn)}
                    </p>
                  )}
                  {group.items.map((item) => {
                    const isCurrent = section === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        title={tr(lang, item.labelAr, item.labelEn)}
                        onClick={() => setSection(item.id)}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-colors ${isCurrent
                            ? "bg-emerald-600 text-white"
                            : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#112820]"
                          }`}
                      >
                        <span className="inline-flex items-center gap-2.5 min-w-0">
                          {item.icon}
                          {!sidebarCollapsed && (
                            <span className="truncate">{tr(lang, item.labelAr, item.labelEn)}</span>
                          )}
                        </span>
                        {!sidebarCollapsed && item.badge !== undefined && (
                          <span
                            className={`font-mono text-[11px] tabular-nums ${isCurrent
                                ? "text-emerald-100"
                                : "text-emerald-700 dark:text-emerald-400"
                              }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
          </div>

          {/* Bottom Storefront & Portal Quick Links */}
          {!sidebarCollapsed && (
            <div className="p-3 border-t border-slate-200 dark:border-[#18332a] space-y-1.5 text-xs">
              <a
                href={`/portal/${encodeURIComponent(activeStore.slug)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block w-full py-2 px-3 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-slate-700 dark:text-slate-200 font-medium text-start truncate transition-colors"
              >
                {tr(lang, "معاينة بوابة عملاء المتجر (POD)", "Open Store Client Portal")}
              </a>
              <a
                href={`/store/${encodeURIComponent(activeStore.slug)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block w-full py-2 px-3 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-slate-700 dark:text-slate-200 font-medium text-start truncate transition-colors"
              >
                {tr(lang, "معاينة واجهة المتجر العامة", "View Public Storefront")}
              </a>
            </div>
          )}
        </aside>
      )}

      {/* Main Workspace Canvas */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Strict Dashboard Top Bar Contract: breadcrumb on start, actions wrap on narrow viewports */}
        <header className="no-print border-b border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] px-3 sm:px-6 py-2.5 sm:py-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0 flex-1 basis-40">
            <StoreLogo
              name={tr(lang, activeStore.nameAr, activeStore.nameEn)}
              imageUrl={activeStore.logoUrl}
              className="w-8 h-8 sm:w-9 sm:h-9 shrink-0"
            />
            <span className="hidden sm:inline text-slate-500 dark:text-slate-400 truncate">
              {tr(lang, activeStore.nameAr, activeStore.nameEn)}
            </span>
            <span className="hidden sm:inline text-slate-400">/</span>
            <span className="font-bold text-slate-900 dark:text-emerald-50 truncate">
              {tr(lang, activeNavObj.labelAr, activeNavObj.labelEn)}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 min-w-0">
            {meData && (
              <button
                type="button"
                onClick={() => {
                  setPanelTab("user_profile");
                  openProfilesPanel();
                }}
                className="inline-flex items-center gap-2 p-0.5 lg:px-2 lg:py-1 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 text-xs font-semibold max-w-44 shrink-0"
                title={String(meData.full_name || meData.email || "")}
                aria-label={tr(lang, "ملفي الشخصي", "My Profile")}
              >
                <UserAvatar name={String(meData.full_name || meData.email || "User")} imageUrl={String(meData.avatar_url || "") || undefined} className="w-7 h-7 shrink-0" />
                <span className="hidden lg:inline truncate">{String(meData.full_name || meData.email || "")}</span>
              </button>
            )}
            <button
              type="button"
              onClick={openProfilesPanel}
              title={tr(lang, "الملف والتحكم بالمستخدمين", "Profiles & Users CP")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              <UserRoundCog className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{tr(lang, "الملف والتحكم بالمستخدمين", "Profiles & Users CP")}</span>
            </button>
            <button
              type="button"
              onClick={() => setSidebarVisible((v) => !v)}
              title={sidebarVisible ? tr(lang, "إخفاء القائمة", "Hide Sidebar") : tr(lang, "إظهار القائمة", "Show Sidebar")}
              aria-label={sidebarVisible ? tr(lang, "إخفاء القائمة", "Hide Sidebar") : tr(lang, "إظهار القائمة", "Show Sidebar")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-xs font-medium transition-all duration-200 whitespace-nowrap shrink-0"
            >
              <Menu className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden xl:inline">{sidebarVisible ? tr(lang, "إخفاء القائمة", "Hide Sidebar") : tr(lang, "إظهار القائمة", "Show Sidebar")}</span>
            </button>
            <button
              type="button"
              onClick={() => setNotifDrawerOpen(true)}
              title={tr(lang, "التنبيهات", "Alerts")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-xs font-semibold text-slate-800 dark:text-emerald-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Bell className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="hidden lg:inline">{tr(lang, "التنبيهات", "Alerts")}</span>
              <span className="font-mono tabular-nums">({unreadNotifCount})</span>
            </button>

            <button
              type="button"
              onClick={() => setWorkspaceLocked(true)}
              title={tr(lang, "قفل مساحة العمل / تسجيل الدخول", "Lock workspace / Login")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden md:inline">{tr(lang, "قفل / دخول", "Lock / Login")}</span>
            </button>
          </div>
        </header>
        <div data-testid="spmp-workspace-live-panel" className="no-print px-3 sm:px-6 pt-3 empty:hidden">
          <RbacReadOnlyBanner lockState={workspaceSession.getActionGate()} />
        </div>

        {/* Section Content */}
        <main className="flex-1 p-3 sm:p-6 space-y-6 max-w-[1380px] w-full mx-auto min-w-0">
          {/* Workspace Operational Context & Active Staff Role (RBAC) Bar */}
          <div className="no-print px-4 py-3 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2">
                <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {tr(lang, "المتجر النشط:", "Active Store:")}
                </span>
                <select
                  value={activeStore.slug}
                  onChange={(e) => setActiveStoreSlug(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] font-semibold"
                >
                  {state.stores.map((s) => (
                    <option key={s.id} value={s.slug}>
                      {tr(lang, s.nameAr, s.nameEn)} ({s.defaultCurrency})
                    </option>
                  ))}
                </select>
              </label>

              <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">|</span>

              <label className="inline-flex items-center gap-2">
                <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {tr(lang, "دور الموظف (RBAC):", "Active Staff Role:")}
                </span>
                <select
                  value={activeStaffRole}
                  onChange={(e) => setActiveStaffRole(e.target.value as StaffRoleId)}
                  className="px-2.5 py-1.5 rounded-lg border border-emerald-600/60 bg-emerald-50/50 dark:bg-[#112a22] text-emerald-900 dark:text-emerald-200 font-semibold"
                >
                  {STAFF_ROLES.map((r) => (
                    <option key={r.id} value={r.id}>
                      {tr(lang, r.nameAr, r.nameEn)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <button
              type="button"
              onClick={() => setSection("rbac_settings")}
              className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline whitespace-nowrap"
            >
              {tr(lang, "مصفوفة الصلاحيات والنسخ الاحتياطي JSON", "RBAC Matrix & JSON Backup")}
            </button>
          </div>

          {/* 1. OVERVIEW & NOTIFICATIONS */}
          {section === "overview" && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "أصناف كتالوج المتجر", "Store Catalog SKUs")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                    {storeParts.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {tr(
                      lang,
                      `الحد الأقصى للباقة: ${currentPlan.maxParts}`,
                      `Plan limit: ${currentPlan.maxParts}`
                    )}
                  </p>
                </div>

                <div className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "المخزون المتاح الفعلي (Available)", "Net Available Stock")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1">
                    {stockAggregate.available}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500 tabular-nums mt-1">
                    OnHand {stockAggregate.onHand} · Res {stockAggregate.reserved} · Stg{" "}
                    {stockAggregate.staged}
                  </p>
                </div>

                <div className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "التوريد ورحلات التوصيل النشطة", "Open POs & Active Dispatch Trips")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                    {storePurchaseOrders.filter((p) => p.status !== "grn_posted").length} /{" "}
                    {storeTrips.length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {tr(lang, "أوامر شراء قيد التوريد / رحلات توصيل POD", "Pending POs / Dispatch Trips")}
                  </p>
                </div>

                <div className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {tr(lang, "معلقات الحوكمة والسداد والفواتير", "Pending Proofs, Bills & Approvals")}
                  </p>
                  <p className="font-mono text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1">
                    {storeGovernance.filter((g) => g.status === "pending_approval").length +
                      storeBuyerProofs.filter((p) => p.status === "pending").length +
                      storeVendorBills.filter((b) => b.status !== "paid").length}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {tr(
                      lang,
                      `الدور الحالي: ${labelStaffRole(lang, activeStaffRole)}`,
                      `Role: ${labelStaffRole(lang, activeStaffRole)}`
                    )}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Notifications Feed */}
                <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, "مركز تنبيهات المتجر الفورية", "Store Operational Notifications")}
                    </h2>
                    {unreadNotifCount > 0 && (
                      <button
                        type="button"
                        onClick={() => markStoreNotificationsRead(activeStore.slug)}
                        className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                      >
                        {tr(lang, "تحديد الكل كمقروء", "Mark all read")}
                      </button>
                    )}
                  </div>

                  <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl">
                    {storeNotifications.length === 0 ? (
                      <p className="p-6 text-center text-xs text-slate-500">
                        {tr(
                          lang,
                          "لا توجد تنبيهات جديدة لهذا المتجر.",
                          "No notifications for this store."
                        )}
                      </p>
                    ) : (
                      storeNotifications.slice(0, 6).map((ntf) => (
                        <div
                          key={ntf.id}
                          className={`p-3.5 text-xs space-y-1 ${!ntf.isRead ? "bg-emerald-50/40 dark:bg-emerald-950/20" : ""
                            }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-900 dark:text-emerald-50">
                              {tr(lang, ntf.titleAr, ntf.titleEn)}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                              {formatDateDdMmYyyy(ntf.createdAt)}
                            </span>
                          </div>
                          <p className="text-slate-600 dark:text-slate-300">
                            {tr(lang, ntf.detailAr, ntf.detailEn)}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Quick ERP Workflow Jumps */}
                <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4">
                  <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                    {tr(lang, "دورات التشغيل المحاسبية والمخزنية", "End-to-End ERP Workflows")}
                  </h2>
                  <div className="space-y-2.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setSection("procurement")}
                      className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-[#214237] hover:border-emerald-600 flex items-center justify-between font-semibold transition-colors"
                    >
                      <span>
                        {tr(
                          lang,
                          "التوريد والمشتريات (Vendors -> PO -> GRN -> Bills)",
                          "Inbound Procurement (PO -> QC GRN -> Vendor Bills)"
                        )}
                      </span>
                      <ClipboardList className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSection("dispatch_pod")}
                      className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-[#214237] hover:border-emerald-600 flex items-center justify-between font-semibold transition-colors"
                    >
                      <span>
                        {tr(
                          lang,
                          "التحضير وتجزئة الوحدات ورحلات التوصيل (POD)",
                          "Outbound Pick/Pack, Unit Split & Dispatch POD"
                        )}
                      </span>
                      <Truck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSection("treasury_accounting")}
                      className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-[#214237] hover:border-emerald-600 flex items-center justify-between font-semibold transition-colors"
                    >
                      <span>
                        {tr(
                          lang,
                          "الخزائن الـ6 وميزان المراجعة وقائمة الدخل والميزانية",
                          "6 Treasury Wallets, Trial Balance, P&L & Balance Sheet"
                        )}
                      </span>
                      <CreditCard className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSection("warehouses")}
                      className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-[#214237] hover:border-emerald-600 flex items-center justify-between font-semibold transition-colors"
                    >
                      <span>
                        {tr(
                          lang,
                          "الأرصدة الأربعة والتحويل بين المستودعات",
                          "4-Bucket Warehouse Balances & Transfers"
                        )}
                      </span>
                      <ArrowLeftRight className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 2. CATALOG & FITMENT (+ Add Part Modal) */}
          {section === "catalog" && (
            <div className="space-y-4">
              <RbacReadOnlyBanner permission="manage_catalog" />

              <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                      {tr(
                        lang,
                        "كتالوج القطع وأرقام OEM والتوافق الهندسي",
                        "Catalog, OEM Cross-Reference & Fitment"
                      )}
                    </h1>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "إدارة أصناف المتجر، الأرقام البديلة المتقاطعة، ونطاق توافق السيارات وقدرات المولدات (kVA).",
                        "Manage store SKUs, normalized OEM/interchange numbers, vehicle years, and diesel generator kVA ratings."
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <input
                      type="text"
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      placeholder={tr(lang, "بحث SKU أو OEM...", "Filter SKU or OEM...")}
                      className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                    <button
                      type="button"
                      disabled={!canCatalog}
                      onClick={() => setAddModalOpen(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors whitespace-nowrap"
                    >
                      {!canCatalog ? (
                        <Lock className="w-3.5 h-3.5" />
                      ) : (
                        <PackagePlus className="w-4 h-4" />
                      )}
                      <span>{tr(lang, "+ إضافة قطعة", "+ Add Part")}</span>
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f] text-slate-600 dark:text-slate-300">
                      <tr>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "الصنف", "Spare Part")}
                        </th>
                        <th className="py-3 px-4 text-start font-semibold">SKU / OEM</th>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "الأرقام البديلة والتوافق", "Interchange & Fitment / kVA")}
                        </th>
                        <th className="py-3 px-4 text-end font-semibold">
                          {tr(lang, "المتاح / الفعلي", "Avail / On-Hand")}
                        </th>
                        <th className="py-3 px-4 text-end font-semibold">
                          {tr(lang, "سعر البيع", "Unit Price")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                      {filteredStoreParts.map((part) => {
                        const st = getPartStockTotals(part.id);
                        return (
                          <tr
                            key={part.id}
                            className="hover:bg-slate-50/70 dark:hover:bg-[#0e221c]/60"
                          >
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-3">
                                <PartSchematicSvg
                                  kind={part.schematic}
                                  customImageUrl={part.customImageUrl}
                                  className="w-12 h-10 rounded-md border border-slate-200 dark:border-[#214237] shrink-0"
                                />
                                <div>
                                  <p className="font-semibold text-slate-900 dark:text-emerald-50">
                                    {tr(lang, part.nameAr, part.nameEn)}
                                  </p>
                                  <p className="text-[11px] text-slate-500">
                                    {part.brand} · {labelCondition(lang, part.condition)}
                                    {part.packSize && part.packSize > 1
                                      ? ` · Pack ${part.packSize}`
                                      : ""}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums">
                              <div className="font-semibold">{part.sku}</div>
                              <div className="text-[11px] text-slate-500">OEM {part.oemNumber}</div>
                            </td>
                            <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                              {part.interchangeNumbers.length > 0 && (
                                <p className="font-mono text-[11px] text-slate-500">
                                  Alt: {part.interchangeNumbers.join(", ")}
                                </p>
                              )}
                              {part.fitments[0] && (
                                <p className="text-[11px]">
                                  {part.fitments[0].make} {part.fitments[0].model} (
                                  {part.fitments[0].yearFrom}–{part.fitments[0].yearTo})
                                  {part.kvaMin ? ` · ${part.kvaMin}–${part.kvaMax} kVA` : ""}
                                </p>
                              )}
                            </td>
                            <td className="py-3 px-4 text-end font-mono tabular-nums">
                              <span className="font-bold text-emerald-700 dark:text-emerald-400">
                                {st.available}
                              </span>{" "}
                              / {st.onHand}
                            </td>
                            <td className="py-3 px-4 text-end font-mono font-bold tabular-nums whitespace-nowrap">
                              {formatMoney(part.unitPrice, part.currency)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 3. SALES, ORDERS & RFQs */}
          {section === "sales_rfqs" && (
            <div className="space-y-6">
              <RbacReadOnlyBanner
                permission="manage_sales_rfqs"
                secondaryPermission="manage_warehouse_stock"
              />

              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, "طلبات المبيعات وحجز المخزون", "Customer Orders & Stock Reservation")}
                    </h1>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "تأكيد الطلب يحجز المخزون (reserved) ويولّد قيد المبيعات؛ ويمكنك استكمال التحضير التفصيلي ورحلة التوصيل من قسم (التحضير والتوصيل POD).",
                        "Confirming an order reserves warehouse stock and accrues AR revenue; full Pick/Pack & POD trips are available in Pick/Pack & Dispatch."
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSection("dispatch_pod")}
                    className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap"
                  >
                    {tr(
                      lang,
                      "انتقل إلى التحضير ورحلات التوصيل (POD)",
                      "Open Pick/Pack & Dispatch POD"
                    )}
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                      <tr>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "رقم الطلب / العميل", "Order / Buyer")}
                        </th>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "الأصناف", "Line Items")}
                        </th>
                        <th className="py-3 px-4 text-end font-semibold">
                          {tr(lang, "الإجمالي", "Total")}
                        </th>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "الحالة وPOD", "Stage & POD")}
                        </th>
                        <th className="py-3 px-4 text-end font-semibold">
                          {tr(lang, "إجراءات التشغيل", "Workflow Actions")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                      {storeOrders.map((ord) => (
                        <tr key={ord.id}>
                          <td className="py-3 px-4">
                            <p className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                              {ord.orderNumber}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {ord.customerName} · {ord.customerCity} ·{" "}
                              <span className="font-mono">{formatDateDdMmYyyy(ord.createdAt)}</span>
                            </p>
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                            {ord.items
                              .map((i) => `${i.pickedQuantity ?? i.quantity}× ${i.sku}`)
                              .join(" · ")}
                            {ord.shortPickFlag && (
                              <span className="text-amber-600 dark:text-amber-400 font-bold ms-1.5">
                                (Short-Pick)
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-end font-mono font-bold tabular-nums whitespace-nowrap">
                            {formatMoney(ord.totalAmount, ord.currency)}
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-semibold text-emerald-700 dark:text-emerald-400">
                              {labelOrderStatus(lang, ord.status)}
                            </p>
                            {ord.podStatus && (
                              <p className="text-[11px] text-slate-500">
                                {labelTripStatus(lang, ord.podStatus)}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-end">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {ord.status === "submitted" && (
                                <button
                                  type="button"
                                  disabled={!canSales}
                                  onClick={() => transitionOrderStatus(ord.id, "confirmed")}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold whitespace-nowrap"
                                >
                                  {!canSales && <Lock className="w-3 h-3" />}
                                  <span>{tr(lang, "تأكيد وحجز", "Confirm & Reserve")}</span>
                                </button>
                              )}
                              {ord.status === "confirmed" && (
                                <button
                                  type="button"
                                  disabled={!canWarehouse}
                                  onClick={() => transitionOrderStatus(ord.id, "staged")}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold whitespace-nowrap"
                                >
                                  {!canWarehouse && <Lock className="w-3 h-3" />}
                                  <span>{tr(lang, "تجهيز سريع", "Stage Stock")}</span>
                                </button>
                              )}
                              {(ord.status === "staged" || ord.status === "confirmed") && (
                                <button
                                  type="button"
                                  disabled={!canSales && !canWarehouse}
                                  onClick={() => transitionOrderStatus(ord.id, "fulfilled")}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-900 dark:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed text-white dark:text-slate-950 font-semibold whitespace-nowrap"
                                >
                                  {!canSales && !canWarehouse && <Lock className="w-3 h-3" />}
                                  <span>{tr(lang, "تسليم نهائي", "Fulfill")}</span>
                                </button>
                              )}
                              {ord.status !== "fulfilled" && ord.status !== "cancelled" && (
                                <button
                                  type="button"
                                  disabled={!canSales}
                                  onClick={() => transitionOrderStatus(ord.id, "cancelled")}
                                  className="px-2 py-1 rounded border border-slate-300 dark:border-[#214237] disabled:opacity-45 disabled:cursor-not-allowed text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 whitespace-nowrap"
                                >
                                  {tr(lang, "إلغاء", "Cancel")}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setSelectedOrderForChat(ord)}
                                className="px-2.5 py-1 rounded border border-slate-300 dark:border-[#214237] text-slate-700 dark:text-slate-200 whitespace-nowrap"
                              >
                                {tr(lang, "المحادثة", "Chat")} ({ord.messages.length})
                              </button>
                              <button
                                type="button"
                                onClick={() => setInvoiceOrder(ord)}
                                className="px-2.5 py-1 rounded border border-slate-300 dark:border-[#214237] text-slate-700 dark:text-slate-200 whitespace-nowrap"
                              >
                                {tr(lang, "فاتورة", "Invoice")}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* RFQ Desk */}
              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                    {tr(
                      lang,
                      "طلبات عروض الأسعار الواردة من بوابة العملاء (RFQs)",
                      "Inbound Client Portal RFQs"
                    )}
                  </h2>
                </div>

                <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  {storeRfqs.length === 0 ? (
                    <p className="p-6 text-center text-xs text-slate-500">
                      {tr(lang, "لا توجد طلبات تسعير حالياً.", "No RFQs for this store.")}
                    </p>
                  ) : (
                    storeRfqs.map((rfq) => (
                      <div
                        key={rfq.id}
                        className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs"
                      >
                        <div className="space-y-1 max-w-2xl">
                          <p className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                            {rfq.rfqNumber} · {rfq.partName} (×{rfq.quantity})
                          </p>
                          <p className="text-slate-600 dark:text-slate-300">
                            {rfq.customerName} ({rfq.customerPhone})
                            {rfq.skuOrOem ? ` · OEM: ${rfq.skuOrOem}` : ""}
                            {rfq.generatorKva ? ` · ${rfq.generatorKva}` : ""}
                          </p>
                          {rfq.vinOrNotes && (
                            <p className="text-slate-500 dark:text-slate-400">{rfq.vinOrNotes}</p>
                          )}
                        </div>

                        <div className="flex items-center gap-3">
                          {rfq.status === "quoted" &&
                            rfq.quotedPrice !== undefined &&
                            rfq.quotedCurrency ? (
                            <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                              {tr(lang, "تم التسعير:", "Quoted:")}{" "}
                              {formatMoney(rfq.quotedPrice, rfq.quotedCurrency)}
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={!canSales}
                              onClick={() => {
                                setQuotingRfq(rfq);
                                setQuoteCurrency(activeStore.defaultCurrency);
                              }}
                              className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold whitespace-nowrap"
                            >
                              {!canSales && <Lock className="w-3.5 h-3.5" />}
                              <span>{tr(lang, "إصدار عرض سعر", "Send Quote")}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          )}

          {/* 4. INBOUND PROCUREMENT (Vendors -> PO -> GRN -> Vendor Bills) */}
          {section === "procurement" && <InboundProcurementView />}

          {/* 5. WAREHOUSES & 4-BUCKET STOCK + TRANSFER/ADJUSTMENT SIMULATOR */}
          {section === "warehouses" && (
            <div className="space-y-6">
              <RbacReadOnlyBanner permission="manage_warehouse_stock" />

              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                    {tr(
                      lang,
                      "المستودعات والأرصدة الأربعة (On-Hand / Reserved / Staged / Available)",
                      "Warehouses & Four-Bucket Stock Balances"
                    )}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "المتاح للبيع = الفعلي (on_hand) − المحجوز (reserved) − المجهز للصرف (staged).",
                      "Available = on_hand − reserved − staged across every active branch warehouse."
                    )}
                  </p>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                      <tr>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "المستودع", "Warehouse")}
                        </th>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "الصنف (SKU)", "Part SKU")}
                        </th>
                        <th className="py-3 px-4 text-end font-mono font-semibold">on_hand</th>
                        <th className="py-3 px-4 text-end font-mono font-semibold">reserved</th>
                        <th className="py-3 px-4 text-end font-mono font-semibold">staged</th>
                        <th className="py-3 px-4 text-end font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                          available
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                      {storeBuckets.map((b) => {
                        const wh = storeWarehouses.find((w) => w.id === b.warehouseId);
                        const pt = storeParts.find((p) => p.id === b.partId);
                        const avail = computeAvailableBucket(b);
                        return (
                          <tr key={b.id}>
                            <td className="py-2.5 px-4">
                              <span className="font-mono font-semibold">
                                {wh?.code || b.warehouseId}
                              </span>
                              <span className="text-slate-500 ms-1.5">
                                {wh ? tr(lang, wh.nameAr, wh.nameEn) : ""}
                              </span>
                            </td>
                            <td className="py-2.5 px-4">
                              <span className="font-mono font-semibold">{pt?.sku || b.partId}</span>
                              <span className="text-slate-500 ms-1.5">
                                {pt ? tr(lang, pt.nameAr, pt.nameEn) : ""}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-end font-mono tabular-nums font-semibold">
                              {b.onHand}
                            </td>
                            <td className="py-2.5 px-4 text-end font-mono tabular-nums text-amber-700 dark:text-amber-400">
                              {b.reserved}
                            </td>
                            <td className="py-2.5 px-4 text-end font-mono tabular-nums text-sky-700 dark:text-sky-400">
                              {b.staged}
                            </td>
                            <td className="py-2.5 px-4 text-end font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
                              {avail}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Warehouse Transfer & Adjustment Simulator */}
              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                      {tr(
                        lang,
                        "محاكي التحويل المخزني والتسويات الجردية",
                        "Warehouse Transfer & Stock Adjustment Simulator"
                      )}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {tr(
                        lang,
                        "نفّذ تحويلاً بين المستودعات أو تسوية رصيد مباشرة أو أرسلها لطابور الحوكمة والاعتمادات.",
                        "Run instant inter-warehouse transfers or stock adjustments (optionally routed through Governance approvals)."
                      )}
                    </p>
                  </div>

                  <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] text-xs">
                    <button
                      type="button"
                      onClick={() => setSimMode("adjust")}
                      className={`px-3 py-1.5 rounded-md font-semibold ${simMode === "adjust" ? "bg-emerald-600 text-white" : ""
                        }`}
                    >
                      {tr(lang, "تسوية جردية (+/-)", "Stock Adjustment")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSimMode("transfer")}
                      className={`px-3 py-1.5 rounded-md font-semibold ${simMode === "transfer" ? "bg-emerald-600 text-white" : ""
                        }`}
                    >
                      {tr(lang, "تحويل بين مستودعين", "Warehouse Transfer")}
                    </button>
                  </div>
                </div>

                <form
                  onSubmit={handleStockSimSubmit}
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs"
                >
                  <div>
                    <label className="block font-semibold mb-1">
                      {simMode === "transfer"
                        ? tr(lang, "من المستودع", "Source Warehouse")
                        : tr(lang, "المستودع", "Warehouse")}
                    </label>
                    <select
                      value={simSourceWh || storeWarehouses[0]?.id || ""}
                      onChange={(e) => setSimSourceWh(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    >
                      {storeWarehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.code} — {tr(lang, w.nameAr, w.nameEn)}
                        </option>
                      ))}
                    </select>
                  </div>

                  {simMode === "transfer" && (
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "إلى المستودع", "Destination Warehouse")}
                      </label>
                      <select
                        value={
                          simTargetWh ||
                          storeWarehouses.find(
                            (w) => w.id !== (simSourceWh || storeWarehouses[0]?.id)
                          )?.id ||
                          ""
                        }
                        onChange={(e) => setSimTargetWh(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                      >
                        {storeWarehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.code} — {tr(lang, w.nameAr, w.nameEn)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="block font-semibold mb-1">
                      {tr(lang, "الصنف", "Part SKU")}
                    </label>
                    <select
                      value={simPartId || storeParts[0]?.id || ""}
                      onChange={(e) => setSimPartId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    >
                      {storeParts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.sku} — {tr(lang, p.nameAr, p.nameEn)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold mb-1">
                      {simMode === "adjust"
                        ? tr(lang, "فرق الكمية (موجب أو سالب)", "Delta Quantity (+/-)")
                        : tr(lang, "الكمية المحولة", "Transfer Quantity")}
                    </label>
                    <input
                      type="number"
                      value={simQty}
                      onChange={(e) => setSimQty(Number(e.target.value))}
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block font-semibold mb-1">
                      {tr(lang, "المرجع / السبب", "Reference / Reason")}
                    </label>
                    <input
                      type="text"
                      value={simReason}
                      onChange={(e) => setSimReason(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                    />
                  </div>

                  {simMode === "adjust" && (
                    <div className="flex items-center pt-5">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={simRequireApproval}
                          onChange={(e) => setSimRequireApproval(e.target.checked)}
                          className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                        />
                        <span>
                          {tr(
                            lang,
                            "توجيه التسوية لطابور اعتمادات الحوكمة",
                            "Route through Governance Approval"
                          )}
                        </span>
                      </label>
                    </div>
                  )}

                  <div className="flex items-end">
                    <button
                      type="submit"
                      disabled={!canWarehouse}
                      className="w-full py-2 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      {!canWarehouse && <Lock className="w-3.5 h-3.5" />}
                      <span>{tr(lang, "تنفيذ العملية المخزنية", "Execute Stock Operation")}</span>
                    </button>
                  </div>
                </form>
              </section>

              {/* Stock Movement Ledger */}
              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
                <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                  {tr(
                    lang,
                    "دفتر حركات المخزون (شامل GRN وتجزئة الوحدات ومرتجعات POD)",
                    "Warehouse Stock Movement Ledger (GRN, Split, Pick & POD)"
                  )}
                </h2>
                <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                      <tr>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "التاريخ", "Date")}
                        </th>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "المستودع / الصنف", "WH / SKU")}
                        </th>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "نوع الحركة", "Type")}
                        </th>
                        <th className="py-2.5 px-3.5 text-end font-mono font-semibold">Δ Hand</th>
                        <th className="py-2.5 px-3.5 text-end font-mono font-semibold">Δ Res</th>
                        <th className="py-2.5 px-3.5 text-end font-mono font-semibold">Δ Stg</th>
                        <th className="py-2.5 px-3.5 text-end font-mono font-semibold">
                          Avail After
                        </th>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "المرجع", "Reference")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                      {storeMovements.slice(0, 16).map((mv) => (
                        <tr key={mv.id}>
                          <td className="py-2.5 px-3.5 font-mono text-[11px] text-slate-500 tabular-nums">
                            {formatDateDdMmYyyy(mv.createdAt)}
                          </td>
                          <td className="py-2.5 px-3.5 font-mono">
                            {mv.warehouseCode} · <strong>{mv.partSku}</strong>
                          </td>
                          <td className="py-2.5 px-3.5 font-mono">{mv.movementType}</td>
                          <td className="py-2.5 px-3.5 text-end font-mono tabular-nums">
                            {mv.deltaOnHand > 0 ? `+${mv.deltaOnHand}` : mv.deltaOnHand}
                          </td>
                          <td className="py-2.5 px-3.5 text-end font-mono tabular-nums">
                            {mv.deltaReserved > 0 ? `+${mv.deltaReserved}` : mv.deltaReserved}
                          </td>
                          <td className="py-2.5 px-3.5 text-end font-mono tabular-nums">
                            {mv.deltaStaged > 0 ? `+${mv.deltaStaged}` : mv.deltaStaged}
                          </td>
                          <td className="py-2.5 px-3.5 text-end font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                            {mv.availableAfter}
                          </td>
                          <td className="py-2.5 px-3.5 text-slate-600 dark:text-slate-300">
                            {mv.reference}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* 6. OUTBOUND PICK/PACK/SPLIT & DISPATCH TRIPS (POD) */}
          {section === "dispatch_pod" && <OutboundDispatchPodView />}

          {/* 7. TREASURY WALLETS, SETTLEMENTS & LIVE FINANCIAL STATEMENTS */}
          {section === "treasury_accounting" && (
            <TreasuryAndStatementsView onOpenPrintableInvoice={setInvoiceOrder} />
          )}

          {/* 8. GOVERNANCE & APPROVALS */}
          {section === "governance" && (
            <div className="space-y-6">
              <RbacReadOnlyBanner permission="manage_governance" />

              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
                <div>
                  <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                    {tr(
                      lang,
                      "حوكمة المتجر واعتمادات الصلاحيات (Maker-Checker)",
                      "Store Governance & Maker-Checker Approvals"
                    )}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "يشمل تسويات المخزون، فروقات نقص التحضير (Short-Pick)، وتجاوزات التسعير مع توثيق سجل التدقيق.",
                      "Covers stock write-offs, Short-Pick warehouse variances, and pricing overrides with immutable audit logging."
                    )}
                  </p>
                </div>

                <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  {storeGovernance.map((gov) => (
                    <div key={gov.id} className="p-4 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-bold text-slate-900 dark:text-emerald-50">
                          {gov.code} — {tr(lang, gov.titleAr, gov.titleEn)}
                        </span>
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {gov.status}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-300">
                        {tr(lang, "مقدم الطلب:", "Requested by:")} {gov.requestedBy} ·{" "}
                        {tr(lang, "الأثر:", "Impact:")}{" "}
                        <span className="font-mono">{gov.impactSummary}</span>
                      </p>

                      {gov.status === "draft" && (
                        <button
                          type="button"
                          onClick={() => submitGovernanceDraft(gov.id)}
                          className="px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white font-semibold"
                        >
                          {tr(lang, "رفع المسودة للاعتماد", "Submit Draft for Approval")}
                        </button>
                      )}

                      {gov.status === "pending_approval" && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <input
                            type="text"
                            disabled={!canGovernance}
                            value={govNotesMap[gov.id] || ""}
                            onChange={(e) =>
                              setGovNotesMap((prev) => ({ ...prev, [gov.id]: e.target.value }))
                            }
                            placeholder={tr(
                              lang,
                              "اكتب سبب الاعتماد أو الرفض...",
                              "Enter approval / rejection note..."
                            )}
                            className="flex-1 min-w-52 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] disabled:opacity-50"
                          />
                          <button
                            type="button"
                            disabled={!canGovernance}
                            onClick={() =>
                              reviewGovernanceItem(
                                gov.id,
                                "approved",
                                govNotesMap[gov.id] || "معتمد وفق صلاحية إدارة المتجر"
                              )
                            }
                            className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold"
                          >
                            {!canGovernance ? (
                              <Lock className="w-3.5 h-3.5" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>{tr(lang, "اعتماد", "Approve")}</span>
                          </button>
                          <button
                            type="button"
                            disabled={!canGovernance}
                            onClick={() =>
                              reviewGovernanceItem(
                                gov.id,
                                "rejected",
                                govNotesMap[gov.id] || "مرفوض لعدم استيفاء المستندات"
                              )
                            }
                            className="px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] disabled:opacity-45 disabled:cursor-not-allowed text-rose-600 dark:text-rose-400 font-semibold"
                          >
                            {tr(lang, "رفض", "Reject")}
                          </button>
                        </div>
                      )}

                      {gov.reviewerNote && (
                        <p className="text-slate-500">
                          {tr(lang, "ملاحظة المراجع:", "Reviewer Note:")} {gov.reviewerNote}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              {/* Store Audit Log */}
              <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-4">
                <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                  {tr(lang, "سجل التدقيق الداخلي للمتجر", "Store Governance Audit Log")}
                </h2>
                <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-[#0e221c] border-b border-slate-200 dark:border-[#1c382f]">
                      <tr>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "التاريخ", "Date")}
                        </th>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "الدور المنفذ", "Actor Role")}
                        </th>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "الإجراء", "Action")}
                        </th>
                        <th className="py-2.5 px-3.5 text-start font-semibold">
                          {tr(lang, "الملاحظات", "Notes")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                      {storeAuditLogs.slice(0, 20).map((log) => (
                        <tr key={log.id}>
                          <td className="py-2.5 px-3.5 font-mono text-[11px] text-slate-500 tabular-nums">
                            {formatDateDdMmYyyy(log.timestamp)}
                          </td>
                          <td className="py-2.5 px-3.5 font-medium">{log.actor}</td>
                          <td className="py-2.5 px-3.5">
                            {tr(lang, log.actionAr, log.actionEn)} ({log.target})
                          </td>
                          <td className="py-2.5 px-3.5 text-slate-500">{log.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* 9. STAFF RBAC, STORE SETTINGS & JSON BACKUP */}
          {section === "rbac_settings" && (
            <div className="space-y-6">
              <RbacReadOnlyBanner permission="manage_settings_backup" />

              {/* RBAC 6-Role Matrix & JSON Snapshot Backup/Restore */}
              <RbacAndBackupView />

              {/* Store Branding & SaaS Plan Quota */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                      {tr(
                        lang,
                        "هوية المتجر وإعدادات العرض في السوق",
                        "Store Branding & Marketplace Visibility"
                      )}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "تنعكس تحديثات هوية المتجر مباشرة في واجهة المتجر وبوابة عملاء المتجر.",
                        "Updates immediately sync across the public Storefront and Store Client Portal."
                      )}
                    </p>
                  </div>

                  <form
                    onSubmit={handleSaveBranding}
                    className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs"
                  >
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "اسم المتجر (عربي)", "Store Name (Arabic)")}
                      </label>
                      <input
                        type="text"
                        disabled={!canSettings}
                        value={brandNameAr}
                        onChange={(e) => setBrandNameAr(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "اسم المتجر (English)", "Store Name (English)")}
                      </label>
                      <input
                        type="text"
                        disabled={!canSettings}
                        value={brandNameEn}
                        onChange={(e) => setBrandNameEn(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] disabled:opacity-50"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block font-semibold mb-1">
                        {tr(lang, "وصف المتجر المختصر (عربي)", "Store Tagline (Arabic)")}
                      </label>
                      <input
                        type="text"
                        disabled={!canSettings}
                        value={brandTagAr}
                        onChange={(e) => setBrandTagAr(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] disabled:opacity-50"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block font-semibold mb-1">
                        {tr(lang, "وصف المتجر المختصر (English)", "Store Tagline (English)")}
                      </label>
                      <input
                        type="text"
                        disabled={!canSettings}
                        value={brandTagEn}
                        onChange={(e) => setBrandTagEn(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "المدينة (عربي)", "City (Arabic)")}
                      </label>
                      <input
                        type="text"
                        disabled={!canSettings}
                        value={brandCityAr}
                        onChange={(e) => setBrandCityAr(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "العملة الافتراضية للمتجر", "Store Default Currency")}
                      </label>
                      <select
                        disabled={!canSettings}
                        value={brandCurrency}
                        onChange={(e) => setBrandCurrency(e.target.value as Currency)}
                        className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] disabled:opacity-50"
                      >
                        <option value="YER">YER</option>
                        <option value="USD">USD</option>
                        <option value="SAR">SAR</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "رقم هاتف المتجر", "Store Contact Phone")}
                      </label>
                      <input
                        type="text"
                        disabled={!canSettings}
                        value={brandPhone}
                        onChange={(e) => setBrandPhone(e.target.value)}
                        className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] disabled:opacity-50"
                      />
                    </div>
                    <div className="flex items-center pt-5">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={!canSettings}
                          checked={brandMktOptIn}
                          onChange={(e) => setBrandMktOptIn(e.target.checked)}
                          className="rounded border-slate-300 text-emerald-600"
                        />
                        <span>
                          {tr(
                            lang,
                            "عرض أصناف المتجر في السوق الموحد",
                            "Publish catalog in Standalone Marketplace"
                          )}
                        </span>
                      </label>
                    </div>

                    <div className="sm:col-span-2 flex justify-end pt-2">
                      <button
                        type="submit"
                        disabled={!canSettings}
                        className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold transition-colors"
                      >
                        {!canSettings && <Lock className="w-3.5 h-3.5" />}
                        <span>{tr(lang, "حفظ هوية المتجر", "Save Store Branding")}</span>
                      </button>
                    </div>
                  </form>
                </section>

                {/* Plan & Quota Preview + Subscription Payment Proof */}
                <section className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-6 space-y-5 text-xs">
                  <div className="space-y-1">
                    <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                      {tr(lang, "باقة اشتراك المتجر والحصص (Quotas)", "Store SaaS Plan & Quota Usage")}
                    </h2>
                    <p className="text-slate-500">
                      {tr(lang, "الباقة الحالية:", "Current Tier:")}{" "}
                      <strong className="text-emerald-700 dark:text-emerald-400">
                        {tr(lang, currentPlan.nameAr, currentPlan.nameEn)}
                      </strong>{" "}
                      · {activeStore.billingStatus}
                    </p>
                  </div>

                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#0e221c] border border-slate-200 dark:border-[#1c382f] space-y-3 font-mono tabular-nums">
                    <div className="flex items-center justify-between">
                      <span>{tr(lang, "الأصناف المستخدمة:", "Catalog SKUs:")}</span>
                      <strong>
                        {storeParts.length} / {currentPlan.maxParts.toLocaleString("en-US")}
                      </strong>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>{tr(lang, "المستودعات النشطة:", "Active Warehouses:")}</span>
                      <strong>
                        {storeWarehouses.length} / {currentPlan.maxWarehouses}
                      </strong>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>{tr(lang, "أدوار الموظفين المفعّلة:", "Configured Staff Roles:")}</span>
                      <strong>6 / {currentPlan.maxStaffSeats}</strong>
                    </div>
                  </div>

                  <form
                    onSubmit={handleSubmitSaasSubscriptionProof}
                    className="pt-3 border-t border-slate-200 dark:border-[#1c382f] space-y-3"
                  >
                    <h3 className="font-bold text-slate-900 dark:text-emerald-50">
                      {tr(
                        lang,
                        "تجديد / ترقية اشتراك المتجر لدى إدارة المنصة",
                        "Submit SaaS Renewal Proof to Platform Admin"
                      )}
                    </h3>
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "الباقة المطلوبة", "Target Plan")}
                      </label>
                      <select
                        value={subPlanTier}
                        onChange={(e) => setSubPlanTier(e.target.value as PlanTierId)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                      >
                        {state.plans.map((pl) => (
                          <option key={pl.id} value={pl.id}>
                            {tr(lang, pl.nameAr, pl.nameEn)} —{" "}
                            {formatMoney(
                              pl.prices[activeStore.defaultCurrency],
                              activeStore.defaultCurrency
                            )}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "قناة السداد", "Payment Channel")}
                      </label>
                      <select
                        value={subMethod}
                        onChange={(e) => setSubMethod(e.target.value as PaymentMethod)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                      >
                        {(
                          [
                            "kuraimi",
                            "jawali",
                            "onecash",
                            "jeeb",
                            "bank_transfer",
                            "cash",
                          ] as PaymentMethod[]
                        ).map((m) => (
                          <option key={m} value={m}>
                            {labelPaymentMethod(lang, m)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "رقم إشعار الحوالة *", "Transfer Reference *")}
                      </label>
                      <input
                        type="text"
                        required
                        value={subTransferRef}
                        onChange={(e) => setSubTransferRef(e.target.value)}
                        placeholder="KRM-SAAS-77410"
                        className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                      />
                    </div>
                    <button
                      type="submit"
                      className="w-full py-2.5 px-4 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white font-semibold"
                    >
                      {tr(
                        lang,
                        "إرسال إشعار سداد الاشتراك لإدارة المنصة",
                        "Send Subscription Proof to Platform Admin"
                      )}
                    </button>
                  </form>
                </section>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Notification Bell Slide-Over Drawer */}
      {notifDrawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-xs">
          <div className="w-full max-w-md h-full bg-white dark:bg-[#0b1b16] border-s border-slate-200 dark:border-[#1c382f] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1c382f] flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "إشعارات المتجر", "Store Notifications")} ({unreadNotifCount})
              </h3>
              <div className="flex items-center gap-2">
                {unreadNotifCount > 0 && (
                  <button
                    type="button"
                    onClick={() => markStoreNotificationsRead(activeStore.slug)}
                    className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                  >
                    {tr(lang, "قراءة الكل", "Mark all read")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setNotifDrawerOpen(false)}
                  className="p-1.5 rounded-lg text-slate-500"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-200 dark:divide-[#1c382f]">
              {storeNotifications.map((n) => (
                <div
                  key={n.id}
                  className={`p-4 text-xs space-y-1 ${!n.isRead ? "bg-emerald-50/40 dark:bg-emerald-950/25" : ""
                    }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold">{tr(lang, n.titleAr, n.titleEn)}</span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatDateDdMmYyyy(n.createdAt)}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">
                    {tr(lang, n.detailAr, n.detailEn)}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {panelOpen && (
        <div className="fixed inset-0 z-[60] flex justify-end bg-slate-950/50 backdrop-blur-xs">
          <div className="w-full max-w-xl h-full overflow-y-auto bg-white dark:bg-[#0b1b16] border-s border-slate-200 dark:border-[#1c382f] shadow-2xl">
            <div className="sticky top-0 z-10 px-5 py-4 border-b border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] flex items-center justify-between gap-3">
              <h2 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "لوحة الملفات الشخصية والتحكم بالمستخدمين والمتجر", "Profiles, Users & Store Control Panel")}
              </h2>
              <button type="button" onClick={() => setPanelOpen(false)} className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-[#122a22]" aria-label={tr(lang, "إغلاق", "Close")}>
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="flex flex-wrap gap-2 text-xs font-semibold">
                {([
                  ["session", "دخول / خروج", "Login / Logout"],
                  ["user_profile", "ملفي الشخصي", "My Profile"],
                  ["users_cp", "تحكم المستخدمين", "Users CP"],
                  ["store_profile", "ملف ونطاق المتجر", "Store Profile & Domain"],
                ] as const).map(([id, labelAr, labelEn]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setPanelTab(id);
                      setPanelError("");
                      if (id === "user_profile" || id === "users_cp") void loadWorkspaceAccount();
                      if (id === "store_profile") void loadWorkspaceStoreProfile();
                    }}
                    className={`px-3 py-1.5 rounded-lg ${panelTab === id ? "bg-emerald-600 text-white" : "border border-slate-300 dark:border-[#214237]"}`}
                  >
                    {tr(lang, labelAr, labelEn)}
                  </button>
                ))}
              </div>

              {panelError && <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/25 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{panelError}</p>}

              {panelTab === "session" && (
                <form onSubmit={handleProfileLogin} className="rounded-xl border border-slate-200 dark:border-[#1c382f] p-4 space-y-3 text-xs bg-slate-50 dark:bg-[#0d211b]">
                  <p className="font-bold">{tr(lang, "تسجيل الدخول باسم المستخدم أو البريد", "Sign in with Username or Email")}</p>
                  {meData && <p className="text-emerald-700 dark:text-emerald-300">{String(meData.email || "")}{meData.username ? ` · @${String(meData.username)}` : ""}</p>}
                  <input type="text" required autoComplete="username" dir="ltr" value={authEmail} onChange={(e) => setAuthEmail(e.target.value)} placeholder={tr(lang, "اسم المستخدم أو البريد الإلكتروني", "Username or Email")} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                  <input type="password" required autoComplete="current-password" value={authPassword} onChange={(e) => setAuthPassword(e.target.value)} placeholder={tr(lang, "كلمة المرور", "Password")} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                  <div className="flex items-center gap-2">
                    <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold">{tr(lang, "تسجيل الدخول", "Login")}</button>
                    <button type="button" onClick={() => void handleProfileLogout()} className="px-4 py-2 rounded-lg border font-semibold">{tr(lang, "تسجيل الخروج", "Logout")}</button>
                  </div>
                </form>
              )}

              {panelTab === "user_profile" && (
                <div className="space-y-4">
                  <form onSubmit={handleSaveWorkspaceUserProfile} className="space-y-3 text-xs rounded-xl border border-slate-200 dark:border-[#1c382f] p-4 bg-slate-50 dark:bg-[#0d211b]">
                    <p className="font-bold">{tr(lang, "ملفي الشخصي", "My Profile")}</p>
                    {meData ? <>
                      <div className="flex items-center gap-3">
                        <UserAvatar name={String(meData.full_name || meData.email || "User")} imageUrl={String(meData.avatar_url || "") || undefined} className="w-12 h-12" />
                        <label className="inline-flex cursor-pointer items-center rounded-lg border border-slate-300 dark:border-[#214237] px-3 py-2 font-semibold hover:border-emerald-600">
                          {avatarUploadBusy ? tr(lang, "جارٍ الرفع...", "Uploading...") : tr(lang, "رفع صورة شخصية", "Upload Avatar")}
                          <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={avatarUploadBusy} onChange={(event) => void handleWorkspaceAvatarUpload(event)} />
                        </label>
                        <span className="text-[11px] text-slate-500">PNG, JPEG, WEBP · 2 MB</span>
                      </div>
                      <input type="text" value={String(meData.full_name || "")} onChange={(e) => setMeData({ ...meData, full_name: e.target.value })} placeholder={tr(lang, "الاسم الكامل", "Full Name")} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <div className="grid grid-cols-2 gap-2">
                        <input type="text" value={String(meData.phone || "")} onChange={(e) => setMeData({ ...meData, phone: e.target.value })} placeholder={tr(lang, "الهاتف", "Phone")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                        <input type="text" value={String(meData.whatsapp || "")} onChange={(e) => setMeData({ ...meData, whatsapp: e.target.value })} placeholder="WhatsApp" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                        <input type="text" value={String(meData.city || "")} onChange={(e) => setMeData({ ...meData, city: e.target.value })} placeholder={tr(lang, "المدينة", "City")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                        <input type="text" value={String(meData.job_title || "")} onChange={(e) => setMeData({ ...meData, job_title: e.target.value })} placeholder={tr(lang, "المسمى الوظيفي", "Job Title")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      </div>
                      <textarea value={String(meData.bio || "")} onChange={(e) => setMeData({ ...meData, bio: e.target.value })} placeholder={tr(lang, "نبذة", "Bio")} rows={3} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold">{tr(lang, "حفظ الملف الشخصي", "Save Profile")}</button>
                    </> : <p className="text-slate-500">{tr(lang, "سجّل الدخول أولاً لعرض وتعديل الملف الشخصي.", "Sign in first to view and edit your profile.")}</p>}
                  </form>
                  {meData && (
                    <ChangePasswordForm
                      lang={lang}
                      getHeaders={getBearerHeaders}
                      onDone={(message) => setSwProcModal({ open: true, status: "success", title: tr(lang, "تم تغيير كلمة المرور", "Password changed"), message })}
                    />
                  )}
                </div>
              )}

              {panelTab === "users_cp" && (
                <div className="space-y-4 text-xs">
                  {!meData ? <p className="rounded-xl border p-4 text-slate-500">{tr(lang, "سجّل الدخول لإدارة مستخدمي المتجر.", "Sign in to manage store users.")}</p> : <>
                    <form onSubmit={handleCreateWorkspaceUser} className="rounded-xl border border-slate-200 dark:border-[#1c382f] p-4 space-y-2.5 bg-slate-50 dark:bg-[#0d211b]">
                      <p className="font-bold">{["PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"].includes(String(meData.platform_role || "")) ? tr(lang, "إضافة مستخدم للمنصة", "Create Platform User") : tr(lang, "إضافة مستخدم موجود إلى المتجر", "Add Existing User to Store")}</p>
                      {["PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"].includes(String(meData.platform_role || "")) ? <>
                        <div className="grid grid-cols-2 gap-2">
                          <input type="email" required value={newUserEmail} onChange={(e) => setNewUserEmail(e.target.value)} placeholder="Email" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                          <input type="text" required value={newUserName} onChange={(e) => setNewUserName(e.target.value)} placeholder={tr(lang, "الاسم الكامل", "Full Name")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                          <input type="password" required minLength={6} value={newUserPassword} onChange={(e) => setNewUserPassword(e.target.value)} placeholder={tr(lang, "كلمة المرور (٦ أحرف على الأقل)", "Password (min 6)")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                          <select value={newUserRole} onChange={(e) => setNewUserRole(e.target.value)} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]">
                            <option value="STORE_USER">STORE_USER</option><option value="PLATFORM_ADMIN">PLATFORM_ADMIN</option><option value="OPS_SUPPORT">OPS_SUPPORT</option>
                          </select>
                        </div>
                      </> : <>
                        <p className="text-slate-500">{tr(lang, "أدخل معرّف مستخدم مسجّل مسبقاً ثم حدّد دوره في هذا المتجر.", "Enter the ID of an existing user and choose their store role.")}</p>
                        <input type="text" required value={memberUserId} onChange={(e) => setMemberUserId(e.target.value)} placeholder={tr(lang, "معرّف المستخدم (UUID)", "User ID (UUID)")} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813] font-mono" />
                        <div className="grid grid-cols-2 gap-2">
                          <select value={memberRole} onChange={(e) => setMemberRole(e.target.value)} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]">
                            <option value="STORE_OWNER">STORE_OWNER</option><option value="STORE_MANAGER">STORE_MANAGER</option><option value="PROCUREMENT_OFFICER">PROCUREMENT_OFFICER</option><option value="DISPATCH_OPERATOR">DISPATCH_OPERATOR</option><option value="ACCOUNTANT">ACCOUNTANT</option><option value="BACKUP_ADMIN">BACKUP_ADMIN</option>
                          </select>
                          <input type="text" value={memberTitle} onChange={(e) => setMemberTitle(e.target.value)} placeholder={tr(lang, "المسمى", "Title")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                        </div>
                      </>}
                      <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold">{tr(lang, "حفظ المستخدم", "Save User")}</button>
                    </form>
                    <div className="rounded-xl border divide-y divide-slate-200 dark:divide-[#18332a]">
                      {panelUsers.map((user) => <div key={String(user.user_id || user.membership_id)} className="p-3 flex items-center justify-between gap-3">
                        <div className="min-w-0"><p className="font-bold truncate">{String(user.full_name || "")}</p><p className="text-slate-500 font-mono truncate">{String(user.email || user.user_id || "")}</p></div>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono">{String(user.platform_role || user.role_code || "")}</span>
                      </div>)}
                      {panelUsers.length === 0 && <p className="p-3 text-slate-500">{tr(lang, "لا يوجد مستخدمون لعرضهم.", "No users to display.")}</p>}
                    </div>
                  </>}
                </div>
              )}

              {panelTab === "store_profile" && (
                <div className="space-y-4">
                  <form onSubmit={handleSaveWorkspaceStoreProfile} className="space-y-2.5 text-xs rounded-xl border border-slate-200 dark:border-[#1c382f] p-4 bg-slate-50 dark:bg-[#0d211b]">
                    <p className="font-bold">{tr(lang, "ملف المتجر والنطاق", "Store Profile & Domain")} · <span className="font-mono">{profileStoreSlug}</span></p>
                    <div className="flex items-center gap-3 rounded-lg border border-slate-200 dark:border-[#1c382f] bg-white/70 dark:bg-[#091813] p-3">
                      <StoreLogo name={String(storeProfile.brand_name_en || activeStore.nameEn)} imageUrl={storeProfile.logo_url || activeStore.logoUrl} className="w-12 h-12" />
                      <label className="inline-flex cursor-pointer items-center rounded-lg border border-slate-300 dark:border-[#214237] px-3 py-2 font-semibold hover:border-emerald-600">
                        {logoUploadBusy ? tr(lang, "جارٍ الرفع...", "Uploading...") : tr(lang, "رفع شعار المتجر", "Upload Store Logo")}
                        <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="sr-only" disabled={logoUploadBusy} onChange={(event) => void handleWorkspaceLogoUpload(event)} />
                      </label>
                      <span className="text-[11px] text-slate-500">PNG, JPEG, WEBP, SVG · 2 MB</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input type="text" value={storeProfile.brand_name_ar} onChange={(e) => setStoreProfile({ ...storeProfile, brand_name_ar: e.target.value })} placeholder={tr(lang, "اسم العلامة بالعربية", "Brand Name (AR)")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <input type="text" value={storeProfile.brand_name_en} onChange={(e) => setStoreProfile({ ...storeProfile, brand_name_en: e.target.value })} placeholder={tr(lang, "اسم العلامة بالإنجليزية", "Brand Name (EN)")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <input type="text" value={storeProfile.city} onChange={(e) => setStoreProfile({ ...storeProfile, city: e.target.value })} placeholder={tr(lang, "المدينة", "City")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <input type="text" value={storeProfile.phone} onChange={(e) => setStoreProfile({ ...storeProfile, phone: e.target.value })} placeholder={tr(lang, "الهاتف", "Phone")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <input type="text" value={storeProfile.whatsapp} onChange={(e) => setStoreProfile({ ...storeProfile, whatsapp: e.target.value })} placeholder="WhatsApp" className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <input type="email" value={storeProfile.support_email} onChange={(e) => setStoreProfile({ ...storeProfile, support_email: e.target.value })} placeholder={tr(lang, "بريد الدعم", "Support Email")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <input type="text" value={storeProfile.working_hours} onChange={(e) => setStoreProfile({ ...storeProfile, working_hours: e.target.value })} placeholder={tr(lang, "ساعات العمل", "Working Hours")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                      <input type="text" value={storeProfile.tax_or_cr_number} onChange={(e) => setStoreProfile({ ...storeProfile, tax_or_cr_number: e.target.value })} placeholder={tr(lang, "السجل التجاري / الرقم الضريبي", "CR / Tax Number")} className="px-3 py-2 rounded-lg border bg-white dark:bg-[#091813]" />
                    </div>
                    <input type="text" value={storeProfile.subdomain_host} onChange={(e) => setStoreProfile({ ...storeProfile, subdomain_host: e.target.value })} placeholder={`${profileStoreSlug}.spareparts-ye.online`} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813] font-mono" />
                    <input type="text" value={storeProfile.custom_domain} onChange={(e) => setStoreProfile({ ...storeProfile, custom_domain: e.target.value })} placeholder={tr(lang, "نطاق مخصص (اختياري)", "Custom Domain (optional)")} className="w-full px-3 py-2 rounded-lg border bg-white dark:bg-[#091813] font-mono" />
                    <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold">{tr(lang, "حفظ ملف المتجر", "Save Store Profile")}</button>
                  </form>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <a href={profileStorefrontUrl} target="_blank" rel="noopener noreferrer" className="px-3 py-2 rounded-lg border border-emerald-600/50 text-emerald-800 dark:text-emerald-300 font-semibold">{tr(lang, "فتح واجهة المتجر", "Open Storefront")} ↗</a>
                    <a href={profilePortalUrl} target="_blank" rel="noopener noreferrer" className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold">{tr(lang, "فتح بوابة العملاء", "Open Client Portal")} ↗</a>
                  </div>
                  <p className="text-[11px] font-mono text-slate-500 break-all">{profileStorefrontUrl}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* + Add Part Modal */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-5 my-8">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "إضافة قطعة غيار جديدة لكتالوج المتجر",
                  "Add New Spare Part to Store Catalog"
                )}
              </h3>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleAddPartSubmit}
              className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs"
            >
              <div>
                <label className="block font-semibold mb-1">SKU *</label>
                <input
                  type="text"
                  required
                  value={newSku}
                  onChange={(e) => setNewSku(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">OEM Number *</label>
                <input
                  type="text"
                  required
                  value={newOem}
                  onChange={(e) => setNewOem(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم القطعة (عربي) *", "Part Name (Arabic) *")}
                </label>
                <input
                  type="text"
                  required
                  value={newNameAr}
                  onChange={(e) => setNewNameAr(e.target.value)}
                  placeholder="فلتر زيت محرك تويوتا أصلي"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "اسم القطعة (English)", "Part Name (English)")}
                </label>
                <input
                  type="text"
                  value={newNameEn}
                  onChange={(e) => setNewNameEn(e.target.value)}
                  placeholder="Toyota Genuine Spin-On Oil Filter"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(
                    lang,
                    "الأرقام البديلة (مفصولة بفاصلة)",
                    "Interchange Numbers (comma-separated)"
                  )}
                </label>
                <input
                  type="text"
                  value={newInterchange}
                  onChange={(e) => setNewInterchange(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "العلامة التجارية", "Brand")}
                </label>
                <input
                  type="text"
                  value={newBrand}
                  onChange={(e) => setNewBrand(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "القطاع", "Vertical")}
                </label>
                <select
                  value={newVertical}
                  onChange={(e) => setNewVertical(e.target.value as PartVertical)}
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
                  {tr(lang, "درجة الحالة", "Condition Grade")}
                </label>
                <select
                  value={newCondition}
                  onChange={(e) => setNewCondition(e.target.value as ConditionGrade)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  <option value="oem">{labelCondition(lang, "oem")}</option>
                  <option value="aftermarket">{labelCondition(lang, "aftermarket")}</option>
                  <option value="refurbished">{labelCondition(lang, "refurbished")}</option>
                  <option value="used">{labelCondition(lang, "used")}</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "سعر البيع والعملة", "Unit Price & Currency")}
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    value={newPrice}
                    onChange={(e) => setNewPrice(e.target.value)}
                    className="flex-1 px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                  <select
                    value={newCurrency}
                    onChange={(e) => setNewCurrency(e.target.value as Currency)}
                    className="w-24 px-2 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  >
                    <option value="YER">YER</option>
                    <option value="USD">USD</option>
                    <option value="SAR">SAR</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المستودع والرصيد الافتتاحي", "Initial Warehouse & Stock")}
                </label>
                <div className="flex gap-2">
                  <select
                    value={newWhId || storeWarehouses[0]?.id || ""}
                    onChange={(e) => setNewWhId(e.target.value)}
                    className="flex-1 px-2 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  >
                    {storeWarehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    value={newInitStock}
                    onChange={(e) => setNewInitStock(Number(e.target.value))}
                    className="w-20 px-2 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>

              {/* Fitment & Generator kVA */}
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الشركة والموديل والسنوات", "Make, Model & Years")}
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  <input
                    type="text"
                    value={newMake}
                    onChange={(e) => setNewMake(e.target.value)}
                    placeholder="Make"
                    className="px-2 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                  <input
                    type="text"
                    value={newModel}
                    onChange={(e) => setNewModel(e.target.value)}
                    placeholder="Model"
                    className="px-2 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                  <input
                    type="number"
                    value={newYearFrom}
                    onChange={(e) => setNewYearFrom(Number(e.target.value))}
                    className="px-2 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                  <input
                    type="number"
                    value={newYearTo}
                    onChange={(e) => setNewYearTo(Number(e.target.value))}
                    className="px-2 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "قدرة المولد (kVA) إن وجدت", "Generator Power (kVA) — Optional")}
                </label>
                <input
                  type="number"
                  value={newKva}
                  onChange={(e) => setNewKva(e.target.value)}
                  placeholder="100"
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              {/* Neutral SVG Schematic or Local Image Upload */}
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الرسم الهندسي الميكانيكي الافتراضي", "Mechanical Schematic SVG")}
                </label>
                <select
                  value={newSchematic}
                  onChange={(e) => setNewSchematic(e.target.value as SchematicKind)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  <option value="spin_filter">Spin-On Filter</option>
                  <option value="brake_disc">Brake Disc & Pad</option>
                  <option value="fuel_separator">Water/Fuel Separator</option>
                  <option value="avr_module">Generator AVR Module</option>
                  <option value="alternator">Alternator</option>
                  <option value="diesel_injector">Diesel Injector</option>
                  <option value="turbocharger">Turbocharger</option>
                  <option value="gear">Precision Gear</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "أو معاينة صورة محلية للقطعة", "Or Local Part Photo Preview")}
                </label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleImageFileUpload}
                  className="w-full text-xs text-slate-500 file:me-2 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:bg-emerald-600 file:text-white file:font-semibold"
                />
              </div>

              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "حفظ ونشر القطعة في المتجر", "Save & Publish Part")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RFQ Quote Response Modal */}
      {quotingRfq && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(lang, "إرسال عرض سعر للطلب", "Send Quote for")} {quotingRfq.rfqNumber}
              </h3>
              <button
                type="button"
                onClick={() => setQuotingRfq(null)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              {quotingRfq.partName} (×{quotingRfq.quantity}) — {quotingRfq.customerName}
            </p>
            <form onSubmit={handleQuoteSubmit} className="space-y-3">
              <div className="flex gap-2">
                <input
                  type="number"
                  step="0.01"
                  min={1}
                  required
                  value={quoteAmount}
                  onChange={(e) => setQuoteAmount(e.target.value)}
                  placeholder={tr(lang, "السعر الإجمالي للعرض *", "Total Quoted Price *")}
                  className="flex-1 px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
                <select
                  value={quoteCurrency}
                  onChange={(e) => setQuoteCurrency(e.target.value as Currency)}
                  className="w-24 px-2 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  <option value="YER">YER</option>
                  <option value="USD">USD</option>
                  <option value="SAR">SAR</option>
                </select>
              </div>
              <textarea
                rows={3}
                value={quoteNote}
                onChange={(e) => setQuoteNote(e.target.value)}
                placeholder={tr(
                  lang,
                  "تفاصيل التوفر ومدة التوريد والضمان...",
                  "Availability, warranty & delivery terms..."
                )}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setQuotingRfq(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-semibold"
                >
                  {tr(lang, "اعتماد وإرسال العرض", "Send Quote to Buyer")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Order Live Chat Modal for Store Staff */}
      {selectedOrderForChat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] overflow-hidden text-xs">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1c382f] flex items-center justify-between">
              <span className="font-mono font-bold text-sm">
                {selectedOrderForChat.orderNumber} — {selectedOrderForChat.customerName}
              </span>
              <button
                type="button"
                onClick={() => setSelectedOrderForChat(null)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-2.5 max-h-72 overflow-y-auto bg-slate-50 dark:bg-[#0e221c]">
              {(
                state.orders.find((o) => o.id === selectedOrderForChat.id)?.messages ||
                selectedOrderForChat.messages
              ).map((m) => (
                <div
                  key={m.id}
                  className="p-3 rounded-lg bg-white dark:bg-[#112820] border border-slate-200 dark:border-[#214237] space-y-1"
                >
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span className="font-semibold text-slate-800 dark:text-emerald-100">
                      {m.senderName}
                    </span>
                    <span className="font-mono">{m.createdAt}</span>
                  </div>
                  <p>{m.body}</p>
                </div>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!sellerReplyText.trim()) return;
                sendOrderMessage(
                  selectedOrderForChat.id,
                  "store",
                  labelStaffRole(lang, activeStaffRole),
                  sellerReplyText
                );
                setSellerReplyText("");
              }}
              className="p-3.5 flex gap-2 border-t border-slate-200 dark:border-[#1c382f]"
            >
              <input
                type="text"
                value={sellerReplyText}
                onChange={(e) => setSellerReplyText(e.target.value)}
                placeholder={tr(
                  lang,
                  "اكتب رد المتجر للعميل...",
                  "Reply to buyer in portal..."
                )}
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              />
              <button
                type="submit"
                className="px-3.5 py-2 rounded-lg bg-emerald-600 text-white font-semibold inline-flex items-center gap-1"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{tr(lang, "رد", "Reply")}</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Printable Commercial Invoice Modal */}
      {invoiceOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl bg-white text-slate-900 border border-slate-300 p-8 space-y-6 my-8">
            <div className="no-print flex items-center justify-between pb-4 border-b border-slate-200">
              <span className="text-xs font-semibold text-slate-500">
                {tr(
                  lang,
                  "معاينة فاتورة مبيعات وكشف قطع غيار",
                  "Printable Spare Parts Invoice Preview"
                )}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{tr(lang, "طباعة الفاتورة", "Print Invoice")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceOrder(null)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold">
                  {tr(lang, activeStore.nameAr, activeStore.nameEn)}
                </h2>
                <p className="text-xs text-slate-600">
                  {tr(lang, activeStore.cityAr, activeStore.cityEn)} · {activeStore.phone}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">SPMP Verified Store Invoice</p>
              </div>
              <div className="text-end font-mono text-xs space-y-1">
                <p className="text-base font-bold">{invoiceOrder.orderNumber}</p>
                <p>{formatDateDdMmYyyy(invoiceOrder.createdAt)}</p>
                <p>{labelOrderStatus(lang, invoiceOrder.status)}</p>
              </div>
            </div>

            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs flex flex-wrap justify-between gap-2">
              <div>
                <span className="text-slate-500">{tr(lang, "العميل:", "Billed To:")} </span>
                <strong>{invoiceOrder.customerName}</strong>
              </div>
              <div className="font-mono">
                {invoiceOrder.customerPhone} · {invoiceOrder.customerCity}
              </div>
            </div>

            <table className="w-full text-xs border border-slate-200">
              <thead className="bg-slate-100 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-3 text-start">SKU / OEM</th>
                  <th className="py-2.5 px-3 text-start">{tr(lang, "البيان", "Description")}</th>
                  <th className="py-2.5 px-3 text-end">{tr(lang, "الكمية", "Qty")}</th>
                  <th className="py-2.5 px-3 text-end">{tr(lang, "السعر", "Unit")}</th>
                  <th className="py-2.5 px-3 text-end">
                    {tr(lang, "الإجمالي", "Line Total")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {invoiceOrder.items.map((it) => (
                  <tr key={it.partId}>
                    <td className="py-2.5 px-3 font-mono">
                      {it.sku}
                      <div className="text-[10px] text-slate-500">OEM {it.oemNumber}</div>
                    </td>
                    <td className="py-2.5 px-3">{tr(lang, it.nameAr, it.nameEn)}</td>
                    <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                      {it.pickedQuantity ?? it.quantity}
                    </td>
                    <td className="py-2.5 px-3 text-end font-mono tabular-nums">
                      {formatMoney(it.unitPrice, invoiceOrder.currency)}
                    </td>
                    <td className="py-2.5 px-3 text-end font-mono font-semibold tabular-nums">
                      {formatMoney(it.lineTotal, invoiceOrder.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 border-t border-slate-300 font-mono font-bold text-sm">
                <tr>
                  <td colSpan={4} className="py-3 px-3 text-end">
                    {tr(lang, "الإجمالي المستحق:", "Total Due:")}
                  </td>
                  <td className="py-3 px-3 text-end tabular-nums">
                    {formatMoney(invoiceOrder.totalAmount, invoiceOrder.currency)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
      <ProcessingModal
        open={swProcModal.open}
        status={swProcModal.status}
        title={swProcModal.title}
        message={swProcModal.message}
        onClose={() => setSwProcModal((m) => ({ ...m, open: false }))}
      />
    </div>
  );
};

export function isWorkspaceCapabilityEnabled(
  supportedCapabilities: string[] | undefined,
  capability: string,
): boolean {
  if (!supportedCapabilities || supportedCapabilities.length === 0) return true;
  return supportedCapabilities.includes(capability);
}

export async function handleWorkspaceMutationResponse(
  res: Response,
  refreshWorkspaceContext: () => Promise<void> | void,
): Promise<boolean> {
  if (res.status === 403 || res.status === 409) {
    await refreshWorkspaceContext();
    return false;
  }
  return res.ok;
}

export async function fetchStoreWorkspaceContext(
  storeId: string,
  token?: string | null,
): Promise<import("../types/spmp.ts").StoreWorkspaceContext | null> {
  return (await fetchStoreWorkspaceContextResult(storeId, token)).context;
}

export async function fetchStoreWorkspaceContextResult(
  storeId: string,
  token?: string | null,
): Promise<{ context: StoreWorkspaceContext | null; status: number }> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { context: null, status: 0 };
  }
  // Skip the request entirely when signed out: the auth gate handles that state without a noisy 401.
  if (!token) return { context: null, status: 401 };
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  try {
    const res = await fetch(`/api/v1/stores/${encodeURIComponent(storeId)}/workspace/context`, { headers });
    if (!res.ok) return { context: null, status: res.status };
    return { context: (await res.json()) as StoreWorkspaceContext, status: res.status };
  } catch {
    return { context: null, status: 0 };
  }
}


export function useStoreWorkspaceSession(storeId: string | null | undefined, token?: string | null) {
  const [context, setContext] = useState<StoreWorkspaceContext | null>(null);
  const [loadingContext, setLoadingContext] = useState(false);
  // Remember which token was rejected so a fresh login clears the gate without flicker.
  const [rejectedToken, setRejectedToken] = useState<string | null>(null);

  const refreshContext = useCallback(async () => {
    if (!storeId) return;
    setLoadingContext(true);
    try {
      const { context: next, status } = await fetchStoreWorkspaceContextResult(storeId, token);
      if (status === 401) {
        setRejectedToken(token || "");
        setContext(null);
      } else {
        setRejectedToken(null);
        if (next) setContext(next);
      }
    } finally {
      setLoadingContext(false);
    }
  }, [storeId, token]);

  useEffect(() => {
    void refreshContext();
  }, [refreshContext]);

  const unauthorized = rejectedToken !== null && rejectedToken === (token || "");

  const isOfflineReadOnly =
    (typeof navigator !== "undefined" && !navigator.onLine) ||
    context?.syncState?.status === "offline_readonly";

  const getActionGate = useCallback(
    (requiredPermission?: StorePermission, periodCode?: string) => {
      if (isOfflineReadOnly) {
        return {
          locked: true as const,
          kind: "STORE_LOCKED" as const,
          reason: "Workspace is in offline_readonly mode",
          requiredAction: "Reconnect to refresh live store state",
        };
      }
      return evaluateActionLock(context, requiredPermission, periodCode);
    },
    [context, isOfflineReadOnly],
  );

  const canUseCapability = useCallback(
    (capability: string) => isWorkspaceCapabilityEnabled(context?.supportedCapabilities, capability),
    [context],
  );

  const submitGuardedMutation = useCallback(
    async (res: Response) => handleWorkspaceMutationResponse(res, refreshContext),
    [refreshContext],
  );

  return {
    context,
    loadingContext,
    unauthorized,
    isOfflineReadOnly,
    refreshContext,
    getActionGate,
    canUseCapability,
    submitGuardedMutation,
    RbacReadOnlyBanner,
  };
}
