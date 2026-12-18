import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  RbacReadOnlyBanner,
  WorkspaceLockProvider,
  evaluateActionLock,
  type WorkspaceLockScope,
} from "../components/workspace/RbacLockBadge.tsx";
import type { StorePermission, StoreWorkspaceContext } from "../types/spmp.ts";
import { StoreLogo, UserAvatar } from "../components/BrandImages.tsx";
import {
  ArrowLeftRight,
  Boxes,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Contrast,
  CreditCard,
  Download,
  FolderTree,
  Globe,
  Home,
  Landmark,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  MessageCircle,
  MessageSquare,
  Moon,
  PackagePlus,
  Palette,
  Printer,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Sun,
  Truck,
  Upload,
  UserRoundCog,
  Users,
  Wallet,
  Wrench,
  X,
} from "lucide-react";
import { BilingualSuspenseFallback } from "../components/BilingualSuspenseFallback.tsx";
import { PartSchematicSvg } from "../components/PartSchematicSvg.tsx";
import { ItemMediaManager } from "../components/catalog/ItemMediaManager.tsx";
import type { PartMediaItem } from "../types/spmp.ts";
import { Coa6TreeView } from "../components/workspace/Coa6TreeView.tsx";
import { CustomersAndPortalDeskView } from "../components/workspace/CustomersAndPortalDeskView.tsx";
import { StoreTeamChatHub } from "../components/workspace/StoreTeamChatHub.tsx";
import {
  StoreLaunchGuideCard,
  WorkflowProcessStepper,
  type WorkflowStageItem,
} from "../components/workspace/StoreLaunchAndWorkflowGuide.tsx";
import { isDemoDataEnabled } from "../data/mockSpmpData.ts";
import { SpmpRichChatPanel } from "../components/SpmpRichChatPanel.tsx";
import {
  isPartInClientPortal,
  isPartInPlatformMarketplace,
  isPartInStoreMarketplace,
} from "../utils/partChannelVisibility.ts";
import { ProcessingModal, type ProcessingStatus } from "../components/ProcessingModal.tsx";

const InboundProcurementView = React.lazy(() =>
  import("../components/workspace/InboundProcurementView.tsx").then((m) => ({
    default: m.InboundProcurementView,
  }))
);
const FixedAssetsAndLeasesView = React.lazy(() =>
  import("../components/workspace/FixedAssetsAndLeasesView.tsx").then((m) => ({
    default: m.FixedAssetsAndLeasesView,
  }))
);
const OutboundDispatchPodView = React.lazy(() =>
  import("../components/workspace/OutboundDispatchPodView.tsx").then((m) => ({
    default: m.OutboundDispatchPodView,
  }))
);
const RbacAndBackupView = React.lazy(() =>
  import("../components/workspace/RbacAndBackupView.tsx").then((m) => ({
    default: m.RbacAndBackupView,
  }))
);
const TreasuryAndStatementsView = React.lazy(() =>
  import("../components/workspace/TreasuryAndStatementsView.tsx").then((m) => ({
    default: m.TreasuryAndStatementsView,
  }))
);
const WarehouseInventoryControlView = React.lazy(() =>
  import("../components/workspace/WarehouseInventoryControlView.tsx").then((m) => ({
    default: m.WarehouseInventoryControlView,
  }))
);
import { AuthSignInCard, type LoginSuccessPayload } from "../components/AuthSignInCard.tsx";
import { WorldBrandDropdown } from "../components/WorldBrandDropdown.tsx";
import { partMatchesWorldBrand } from "../data/worldBrandsCatalog.ts";
import {
  authHeaders,
  clearAuthToken,
  getAuthTokenKind,
  setAuthToken,
  useAuthToken,
} from "../utils/authSession.ts";
import {
  BrandedPrintModal,
  type BrandedPrintDocument,
} from "../components/BrandedPrintModal.tsx";
import { RichProfilePanel, StoreBrandingStudio, StoreTeamPanel, roleLabel } from "../components/StoreControlPanel.tsx";
import {
  HeaderStandaloneAndThemeControls,
  StandaloneOfflineAndNativeAppsHub,
  UnifiedApprovalsAndDraftsCenter,
  UniversalFormOpsBar,
} from "../components/UniversalOperationsKit.tsx";
import { HoverRevealSidebar } from "../components/HoverRevealSidebar.tsx";
import { NotificationCenterBell, type NotificationFeedItem } from "../components/NotificationCenterBell.tsx";
import { asAppNotification } from "../api/liveState.ts";
import { useSpmp } from "../context/SpmpContext.tsx";
import type { OperationalModuleId } from "../types/spmp.ts";
import { refreshStoreBranding, resolveStoreDisplayName, resolveStoreLogo, useStoreBranding } from "../utils/storeBranding.tsx";
import {
  buildOrderWhatsAppUrl,
  buildQuoteWhatsAppUrl,
  buildWhatsAppHref,
} from "../utils/whatsappShare.ts";
import type {
  AccentThemeId,
  ConditionGrade,
  Currency,
  OrderRecord,
  PackagingUnitCode,
  PartVertical,
  PaymentMethod,
  PlanTierId,
  RfqRecord,
  SchematicKind,
  StaffRoleId,
} from "../types/spmp.ts";
import {
  IdentityThemeSelector,
  getIdentityThemeMeta,
  normalizeIdentityTheme,
} from "../utils/identityThemes.ts";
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
  | "team_chat"
  | "catalog"
  | "sales_rfqs"
  | "customers_portal"
  | "procurement"
  | "warehouses"
  | "dispatch_pod"
  | "coa6_ledger"
  | "treasury_accounting"
  | "fixed_assets_leases"
  | "governance"
  | "rbac_settings";

interface NavGroup {
  id: string;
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
    setLang,
    theme,
    setTheme,
    highContrast,
    setHighContrast,
    activeStore,
    activeStoreSlug,
    setActiveStoreSlug,
    navigateTo,
    workspaceLocked,
    setWorkspaceLocked,
    activeStaffRole,
    setActiveStaffRole,
    resolveLoginDestination,
    canCurrentRole,
    getPartStockTotals,
    addPart,
    updatePartInline,
    bulkImportPartsCsv,
    postDirectGrnReceipt,
    respondToRfq,
    sendOrderMessage,
    transitionOrderStatus,
    submitPaymentProof,
    simulateStockOperation,
    submitGovernanceDraft,
    reviewGovernanceItem,
    updateStoreBranding,
    showToast,
    markStoreNotificationsRead,
    markStoreNotificationRead,
    archiveReadStoreNotifications,
    replaceStoreNotifications,
  } = useSpmp();
  const authToken = useAuthToken();
  const workspaceSession = useStoreWorkspaceSession(
    activeStore?.slug || activeStoreSlug || activeStore?.id,
    authToken
  );

  const [section, setSection] = useState<WorkspaceSectionId>("overview");
  const [coaDrilldownTarget, setCoaDrilldownTarget] = useState<{ code: string; token: number } | null>(null);
  const [sidebarPinned, setSidebarPinned] = useState<boolean>(() => {
    try {
      return localStorage.getItem("spmp_ws_sidebar_pinned") === "1";
    } catch {
      return false;
    }
  });
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [activeWarehouseFilter, setActiveWarehouseFilter] = useState<string>("all");
  const [globalSearchOpen, setGlobalSearchOpen] = useState<boolean>(false);
  const [globalSearchQuery, setGlobalSearchQuery] = useState<string>("");
  const [userMenuOpen, setUserMenuOpen] = useState<boolean>(false);
  const [swProcModal, setSwProcModal] = useState<{
    open: boolean;
    status: ProcessingStatus;
    title: string;
    message?: string;
  }>({ open: false, status: "idle", title: "" });

  useEffect(() => {
    try {
      localStorage.setItem("spmp_ws_sidebar_pinned", sidebarPinned ? "1" : "0");
    } catch {
      // ignore storage quota errors
    }
  }, [sidebarPinned]);

  useEffect(() => {
    const onApiError = (ev: Event) => {
      const detail = (ev as CustomEvent<{ status?: number; message?: string }>).detail;
      const errMsg = detail?.message || tr(lang, "تعذر تنفيذ العملية على الخادم", "Server operation failed");
      setSwProcModal((prev) =>
        prev.open && prev.status === "loading"
          ? {
              open: true,
              status: "error",
              title: tr(lang, "فشلت العملية", "Action Failed"),
              message: errMsg,
            }
          : prev
      );
    };
    window.addEventListener("spmp-api-error", onApiError);
    return () => window.removeEventListener("spmp-api-error", onApiError);
  }, [lang]);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState<boolean>(false);
  const [panelOpen, setPanelOpen] = useState<boolean>(false);
  const [panelTab, setPanelTab] = useState<"session" | "user_profile" | "users_cp" | "store_profile">("user_profile");
  const [panelError, setPanelError] = useState("");
  const [cpSection, setCpSection] = useState<"branding" | "team" | "profile">("branding");
  const workspaceBranding = useStoreBranding(activeStore?.slug);
  const [meData, setMeData] = useState<Record<string, unknown> | null>(null);
  const [teamMemberCount, setTeamMemberCount] = useState<number>(1);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");

  const getBearerHeaders = (): Record<string, string> => authHeaders();

  const loadWorkspaceAccount = async () => {
    setPanelError("");
    const headers = getBearerHeaders();
    if (!headers.Authorization) {
      setMeData(null);
      return;
    }
    try {
      const meResponse = await fetch("/api/v1/auth/me", { headers });
      const meJson = await meResponse.json().catch(() => ({}));
      if (!meResponse.ok || meJson.authenticated === false) {
        setMeData(null);
        // A dead password session is cleared so the sign-in card appears; static API tokens are kept.
        if (meJson.authenticated === false && getAuthTokenKind() === "session") clearAuthToken();
        return;
      }
      setMeData(meJson);
    } catch {
      setPanelError(tr(lang, "خطأ في الاتصال بالخادم.", "Could not connect to the server."));
    }
  };

  useEffect(() => {
    if (authToken) void loadWorkspaceAccount();
    else {
      setMeData(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authToken]);

  const refreshStoreNotifications = useCallback(async () => {
    const slug = activeStore?.slug;
    if (!slug) return;
    const headers = authHeaders();
    if (!headers.Authorization) return;
    try {
      const res = await fetch("/api/v1/notifications?limit=50", {
        headers: { ...headers, "X-Tenant-Slug": slug },
      });
      if (!res.ok) return;
      const rows = await res.json().catch(() => null);
      if (Array.isArray(rows)) {
        replaceStoreNotifications(
          slug,
          rows.map((r) => asAppNotification(r as Record<string, unknown>, slug))
        );
      }
    } catch {
      // Keep cached notifications on transient network error
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStore?.slug, authToken]);

  useEffect(() => {
    void refreshStoreNotifications();
  }, [refreshStoreNotifications]);

  useEffect(() => {
    if (notifDrawerOpen) void refreshStoreNotifications();
  }, [notifDrawerOpen, refreshStoreNotifications]);

  useEffect(() => {
    const slug = activeStore?.slug;
    if (!slug || !authToken || section !== "overview") return;
    let active = true;
    const headers = authHeaders();
    if (!headers.Authorization) return;
    fetch(`/api/v1/stores/${encodeURIComponent(slug)}/members`, { headers })
      .then((res) => (res.ok ? res.json() : null))
      .then((rows) => {
        if (!active) return;
        if (Array.isArray(rows)) {
          setTeamMemberCount(Math.max(1, rows.length));
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeStore?.slug, authToken, section]);

  const openProfilesPanel = () => {
    setPanelOpen(true);
    setPanelError("");
    void loadWorkspaceAccount();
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
    setPanelOpen(false);
    setSwProcModal({ open: true, status: "success", title: tr(lang, "تم تسجيل الخروج", "Signed out") });
  };

  const notifyPanel = (kind: "success" | "error", title: string, message?: string) =>
    setSwProcModal({ open: true, status: kind, title, message });

  /** Caller's authority over the active store (drives owner-only fields and team management). */
  const storeAuthority = useMemo(() => {
    const platformRole = String(meData?.platform_role || "");
    if (["PLATFORM_ADMIN", "SUPER_ADMIN", "OPS_SUPPORT"].includes(platformRole)) {
      return { canManage: true, isOwner: true, role: "PLATFORM_ADMIN" };
    }
    const memberships = Array.isArray(meData?.memberships) ? (meData?.memberships as Array<Record<string, unknown>>) : [];
    const roles = memberships
      .filter((m) => m.is_active !== false && String(m.slug || "") === activeStore.slug)
      .map((m) => String(m.role_code || ""));
    if (roles.includes("STORE_OWNER")) return { canManage: true, isOwner: true, role: "STORE_OWNER" };
    if (roles.includes("STORE_MANAGER")) return { canManage: true, isOwner: false, role: "STORE_MANAGER" };
    return { canManage: false, isOwner: false, role: roles[0] || "" };
  }, [meData, activeStore.slug]);

  const applySavedBranding = (profile: Record<string, unknown>) => {
    const patch: Record<string, unknown> = {};
    if (typeof profile.logo_url === "string" && profile.logo_url) patch.logoUrl = profile.logo_url;
    if (typeof profile.brand_name_ar === "string") patch.nameAr = profile.brand_name_ar;
    if (typeof profile.brand_name_en === "string") patch.nameEn = profile.brand_name_en;
    if (typeof profile.tagline_ar === "string") patch.taglineAr = profile.tagline_ar;
    if (typeof profile.tagline_en === "string") patch.taglineEn = profile.tagline_en;
    if (typeof profile.phone === "string") patch.phone = profile.phone;
    if (typeof profile.primary_color === "string" && /^#[0-9a-f]{6}$/i.test(profile.primary_color)) {
      patch.primaryColor = profile.primary_color;
    }
    if (typeof profile.secondary_color === "string" && /^#[0-9a-f]{6}$/i.test(profile.secondary_color)) {
      patch.secondaryColor = profile.secondary_color;
    }
    if (typeof profile.accent_theme === "string" || typeof profile.primary_color === "string") {
      patch.accentTheme = normalizeIdentityTheme(
        typeof profile.accent_theme === "string" ? profile.accent_theme : undefined,
        activeStore.accentTheme || "emerald",
        typeof profile.primary_color === "string" ? profile.primary_color : activeStore.primaryColor
      );
    }
    refreshStoreBranding(activeStore.slug);
    if (Object.keys(patch).length) updateStoreBranding(activeStore.slug, patch as Parameters<typeof updateStoreBranding>[1]);
  };

  const verifyWorkspaceToken = async (token: string): Promise<string | void> => {
    try {
      const response = await fetch("/api/v1/auth/verify", {
        headers: { "X-API-Key": token },
      });
      if (!response.ok) throw new Error("invalid");
      setAuthToken(token, "api");
      setWorkspaceLocked(false);
      await loadWorkspaceAccount();
    } catch {
      return tr(lang, "تعذر التحقق من رمز دخول المتجر.", "The Store access token could not be verified.");
    }
  };

  const handleCardSignedIn = async (data: LoginSuccessPayload) => {
    setMeData((data.user as Record<string, unknown>) || null);
    const dest = resolveLoginDestination(data, activeStore.slug || activeStoreSlug);
    if (dest.targetShell === null) {
      return tr(
        lang,
        "هذا الحساب غير مرتبط بهذا المتجر أو بأي متجر نشط.",
        "This account is not linked to an active store membership."
      );
    }
    await loadWorkspaceAccount();
    // Workspace context reloads automatically because the auth token changed.
  };

  // Catalog & Add Part Modal state
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogBrandFilter, setCatalogBrandFilter] = useState<string>("all");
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
  const [newMediaGallery, setNewMediaGallery] = useState<PartMediaItem[]>([]);
  const [newShortVideoUrl, setNewShortVideoUrl] = useState<string | undefined>(undefined);
  const [newVideoPosterUrl, setNewVideoPosterUrl] = useState<string | undefined>(undefined);
  const [newVideoDurationSec, setNewVideoDurationSec] = useState<number | undefined>(undefined);
  const [newMake, setNewMake] = useState("Toyota");
  const [newModel, setNewModel] = useState("Hilux / Prado");
  const [newYearFrom, setNewYearFrom] = useState<number>(2016);
  const [newYearTo, setNewYearTo] = useState<number>(2025);
  const [newKva, setNewKva] = useState<string>("");
  const [newInitStock, setNewInitStock] = useState<number>(20);
  const [newWhId, setNewWhId] = useState<string>("");
  const [newPublishInClientPortal, setNewPublishInClientPortal] = useState<boolean>(true);
  const [newPublishInStoreMkt, setNewPublishInStoreMkt] = useState<boolean>(true);
  const [newPublishInPlatformMkt, setNewPublishInPlatformMkt] = useState<boolean>(false);
  const [warehouseInitialTab, setWarehouseInitialTab] = useState<"inventory_grid" | "bulk_import">(
    "inventory_grid"
  );

  // Sales, Orders & RFQ request chat modal state
  const [selectedRequestForChat, setSelectedRequestForChat] = useState<{
    refCode: string;
    customerName: string;
    subtitle: string;
  } | null>(null);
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

  // Printable Invoice, Quote & Statement Modal state
  const [invoiceOrder, setInvoiceOrder] = useState<OrderRecord | null>(null);
  const [printableRfq, setPrintableRfq] = useState<RfqRecord | null>(null);
  const [customPrintDoc, setCustomPrintDoc] = useState<BrandedPrintDocument | null>(null);

  // Inline Catalog Control Grid Editor state
  const [inlineEditId, setInlineEditId] = useState<string | null>(null);
  const [inlineRetail, setInlineRetail] = useState<string>("");
  const [inlineWholesale, setInlineWholesale] = useState<string>("");
  const [inlineMinReorder, setInlineMinReorder] = useState<string>("");
  const [inlinePublishStatus, setInlinePublishStatus] = useState<"published" | "draft" | "hidden">("published");
  const [inlineStoreMkt, setInlineStoreMkt] = useState<boolean>(true);
  const [inlinePlatformMkt, setInlinePlatformMkt] = useState<boolean>(false);

  // Quick Direct GRN & Bulk CSV Import Modals state
  const [directGrnOpen, setDirectGrnOpen] = useState<boolean>(false);
  const [grnWhId, setGrnWhId] = useState<string>("");
  const [grnVendorId, setGrnVendorId] = useState<string>("");
  const [grnPartId, setGrnPartId] = useState<string>("");
  const [grnUnitCode, setGrnUnitCode] = useState<PackagingUnitCode>("piece");
  const [grnQty, setGrnQty] = useState<number>(10);
  const [grnUnitCost, setGrnUnitCost] = useState<string>("9500");
  const [grnInvoiceRef, setGrnInvoiceRef] = useState<string>("GRN-DIRECT-2026");

  const [csvImportOpen, setCsvImportOpen] = useState<boolean>(false);
  const [csvRawText, setCsvRawText] = useState<string>("");

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        setGlobalSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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
  const [brandAccentTheme, setBrandAccentTheme] = useState<AccentThemeId>(() =>
    normalizeIdentityTheme(activeStore.accentTheme, "emerald", activeStore.primaryColor)
  );
  const [brandPrimaryColor, setBrandPrimaryColor] = useState<string>(
    activeStore.primaryColor || "#059669"
  );
  const [brandSecondaryColor, setBrandSecondaryColor] = useState<string>(
    activeStore.secondaryColor || "#0f172a"
  );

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
    const resolvedAccent = normalizeIdentityTheme(
      activeStore.accentTheme,
      "emerald",
      activeStore.primaryColor
    );
    const meta = getIdentityThemeMeta(resolvedAccent);
    setBrandAccentTheme(resolvedAccent);
    setBrandPrimaryColor(activeStore.primaryColor || meta.primaryHex);
    setBrandSecondaryColor(activeStore.secondaryColor || meta.secondaryHex);
    setNewCurrency(activeStore.defaultCurrency);
    setQuoteCurrency(activeStore.defaultCurrency);
    setSubPlanTier(activeStore.planTier);
  }, [activeStore]);

  const canCatalog = canCurrentRole("manage_catalog");
  const canSales = canCurrentRole("manage_sales_rfqs");
  const canProcurement = canCurrentRole("manage_procurement");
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
    return storeParts.filter((p) => {
      if (catalogBrandFilter !== "all" && !partMatchesWorldBrand(p, catalogBrandFilter)) {
        return false;
      }
      if (!raw) return true;
      return (
        p.nameAr.toLowerCase().includes(raw) ||
        p.nameEn.toLowerCase().includes(raw) ||
        p.brand.toLowerCase().includes(raw) ||
        (norm.length > 0 &&
          (normalizePartCode(p.sku).includes(norm) ||
            normalizePartCode(p.oemNumber).includes(norm) ||
            p.interchangeNumbers.some((ic) => normalizePartCode(ic).includes(norm))))
      );
    });
  }, [storeParts, catalogSearch, catalogBrandFilter]);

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

  const workspaceNotificationItems = useMemo<NotificationFeedItem[]>(
    () =>
      storeNotifications.map((n) => ({
        id: n.id,
        category: n.category,
        severity: n.severity || "info",
        titleAr: n.titleAr,
        titleEn: n.titleEn,
        bodyAr: n.detailAr,
        bodyEn: n.detailEn,
        targetRoute: n.targetRoute,
        entityType: n.entityType,
        entityId: n.entityId,
        isRead: n.isRead,
        createdAt: n.createdAt,
      })),
    [storeNotifications]
  );

  const navigateWorkspaceFromNotification = (item: NotificationFeedItem) => {
    const route = (item.targetRoute || item.category || "").toLowerCase();
    if (route === "warehouse" || route === "stock") setSection("warehouses");
    else if (route === "procurement") setSection("procurement");
    else if (route === "dispatch") setSection("dispatch_pod");
    else if (route === "treasury" || route === "payment" || route === "payments") setSection("treasury_accounting");
    else if (route === "fixed_assets" || route === "leases") setSection("fixed_assets_leases");
    else if (route === "statements" || route === "accounting") setSection("coa6_ledger");
    else if (route === "governance") setSection("governance");
    else setSection("sales_rfqs");
  };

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
  const profileStoreSlug = activeStore?.slug || "";

  const storeVendors = useMemo(
    () => state.vendors.filter((v) => v.storeSlug === activeStore.slug),
    [state.vendors, activeStore.slug]
  );

  const storeWorkshopClients = useMemo(
    () => (state.workshopClients || []).filter((c) => c.storeSlug === activeStore.slug),
    [state.workshopClients, activeStore.slug]
  );

  const storeGrnsCount = useMemo(
    () => (state.grns || []).filter((g) => g.storeSlug === activeStore.slug).length,
    [state.grns, activeStore.slug]
  );

  const o2cStepper = useMemo(() => {
    const openRfqs = storeRfqs.filter((r) => r.status === "open").length;
    const quotedRfqs = storeRfqs.filter((r) => r.status === "quoted").length;
    const submittedOrders = storeOrders.filter((o) => o.status === "submitted").length;
    const confirmedOrders = storeOrders.filter((o) => o.status === "confirmed").length;
    const stagedOrTransit =
      storeOrders.filter((o) => o.status === "staged").length +
      storeTrips.filter((t) => t.status === "trip_planned" || t.status === "in_transit").length;
    const pendingProofs = storeBuyerProofs.filter((p) => p.status === "pending").length;
    const fulfilledOrders = storeOrders.filter((o) => o.status === "fulfilled").length;

    let currentIdx = 0;
    let nextStepAr = "استعرض طلبات التسعير (RFQ) أو أنشئ فاتورة مبيعات مباشرة للعملاء.";
    let nextStepEn = "Review incoming RFQs or confirm customer orders to start fulfillment.";
    let nextActionLabelAr = "مراجعة الطلبات";
    let nextActionLabelEn = "Review Orders";
    let nextSection: WorkspaceSectionId = "sales_rfqs";

    if (openRfqs > 0) {
      currentIdx = 0;
      nextStepAr = `يوجد ${openRfqs} طلب تسعير (RFQ) مفتوح بانتظار إرسال عرض السعر.`;
      nextStepEn = `${openRfqs} open RFQ(s) awaiting a formal price quote.`;
      nextActionLabelAr = "تسعير عروض RFQ";
      nextActionLabelEn = "Quote RFQs";
      nextSection = "sales_rfqs";
    } else if (quotedRfqs > 0 || submittedOrders > 0) {
      currentIdx = quotedRfqs > 0 && submittedOrders === 0 ? 1 : 2;
      nextStepAr =
        submittedOrders > 0
          ? `يوجد ${submittedOrders} طلب مبيعات مرسل بانتظار التأكيد وحجز المخزون.`
          : `تم إرسال ${quotedRfqs} عرض سعر بانتظار اعتماد العميل وتحويله لطلب.`;
      nextStepEn =
        submittedOrders > 0
          ? `${submittedOrders} submitted order(s) ready to confirm & reserve stock.`
          : `${quotedRfqs} quote(s) sent — awaiting buyer confirmation into an order.`;
      nextActionLabelAr = "تأكيد الطلبات";
      nextActionLabelEn = "Confirm Orders";
      nextSection = "sales_rfqs";
    } else if (confirmedOrders > 0) {
      currentIdx = 3;
      nextStepAr = `يوجد ${confirmedOrders} طلب مؤكد جاهز للتحضير والتغليف (Pick/Pack).`;
      nextStepEn = `${confirmedOrders} confirmed order(s) ready for warehouse Pick & Pack.`;
      nextActionLabelAr = "فتح التحضير (Pick/Pack)";
      nextActionLabelEn = "Open Pick/Pack";
      nextSection = "dispatch_pod";
    } else if (stagedOrTransit > 0) {
      currentIdx = 4;
      nextStepAr = `يوجد ${stagedOrTransit} شحنة مجهّزة أو قيد التوصيل بانتظار تأكيد التسليم (POD).`;
      nextStepEn = `${stagedOrTransit} staged/in-transit shipment(s) awaiting Dispatch & POD confirmation.`;
      nextActionLabelAr = "إدارة التوصيل POD";
      nextActionLabelEn = "Manage Dispatch POD";
      nextSection = "dispatch_pod";
    } else if (pendingProofs > 0 || fulfilledOrders > 0) {
      currentIdx = 5;
      nextStepAr =
        pendingProofs > 0
          ? `يوجد ${pendingProofs} إثبات سداد عملاء بانتظار المطابقة والترحيل في الخزينة.`
          : `تم تسليم ${fulfilledOrders} طلب — راجع الفواتير والتحصيل في الخزينة.`;
      nextStepEn =
        pendingProofs > 0
          ? `${pendingProofs} buyer payment proof(s) awaiting settlement review in Treasury.`
          : `${fulfilledOrders} order(s) fulfilled — review invoices & settlements in Treasury.`;
      nextActionLabelAr = "مراجعة التحصيل";
      nextActionLabelEn = "Review Settlements";
      nextSection = "treasury_accounting";
    }

    const counts = [
      openRfqs,
      quotedRfqs,
      submittedOrders + confirmedOrders,
      confirmedOrders,
      stagedOrTransit,
      pendingProofs || fulfilledOrders,
    ];
    const meta = [
      ["rfq", "طلب RFQ", "RFQ"],
      ["quote", "عرض سعر", "Quote"],
      ["order", "الطلب", "Order"],
      ["pick_pack", "التحضير", "Pick/Pack"],
      ["dispatch_pod", "التوصيل POD", "Dispatch/POD"],
      ["settlement", "الفوترة والتحصيل", "Invoice/Settlement"],
    ] as const;

    const stages: WorkflowStageItem[] = meta.map(([id, labelAr, labelEn], idx) => ({
      id,
      labelAr,
      labelEn,
      count: counts[idx],
      state: idx < currentIdx ? "completed" : idx === currentIdx ? "active" : "upcoming",
    }));

    return { stages, nextStepAr, nextStepEn, nextActionLabelAr, nextActionLabelEn, nextSection };
  }, [storeRfqs, storeOrders, storeTrips, storeBuyerProofs]);

  const storeCoa6Nodes = useMemo(
    () => (state.coa6Nodes || []).filter((n) => n.storeSlug === activeStore.slug),
    [state.coa6Nodes, activeStore.slug]
  );

  const globalSearchResults = useMemo(() => {
    const q = globalSearchQuery.trim().toLowerCase();
    const norm = normalizePartCode(globalSearchQuery);
    if (!q) {
      return {
        parts: storeParts.slice(0, 5),
        orders: storeOrders.slice(0, 4),
        coa: storeCoa6Nodes.filter((n) => n.isPostable).slice(0, 5),
      };
    }
    return {
      parts: storeParts
        .filter(
          (p) =>
            p.nameAr.toLowerCase().includes(q) ||
            p.nameEn.toLowerCase().includes(q) ||
            (norm.length > 0 &&
              (normalizePartCode(p.sku).includes(norm) ||
                normalizePartCode(p.oemNumber).includes(norm) ||
                p.interchangeNumbers.some((ic) => normalizePartCode(ic).includes(norm))))
        )
        .slice(0, 8),
      orders: storeOrders
        .filter(
          (o) =>
            o.orderNumber.toLowerCase().includes(q) ||
            o.customerName.toLowerCase().includes(q) ||
            (o.qrVerifyCode && o.qrVerifyCode.toLowerCase().includes(q))
        )
        .slice(0, 6),
      coa: storeCoa6Nodes
        .filter(
          (n) =>
            n.code.includes(q) ||
            n.nameAr.toLowerCase().includes(q) ||
            n.nameEn.toLowerCase().includes(q)
        )
        .slice(0, 6),
    };
  }, [globalSearchQuery, storeParts, storeOrders, storeCoa6Nodes]);

  const workspaceLockScope = useMemo<WorkspaceLockScope>(
    () => ({
      serverContext: workspaceSession.context,
      isOfflineReadOnly: workspaceSession.isOfflineReadOnly,
      canRole: canCurrentRole,
      isStoreWriteLocked:
        !activeStore.isActive ||
        activeStore.billingStatus === "suspended" ||
        Boolean(workspaceSession.context?.isWriteLocked),
      storeLockReason:
        workspaceSession.context?.lockReason ??
        (!activeStore.isActive
          ? tr(lang, "المتجر غير مفعّل (للقراءة فقط)", "Store is inactive (read-only)")
          : activeStore.billingStatus === "suspended"
            ? tr(lang, "اشتراك المتجر موقوف (للقراءة فقط)", "Store subscription is suspended")
            : null),
      fiscalLockDate: activeStore.fiscalLockDate ?? null,
      onRefreshContext: workspaceSession.refreshContext,
    }),
    [
      workspaceSession.context,
      workspaceSession.isOfflineReadOnly,
      workspaceSession.refreshContext,
      canCurrentRole,
      activeStore.isActive,
      activeStore.billingStatus,
      activeStore.fiscalLockDate,
      lang,
    ],
  );

  // Auth gate: manual lock or rejected server session opens the sign-in gate.
  const authKind = getAuthTokenKind();
  const sessionRejected = authKind === "session" && workspaceSession.unauthorized;
  const needsSignIn = workspaceLocked || sessionRejected;
  if (needsSignIn) {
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
          Boolean(authToken) && !sessionRejected
            ? {
              label: String(meData?.full_name || meData?.email || tr(lang, "رمز API", "API token")),
              onContinue: () => setWorkspaceLocked(false),
              onSignOut: () => void handleProfileLogout(),
            }
            : undefined
        }
      >
        <div className="space-y-3 text-xs border-t border-slate-200 dark:border-[#1c382f] pt-4">
          <p className="text-[11px] text-slate-600 dark:text-slate-300">
            {tr(
              lang,
              "بعد تسجيل الدخول سيتم التحقق من صلاحيتك في هذا المتجر وفتح لوحة التحكم مباشرة.",
              "After signing in, your store membership is verified and the workspace opens automatically."
            )}
          </p>
          {import.meta.env.DEV && isDemoDataEnabled() && (
            <details className="rounded-lg border border-slate-200 dark:border-[#1c382f] px-3 py-2">
              <summary className="cursor-pointer font-semibold text-slate-700 dark:text-slate-300">
                {tr(lang, "معاينة سريعة للأدوار الـ7 (RBAC Preview)", "7-Role Enterprise RBAC Preview")}
              </summary>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                {STAFF_ROLES.map((role) => (
                  <button
                    key={role.id}
                    type="button"
                    onClick={() => {
                      setActiveStaffRole(role.id);
                      setWorkspaceLocked(false);
                    }}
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
          )}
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
      mediaGallery: newMediaGallery.length > 0 ? newMediaGallery : undefined,
      shortVideoUrl: newShortVideoUrl,
      videoPosterUrl: newVideoPosterUrl,
      videoDurationSec: newVideoDurationSec,
      make: newMake,
      model: newModel,
      yearFrom: newYearFrom,
      yearTo: newYearTo,
      kvaRating: Number.isFinite(parsedKva) ? parsedKva : undefined,
      initialOnHand: newInitStock,
      warehouseId: targetWh,
      publishInClientPortal: newPublishInClientPortal,
      publishInStoreMarketplace: newPublishInStoreMkt,
      publishInPlatformMarketplace: newPublishInPlatformMkt,
    });

    setAddModalOpen(false);
    setNewNameAr("");
    setNewNameEn("");
    setNewCustomImg(undefined);
    setNewMediaGallery([]);
    setNewShortVideoUrl(undefined);
    setNewVideoPosterUrl(undefined);
    setNewVideoDurationSec(undefined);
    setNewPublishInClientPortal(true);
    setNewPublishInStoreMkt(true);
    setNewPublishInPlatformMkt(false);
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

  const syncStoreIdentityThemeToServer = (
    themeId: AccentThemeId,
    primaryHex: string,
    secondaryHex: string
  ) => {
    const slug = activeStore.slug;
    const headers = { "Content-Type": "application/json", ...getBearerHeaders() };
    void fetch(`/api/v1/stores/${encodeURIComponent(slug)}/profile`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        accent_theme: themeId,
        primary_color: primaryHex,
        secondary_color: secondaryHex,
      }),
    })
      .then((res) => {
        if (res.ok) refreshStoreBranding(slug);
      })
      .catch(() => undefined);
  };

  const handleSelectStoreIdentityTheme = (
    themeId: AccentThemeId,
    primaryHex: string,
    secondaryHex: string,
    announce = false
  ) => {
    if (!canSettings) return;
    setBrandAccentTheme(themeId);
    setBrandPrimaryColor(primaryHex);
    setBrandSecondaryColor(secondaryHex);
    updateStoreBranding(activeStore.slug, {
      accentTheme: themeId,
      primaryColor: primaryHex,
      secondaryColor: secondaryHex,
    });
    syncStoreIdentityThemeToServer(themeId, primaryHex, secondaryHex);
    if (announce) {
      const meta = getIdentityThemeMeta(themeId);
      showToast(
        `تم تفعيل هوية المتجر اللونية: ${meta.labelAr}`,
        `Store identity theme applied: ${meta.labelEn}`
      );
    }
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
      accentTheme: brandAccentTheme,
      primaryColor: brandPrimaryColor,
      secondaryColor: brandSecondaryColor,
    });
    syncStoreIdentityThemeToServer(brandAccentTheme, brandPrimaryColor, brandSecondaryColor);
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

  const handleStartInlineEdit = (part: (typeof storeParts)[number]) => {
    if (!canCatalog) return;
    setInlineEditId(part.id);
    setInlineRetail(String(part.unitPrice));
    setInlineWholesale(String(part.wholesalePrice ?? Math.round(part.unitPrice * 0.92)));
    setInlineMinReorder(String(part.minReorderQty ?? 5));
    setInlinePublishStatus(
      isPartInClientPortal(part)
        ? "published"
        : part.portalPublishStatus === "draft"
          ? "draft"
          : "hidden"
    );
    setInlineStoreMkt(isPartInStoreMarketplace(part));
    setInlinePlatformMkt(isPartInPlatformMarketplace(part));
  };

  const handleCommitInlineEdit = (partId: string) => {
    if (!canCatalog) return;
    const retail = Math.max(1, Number(inlineRetail) || 1);
    const wholesale = Math.max(1, Number(inlineWholesale) || retail);
    const minReorder = Math.max(0, Number(inlineMinReorder) || 0);
    updatePartInline(partId, {
      unitPrice: retail,
      wholesalePrice: wholesale,
      minReorderQty: minReorder,
      portalPublishStatus: inlinePublishStatus,
      publishInClientPortal: inlinePublishStatus === "published",
      publishInStoreMarketplace: inlineStoreMkt,
      publishInPlatformMarketplace: inlinePlatformMkt,
    });
    setInlineEditId(null);
  };

  const handleDownloadCsvTemplate = () => {
    const csvContent = [
      "sku,oemNumber,nameAr,nameEn,brand,unitPrice,wholesalePrice,initialOnHand",
      "SAN-TOY-771,04465-0K380,تيل فرامل أمامي هايلكس أصلي,Toyota Hilux Front Brake Pad Set,Toyota Genuine,28500,26000,24",
      "SAN-GEN-410,FG-AVR-R450,منظم جهد مولد ديزل 150kVA,Leroy Somer AVR R450 Module,Perkins / FG Wilson,95000,88000,8",
    ].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `spmp-${activeStore.slug}-catalog-template.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleBulkCsvSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCatalog || !csvRawText.trim()) return;
    const targetWh =
      activeWarehouseFilter !== "all"
        ? activeWarehouseFilter
        : storeWarehouses[0]?.id || "wh-san-01";
    const imported = bulkImportPartsCsv(activeStore.slug, targetWh, csvRawText);
    if (imported > 0) {
      setCsvRawText("");
      setCsvImportOpen(false);
    }
  };

  const handleDirectGrnSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canProcurement && !canWarehouse) return;
    const whId = grnWhId || storeWarehouses[0]?.id;
    const vendorId = grnVendorId || storeVendors[0]?.id;
    const partId = grnPartId || storeParts[0]?.id;
    if (!whId || !vendorId || !partId || grnQty <= 0) return;

    postDirectGrnReceipt({
      storeSlug: activeStore.slug,
      warehouseId: whId,
      vendorId,
      partId,
      unitCode: grnUnitCode,
      quantity: grnQty,
      unitCost: Math.max(1, Number(grnUnitCost) || 100),
      invoiceRef: grnInvoiceRef.trim() || "GRN-DIRECT",
    });
    setDirectGrnOpen(false);
  };

  const navGroups: NavGroup[] = [
    {
      id: "grp_overview_catalog",
      groupLabelAr: "1. نظرة عامة وقطاع قطع الغيار",
      groupLabelEn: "1. Overview & Spare Parts",
      items: [
        {
          id: "overview",
          labelAr: "لوحة القيادة والتنبيهات",
          labelEn: "Dashboard & Alerts",
          badge: unreadNotifCount || undefined,
          icon: <LayoutDashboard className="w-4 h-4 shrink-0" />,
        },
        {
          id: "team_chat",
          labelAr: "محادثات فريق المتجر الداخلية",
          labelEn: "Internal Team Chat",
          badge: 5,
          icon: <MessageSquare className="w-4 h-4 shrink-0" />,
        },
        {
          id: "catalog",
          labelAr: "جدول الأصناف متعدد الوحدات",
          labelEn: "Multi-Unit Catalog Grid",
          badge: storeParts.length,
          icon: <Wrench className="w-4 h-4 shrink-0" />,
        },
      ],
    },
    {
      id: "grp_sales_portal",
      groupLabelAr: "2. المبيعات وبوابة العملاء",
      groupLabelEn: "2. Sales & Client Portal",
      items: [
        {
          id: "sales_rfqs",
          labelAr: "فواتير المبيعات وعروض RFQ",
          labelEn: "Sales Orders & RFQs",
          badge:
            storeOrders.filter((o) => o.status === "submitted").length +
            storeRfqs.filter((r) => r.status === "open").length || undefined,
          icon: <ShoppingCart className="w-4 h-4 shrink-0" />,
        },
        {
          id: "customers_portal",
          labelAr: "العملاء والورش ومجلدات البوابة",
          labelEn: "Customers & Portal Folders",
          badge: storeWorkshopClients.length || undefined,
          icon: <Users className="w-4 h-4 shrink-0" />,
        },
      ],
    },
    {
      id: "grp_procurement",
      groupLabelAr: "3. المشتريات والموردون",
      groupLabelEn: "3. Procurement & Vendors",
      items: [
        {
          id: "procurement",
          labelAr: "الموردون وأوامر الشراء وGRN",
          labelEn: "Vendors, POs & GRN Bills",
          badge:
            storePurchaseOrders.filter((p) => p.status !== "grn_posted").length +
            storeVendorBills.filter((b) => b.status !== "paid").length || undefined,
          icon: <ClipboardList className="w-4 h-4 shrink-0" />,
        },
      ],
    },
    {
      id: "grp_inventory_ops",
      groupLabelAr: "4. المخزون والعمليات التشغيلية",
      groupLabelEn: "4. Inventory & Operations",
      items: [
        {
          id: "warehouses",
          labelAr: "المستودعات والأرصدة الأربعة",
          labelEn: "Warehouses & 4-Bucket Stock",
          icon: <Boxes className="w-4 h-4 shrink-0" />,
        },
        {
          id: "dispatch_pod",
          labelAr: "التحضير وتجزئة الوحدات وPOD",
          labelEn: "Pick/Pack, Split & POD",
          badge:
            storeOrders.filter((o) => o.status === "confirmed").length +
            storeTrips.filter((t) => t.status === "trip_planned" || t.status === "in_transit")
              .length || undefined,
          icon: <Truck className="w-4 h-4 shrink-0" />,
        },
      ],
    },
    {
      id: "grp_finance_gl",
      groupLabelAr: "5. المالية والمحاسبة والخزينة",
      groupLabelEn: "5. Finance, COA-6 & Treasury",
      items: [
        {
          id: "coa6_ledger",
          labelAr: "شجرة الحسابات (6 أجيال COA-6)",
          labelEn: "6-Tier Chart of Accounts",
          badge: storeCoa6Nodes.length || undefined,
          icon: <FolderTree className="w-4 h-4 shrink-0" />,
        },
        {
          id: "treasury_accounting",
          labelAr: "الخزائن الـ6 والقوائم المالية",
          labelEn: "Treasury & GL Statements",
          badge: storeBuyerProofs.filter((p) => p.status === "pending").length || undefined,
          icon: <Wallet className="w-4 h-4 shrink-0" />,
        },
        {
          id: "fixed_assets_leases",
          labelAr: "الأصول الثابتة وعقود الإيجار (IAS 16 / IFRS 16)",
          labelEn: "Fixed Assets & Leases (IAS 16 / IFRS 16)",
          icon: <Landmark className="w-4 h-4 shrink-0" />,
        },
      ],
    },
    {
      id: "grp_system_admin",
      groupLabelAr: "6. التقارير والنظام والإدارة",
      groupLabelEn: "6. Governance, CMS & Backups",
      items: [
        {
          id: "governance",
          labelAr: "الحوكمة وسجل التدقيق",
          labelEn: "Governance & Audit Log",
          badge:
            storeGovernance.filter((g) => g.status === "pending_approval").length || undefined,
          icon: <ShieldAlert className="w-4 h-4 shrink-0" />,
        },
        {
          id: "rbac_settings",
          labelAr: "نشر البوابة والصلاحيات و.spmpbak",
          labelEn: "Portal CMS, 7-RBAC & Backups",
          icon: <Settings className="w-4 h-4 shrink-0" />,
        },
      ],
    },
  ];

  const allNavItems = navGroups.flatMap((g) => g.items);
  const activeNavObj = allNavItems.find((n) => n.id === section) || allNavItems[0];
  const activeGroupObj =
    navGroups.find((g) => g.items.some((i) => i.id === section)) || navGroups[0];
  const resolvedLogoUrl = resolveStoreLogo(activeStore, workspaceBranding);
  const workspaceStoreName = resolveStoreDisplayName(activeStore, workspaceBranding, lang);

  const handleStoreSignOut = () => {
    setUserMenuOpen(false);
    setMobileSidebarOpen(false);
    clearAuthToken();
    setWorkspaceLocked(true);
    navigateTo("store_login", activeStore.slug);
  };

  const handleHeaderMenuToggle = () => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileSidebarOpen((v) => !v);
    } else {
      setSidebarPinned((v) => !v);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#071410] text-slate-900 dark:text-emerald-50 flex">
      {/* Hover-Reveal & Mobile Off-Canvas 6-Group Enterprise ERP Sidebar */}
      <HoverRevealSidebar
        lang={lang}
        variant="emerald"
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        pinned={sidebarPinned}
        onTogglePin={() => setSidebarPinned((v) => !v)}
        railContent={
          <div className="flex flex-col items-center justify-between h-full w-full gap-2">
            <div className="flex flex-col items-center gap-1.5 w-full">
              <StoreLogo
                name={workspaceStoreName}
                imageUrl={resolvedLogoUrl}
                className="w-9 h-9 mb-1"
              />
              {allNavItems.map((item) => {
                const isCurrent = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={tr(lang, item.labelAr, item.labelEn)}
                    onClick={() => setSection(item.id)}
                    className={`relative w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${isCurrent
                      ? "bg-emerald-600 text-white shadow-xs"
                      : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#112820]"
                      }`}
                  >
                    {item.icon}
                    {item.badge !== undefined && (
                      <span className="absolute -top-0.5 -end-0.5 min-w-4 h-4 px-1 rounded-full bg-emerald-500 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center tabular-nums">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={handleStoreSignOut}
              title={tr(lang, "تسجيل الخروج", "Sign Out")}
              className="w-10 h-10 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300 flex items-center justify-center shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        }
      >
        <div className="p-3 space-y-3 overflow-y-auto flex-1">
          {/* Store Identity Header */}
          <div className="flex items-center justify-between gap-2 px-1.5 py-1 border-b border-slate-200 dark:border-[#18332a] pb-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <StoreLogo
                name={workspaceStoreName}
                imageUrl={resolvedLogoUrl}
                className="w-9 h-9 shrink-0"
              />
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 dark:text-emerald-50 truncate">
                  {workspaceStoreName}
                </p>
                <p className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 truncate">
                  {activeStore.slug}
                </p>
              </div>
            </div>
          </div>

          {/* 6 Collapsible Accordion Navigation Groups */}
          <nav className="space-y-2.5">
            {navGroups.map((group) => {
              const isGroupCollapsed = Boolean(collapsedGroups[group.id]);
              return (
                <div key={group.id} className="space-y-1">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups((prev) => ({
                        ...prev,
                        [group.id]: !prev[group.id],
                      }))
                    }
                    className="w-full px-2.5 py-1 flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-emerald-200 transition-colors"
                  >
                    <span className="truncate">
                      {tr(lang, group.groupLabelAr, group.groupLabelEn)}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${isGroupCollapsed ? "-rotate-90" : ""
                        }`}
                    />
                  </button>
                  {!isGroupCollapsed &&
                    group.items.map((item) => {
                      const isCurrent = section === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          title={tr(lang, item.labelAr, item.labelEn)}
                          onClick={() => {
                            setSection(item.id);
                            setMobileSidebarOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${isCurrent
                            ? "bg-emerald-600 text-white"
                            : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#112820]"
                            }`}
                        >
                          <span className="inline-flex items-center gap-2.5 min-w-0">
                            {item.icon}
                            <span className="truncate">{tr(lang, item.labelAr, item.labelEn)}</span>
                          </span>
                          {item.badge !== undefined && (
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
              );
            })}
          </nav>
        </div>

        {/* Sidebar Bottom Identity & Sign-Out Card */}
        <div className="p-3 border-t border-slate-200 dark:border-[#18332a] space-y-2 text-xs shrink-0">
          <div className="px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0d201a] border border-slate-200/80 dark:border-[#1c382f] space-y-0.5">
            <p className="font-bold text-slate-900 dark:text-emerald-50 truncate">
              {workspaceStoreName}
            </p>
            <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold truncate">
              {labelStaffRole(lang, activeStaffRole)}
            </p>
          </div>
          <button
            type="button"
            onClick={handleStoreSignOut}
            title={tr(lang, "تسجيل الخروج", "Sign Out")}
            className="w-full py-2.5 px-3 rounded-lg border border-rose-500/50 bg-rose-500/10 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white font-bold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span>{tr(lang, "تسجيل الخروج", "Sign Out")}</span>
          </button>
        </div>
      </HoverRevealSidebar>

      {/* Main Workspace Canvas */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Single Isolated Store ERP Header */}
        <header className="no-print border-b border-slate-200 dark:border-[#18332a] bg-white dark:bg-[#0a1a15] px-3 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          {/* Start: Sidebar Toggle + Brand Logo + Group / Section Breadcrumb */}
          <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
            <button
              type="button"
              onClick={handleHeaderMenuToggle}
              aria-expanded={sidebarPinned}
              title={
                sidebarPinned
                  ? tr(lang, "طي القائمة الجانبية", "Collapse Sidebar")
                  : tr(lang, "فتح / تثبيت القائمة الجانبية", "Expand & Pin Sidebar")
              }
              aria-label={tr(lang, "فتح أو طي القائمة الجانبية", "Toggle Navigation Menu")}
              className={`min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border transition-all duration-150 shrink-0 ${
                sidebarPinned
                  ? "border-emerald-600/70 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 shadow-xs"
                  : "border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 hover:bg-emerald-50/50 dark:hover:bg-[#132d25] text-slate-700 dark:text-slate-200"
              }`}
            >
              <Menu className="w-4 h-4" />
            </button>
            <StoreLogo
              name={workspaceStoreName}
              imageUrl={resolvedLogoUrl}
              className="w-7 h-7 lg:hidden shrink-0"
            />

            <span className="hidden md:inline text-slate-500 dark:text-slate-400 truncate">
              {tr(lang, activeGroupObj.groupLabelAr, activeGroupObj.groupLabelEn).replace(/^\d+\.\s*/, "")}
            </span>
            <span className="hidden md:inline text-slate-400">/</span>
            <span className="font-bold text-slate-900 dark:text-emerald-50 truncate">
              {tr(lang, activeNavObj.labelAr, activeNavObj.labelEn)}
            </span>
          </div>

          {/* End: Warehouse Filter + Global Search + Alerts + Theme/Lang + User Identity Dropdown */}
          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 min-w-0 text-xs">
            {/* Store Warehouse / Branch Selector (Strictly scoped to THIS store) */}
            <select
              aria-label={tr(lang, "تصفية حسب الفرع أو المستودع", "Filter by Store Warehouse")}
              value={activeWarehouseFilter}
              onChange={(e) => setActiveWarehouseFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-slate-800 dark:text-emerald-50 font-semibold focus:outline-none focus:border-emerald-600 max-w-48"
            >
              <option value="all">
                {tr(lang, `جميع الفروع والمستودعات (${storeWarehouses.length})`, `All Warehouses (${storeWarehouses.length})`)}
              </option>
              {storeWarehouses.map((wh) => (
                <option key={wh.id} value={wh.id}>
                  {wh.code} — {tr(lang, wh.nameAr, wh.nameEn)}
                </option>
              ))}
            </select>

            {/* Ctrl+K Search */}
            <button
              type="button"
              onClick={() => setGlobalSearchOpen(true)}
              title={tr(lang, "بحث شامل برقم الصنف أو OEM أو الفاتورة أو الحساب (Ctrl+K)", "Global Search SKU / OEM / Order / COA-6 (Ctrl+K)")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              <Search className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="hidden lg:inline">{tr(lang, "بحث", "Search")}</span>
              <kbd className="hidden sm:inline font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-[#163128] text-slate-600 dark:text-emerald-300">
                Ctrl+K
              </kbd>
            </button>

            {/* Internal Store Team Chat Quick Launcher */}
            <button
              type="button"
              onClick={() => setSection("team_chat")}
              title={tr(lang, "محادثات فريق المتجر الداخلية", "Internal Team Chat")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border font-semibold transition-colors whitespace-nowrap shrink-0 ${section === "team_chat"
                ? "border-emerald-600 bg-emerald-600 text-white"
                : "border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-slate-800 dark:text-emerald-50"
                }`}
            >
              <MessageSquare className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden md:inline">{tr(lang, "محادثة الفريق", "Team Chat")}</span>
            </button>

            {/* Alerts Bell */}
            <NotificationCenterBell
              lang={lang}
              titleAr="إشعارات المتجر"
              titleEn="Store Notifications"
              items={workspaceNotificationItems}
              unreadCount={unreadNotifCount}
              showCountInline
              onRefresh={refreshStoreNotifications}
              onMarkRead={(id) => markStoreNotificationRead(activeStore.slug, id)}
              onMarkAllRead={() => markStoreNotificationsRead(activeStore.slug)}
              onArchiveRead={() => archiveReadStoreNotifications(activeStore.slug)}
              onNavigate={navigateWorkspaceFromNotification}
              buttonClassName="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 font-semibold text-slate-800 dark:text-emerald-50 transition-colors whitespace-nowrap shrink-0"
            />

            {/* Standalone PWA + Local IndexedDB Sync + Multi-Accent Lighten-Line Theme Controls */}
            <HeaderStandaloneAndThemeControls />

            {/* Theme Toggle */}
            <button
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              title={tr(lang, "تبديل المظهر", "Toggle Theme")}
              className="p-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 text-slate-700 dark:text-slate-200 transition-colors shrink-0"
            >
              {theme === "dark" ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-slate-600" />
              )}
            </button>

            {/* Language Toggle */}
            <button
              type="button"
              onClick={() => setLang(lang === "ar" ? "en" : "ar")}
              title={tr(lang, "تبديل اللغة", "Switch Language")}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-600 font-semibold text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{lang === "ar" ? "EN" : "ع"}</span>
            </button>

            {/* User & Role Identity Dropdown (Matches Top-Left Dropdown in Reference Screenshot 8) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setUserMenuOpen((prev) => !prev)}
                className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border border-emerald-600/50 bg-emerald-500/10 hover:border-emerald-500 text-slate-900 dark:text-emerald-50 font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                <UserAvatar
                  name={String(meData?.full_name || labelStaffRole(lang, activeStaffRole))}
                  imageUrl={meData?.avatar_url ? String(meData.avatar_url) : undefined}
                  className="w-6 h-6 shrink-0"
                />
                <span className="max-w-32 truncate">
                  {String(meData?.full_name || labelStaffRole(lang, activeStaffRole))}
                </span>
                <ChevronDown className="w-3.5 h-3.5 opacity-75" />
              </button>

              {userMenuOpen && (
                <div className="absolute end-0 mt-2 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-200 dark:border-[#1f3d33] bg-white dark:bg-[#0c1d17] shadow-xl p-3 z-40 space-y-2.5 text-xs">
                  <div className="pb-2.5 border-b border-slate-200 dark:border-[#1c382f] space-y-0.5">
                    <p className="font-bold text-slate-900 dark:text-white truncate">
                      {String(meData?.full_name || tr(lang, "مدير النظام", "Store Administrator"))}
                    </p>
                    <p dir="ltr" className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {String(meData?.email || `admin@${activeStore.slug}.spareparts-ye.online`)}
                    </p>
                    <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 pt-0.5">
                      {labelStaffRole(lang, activeStaffRole)}
                    </p>
                  </div>

                  {/* Store-Scoped 7-Role RBAC Switcher */}
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      {tr(lang, "تبديل الدور الوظيفي (7 أدوار RBAC):", "Switch Active Staff Role:")}
                    </label>
                    <select
                      value={activeStaffRole}
                      onChange={(e) => setActiveStaffRole(e.target.value as StaffRoleId)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] font-semibold text-slate-800 dark:text-emerald-100"
                    >
                      {STAFF_ROLES.map((r) => (
                        <option key={r.id} value={r.id}>
                          {tr(lang, r.nameAr, r.nameEn)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1 pt-1 border-t border-slate-200 dark:border-[#1c382f]">
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        setPanelTab("user_profile");
                        openProfilesPanel();
                      }}
                      className="w-full px-2.5 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-[#122a22] flex items-center gap-2 text-start font-medium text-slate-700 dark:text-slate-200"
                    >
                      <UserRoundCog className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>{tr(lang, "الملف الشخصي وتفضيلات العمل", "Profile & Team Preferences")}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setHighContrast(!highContrast)}
                      className="w-full px-2.5 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-[#122a22] flex items-center justify-between gap-2 text-start font-medium text-slate-700 dark:text-slate-200"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Contrast className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span>{tr(lang, "وضع التباين العالي", "High-Contrast Mode")}</span>
                      </span>
                      <span className="font-mono text-[10px]">
                        {highContrast ? tr(lang, "مفعل", "ON") : tr(lang, "إيقاف", "OFF")}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        navigateTo("portal", activeStore.slug);
                      }}
                      className="w-full px-2.5 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-[#122a22] flex items-center gap-2 text-start font-medium text-slate-700 dark:text-slate-200"
                    >
                      <Users className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>{tr(lang, "بوابة عملاء المنشأة", "Store Client Portal")}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        navigateTo("hub", activeStore.slug);
                      }}
                      className="w-full px-2.5 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-[#122a22] flex items-center gap-2 text-start font-medium text-slate-700 dark:text-slate-200"
                    >
                      <Home className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>{tr(lang, "الصفحة الرئيسية للمنشأة", "Store Isolated Hub")}</span>
                    </button>
                  </div>

                  <div className="pt-1 border-t border-slate-200 dark:border-[#1c382f]">
                    <button
                      type="button"
                      onClick={handleStoreSignOut}
                      className="w-full px-2.5 py-2 rounded-lg bg-rose-500/10 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white flex items-center gap-2 text-start font-bold transition-colors"
                    >
                      <LogOut className="w-3.5 h-3.5 shrink-0" />
                      <span>{tr(lang, "تسجيل الخروج", "Sign Out")}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>
        <WorkspaceLockProvider value={workspaceLockScope}>
          <div data-testid="spmp-workspace-live-panel" className="no-print px-3 sm:px-6 pt-3 empty:hidden">
            <RbacReadOnlyBanner lockState={workspaceSession.getActionGate()} />
          </div>

          {/* Section Content */}
          <main className="flex-1 p-3 sm:p-6 space-y-6 max-w-[1380px] w-full mx-auto min-w-0">
            {section !== "governance" &&
              section !== "team_chat" &&
              section !== "overview" &&
              section !== "rbac_settings" && (
                <UniversalFormOpsBar
                  scope="store"
                  storeSlug={activeStore.slug}
                  module={
                    (
                      {
                        overview: "warehouse",
                        team_chat: "warehouse",
                        catalog: "catalog",
                        sales_rfqs: "sales_rfqs",
                        customers_portal: "clients",
                        procurement: "procurement",
                        warehouses: "warehouse",
                        dispatch_pod: "dispatch",
                        coa6_ledger: "coa6",
                        treasury_accounting: "treasury_gl",
                        fixed_assets_leases: "treasury_gl",
                        governance: "warehouse",
                        rbac_settings: "rbac_settings",
                      } satisfies Record<WorkspaceSectionId, OperationalModuleId>
                    )[section]
                  }
                  formKey={`store_${activeStore.slug}_${section}`}
                  titleAr={`${activeNavObj.labelAr} — ${activeStore.nameAr}`}
                  titleEn={`${activeNavObj.labelEn} — ${activeStore.nameEn}`}
                  subtitleAr={activeGroupObj.groupLabelAr}
                  subtitleEn={activeGroupObj.groupLabelEn}
                />
              )}

            {/* 0. INTERNAL STORE TEAM CHAT HUB */}
            {section === "team_chat" && (
              <StoreTeamChatHub
                currentStaffName={String(
                  meData?.full_name || labelStaffRole(lang, activeStaffRole)
                )}
              />
            )}

            {/* 1. OVERVIEW & NOTIFICATIONS */}
            {section === "overview" && (
              <div className="space-y-6">
                <StoreLaunchGuideCard
                  lang={lang}
                  storeSlug={activeStore.slug}
                  storeNameAr={activeStore.nameAr}
                  storeNameEn={activeStore.nameEn}
                  cityAr={activeStore.cityAr}
                  phone={activeStore.phone}
                  whatsapp={activeStore.whatsapp}
                  branding={workspaceBranding}
                  partsCount={storeParts.length}
                  warehousesCount={storeWarehouses.length}
                  totalOnHand={stockAggregate.onHand}
                  purchaseOrdersCount={storePurchaseOrders.length}
                  grnsCount={storeGrnsCount}
                  teamMemberCount={teamMemberCount}
                  workshopClientsCount={storeWorkshopClients.length}
                  ordersCount={storeOrders.length}
                  onOpenBranding={() => {
                    setCpSection("branding");
                    setSection("rbac_settings");
                  }}
                  onOpenCatalog={() => {
                    setSection("catalog");
                    setAddModalOpen(true);
                  }}
                  onOpenBulkCsv={() => {
                    setWarehouseInitialTab("bulk_import");
                    setSection("warehouses");
                  }}
                  onOpenWarehouses={() => {
                    setWarehouseInitialTab("inventory_grid");
                    setSection("warehouses");
                  }}
                  onOpenProcurement={() => setSection("procurement")}
                  onOpenTeam={() => {
                    setCpSection("team");
                    setSection("rbac_settings");
                  }}
                  onOpenPortalDesk={() => setSection("customers_portal")}
                  onToast={showToast}
                />

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="p-5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16]">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {tr(lang, "أصناف كتالوج المتجر", "Store Catalog SKUs")}
                    </p>
                    <p className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                      {storeParts.length}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1">
                      {activeStore.planTier === "free"
                        ? tr(lang, "الباقة المجانية المفتوحة (غير محدود)", "Free Plan (Unlimited SKUs)")
                        : tr(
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
                            onClick={() => {
                              if (!ntf.isRead) markStoreNotificationRead(activeStore.slug, ntf.id);
                            }}
                            className={`p-3.5 text-xs space-y-1 transition-colors ${!ntf.isRead
                              ? "bg-emerald-50/40 dark:bg-emerald-950/20 cursor-pointer hover:bg-emerald-50/80 dark:hover:bg-emerald-950/35"
                              : ""
                              }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-slate-900 dark:text-emerald-50 flex items-center gap-1.5">
                                {!ntf.isRead && <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />}
                                <span>{tr(lang, ntf.titleAr, ntf.titleEn)}</span>
                              </span>
                              <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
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
                      {tr(lang, "مسارات التشغيل والخطوة التالية", "Operational Pipelines & Next Steps")}
                    </h2>
                    <div className="space-y-2.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setSection(o2cStepper.nextSection)}
                        className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-[#214237] hover:border-emerald-600 text-start space-y-1 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2 font-semibold text-slate-900 dark:text-white">
                          <span>
                            {tr(
                              lang,
                              "المبيعات والتسليم: RFQ -> Quote -> Order -> Pick/Pack -> POD -> Settlement",
                              "Order-to-Cash: RFQ -> Quote -> Order -> Pick/Pack -> Dispatch/POD -> Settlement"
                            )}
                          </span>
                          <Truck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        </div>
                        <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                          {tr(lang, o2cStepper.nextStepAr, o2cStepper.nextStepEn)}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSection("procurement")}
                        className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-[#214237] hover:border-emerald-600 text-start space-y-1 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2 font-semibold text-slate-900 dark:text-white">
                          <span>
                            {tr(
                              lang,
                              "المشتريات والتوريد: PO -> GRN (WAC) -> 3-Way Bill -> Payment",
                              "Procure-to-Pay: PO -> GRN (WAC) -> 3-Way Bill -> Payment"
                            )}
                          </span>
                          <ClipboardList className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {tr(
                            lang,
                            `${storePurchaseOrders.filter((p) => p.status !== "grn_posted").length} أمر شراء مفتوح · ${storeVendorBills.filter((b) => b.status !== "paid").length} فاتورة مورد بانتظار السداد`,
                            `${storePurchaseOrders.filter((p) => p.status !== "grn_posted").length} open PO(s) · ${storeVendorBills.filter((b) => b.status !== "paid").length} unpaid vendor bill(s)`
                          )}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSection("treasury_accounting")}
                        className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-[#214237] hover:border-emerald-600 text-start space-y-1 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2 font-semibold text-slate-900 dark:text-white">
                          <span>
                            {tr(
                              lang,
                              "الخزينة والإقفال: Treasury Recon -> VAT/WHT -> Statements -> Period Close",
                              "Record-to-Report: Treasury Recon -> VAT/WHT -> Statements -> Period Close"
                            )}
                          </span>
                          <CreditCard className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {tr(
                            lang,
                            `${storeBuyerProofs.filter((p) => p.status === "pending").length} إثبات سداد للمطابقة · القوائم المالية والفترات المحاسبية`,
                            `${storeBuyerProofs.filter((p) => p.status === "pending").length} proof(s) to reconcile · Live GL statements & period close`
                          )}
                        </p>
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

            {/* 2. MULTI-UNIT INLINE-EDITABLE CATALOG CONTROL GRID (+ Direct GRN & CSV Import) */}
            {section === "catalog" && (
              <div className="space-y-4">
                <RbacReadOnlyBanner permission="manage_catalog" />

                <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 sm:p-6 space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <h1 className="text-lg font-bold text-slate-900 dark:text-emerald-50">
                        {tr(
                          lang,
                          "جدول التحكم بالأصناف متعدد الوحدات وأرقام OEM والتوافق",
                          "Multi-Unit Catalog Control Grid, OEM Interchange & Fitment"
                        )}
                      </h1>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {tr(
                          lang,
                          "انقر مرتين على أي صف للتعديل الفوري لسعر التجزئة وسعر الجملة وحد إعادة الطلب وحالة النشر في بوابة الورش.",
                          "Double-click any row to inline-edit retail/wholesale pricing, min reorder threshold, and workshop portal publish status."
                        )}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <div className="w-56">
                        <WorldBrandDropdown
                          lang={lang}
                          value={catalogBrandFilter}
                          onChange={setCatalogBrandFilter}
                          partsForCounts={storeParts}
                          allLabelAr="كل الشركات والمصانع (+135)"
                          allLabelEn="All World Brands (135+)"
                          compact
                        />
                      </div>
                      <input
                        type="text"
                        value={catalogSearch}
                        onChange={(e) => setCatalogSearch(e.target.value)}
                        placeholder={tr(lang, "بحث SKU أو OEM أو البديل...", "Filter SKU, OEM or Alt...")}
                        className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                      />
                      <button
                        type="button"
                        onClick={handleDownloadCsvTemplate}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-600 font-semibold whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{tr(lang, "قالب CSV", "CSV Template")}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canCatalog && !canWarehouse}
                        onClick={() => {
                          setWarehouseInitialTab("bulk_import");
                          setSection("warehouses");
                        }}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-emerald-600/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:border-emerald-500 disabled:opacity-45 font-semibold whitespace-nowrap shrink-0"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>{tr(lang, "استيراد جماعي بالصور / CSV", "Bulk Import w/ Photos")}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canProcurement && !canWarehouse}
                        onClick={() => setDirectGrnOpen(true)}
                        className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg border border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 disabled:opacity-45 font-semibold whitespace-nowrap shrink-0"
                      >
                        <Boxes className="w-3.5 h-3.5" />
                        <span>{tr(lang, "+ قيد استلام وارد سريع (GRN)", "+ Direct GRN")}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canCatalog}
                        onClick={() => setAddModalOpen(true)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold transition-colors whitespace-nowrap shrink-0"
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
                          <th className="py-3 px-3.5 text-start font-semibold">
                            {tr(lang, "الصنف والوحدات (حبة / طقم / كرتون)", "Part & Packaging Units")}
                          </th>
                          <th className="py-3 px-3 text-start font-semibold">SKU / OEM</th>
                          <th className="py-3 px-3 text-start font-semibold">
                            {tr(lang, "البدائل والتوافق / kVA", "Interchange & Fitment")}
                          </th>
                          <th className="py-3 px-3 text-end font-semibold whitespace-nowrap">
                            {tr(lang, "المتاح / الفعلي", "Avail / Hand")}
                          </th>
                          <th className="py-3 px-3 text-end font-semibold whitespace-nowrap">
                            {tr(lang, "تجزئة / جملة", "Retail / Wholesale")}
                          </th>
                          <th className="py-3 px-3 text-end font-semibold whitespace-nowrap">
                            {tr(lang, "نشر البوابة والتحكم", "Portal & Edit")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                        {filteredStoreParts.map((part) => {
                          const whBuckets =
                            activeWarehouseFilter === "all"
                              ? storeBuckets.filter((b) => b.partId === part.id)
                              : storeBuckets.filter(
                                (b) =>
                                  b.partId === part.id && b.warehouseId === activeWarehouseFilter
                              );
                          const onHand = whBuckets.reduce((s, b) => s + b.onHand, 0);
                          const avail = whBuckets.reduce(
                            (s, b) => s + computeAvailableBucket(b),
                            0
                          );
                          const isEditing = inlineEditId === part.id;
                          const minReorder = part.minReorderQty ?? 5;
                          const isLowStock = avail <= minReorder;
                          const pubStatus =
                            part.portalPublishStatus ||
                            (part.isPublished ? "published" : "hidden");
                          const unitsSummary = (part.unitOptions || [])
                            .map((u) => `${tr(lang, u.labelAr, u.labelEn)}×${u.factor}`)
                            .join(" · ");

                          return (
                            <tr
                              key={part.id}
                              onDoubleClick={() => handleStartInlineEdit(part)}
                              className="hover:bg-slate-50/70 dark:hover:bg-[#0e221c]/60 cursor-pointer"
                            >
                              <td className="py-3 px-3.5">
                                <div className="flex items-center gap-3">
                                  <PartSchematicSvg
                                    kind={part.schematic}
                                    customImageUrl={part.customImageUrl}
                                    className="w-11 h-9 rounded-md border border-slate-200 dark:border-[#214237] shrink-0"
                                  />
                                  <div>
                                    <p className="font-semibold text-slate-900 dark:text-emerald-50">
                                      {tr(lang, part.nameAr, part.nameEn)}
                                    </p>
                                    <p className="text-[11px] text-slate-500">
                                      {part.brand} · {labelCondition(lang, part.condition)}
                                      {unitsSummary ? ` · ${unitsSummary}` : ""}
                                    </p>
                                  </div>
                                </div>
                              </td>

                              <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                                <div className="font-semibold">{part.sku}</div>
                                <div className="text-[11px] text-slate-500">OEM {part.oemNumber}</div>
                              </td>

                              <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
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

                              <td className="py-3 px-3 text-end font-mono tabular-nums whitespace-nowrap">
                                <div>
                                  <span
                                    className={`font-bold ${isLowStock
                                      ? "text-amber-600 dark:text-amber-400"
                                      : "text-emerald-700 dark:text-emerald-400"
                                      }`}
                                  >
                                    {avail}
                                  </span>{" "}
                                  / {onHand}
                                </div>
                                {isEditing ? (
                                  <div className="mt-1 inline-flex items-center gap-1">
                                    <span className="text-[10px] text-slate-400">Min:</span>
                                    <input
                                      type="number"
                                      min={0}
                                      value={inlineMinReorder}
                                      onChange={(e) => setInlineMinReorder(e.target.value)}
                                      className="w-14 px-1.5 py-0.5 rounded border border-emerald-600 bg-white dark:bg-[#081511] text-end text-[11px]"
                                    />
                                  </div>
                                ) : (
                                  <div className="text-[10px] text-slate-400">
                                    {tr(lang, `حد الطلب: ${minReorder}`, `Min: ${minReorder}`)}
                                  </div>
                                )}
                              </td>

                              <td className="py-3 px-3 text-end font-mono tabular-nums whitespace-nowrap">
                                {isEditing ? (
                                  <div className="space-y-1">
                                    <input
                                      type="number"
                                      min={1}
                                      value={inlineRetail}
                                      onChange={(e) => setInlineRetail(e.target.value)}
                                      className="w-24 px-2 py-1 rounded border border-emerald-600 bg-white dark:bg-[#081511] text-end font-bold"
                                      title={tr(lang, "سعر التجزئة", "Retail Price")}
                                    />
                                    <input
                                      type="number"
                                      min={1}
                                      value={inlineWholesale}
                                      onChange={(e) => setInlineWholesale(e.target.value)}
                                      className="w-24 px-2 py-1 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] text-end text-[11px] block ms-auto"
                                      title={tr(lang, "سعر الجملة للورش", "Wholesale Price")}
                                    />
                                  </div>
                                ) : (
                                  <>
                                    <div className="font-bold text-slate-900 dark:text-emerald-50">
                                      {formatMoney(part.unitPrice, part.currency)}
                                    </div>
                                    <div className="text-[11px] text-slate-500">
                                      {tr(lang, "جملة:", "WS:")}{" "}
                                      {formatMoney(
                                        part.wholesalePrice ?? Math.round(part.unitPrice * 0.92),
                                        part.currency
                                      )}
                                    </div>
                                  </>
                                )}
                              </td>

                              <td className="py-3 px-3 text-end whitespace-nowrap">
                                {isEditing ? (
                                  <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                    <select
                                      value={inlinePublishStatus}
                                      onChange={(e) =>
                                        setInlinePublishStatus(
                                          e.target.value as "published" | "draft" | "hidden"
                                        )
                                      }
                                      className="px-2 py-1 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] text-[11px]"
                                    >
                                      <option value="published">{tr(lang, "منشور", "Published")}</option>
                                      <option value="draft">{tr(lang, "مسودة", "Draft")}</option>
                                      <option value="hidden">{tr(lang, "مخفي", "Hidden")}</option>
                                    </select>
                                    <label className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] text-[11px] cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={inlineStoreMkt}
                                        onChange={(e) => setInlineStoreMkt(e.target.checked)}
                                        className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                                      />
                                      <span>{tr(lang, "سوق المتجر", "Store Mkt")}</span>
                                    </label>
                                    <label className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#081511] text-[11px] cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={inlinePlatformMkt}
                                        onChange={(e) => setInlinePlatformMkt(e.target.checked)}
                                        className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                                      />
                                      <span>{tr(lang, "سوق المنصة", "Platform Mkt")}</span>
                                    </label>
                                    <button
                                      type="button"
                                      onClick={() => handleCommitInlineEdit(part.id)}
                                      className="px-2.5 py-1 rounded bg-emerald-600 text-white font-semibold"
                                    >
                                      {tr(lang, "حفظ", "Save")}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setInlineEditId(null)}
                                      className="px-2 py-1 rounded border border-slate-300 dark:border-[#214237]"
                                    >
                                      ×
                                    </button>
                                  </div>
                                ) : (
                                  <div className="inline-flex items-center gap-2">
                                    <span
                                      className={`text-[11px] font-semibold ${isPartInClientPortal(part)
                                        ? "text-emerald-700 dark:text-emerald-400"
                                        : pubStatus === "draft"
                                          ? "text-amber-600 dark:text-amber-400"
                                          : "text-slate-400"
                                        }`}
                                    >
                                      {isPartInClientPortal(part)
                                        ? tr(lang, "عملاء", "Portal")
                                        : pubStatus === "draft"
                                          ? tr(lang, "مسودة", "Draft")
                                          : tr(lang, "غير منشور للعملاء", "No Portal")}
                                      {isPartInStoreMarketplace(part) && (
                                        <span className="font-normal text-sky-700 dark:text-sky-400">
                                          {" "}
                                          · {tr(lang, "سوق المتجر", "Store Mkt")}
                                        </span>
                                      )}
                                      {isPartInPlatformMarketplace(part) && (
                                        <span className="font-normal text-slate-500 dark:text-slate-400">
                                          {" "}
                                          · {tr(lang, "سوق المنصة", "Platform Mkt")}
                                        </span>
                                      )}
                                    </span>
                                    {canCatalog && (
                                      <button
                                        type="button"
                                        onClick={() => handleStartInlineEdit(part)}
                                        className="px-2 py-1 rounded border border-slate-300 dark:border-[#214237] hover:border-emerald-600 text-[11px] font-semibold"
                                      >
                                        {tr(lang, "تحرير", "Edit")}
                                      </button>
                                    )}
                                  </div>
                                )}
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

                <WorkflowProcessStepper
                  lang={lang}
                  variant="o2c"
                  stages={o2cStepper.stages}
                  nextStepAr={o2cStepper.nextStepAr}
                  nextStepEn={o2cStepper.nextStepEn}
                  nextActionLabelAr={o2cStepper.nextActionLabelAr}
                  nextActionLabelEn={o2cStepper.nextActionLabelEn}
                  onNextAction={() => setSection(o2cStepper.nextSection)}
                  onSelectStage={(stageId) => {
                    if (stageId === "pick_pack" || stageId === "dispatch_pod") {
                      setSection("dispatch_pod");
                    } else if (stageId === "settlement") {
                      setSection("treasury_accounting");
                    } else {
                      setSection("sales_rfqs");
                    }
                  }}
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
                                  onClick={() =>
                                    setSelectedRequestForChat({
                                      refCode: ord.orderNumber,
                                      customerName: ord.customerName,
                                      subtitle: ord.items
                                        .map((i) => `${i.quantity}× ${i.sku}`)
                                        .join(" · "),
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-600/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:border-emerald-500 font-semibold whitespace-nowrap"
                                >
                                  <MessageSquare className="w-3 h-3" />
                                  <span>{tr(lang, "محادثة ومرفقات", "Request Chat")}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setInvoiceOrder(ord)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-[#214237] text-slate-700 dark:text-slate-200 hover:border-emerald-600 whitespace-nowrap"
                                >
                                  <Printer className="w-3 h-3" />
                                  <span>{tr(lang, "فاتورة", "Invoice")}</span>
                                </button>
                                <a
                                  href={buildOrderWhatsAppUrl({
                                    lang,
                                    store: activeStore,
                                    targetPhone: ord.customerPhone,
                                    order: ord,
                                  })}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 font-semibold whitespace-nowrap"
                                >
                                  <MessageCircle className="w-3 h-3" />
                                  <span>{tr(lang, "إرسال عبر واتساب", "Send via WhatsApp")}</span>
                                </a>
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

                          <div className="flex flex-wrap items-center gap-2">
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

                            <button
                              type="button"
                              onClick={() =>
                                setSelectedRequestForChat({
                                  refCode: rfq.rfqNumber,
                                  customerName: rfq.customerName,
                                  subtitle: `${rfq.partName} (×${rfq.quantity})${rfq.skuOrOem ? ` · OEM ${rfq.skuOrOem}` : ""
                                    }`,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-600/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:border-emerald-500 font-semibold whitespace-nowrap"
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                              <span>{tr(lang, "محادثة الطلب", "RFQ Chat")}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setPrintableRfq(rfq)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] text-slate-700 dark:text-slate-200 hover:border-emerald-600 font-semibold whitespace-nowrap"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>{tr(lang, "طباعة العرض", "Print Quote")}</span>
                            </button>

                            <a
                              href={buildQuoteWhatsAppUrl({
                                lang,
                                store: activeStore,
                                targetPhone: rfq.customerPhone,
                                rfq,
                              })}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 font-semibold whitespace-nowrap"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                              <span>{tr(lang, "إرسال عبر واتساب", "Send via WhatsApp")}</span>
                            </a>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* 3B. WORKSHOP CUSTOMERS & CLIENT PORTAL MONTHLY FOLDERS */}
            {section === "customers_portal" && (
              <CustomersAndPortalDeskView
                onPrintDocument={(doc) => {
                  setInvoiceOrder(null);
                  setPrintableRfq(null);
                  setCustomPrintDoc(doc);
                }}
              />
            )}

            {/* 4. INBOUND PROCUREMENT (Vendors -> PO -> GRN -> Vendor Bills) */}
            {section === "procurement" && (
              <Suspense fallback={<BilingualSuspenseFallback lang={lang} compact />}>
                <InboundProcurementView />
              </Suspense>
            )}

            {/* 5. FULL WAREHOUSE & INVENTORY CONTROL PANEL + VISUAL BULK IMPORT & 3 CHANNELS */}
            {section === "warehouses" && (
              <Suspense fallback={<BilingualSuspenseFallback lang={lang} compact />}>
                <WarehouseInventoryControlView
                  key={warehouseInitialTab}
                  activeWarehouseFilter={activeWarehouseFilter}
                  onChangeWarehouseFilter={setActiveWarehouseFilter}
                  initialTab={warehouseInitialTab}
                />
              </Suspense>
            )}

            {/* 6. OUTBOUND PICK/PACK/SPLIT & DISPATCH TRIPS (POD) */}
            {section === "dispatch_pod" && (
              <Suspense fallback={<BilingualSuspenseFallback lang={lang} compact />}>
                <OutboundDispatchPodView />
              </Suspense>
            )}

            {/* 6B. 6-GENERATION CHART OF ACCOUNTS & PARTNER SUB-LEDGERS (COA-6) */}
            {section === "coa6_ledger" && (
              <Coa6TreeView
                onDrilldownAccount={(code) => {
                  setCoaDrilldownTarget({ code, token: Date.now() });
                  setSection("treasury_accounting");
                }}
              />
            )}

            {/* 7. TREASURY WALLETS, SETTLEMENTS & LIVE FINANCIAL STATEMENTS */}
            {section === "treasury_accounting" && (
              <Suspense fallback={<BilingualSuspenseFallback lang={lang} compact />}>
                <TreasuryAndStatementsView
                  onOpenPrintableInvoice={setInvoiceOrder}
                  externalAccountDrilldown={coaDrilldownTarget}
                />
              </Suspense>
            )}

            {/* 7B. FIXED ASSETS (IAS 16) & LEASES (IFRS 16) */}
            {section === "fixed_assets_leases" && (
              <Suspense fallback={<BilingualSuspenseFallback lang={lang} compact />}>
                <FixedAssetsAndLeasesView />
              </Suspense>
            )}

            {/* 8. GOVERNANCE & APPROVALS */}
            {section === "governance" && (
              <div className="space-y-6">
                <RbacReadOnlyBanner permission="manage_governance" />

                <UnifiedApprovalsAndDraftsCenter
                  scope="store"
                  storeSlug={activeStore.slug}
                />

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

                {/* Live Store Control Panel: branding studio, team & permissions, rich profile */}
                <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 sm:p-6 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-slate-900 dark:text-emerald-50">
                        {tr(lang, "لوحة تحكم المتجر", "Store Control Panel")}
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {tr(
                          lang,
                          "هوية المتجر ونطاقه، فريق العمل وصلاحياته، وملفك الشخصي — تُحفظ مباشرة على الخادم وتنعكس على واجهة المتجر وبوابة العملاء.",
                          "Store branding & domain, team & permissions, and your profile — saved to the server and reflected on the storefront and client portal."
                        )}
                      </p>
                    </div>
                    <div className="inline-flex flex-wrap gap-1.5 text-xs font-semibold">
                      {([
                        ["branding", "هوية المتجر والنطاق", "Branding & Domain"],
                        ["team", "الفريق والصلاحيات", "Team & Permissions"],
                        ["profile", "ملفي الشخصي", "My Profile"],
                      ] as const).map(([id, ar, en]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setCpSection(id)}
                          className={`px-3 py-1.5 rounded-lg ${cpSection === id ? "bg-emerald-600 text-white" : "border border-slate-300 dark:border-[#214237]"}`}
                        >
                          {tr(lang, ar, en)}
                        </button>
                      ))}
                    </div>
                  </div>
                  {!meData ? (
                    <p className="rounded-lg border border-slate-200 dark:border-[#1c382f] p-4 text-xs text-slate-500">
                      {tr(lang, "سجّل الدخول بكلمة المرور لإدارة المتجر.", "Sign in with your password to manage the store.")}
                    </p>
                  ) : cpSection === "profile" ? (
                    <RichProfilePanel lang={lang} me={meData} onMeChange={(next) => setMeData(next)} getHeaders={getBearerHeaders} notify={notifyPanel} />
                  ) : !storeAuthority.canManage ? (
                    <p className="rounded-lg border border-slate-200 dark:border-[#1c382f] p-4 text-xs text-slate-500">
                      {tr(lang, "هذا القسم متاح لمالك المتجر أو مديره فقط.", "This section is available to the store owner or manager only.")}
                    </p>
                  ) : cpSection === "team" ? (
                    <StoreTeamPanel lang={lang} slug={profileStoreSlug} getHeaders={getBearerHeaders} isOwner={storeAuthority.isOwner} currentUserId={String(meData.user_id || "")} notify={notifyPanel} />
                  ) : (
                    <StoreBrandingStudio
                      lang={lang}
                      slug={profileStoreSlug}
                      getHeaders={getBearerHeaders}
                      isOwner={storeAuthority.isOwner}
                      notify={notifyPanel}
                      onSaved={applySavedBranding}
                      onThemePreview={(themeId, primaryHex, secondaryHex) => {
                        updateStoreBranding(profileStoreSlug, {
                          accentTheme: themeId,
                          primaryColor: primaryHex,
                          secondaryColor: secondaryHex,
                        });
                      }}
                    />
                  )}
                </section>

                {/* Dedicated Per-Store Multi-Color Identity Theme Studio (always reachable in Store Settings) */}
                <section className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 sm:p-6 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-slate-900 dark:text-white inline-flex items-center gap-2">
                        <Palette className="w-4 h-4 spmp-identity-text" />
                        <span>
                          {tr(
                            lang,
                            "سمات الهوية اللونية المتعددة للمتجر",
                            "Per-Store Multi-Color Identity Themes"
                          )}
                        </span>
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {tr(
                          lang,
                          "اختر الهوية اللونية الخاصة بهذا المتجر بشكل مستقل عن بوابة مدير المنصة وعن المتاجر الأخرى — تنعكس فوراً على لوحة المتجر وواجهة المتجر وبوابة العملاء.",
                          "Configure this store's dedicated color identity independently from the Super Admin Portal and other stores — reflected immediately across Store ERP, Storefront, and Client Portal."
                        )}
                      </p>
                    </div>
                    <div className="inline-flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span
                        className="w-3.5 h-3.5 rounded-full ring-1 ring-black/10 dark:ring-white/20 shrink-0"
                        style={{ backgroundColor: brandPrimaryColor }}
                      />
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {tr(
                          lang,
                          getIdentityThemeMeta(brandAccentTheme).labelAr,
                          getIdentityThemeMeta(brandAccentTheme).labelEn
                        )}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono" dir="ltr">
                        {activeStore.slug}
                      </span>
                    </div>
                  </div>

                  <IdentityThemeSelector
                    lang={lang}
                    value={brandAccentTheme}
                    disabled={!canSettings}
                    onChange={(t) =>
                      handleSelectStoreIdentityTheme(t.id, t.primaryHex, t.secondaryHex, true)
                    }
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 text-xs">
                    <div>
                      <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        {tr(lang, "درجة اللون الأساسي للمتجر", "Store Primary Hex")}
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          disabled={!canSettings}
                          aria-label="Store Primary Color"
                          value={
                            /^#[0-9a-f]{6}$/i.test(brandPrimaryColor) ? brandPrimaryColor : "#059669"
                          }
                          onChange={(e) => {
                            const hex = e.target.value;
                            const resolved = normalizeIdentityTheme(brandAccentTheme, "emerald", hex);
                            handleSelectStoreIdentityTheme(resolved, hex, brandSecondaryColor, false);
                          }}
                          className="h-9 w-11 rounded border border-slate-300 dark:border-slate-700 bg-transparent cursor-pointer disabled:opacity-50"
                        />
                        <input
                          type="text"
                          dir="ltr"
                          disabled={!canSettings}
                          value={brandPrimaryColor}
                          onChange={(e) => setBrandPrimaryColor(e.target.value)}
                          className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 disabled:opacity-50"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        {tr(lang, "درجة اللون الثانوي للمتجر", "Store Secondary Hex")}
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          disabled={!canSettings}
                          aria-label="Store Secondary Color"
                          value={
                            /^#[0-9a-f]{6}$/i.test(brandSecondaryColor)
                              ? brandSecondaryColor
                              : "#0f172a"
                          }
                          onChange={(e) => {
                            const hex = e.target.value;
                            handleSelectStoreIdentityTheme(
                              brandAccentTheme,
                              brandPrimaryColor,
                              hex,
                              false
                            );
                          }}
                          className="h-9 w-11 rounded border border-slate-300 dark:border-slate-700 bg-transparent cursor-pointer disabled:opacity-50"
                        />
                        <input
                          type="text"
                          dir="ltr"
                          disabled={!canSettings}
                          value={brandSecondaryColor}
                          onChange={(e) => setBrandSecondaryColor(e.target.value)}
                          className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 disabled:opacity-50"
                        />
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-900/50">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <StoreLogo
                          name={brandNameEn || activeStore.slug}
                          imageUrl={resolveStoreLogo(activeStore, workspaceBranding)}
                          className="w-9 h-9 shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="font-bold truncate text-slate-900 dark:text-white">
                            {tr(lang, brandNameAr, brandNameEn)}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {tr(lang, "معاينة زر الهوية النشط", "Active store CTA preview")}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={!canSettings}
                        onClick={() =>
                          handleSelectStoreIdentityTheme(
                            brandAccentTheme,
                            brandPrimaryColor,
                            brandSecondaryColor,
                            true
                          )
                        }
                        className="px-3 py-1.5 rounded-lg spmp-identity-btn font-bold whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        {tr(lang, "تثبيت السمة", "Apply Theme")}
                      </button>
                    </div>
                  </div>
                </section>

                {/* RBAC 6-Role Matrix & JSON Snapshot Backup/Restore */}
                <Suspense fallback={<BilingualSuspenseFallback lang={lang} compact />}>
                  <RbacAndBackupView />
                </Suspense>

                {/* Standalone PWA, Local IndexedDB, Offline Outbox Sync & Native .EXE / .APK Bundles */}
                <StandaloneOfflineAndNativeAppsHub
                  embedded
                  storeSlug={activeStore.slug}
                />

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
                          className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg spmp-identity-btn disabled:opacity-45 disabled:cursor-not-allowed font-semibold transition-colors"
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
        </WorkspaceLockProvider>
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
              {storeNotifications.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500">
                  {tr(lang, "لا توجد إشعارات لهذا المتجر.", "No notifications for this store.")}
                </p>
              ) : (
                storeNotifications.map((n) => (
                  <div
                    key={n.id}
                    onClick={() => {
                      if (!n.isRead) markStoreNotificationRead(activeStore.slug, n.id);
                    }}
                    className={`p-4 text-xs space-y-1 transition-colors ${!n.isRead
                      ? "bg-emerald-50/40 dark:bg-emerald-950/25 cursor-pointer hover:bg-emerald-50/80 dark:hover:bg-emerald-950/40"
                      : ""
                      }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold flex items-center gap-1.5">
                        {!n.isRead && <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />}
                        <span>{tr(lang, n.titleAr, n.titleEn)}</span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 shrink-0">
                        {formatDateDdMmYyyy(n.createdAt)}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">
                      {tr(lang, n.detailAr, n.detailEn)}
                    </p>
                  </div>
                ))
              )}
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
              <p className="text-[11px] text-slate-500">
                {tr(lang, "المتجر النشط:", "Active store:")} <span className="font-mono">{profileStoreSlug}</span>
                {storeAuthority.role && <> · {roleLabel(lang, storeAuthority.role)}</>}
              </p>
              <div className="flex flex-wrap gap-2 text-xs font-semibold">
                {([
                  ["session", "دخول / خروج", "Login / Logout"],
                  ["user_profile", "ملفي الشخصي", "My Profile"],
                  ["users_cp", "الفريق والصلاحيات", "Team & Permissions"],
                  ["store_profile", "هوية المتجر والنطاق", "Branding & Domain"],
                ] as const).map(([id, labelAr, labelEn]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setPanelTab(id);
                      setPanelError("");
                      if (id === "user_profile" || id === "users_cp") void loadWorkspaceAccount();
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
                <RichProfilePanel
                  lang={lang}
                  me={meData}
                  onMeChange={(next) => setMeData(next)}
                  getHeaders={getBearerHeaders}
                  notify={notifyPanel}
                />
              )}

              {panelTab === "users_cp" && (
                !meData ? (
                  <p className="rounded-xl border p-4 text-xs text-slate-500">{tr(lang, "سجّل الدخول لإدارة فريق المتجر.", "Sign in to manage the store team.")}</p>
                ) : storeAuthority.canManage ? (
                  <StoreTeamPanel
                    lang={lang}
                    slug={profileStoreSlug}
                    getHeaders={getBearerHeaders}
                    isOwner={storeAuthority.isOwner}
                    currentUserId={String(meData.user_id || "")}
                    notify={notifyPanel}
                  />
                ) : (
                  <p className="rounded-xl border p-4 text-xs text-slate-500">{tr(lang, "إدارة الفريق متاحة لمالك المتجر أو مديره فقط.", "Team management is available to the store owner or manager only.")}</p>
                )
              )}

              {panelTab === "store_profile" && (
                <StoreBrandingStudio
                  lang={lang}
                  slug={profileStoreSlug}
                  getHeaders={getBearerHeaders}
                  isOwner={storeAuthority.isOwner}
                  notify={notifyPanel}
                  onSaved={applySavedBranding}
                  onThemePreview={(themeId, primaryHex, secondaryHex) => {
                    updateStoreBranding(profileStoreSlug, {
                      accentTheme: themeId,
                      primaryColor: primaryHex,
                      secondaryColor: secondaryHex,
                    });
                  }}
                />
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
                  {tr(lang, "الشركة / المصنع / العلامة التجارية", "World Brand / Factory")}
                </label>
                <WorldBrandDropdown
                  lang={lang}
                  value={newBrand}
                  onChange={setNewBrand}
                  partsForCounts={storeParts}
                  verticalFilter={newVertical}
                  allowAllOption={false}
                  allowCustomInput
                  compact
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
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  <div className="col-span-2 sm:col-span-1">
                    <WorldBrandDropdown
                      lang={lang}
                      value={newMake}
                      onChange={setNewMake}
                      verticalFilter={newVertical}
                      allowAllOption={false}
                      allowCustomInput
                      compact
                    />
                  </div>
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
                <div className="flex items-center gap-2.5">
                  <PartSchematicSvg
                    kind={newSchematic}
                    customImageUrl={newCustomImg}
                    className="w-12 h-10 rounded-lg border border-slate-200 dark:border-[#214237] shrink-0 object-cover"
                  />
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImageFileUpload}
                    className="w-full text-xs text-slate-500 file:me-2 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:bg-emerald-600 file:text-white file:font-semibold"
                  />
                </div>
              </div>
              <div className="sm:col-span-2">
                <ItemMediaManager
                  storeSlug={activeStore.slug}
                  customImageUrl={newCustomImg}
                  mediaGallery={newMediaGallery}
                  shortVideoUrl={newShortVideoUrl}
                  videoPosterUrl={newVideoPosterUrl}
                  videoDurationSec={newVideoDurationSec}
                  onChange={(next) => {
                    setNewCustomImg(next.customImageUrl);
                    setNewMediaGallery(next.mediaGallery);
                    setNewShortVideoUrl(next.shortVideoUrl);
                    setNewVideoPosterUrl(next.videoPosterUrl);
                    setNewVideoDurationSec(next.videoDurationSec);
                  }}
                />
              </div>

              {/* Three Optional Isolated Publishing Choices */}
              <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] p-3.5 space-y-2.5">
                <p className="font-semibold text-slate-900 dark:text-emerald-50">
                  {tr(
                    lang,
                    "خيارات النشر المعزولة الثلاثة (اختيارية ومستقلة):",
                    "Three Optional Isolated Publishing Targets:"
                  )}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <label className="flex items-start gap-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#0b1b16] p-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={newPublishInClientPortal}
                      onChange={(e) => setNewPublishInClientPortal(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                    />
                    <span className="space-y-0.5">
                      <span className="block font-semibold text-slate-900 dark:text-emerald-50">
                        {tr(lang, "بوابة العملاء (اختياري)", "Client Portal (Optional)")}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(lang, "لورش وعملاء المتجر المسجلين", "Store B2B workshops")}
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#0b1b16] p-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={newPublishInStoreMkt}
                      onChange={(e) => setNewPublishInStoreMkt(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500 shrink-0"
                    />
                    <span className="space-y-0.5">
                      <span className="block font-semibold text-slate-900 dark:text-emerald-50">
                        {tr(lang, "سوق المتجر (اختياري)", "Store Marketplace (Optional)")}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(lang, "واجهة متجرك المعزولة فقط", "Your isolated store page")}
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#0b1b16] p-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={newPublishInPlatformMkt}
                      onChange={(e) => setNewPublishInPlatformMkt(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500 shrink-0"
                    />
                    <span className="space-y-0.5">
                      <span className="block font-semibold text-slate-900 dark:text-emerald-50">
                        {tr(lang, "سوق المنصة (اختياري)", "Platform Marketplace (Optional)")}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(lang, "السوق العام للمنصة الموحدة", "Unified cross-store market")}
                      </span>
                    </span>
                  </label>
                </div>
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
                  {tr(lang, "حفظ واعتماد القطعة", "Save Spare Part")}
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

      {/* Spare Part Request / Order / RFQ Live Multi-Modal Chat Modal for Store Staff */}
      {selectedRequestForChat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] overflow-hidden text-xs my-6">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1c382f] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono font-bold text-sm text-slate-900 dark:text-emerald-50 truncate">
                  {selectedRequestForChat.refCode} — {selectedRequestForChat.customerName}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {selectedRequestForChat.subtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRequestForChat(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3">
              <SpmpRichChatPanel
                lang={lang}
                kind="request"
                storeSlug={activeStore.slug}
                targetKey={selectedRequestForChat.refCode}
                titleAr={`محادثة العميل لطلب قطع الغيار (${selectedRequestForChat.refCode})`}
                titleEn={`Buyer / Client Spare Part Thread (${selectedRequestForChat.refCode})`}
                subtitleAr="دعم مباشر لملفات PDF وصور القطع وجداول Excel والتقاط الكاميرا"
                subtitleEn="Live sync with PDF datasheets, part photos, Excel lists, and camera capture"
                senderSide="store"
                senderName={String(
                  meData?.full_name || labelStaffRole(lang, activeStaffRole)
                )}
                senderRole={labelStaffRole(lang, activeStaffRole)}
                isInternalWorkspace
                messagesMaxHeightClass="max-h-96"
              />
            </div>
          </div>
        </div>
      )}

      {/* Ctrl+K Global Part / OEM / Order / COA-6 Command Search Modal */}
      {globalSearchOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/60 backdrop-blur-xs p-4 pt-14 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] shadow-xl overflow-hidden text-xs">
            <div className="p-3.5 border-b border-slate-200 dark:border-[#1c382f] flex items-center gap-2.5">
              <Search className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <input
                type="text"
                autoFocus
                value={globalSearchQuery}
                onChange={(e) => setGlobalSearchQuery(e.target.value)}
                placeholder={tr(
                  lang,
                  "ابحث فوراً برقم الصنف SKU أو OEM أو الفاتورة أو رمز الحساب 1121xx...",
                  "Jump to SKU, OEM, Order No., QR Verify Code, or COA-6 Account..."
                )}
                className="flex-1 bg-transparent outline-none text-slate-900 dark:text-white"
              />
              <button
                type="button"
                onClick={() => setGlobalSearchOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-4 max-h-[65vh] overflow-y-auto">
              <div>
                <p className="text-[11px] font-bold text-slate-500 mb-1.5">
                  {tr(lang, "الأصناف وأرقام OEM المطابقة", "Matching Catalog SKUs & OEMs")}
                </p>
                <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-lg">
                  {globalSearchResults.parts.length === 0 ? (
                    <p className="p-2.5 text-slate-500">
                      {tr(lang, "لا توجد أصناف مطابقة.", "No matching parts.")}
                    </p>
                  ) : (
                    globalSearchResults.parts.map((pt) => (
                      <button
                        key={pt.id}
                        type="button"
                        onClick={() => {
                          setSection("catalog");
                          setCatalogSearch(pt.sku);
                          setGlobalSearchOpen(false);
                        }}
                        className="w-full p-2.5 flex items-center justify-between text-start hover:bg-slate-50 dark:hover:bg-[#0e221c]"
                      >
                        <span>
                          <strong className="font-mono">{pt.sku}</strong> · OEM {pt.oemNumber} —{" "}
                          {tr(lang, pt.nameAr, pt.nameEn)}
                        </span>
                        <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                          {formatMoney(pt.unitPrice, pt.currency)}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>

              <div>
                <p className="text-[11px] font-bold text-slate-500 mb-1.5">
                  {tr(lang, "الفواتير وطلبات العملاء", "Matching Sales Orders & Invoices")}
                </p>
                <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-lg">
                  {globalSearchResults.orders.length === 0 ? (
                    <p className="p-2.5 text-slate-500">
                      {tr(lang, "لا توجد فواتير مطابقة.", "No matching orders.")}
                    </p>
                  ) : (
                    globalSearchResults.orders.map((ord) => (
                      <button
                        key={ord.id}
                        type="button"
                        onClick={() => {
                          setSection("sales_rfqs");
                          setInvoiceOrder(ord);
                          setGlobalSearchOpen(false);
                        }}
                        className="w-full p-2.5 flex items-center justify-between text-start hover:bg-slate-50 dark:hover:bg-[#0e221c]"
                      >
                        <span>
                          <strong className="font-mono">{ord.orderNumber}</strong> —{" "}
                          {ord.customerName}
                        </span>
                        <span className="font-mono font-bold">
                          {formatMoney(ord.totalAmount, ord.currency)}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>

              <div>
                <p className="text-[11px] font-bold text-slate-500 mb-1.5">
                  {tr(lang, "شجرة الحسابات (COA-6)", "Matching COA-6 Accounts")}
                </p>
                <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border border-slate-200 dark:border-[#1c382f] rounded-lg">
                  {globalSearchResults.coa.map((node) => (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => {
                        setSection("coa6_ledger");
                        setGlobalSearchOpen(false);
                      }}
                      className="w-full p-2.5 flex items-center justify-between text-start hover:bg-slate-50 dark:hover:bg-[#0e221c]"
                    >
                      <span>
                        <strong className="font-mono">{node.code}</strong> —{" "}
                        {tr(lang, node.nameAr, node.nameEn)}
                      </span>
                      <span className="font-mono text-slate-500">G{node.generation}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* + Quick Direct GRN Receipt Modal */}
      {directGrnOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "قيد استلام بضاعة وارد سريع (Direct GRN -> مخزون + ذمم موردين)",
                  "Quick Direct GRN Receipt (Inventory + Vendor AP)"
                )}
              </h3>
              <button
                type="button"
                onClick={() => setDirectGrnOpen(false)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleDirectGrnSubmit} className="space-y-3">
              <UniversalFormOpsBar
                compact
                enableDraftsAndApprovals
                scope="store"
                storeSlug={activeStore.slug}
                module="procurement"
                formKey={`direct_grn_${activeStore.slug}`}
                titleAr="قيد استلام بضاعة وترحيل مخزون وذمم موردين (GRN -> GL)"
                titleEn="Direct GRN Receipt & Inventory/AP Ledger Posting"
              />
              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المورد *", "Vendor *")}
                </label>
                <select
                  value={grnVendorId || storeVendors[0]?.id || ""}
                  onChange={(e) => setGrnVendorId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  {storeVendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.code} — {tr(lang, v.nameAr, v.nameEn)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "المستودع المستلم *", "Receiving Warehouse *")}
                </label>
                <select
                  value={grnWhId || storeWarehouses[0]?.id || ""}
                  onChange={(e) => setGrnWhId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  {storeWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {tr(lang, w.nameAr, w.nameEn)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "الصنف *", "Part SKU *")}
                </label>
                <select
                  value={grnPartId || storeParts[0]?.id || ""}
                  onChange={(e) => setGrnPartId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                >
                  {storeParts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.sku} — {tr(lang, p.nameAr, p.nameEn)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "الوحدة", "Unit")}
                  </label>
                  <select
                    value={grnUnitCode}
                    onChange={(e) => setGrnUnitCode(e.target.value as PackagingUnitCode)}
                    className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  >
                    <option value="piece">{tr(lang, "حبة", "Piece")}</option>
                    <option value="set">{tr(lang, "طقم", "Set")}</option>
                    <option value="box">{tr(lang, "كرتون", "Box")}</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "الكمية *", "Qty *")}
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={grnQty}
                    onChange={(e) => setGrnQty(Number(e.target.value))}
                    className="w-full px-2.5 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">
                    {tr(lang, "تكلفة الوحدة *", "Unit Cost *")}
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={grnUnitCost}
                    onChange={(e) => setGrnUnitCost(e.target.value)}
                    className="w-full px-2.5 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {tr(lang, "رقم فاتورة المورد / المرجع", "Supplier Invoice Reference")}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={grnInvoiceRef}
                  onChange={(e) => setGrnInvoiceRef(e.target.value)}
                  className="w-full px-3 py-2 font-mono rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDirectGrnOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                >
                  {tr(lang, "إلغاء", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                >
                  {tr(lang, "ترحيل الاستلام والقيد المحاسبي", "Post Direct GRN & GL")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk CSV Catalog Import Modal */}
      {csvImportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#0b1b16] border border-slate-200 dark:border-[#1c382f] p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                {tr(
                  lang,
                  "استيراد أصناف بالجملة (CSV / Excel Rows)",
                  "Bulk Import Catalog SKUs from CSV"
                )}
              </h3>
              <button
                type="button"
                onClick={() => setCsvImportOpen(false)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleBulkCsvSubmit} className="space-y-3">
              <p className="text-slate-500 font-mono text-[11px]">
                sku,oemNumber,nameAr,nameEn,brand,unitPrice,wholesalePrice,initialOnHand
              </p>
              <textarea
                rows={6}
                required
                dir="ltr"
                value={csvRawText}
                onChange={(e) => setCsvRawText(e.target.value)}
                placeholder="SAN-TOY-771,04465-0K380,تيل فرامل أمامي هايلكس,Hilux Brake Pad Set,Toyota,28500,26000,24"
                className="w-full p-3 font-mono text-[11px] rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c]"
              />
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={handleDownloadCsvTemplate}
                  className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline"
                >
                  {tr(lang, "تنزيل قالب CSV الجاهز", "Download CSV Template")}
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setCsvImportOpen(false)}
                    className="px-4 py-2 rounded-lg border border-slate-300 dark:border-[#214237]"
                  >
                    {tr(lang, "إلغاء", "Cancel")}
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                  >
                    {tr(lang, "استيراد وتحديث المخزون", "Import SKUs")}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Branded Commercial Invoice / Price Quote / Customer Statement Print Modal */}
      <BrandedPrintModal
        lang={lang}
        store={activeStore}
        branding={workspaceBranding}
        document={
          customPrintDoc
            ? customPrintDoc
            : invoiceOrder
              ? { kind: "order", order: invoiceOrder }
              : printableRfq
                ? { kind: "quote", rfq: printableRfq }
                : null
        }
        whatsappHref={
          customPrintDoc?.kind === "order"
            ? buildOrderWhatsAppUrl({
              lang,
              store: activeStore,
              targetPhone: customPrintDoc.order.customerPhone,
              order: customPrintDoc.order,
            })
            : customPrintDoc?.kind === "statement"
              ? buildWhatsAppHref(
                customPrintDoc.client.phone,
                tr(
                  lang,
                  `كشف حساب العميل (${customPrintDoc.client.nameAr}) — الرصيد المستحق: ${formatMoney(customPrintDoc.statement.balanceDue, customPrintDoc.client.currency)}`,
                  `Account Statement (${customPrintDoc.client.nameEn}) — Balance Due: ${formatMoney(customPrintDoc.statement.balanceDue, customPrintDoc.client.currency)}`
                )
              )
              : invoiceOrder
                ? buildOrderWhatsAppUrl({
                  lang,
                  store: activeStore,
                  targetPhone: invoiceOrder.customerPhone,
                  order: invoiceOrder,
                })
                : printableRfq
                  ? buildQuoteWhatsAppUrl({
                    lang,
                    store: activeStore,
                    targetPhone: printableRfq.customerPhone,
                    rfq: printableRfq,
                  })
                  : "https://wa.me/"
        }
        onClose={() => {
          setInvoiceOrder(null);
          setPrintableRfq(null);
          setCustomPrintDoc(null);
        }}
      />
      <ProcessingModal
        open={swProcModal.open}
        status={swProcModal.status}
        title={swProcModal.title}
        message={swProcModal.message}
        actionHint={tr(
          lang,
          "راجع البيانات المدخلة أو الصلاحيات ثم أعد المحاولة.",
          "Check your submitted fields or permissions and try again."
        )}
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
