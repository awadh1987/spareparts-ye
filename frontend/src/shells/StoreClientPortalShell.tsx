import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileUp,
  Globe,
  History,
  KeyRound,
  LogIn,
  LogOut,
  MapPin,
  MessageCircle,
  MessageSquare,
  Moon,
  Package,
  Paperclip,
  Plus,
  PlusCircle,
  Printer,
  Search,
  Send,
  ShieldCheck,
  ShoppingBag,
  Star,
  Store,
  Sun,
  Trash2,
  Truck,
  User,
  UserCheck,
  UserPlus,
  Wrench,
} from "lucide-react";
import { StoreLogo } from "../components/BrandImages.tsx";
import { NotificationCenterBell, type NotificationFeedItem } from "../components/NotificationCenterBell.tsx";
import { asAppNotification } from "../api/liveState.ts";
import {
  BrandedPrintModal,
  type BrandedPrintDocument,
} from "../components/BrandedPrintModal.tsx";
import { CartDrawer, OrderStatusLookupModal } from "../components/CartDrawerAndOrderCheck.tsx";
import { QuickPartRfqDrawer } from "../components/QuickPartRfqDrawer.tsx";
import { PartSchematicSvg } from "../components/PartSchematicSvg.tsx";
import { ImageLightbox, partPublicMedia } from "../components/catalog/CatalogViewKit.tsx";
import { formatPartDuration } from "../components/catalog/ItemMediaManager.tsx";
import { SpmpGoogleMapsHub } from "../components/SpmpGoogleMapsHub.tsx";
import { SpmpRichChatPanel } from "../components/SpmpRichChatPanel.tsx";
import { HeaderStandaloneAndThemeControls } from "../components/UniversalOperationsKit.tsx";
import { WorldBrandDropdown } from "../components/WorldBrandDropdown.tsx";
import { isDemoDataEnabled } from "../data/mockSpmpData.ts";
import { partMatchesWorldBrand } from "../data/worldBrandsCatalog.ts";
import {
  useSpmp,
  type WorkshopPortalOrderLineInput,
} from "../context/SpmpContext.tsx";
import type {
  Currency,
  PackagingUnitCode,
  PartRecord,
  PartVertical,
  PaymentMethod,
  SchematicKind,
  WorkshopFleetAsset,
} from "../types/spmp.ts";
import {
  formatDateDdMmYyyy,
  formatMoney,
  labelCondition,
  labelOrderStatus,
  labelPaymentMethod,
  labelTripStatus,
  labelVertical,
  normalizePartCode,
  tr,
} from "../utils/formatters.ts";
import {
  resolveStoreDisplayName,
  resolveStoreLogo,
  StoreBrandBanner,
  useStoreBranding,
} from "../utils/storeBranding.tsx";
import {
  buildOrderWhatsAppUrl,
  buildPartWhatsAppUrl,
  buildQuoteWhatsAppUrl,
  buildReceiptWhatsAppUrl,
  buildStorePublicOrigin,
  buildWhatsAppHref,
} from "../utils/whatsappShare.ts";

type GuestTopTab = "auth" | "published_catalog";
type GuestAuthSubTab = "login" | "register" | "forgot";
type ClientPortalTabId =
  | "catalog"
  | "new_order"
  | "orders"
  | "threads"
  | "statement"
  | "payments"
  | "profile"
  | "delivery_map";

interface DraftOrderLine {
  key: string;
  partId: string;
  customPartName: string;
  customOemOrSpec: string;
  unitCode: PackagingUnitCode;
  quantity: number;
  note: string;
}

function getPartUnitOptions(part: PartRecord) {
  if (part.unitOptions && part.unitOptions.length > 0) {
    return part.unitOptions;
  }
  const pack = Math.max(2, part.packSize || 4);
  const wholesale = part.wholesalePrice || Math.round(part.unitPrice * 0.9 * 100) / 100;
  return [
    {
      code: "piece" as PackagingUnitCode,
      labelAr: part.unitLabelAr || "حبة / قطعة",
      labelEn: part.unitLabelEn || "Piece",
      factor: 1,
      unitPrice: part.unitPrice,
    },
    {
      code: "set" as PackagingUnitCode,
      labelAr: `طقم (${pack})`,
      labelEn: `Set (${pack})`,
      factor: pack,
      unitPrice: Math.round(wholesale * pack * 100) / 100,
    },
    {
      code: "box" as PackagingUnitCode,
      labelAr: `كرتون جملة (${pack * 3})`,
      labelEn: `Box (${pack * 3})`,
      factor: pack * 3,
      unitPrice: Math.round(part.unitPrice * 0.85 * pack * 3 * 100) / 100,
    },
  ];
}

export const StoreClientPortalShell: React.FC = () => {
  const portalWorkflows = useClientPortalWorkflows();
  const {
    state,
    lang,
    setLang,
    theme,
    setTheme,
    activeStore,
    navigateTo,
    cart,
    setCartDrawerOpen,
    addToCart,
    getPartStockTotals,
    submitRfq,
    sendOrderMessage,
    submitPaymentProof,
    getActiveWorkshopClient,
    loginWorkshopClient,
    loginWorkshopClientDemo,
    logoutWorkshopClient,
    registerWorkshopClient,
    updateWorkshopClient,
    toggleClientRepeatPart,
    computeClientStatement,
    placeWorkshopPortalOrder,
    showToast,
  } = useSpmp();

  const activeClient = getActiveWorkshopClient(activeStore.slug);
  const storeBranding = useStoreBranding(activeStore?.slug || "");
  const storeLogoUrl = resolveStoreLogo(activeStore, storeBranding);
  const storeWaPhone =
    storeBranding.whatsapp || activeStore.whatsapp || storeBranding.phone || activeStore.phone;
  const portalPublicUrl = buildStorePublicOrigin(activeStore.slug, "portal");

  const [guestTopTab, setGuestTopTab] = useState<GuestTopTab>("auth");
  const [guestAuthTab, setGuestAuthTab] = useState<GuestAuthSubTab>("login");
  const [portalTab, setPortalTab] = useState<ClientPortalTabId>("new_order");
  const [printDoc, setPrintDoc] = useState<BrandedPrintDocument | null>(null);
  const [quickRfqOpen, setQuickRfqOpen] = useState<boolean>(false);
  const [orderCheckOpen, setOrderCheckOpen] = useState<boolean>(false);
  const [portalToken, setPortalToken] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      return sessionStorage.getItem(`spmp_portal_token:${activeStore.slug}`);
    } catch {
      return null;
    }
  });
  const [portalNotifications, setPortalNotifications] = useState<NotificationFeedItem[]>([]);
  const [portalUnreadCount, setPortalUnreadCount] = useState<number>(0);
  const [portalSessionVerified, setPortalSessionVerified] = useState<boolean>(false);
  const [loginSubmitting, setLoginSubmitting] = useState<boolean>(false);
  const [regSubmitting, setRegSubmitting] = useState<boolean>(false);
  const loginInFlightRef = React.useRef<boolean>(false);
  const regInFlightRef = React.useRef<boolean>(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setPortalSessionVerified(false);
    try {
      setPortalToken(sessionStorage.getItem(`spmp_portal_token:${activeStore.slug}`));
    } catch {
      setPortalToken(null);
    }
  }, [activeStore.slug]);

  useEffect(() => {
    let active = true;
    const slug = activeStore?.slug;
    if (!slug || !portalToken) {
      setPortalSessionVerified(false);
      return;
    }

    const hydratePortalSession = async () => {
      try {
        const res = await fetch("/api/v1/portal/me", {
          headers: {
            Authorization: `Bearer ${portalToken}`,
            "X-Tenant-Slug": slug,
          },
        });
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!active) return;

        if (!res.ok || !data || data.authenticated !== true || !data.client || typeof data.client !== "object") {
          try {
            sessionStorage.removeItem(`spmp_portal_token:${slug}`);
          } catch {
            // ignore
          }
          setPortalToken(null);
          setPortalSessionVerified(false);
          setPortalNotifications([]);
          setPortalUnreadCount(0);
          return;
        }

        const c = data.client as Record<string, unknown>;
        setPortalSessionVerified(true);
        const remoteId = typeof c.id === "string" ? c.id : "";
        if (!activeClient || (remoteId && activeClient.id !== remoteId)) {
          registerWorkshopClient({
            storeSlug: slug,
            nameAr: String(c.workshop_name || ""),
            nameEn: String(c.workshop_name || ""),
            contactPerson: String(c.contact_name || c.workshop_name || ""),
            phone: String(c.phone || ""),
            email: typeof c.email === "string" ? c.email : undefined,
            cityAr: activeStore.cityAr || "",
            pinCode: "••••",
            creditLimit: Number(c.credit_limit || 0),
            autoActivate: String(c.status || "ACTIVE").toUpperCase() === "ACTIVE",
            skipServerPersist: true,
            silent: true,
            remoteId,
            remoteCode: typeof c.client_code === "string" ? c.client_code : undefined,
            remoteCoaCode: typeof c.coa_account_code === "string" ? c.coa_account_code : undefined,
          });
        }
      } catch {
        // Ignore transient offline error during portal session probe
      }
    };

    void hydratePortalSession();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStore.slug, portalToken]);

  const loadPortalNotifications = useCallback(async () => {
    if (!activeStore?.slug || !portalToken || !portalSessionVerified) return;
    const hdrs: Record<string, string> = {
      Authorization: `Bearer ${portalToken}`,
      "X-Tenant-Slug": activeStore.slug,
    };
    try {
      const [listRes, countRes] = await Promise.all([
        fetch("/api/v1/portal/notifications?limit=30", { headers: hdrs }),
        fetch("/api/v1/portal/notifications/unread-count", { headers: hdrs }),
      ]);
      if (listRes.ok) {
        const rows = await listRes.json().catch(() => null);
        if (Array.isArray(rows)) {
          setPortalNotifications(
            rows.map((r) => {
              const item = asAppNotification(r as Record<string, unknown>, activeStore.slug);
              return {
                id: item.id,
                category: item.category,
                severity: item.severity || "info",
                titleAr: item.titleAr,
                titleEn: item.titleEn,
                bodyAr: item.detailAr,
                bodyEn: item.detailEn,
                targetRoute: item.targetRoute,
                entityType: item.entityType,
                entityId: item.entityId,
                isRead: item.isRead,
                createdAt: item.createdAt,
              };
            })
          );
        }
      }
      if (countRes.ok) {
        const cnt = await countRes.json().catch(() => null);
        if (cnt && typeof cnt.unread_count === "number") {
          setPortalUnreadCount(cnt.unread_count);
        }
      }
    } catch {
      // Keep cached portal alerts when offline
    }
  }, [activeStore.slug, portalToken, portalSessionVerified]);

  useEffect(() => {
    void loadPortalNotifications();
  }, [loadPortalNotifications]);

  const handleMarkPortalNotificationRead = async (id: string) => {
    if (!activeStore?.slug || !portalToken) return;
    try {
      const res = await fetch(
        `/api/v1/portal/notifications/${encodeURIComponent(id)}/read`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${portalToken}`,
            "X-Tenant-Slug": activeStore.slug,
          },
        }
      );
      if (!res.ok) return;
      setPortalNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
      );
      setPortalUnreadCount((prev) => Math.max(0, prev - 1));
    } catch {
      // ignore
    }
  };

  const handleMarkAllPortalNotificationsRead = async () => {
    if (!activeStore?.slug || !portalToken) return;
    try {
      const res = await fetch("/api/v1/portal/notifications/read-all", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${portalToken}`,
          "X-Tenant-Slug": activeStore.slug,
        },
      });
      if (!res.ok) return;
      setPortalNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setPortalUnreadCount(0);
    } catch {
      // ignore
    }
  };

  // Consume deep-link target tab from IsolatedStoreHubShell
  useEffect(() => {
    try {
      const target = sessionStorage.getItem("spmp_portal_tab");
      if (!target) return;
      sessionStorage.removeItem("spmp_portal_tab");
      if (target === "login") {
        setGuestTopTab("auth");
        setGuestAuthTab("login");
      } else if (target === "register") {
        setGuestTopTab("auth");
        setGuestAuthTab("register");
      } else if (target === "catalog") {
        if (activeClient) setPortalTab("catalog");
        else setGuestTopTab("published_catalog");
      } else if (
        [
          "new_order",
          "orders",
          "threads",
          "statement",
          "payments",
          "profile",
          "delivery_map",
        ].includes(target)
      ) {
        setPortalTab(target as ClientPortalTabId);
      }
    } catch {
      // ignore storage restrictions
    }
  }, [activeClient, activeStore.slug]);

  // Guest Login & Registration State
  const [loginId, setLoginId] = useState("");
  const [loginPin, setLoginPin] = useState("");
  const [authError, setAuthError] = useState("");

  const [regNameAr, setRegNameAr] = useState("");
  const [regContact, setRegContact] = useState("");
  const [regPhone, setRegPhone] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regCity, setRegCity] = useState(activeStore.cityAr);
  const [regTaxCr, setRegTaxCr] = useState("");
  const [regPin, setRegPin] = useState("");

  // Catalog Filter & Multi-Unit Selection State
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogVertical, setCatalogVertical] = useState<"all" | PartVertical>("all");
  const [catalogBrandFilter, setCatalogBrandFilter] = useState<string>("all");
  const [activeFleetFilterId, setActiveFleetFilterId] = useState<string>("");
  const [selectedUnitByPart, setSelectedUnitByPart] = useState<Record<string, PackagingUnitCode>>(
    {}
  );
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({});

  // Store-scoped collections (strictly redacting internal unitCost from client UI)
  const storeClients = useMemo(
    () => state.workshopClients.filter((c) => c.storeSlug === activeStore.slug),
    [state.workshopClients, activeStore.slug]
  );
  const storeWarehouses = useMemo(
    () => state.warehouses.filter((w) => w.storeSlug === activeStore.slug && w.isActive),
    [state.warehouses, activeStore.slug]
  );

  const publishedStoreParts = useMemo(
    () =>
      state.parts.filter((p) => {
        if (p.storeSlug !== activeStore.slug) return false;
        if (p.publishInClientPortal !== undefined) return p.publishInClientPortal;
        return (
          p.isPublished &&
          p.portalPublishStatus !== "hidden" &&
          p.portalPublishStatus !== "draft"
        );
      }),
    [state.parts, activeStore.slug]
  );

  const filteredParts = useMemo(() => {
    const raw = catalogSearch.trim().toLowerCase();
    const norm = normalizePartCode(catalogSearch);
    const fleetAsset = activeClient?.fleetAssets.find((a) => a.id === activeFleetFilterId);

    return publishedStoreParts
      .filter((p) => (catalogVertical === "all" ? true : p.vertical === catalogVertical))
      .filter((p) => (catalogBrandFilter === "all" ? true : partMatchesWorldBrand(p, catalogBrandFilter)))
      .filter((p) => {
        if (!fleetAsset) return true;
        const makeLower = (fleetAsset.makeModel || fleetAsset.label || "").toLowerCase();
        const kvaMatch =
          fleetAsset.kvaRating &&
          p.kvaMin !== undefined &&
          p.kvaMax !== undefined &&
          fleetAsset.kvaRating >= p.kvaMin &&
          fleetAsset.kvaRating <= p.kvaMax;
        const fitMatch = p.fitments.some(
          (f) =>
            makeLower.includes(f.make.toLowerCase()) ||
            makeLower.includes(f.model.toLowerCase()) ||
            f.make.toLowerCase().includes(makeLower)
        );
        return Boolean(kvaMatch || fitMatch);
      })
      .filter((p) => {
        if (!raw) return true;
        const textHit =
          p.nameAr.toLowerCase().includes(raw) ||
          p.nameEn.toLowerCase().includes(raw) ||
          p.brand.toLowerCase().includes(raw) ||
          p.fitments.some(
            (f) =>
              f.make.toLowerCase().includes(raw) ||
              f.model.toLowerCase().includes(raw) ||
              f.specNote.toLowerCase().includes(raw) ||
              (f.kvaRating && String(f.kvaRating).includes(raw))
          );
        const codeHit =
          norm.length > 0 &&
          (normalizePartCode(p.sku).includes(norm) ||
            normalizePartCode(p.oemNumber).includes(norm) ||
            p.interchangeNumbers.some((ic) => normalizePartCode(ic).includes(norm)));
        return textHit || codeHit;
      });
  }, [
    publishedStoreParts,
    catalogVertical,
    catalogBrandFilter,
    catalogSearch,
    activeClient,
    activeFleetFilterId,
  ]);

  // Tab 2: Commercial / Spare Parts Order Builder (Reference Image 6)
  const [orderMode, setOrderMode] = useState<"catalog" | "custom_rfq">("catalog");
  const [orderVertical, setOrderVertical] = useState<PartVertical>(activeStore.primaryVertical);
  const [orderWarehouseId, setOrderWarehouseId] = useState<string>(
    storeWarehouses[0]?.id || "wh-san-01"
  );
  const [deliveryMode, setDeliveryMode] = useState<"pickup" | "delivery">("pickup");
  const [preferredWindow, setPreferredWindow] = useState("");
  const [orderNotes, setOrderNotes] = useState("");
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [portalLightboxPart, setPortalLightboxPart] = useState<PartRecord | null>(null);
  const [draftLines, setDraftLines] = useState<DraftOrderLine[]>(() => {
    const firstPart = publishedStoreParts[0];
    return [
      {
        key: "line-init-1",
        partId: firstPart?.id || "",
        customPartName: "",
        customOemOrSpec: "",
        unitCode: "piece",
        quantity: 1,
        note: "",
      },
    ];
  });

  useEffect(() => {
    if (storeWarehouses[0] && !storeWarehouses.some((w) => w.id === orderWarehouseId)) {
      setOrderWarehouseId(storeWarehouses[0].id);
    }
  }, [storeWarehouses, orderWarehouseId]);

  // Client-scoped or store-scoped orders, RFQs, and payment proofs
  const clientOrders = useMemo(() => {
    const allStoreOrders = state.orders.filter((o) => o.storeSlug === activeStore.slug);
    if (!activeClient) return allStoreOrders;
    const matched = allStoreOrders.filter(
      (o) =>
        o.customerAccountId === activeClient.id ||
        o.customerName.includes(activeClient.nameAr) ||
        o.customerPhone.replace(/\D/g, "") === activeClient.phone.replace(/\D/g, "")
    );
    return matched.length > 0 ? matched : allStoreOrders;
  }, [state.orders, activeStore.slug, activeClient]);

  const [selectedOrderId, setSelectedOrderId] = useState<string>("");
  const [selectedRequestChatRef, setSelectedRequestChatRef] = useState<string>("");
  const activeOrder = useMemo(
    () => clientOrders.find((o) => o.id === selectedOrderId) || clientOrders[0] || null,
    [clientOrders, selectedOrderId]
  );

  const storeRfqs = useMemo(
    () => state.rfqs.filter((r) => r.storeSlug === activeStore.slug),
    [state.rfqs, activeStore.slug]
  );

  const availableChatRequests = useMemo(() => {
    const items: Array<{ refCode: string; label: string; subtitle: string }> = [];
    for (const o of clientOrders) {
      items.push({
        refCode: o.orderNumber,
        label: `${o.orderNumber} — ${labelOrderStatus(lang, o.status)}`,
        subtitle: o.items.map((i) => `${i.quantity}× ${tr(lang, i.nameAr, i.nameEn)}`).join(" · "),
      });
    }
    for (const r of storeRfqs) {
      items.push({
        refCode: r.rfqNumber,
        label: `${r.rfqNumber} — ${r.partName}`,
        subtitle: `RFQ · ×${r.quantity}${r.skuOrOem ? ` · OEM ${r.skuOrOem}` : ""}`,
      });
    }
    return items;
  }, [clientOrders, storeRfqs, lang]);

  const activeChatRequest = useMemo(() => {
    if (selectedRequestChatRef) {
      const hit = availableChatRequests.find((x) => x.refCode === selectedRequestChatRef);
      if (hit) return hit;
    }
    if (activeOrder) {
      return (
        availableChatRequests.find((x) => x.refCode === activeOrder.orderNumber) ||
        availableChatRequests[0] ||
        null
      );
    }
    return availableChatRequests[0] || null;
  }, [availableChatRequests, selectedRequestChatRef, activeOrder]);

  const clientProofs = useMemo(() => {
    const all = state.paymentProofs.filter(
      (p) => p.storeSlug === activeStore.slug && p.scope === "buyer_order"
    );
    if (!activeClient) return all;
    const matched = all.filter(
      (p) =>
        p.customerAccountId === activeClient.id || p.payerName.includes(activeClient.nameAr)
    );
    return matched.length > 0 ? matched : all;
  }, [state.paymentProofs, activeStore.slug, activeClient]);

  const statement = useMemo(
    () => (activeClient ? computeClientStatement(activeClient.id) : null),
    [activeClient, computeClientStatement]
  );

  // Thread & RFQ state
  const [chatMessage, setChatMessage] = useState("");
  const [attachDiagram, setAttachDiagram] = useState(false);
  const [diagramKind, setDiagramKind] = useState<SchematicKind>("diesel_injector");

  const [rfqPartName, setRfqPartName] = useState("");
  const [rfqSkuOem, setRfqSkuOem] = useState("");
  const [rfqKva, setRfqKva] = useState("");
  const [rfqVinNotes, setRfqVinNotes] = useState("");
  const [rfqQty, setRfqQty] = useState(1);

  // Payment Proof state
  const [payOrderNum, setPayOrderNum] = useState("");
  const [payMethod, setPayMethod] = useState<PaymentMethod>("kuraimi");
  const [payAmount, setPayAmount] = useState("");
  const [payCurrency, setPayCurrency] = useState<Currency>(activeStore.defaultCurrency);
  const [payRef, setPayRef] = useState("");
  const [payNotes, setPayNotes] = useState("");

  // Fleet asset form state (Profile tab)
  const [assetLabel, setAssetLabel] = useState("");
  const [assetMakeModel, setAssetMakeModel] = useState("");
  const [assetYear, setAssetYear] = useState("2022");
  const [assetVinOrSerial, setAssetVinOrSerial] = useState("");
  const [assetKva, setAssetKva] = useState("");

  const storeCartCount = useMemo(
    () =>
      cart
        .filter((c) => c.storeSlug === activeStore.slug)
        .reduce((acc, item) => acc + item.quantity, 0),
    [cart, activeStore.slug]
  );

  // Handlers
  const handleClientLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginInFlightRef.current || loginSubmitting) return;
    setAuthError("");
    const ident = loginId.trim();
    const pin = loginPin.trim();
    if (!ident || !pin) {
      setAuthError(
        tr(lang, "أدخل رقم الجوال أو البريد الإلكتروني مع رمز PIN.", "Enter mobile/email and PIN.")
      );
      return;
    }

    loginInFlightRef.current = true;
    setLoginSubmitting(true);
    try {
      const res = await fetch(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/portal/login`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier: ident, password: pin }),
        }
      );
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.ok && data && typeof data.access_token === "string") {
        try {
          sessionStorage.setItem(`spmp_portal_token:${activeStore.slug}`, data.access_token);
        } catch {
          // ignore
        }
        setPortalToken(data.access_token);
        setPortalSessionVerified(true);
        const c = (data.client && typeof data.client === "object"
          ? data.client
          : null) as Record<string, unknown> | null;
        if (c) {
          registerWorkshopClient({
            storeSlug: activeStore.slug,
            nameAr: String(c.workshop_name || ident),
            nameEn: String(c.workshop_name || ident),
            contactPerson: String(c.contact_name || c.workshop_name || ident),
            phone: String(c.phone || ""),
            email: typeof c.email === "string" ? c.email : undefined,
            cityAr: activeStore.cityAr || "",
            pinCode: pin,
            creditLimit: Number(c.credit_limit || 0),
            autoActivate: String(c.status || "ACTIVE").toUpperCase() === "ACTIVE",
            skipServerPersist: true,
            silent: true,
            remoteId: typeof c.id === "string" ? c.id : undefined,
            remoteCode: typeof c.client_code === "string" ? c.client_code : undefined,
            remoteCoaCode: typeof c.coa_account_code === "string" ? c.coa_account_code : undefined,
          });
        }
        setLoginPin("");
        setPortalTab("new_order");
        return;
      }

      if (isDemoDataEnabled()) {
        const localDemoClient = loginWorkshopClient(activeStore.slug, ident, pin);
        if (localDemoClient) {
          setLoginPin("");
          setPortalTab("new_order");
          return;
        }
      }

      const detail =
        data && typeof data.detail === "string"
          ? data.detail
          : tr(
              lang,
              "بيانات العميل أو رمز PIN غير صحيح. تأكد من المدخلات أو سجّل حساباً جديداً.",
              "Invalid mobile/email or PIN. Check your details or register a new account."
            );
      setAuthError(detail);
    } catch {
      if (isDemoDataEnabled()) {
        const localDemoClient = loginWorkshopClient(activeStore.slug, ident, pin);
        if (localDemoClient) {
          setLoginPin("");
          setPortalTab("new_order");
          return;
        }
      }
      setAuthError(
        tr(
          lang,
          "تعذر الاتصال بالخادم للتحقق من بيانات الدخول.",
          "Could not reach server to verify portal credentials."
        )
      );
    } finally {
      loginInFlightRef.current = false;
      setLoginSubmitting(false);
    }
  };

  const handleClientRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (regInFlightRef.current || regSubmitting) return;
    setAuthError("");

    const fullName = regNameAr.trim();
    const contactName = (regContact.trim() || fullName).trim();
    const rawPhone = regPhone.trim();
    const phoneDigits = rawPhone.replace(/\D/g, "");
    const cleanEmail = regEmail.trim().toLowerCase();
    const cleanPin = regPin.trim();

    if (fullName.length < 2) {
      setAuthError(
        tr(
          lang,
          "يرجى إدخال اسم الورشة أو العميل (حرفان على الأقل).",
          "Please enter the workshop or client name (at least 2 characters)."
        )
      );
      return;
    }
    if (phoneDigits.length < 7) {
      setAuthError(
        tr(
          lang,
          "يرجى إدخال رقم جوال صالح (7 أرقام على الأقل).",
          "Please enter a valid phone number (at least 7 digits)."
        )
      );
      return;
    }
    if (cleanEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) {
      setAuthError(
        tr(lang, "البريد الإلكتروني غير صالح.", "Please enter a valid email address.")
      );
      return;
    }
    if (cleanPin.length < 4) {
      setAuthError(
        tr(
          lang,
          "رمز الدخول PIN يجب ألا يقل عن 4 خانات.",
          "PIN must be at least 4 characters."
        )
      );
      return;
    }

    regInFlightRef.current = true;
    setRegSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        full_name: fullName,
        workshop_name: fullName,
        contact_name: contactName,
        phone: rawPhone,
        pin: cleanPin,
        pin_code: cleanPin,
        password: cleanPin,
      };
      if (cleanEmail) {
        payload.email = cleanEmail;
      }

      const res = await fetch(
        `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/portal/register`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok || !data || typeof data.access_token !== "string") {
        let serverDetail = tr(
          lang,
          "تعذر إتمام التسجيل. تحقق من صحة البيانات المدخلة.",
          "Could not complete registration. Please check the submitted fields."
        );
        if (data && typeof data.detail === "string") {
          serverDetail = data.detail;
        } else if (data && Array.isArray(data.detail) && data.detail.length > 0) {
          const firstErr = data.detail[0] as Record<string, unknown> | undefined;
          if (firstErr && typeof firstErr.msg === "string") {
            serverDetail = firstErr.msg;
          }
        }
        setAuthError(serverDetail);
        return;
      }

      try {
        sessionStorage.setItem(`spmp_portal_token:${activeStore.slug}`, data.access_token);
      } catch {
        // ignore
      }
      setPortalToken(data.access_token);
      setPortalSessionVerified(true);

      const remoteClient = (
        data.client && typeof data.client === "object" ? data.client : null
      ) as Record<string, unknown> | null;

      registerWorkshopClient({
        storeSlug: activeStore.slug,
        nameAr: String(remoteClient?.workshop_name || fullName),
        nameEn: String(remoteClient?.workshop_name || fullName),
        contactPerson: String(remoteClient?.contact_name || contactName),
        phone: String(remoteClient?.phone || rawPhone),
        email:
          typeof remoteClient?.email === "string"
            ? remoteClient.email
            : cleanEmail || undefined,
        cityAr: regCity || activeStore.cityAr,
        taxOrCrNumber: regTaxCr,
        pinCode: cleanPin,
        creditLimit:
          remoteClient && remoteClient.credit_limit !== undefined
            ? Number(remoteClient.credit_limit)
            : undefined,
        autoActivate: true,
        skipServerPersist: true,
        remoteId: typeof remoteClient?.id === "string" ? remoteClient.id : undefined,
        remoteCode:
          typeof remoteClient?.client_code === "string" ? remoteClient.client_code : undefined,
        remoteCoaCode:
          typeof remoteClient?.coa_account_code === "string"
            ? remoteClient.coa_account_code
            : undefined,
      });

      setRegPin("");
      setPortalTab("new_order");
    } catch {
      setAuthError(
        tr(
          lang,
          "تعذر الاتصال بالخادم لإتمام التسجيل. حاول مرة أخرى.",
          "Network error while registering portal account. Please try again."
        )
      );
    } finally {
      regInFlightRef.current = false;
      setRegSubmitting(false);
    }
  };

  const addPartToOrderBuilder = (part: PartRecord, unitCode: PackagingUnitCode, qty: number) => {
    setOrderMode("catalog");
    setDraftLines((prev) => {
      const cleaned = prev.filter((l) => l.partId || l.customPartName.trim());
      return [
        ...cleaned,
        {
          key: `line-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          partId: part.id,
          customPartName: "",
          customOemOrSpec: "",
          unitCode,
          quantity: Math.max(1, qty),
          note: "",
        },
      ];
    });
    setPortalTab("new_order");
    showToast(
      `تمت إضافة ${part.sku} إلى نموذج الطلب`,
      `Added ${part.sku} to supply order builder`
    );
  };

  const loadRepeatPartsBasket = () => {
    if (!activeClient || activeClient.repeatPartIds.length === 0) {
      showToast(
        "سلة الأصناف المتكررة فارغة؛ اضغط نجمة التكرار بجانب الأصناف المفضلة في قائمة الأسعار.",
        "Repeat basket is empty; star your frequent SKUs in the Price List first."
      );
      return;
    }
    const repeatLines: DraftOrderLine[] = activeClient.repeatPartIds
      .map((pid) => publishedStoreParts.find((p) => p.id === pid))
      .filter((p): p is PartRecord => Boolean(p))
      .map((part) => ({
        key: `rep-${part.id}-${Date.now()}`,
        partId: part.id,
        customPartName: "",
        customOemOrSpec: "",
        unitCode: "piece",
        quantity: 2,
        note: tr(lang, "توريد دوري للورشة", "Scheduled workshop restock"),
      }));

    if (repeatLines.length > 0) {
      setOrderMode("catalog");
      setDraftLines(repeatLines);
      showToast(
        `تم تحميل ${repeatLines.length} أصناف من سلة التكرار`,
        `Loaded ${repeatLines.length} SKUs from repeat basket`
      );
    }
  };

  const applyBulkLinesToOrder = () => {
    const parsed = portalWorkflows.parsedQuickLines;
    if (parsed.length === 0) return;

    const mapped: DraftOrderLine[] = parsed.map((row, idx) => {
      const norm = normalizePartCode(row.rawSku);
      const hit = publishedStoreParts.find(
        (p) =>
          normalizePartCode(p.sku) === norm ||
          normalizePartCode(p.oemNumber) === norm ||
          p.interchangeNumbers.some((ic) => normalizePartCode(ic) === norm)
      );
      if (hit) {
        return {
          key: `blk-${idx}-${Date.now()}`,
          partId: hit.id,
          customPartName: "",
          customOemOrSpec: "",
          unitCode: "piece",
          quantity: row.qty,
          note: "",
        };
      }
      return {
        key: `blk-custom-${idx}-${Date.now()}`,
        partId: "",
        customPartName: row.rawSku,
        customOemOrSpec: row.rawSku,
        unitCode: "piece",
        quantity: row.qty,
        note: tr(lang, "استيراد جملة — للتسعير", "Bulk imported — estimate pricing"),
      };
    });

    if (mapped.some((l) => !l.partId)) {
      setOrderMode("custom_rfq");
    }
    setDraftLines(mapped);
    setBulkModalOpen(false);
    showToast(
      `تم إدراج ${mapped.length} سطراً في الطلب التجاري`,
      `Imported ${mapped.length} lines into order builder`
    );
  };

  const draftCalculation = useMemo(() => {
    let total = 0;
    let hasUnpriced = orderMode === "custom_rfq";

    const enriched = draftLines.map((line) => {
      const part = line.partId ? publishedStoreParts.find((p) => p.id === line.partId) : undefined;
      if (!part || orderMode === "custom_rfq") {
        hasUnpriced = true;
        return { line, part: undefined, unitPrice: 0, lineTotal: 0, unitOptions: [] };
      }
      const unitOptions = getPartUnitOptions(part);
      const opt = unitOptions.find((u) => u.code === line.unitCode) || unitOptions[0];
      const resolvedUnitPrice =
        opt.unitPrice ?? Math.round(part.unitPrice * opt.factor * 100) / 100;
      const lineTotal = Math.round(resolvedUnitPrice * line.quantity * 100) / 100;
      total += lineTotal;
      return { line, part, unitPrice: resolvedUnitPrice, lineTotal, unitOptions };
    });

    return {
      enriched,
      total: Math.round(total * 100) / 100,
      hasUnpriced,
    };
  }, [draftLines, publishedStoreParts, orderMode]);

  const handleSubmitPortalOrder = (e: React.FormEvent) => {
    e.preventDefault();
    const payloadLines: WorkshopPortalOrderLineInput[] = draftLines
      .filter((l) => (orderMode === "catalog" ? Boolean(l.partId) : Boolean(l.customPartName.trim() || l.partId)))
      .map((l) => ({
        partId: orderMode === "catalog" ? l.partId : undefined,
        customPartName:
          orderMode === "custom_rfq"
            ? l.customPartName.trim() ||
            publishedStoreParts.find((p) => p.id === l.partId)?.nameAr ||
            "صنف خاص"
            : undefined,
        customOemOrSpec: l.customOemOrSpec.trim() || undefined,
        unitCode: l.unitCode,
        quantity: Math.max(1, l.quantity),
        note: l.note.trim() || undefined,
      }));

    if (payloadLines.length === 0) {
      showToast("أضف صنفاً واحداً على الأقل لإرسال الطلب", "Add at least one item before submitting");
      return;
    }

    const created = placeWorkshopPortalOrder({
      storeSlug: activeStore.slug,
      clientId: activeClient?.id,
      customerName: activeClient ? activeClient.nameAr : "عميل بوابة المتجر",
      customerPhone: activeClient ? activeClient.phone : "+967 771 000 000",
      customerCity: activeClient ? activeClient.cityAr : activeStore.cityAr,
      mode: orderMode,
      categoryVertical: orderVertical,
      warehouseId: orderWarehouseId,
      deliveryMode,
      preferredWindow,
      notes: orderNotes,
      lines: payloadLines,
    });

    if (created) {
      setPreferredWindow("");
      setOrderNotes("");
      setSelectedOrderId(created.id);
      setPortalTab("orders");
    }
  };

  const handleExportStatementCsv = () => {
    if (!activeClient || !statement) return;
    const header = "Date,Reference,Type,Description,Debit,Credit,RunningBalance,Currency\n";
    const rows = statement.rows
      .map(
        (r) =>
          `"${r.date}","${r.reference}","${r.kind}","${(lang === "ar"
            ? r.descriptionAr
            : r.descriptionEn
          ).replace(/"/g, '""')}",${r.debit},${r.credit},${r.runningBalance},"${activeClient.currency}"`
      )
      .join("\n");
    const blob = new Blob([`\uFEFF${header}${rows}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `statement-${activeStore.slug}-${activeClient.coaSubAccountCode}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAddFleetAsset = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClient || !assetLabel.trim() || !assetMakeModel.trim()) return;
    const newAsset: WorkshopFleetAsset = {
      id: `flt-${Date.now()}`,
      label: assetLabel.trim(),
      vertical: assetKva.trim() ? "industrial_generator_machinery" : "auto_vehicle",
      makeModel: assetMakeModel.trim(),
      year: Number(assetYear) || 2022,
      vinOrSerial: assetVinOrSerial.trim() || "N/A",
      kvaOrEngine: assetKva.trim() ? `${assetKva.trim()} kVA` : assetMakeModel.trim(),
      kvaRating: assetKva.trim() ? Number(assetKva) : undefined,
    };
    updateWorkshopClient(activeClient.id, {
      fleetAssets: [...activeClient.fleetAssets, newAsset],
    });
    setAssetLabel("");
    setAssetMakeModel("");
    setAssetVinOrSerial("");
    setAssetKva("");
    showToast("تمت إضافة المركبة/المولد إلى أسطول الورشة", "Added asset to workshop fleet");
  };

  const handleSendBuyerMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder || !chatMessage.trim()) return;
    sendOrderMessage(
      activeOrder.id,
      "buyer",
      activeClient?.nameAr || activeOrder.customerName,
      chatMessage,
      attachDiagram ? diagramKind : undefined,
      attachDiagram
        ? tr(lang, "مخطط مطابقة القطعة المرفق من الورشة", "Workshop attached part schematic")
        : undefined
    );
    setChatMessage("");
    setAttachDiagram(false);
  };

  const handleRfqSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!rfqPartName.trim()) return;
    submitRfq({
      storeSlug: activeStore.slug,
      customerName: activeClient ? activeClient.nameAr : "ورشة عميل البوابة",
      customerPhone: activeClient ? activeClient.phone : "+967 771 000 000",
      partName: rfqPartName,
      skuOrOem: rfqSkuOem,
      generatorKva: rfqKva,
      vinOrNotes: rfqVinNotes,
      quantity: rfqQty,
    });
    setRfqPartName("");
    setRfqSkuOem("");
    setRfqKva("");
    setRfqVinNotes("");
    setRfqQty(1);
  };

  const handlePaymentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(payAmount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || !payRef.trim()) return;
    submitPaymentProof({
      scope: "buyer_order",
      storeSlug: activeStore.slug,
      orderNumber: payOrderNum || clientOrders[0]?.orderNumber,
      payerName: activeClient ? activeClient.nameAr : "عميل البوابة",
      method: payMethod,
      amount: numericAmount,
      currency: payCurrency,
      transferReference: payRef,
      notes: payNotes,
    });
    setPayAmount("");
    setPayRef("");
    setPayNotes("");
  };

  const storeTitle = resolveStoreDisplayName(activeStore, storeBranding, lang);

  const portalTabs: Array<{
    id: ClientPortalTabId;
    labelAr: string;
    labelEn: string;
    primary?: boolean;
    icon: React.ReactNode;
  }> = [
      {
        id: "catalog",
        labelAr: "قائمة الأسعار والأصناف",
        labelEn: "Price List & SKUs",
        icon: <Package className="w-3.5 h-3.5" />,
      },
      {
        id: "new_order",
        labelAr: "+ تسجيل طلب — قطاع قطع الغيار",
        labelEn: "+ Place Order — Spare Parts",
        primary: true,
        icon: <PlusCircle className="w-3.5 h-3.5" />,
      },
      {
        id: "orders",
        labelAr: "سجل الطلبات ومتابعة الحالة",
        labelEn: "Orders & Status",
        icon: <ClipboardList className="w-3.5 h-3.5" />,
      },
      {
        id: "threads",
        labelAr: "مركز الطلبات والتواصل",
        labelEn: "Order Desk & RFQs",
        icon: <MessageSquare className="w-3.5 h-3.5" />,
      },
      {
        id: "statement",
        labelAr: "الفواتير وكشف الحساب",
        labelEn: "Invoices & Statement",
        icon: <FileSpreadsheet className="w-3.5 h-3.5" />,
      },
      {
        id: "payments",
        labelAr: "المدفوعات والإيصالات",
        labelEn: "Payments & Receipts",
        icon: <CreditCard className="w-3.5 h-3.5" />,
      },
      {
        id: "profile",
        labelAr: "الملف الشخصي والأسطول",
        labelEn: "Profile & Fleet",
        icon: <User className="w-3.5 h-3.5" />,
      },
      {
        id: "delivery_map",
        labelAr: "خريطة المستودع والتوصيل",
        labelEn: "Warehouse & Delivery Map",
        icon: <MapPin className="w-3.5 h-3.5" />,
      },
    ];

  // Shared Published Catalog Table Component (Used in Guest Catalog & Signed-In Price List)
  const renderPublishedCatalogSection = () => (
    <section className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            {tr(
              lang,
              "قائمة الأصناف والأسعار المنشورة (جملة ومجزأ)",
              "Published Multi-Unit Spare Parts Catalog & Price List"
            )}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {tr(
              lang,
              `تحديث النشرة السعرية: ${activeStore.portalPriceListDate || "2026-12-10"} · الأسعار بوحدات الحبة والطقم والكرتون بعملة ${activeStore.defaultCurrency}`,
              `Price list effective: ${activeStore.portalPriceListDate || "2026-12-10"} · Piece, Set & Box tiers in ${activeStore.defaultCurrency}`
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#08130f] border border-slate-200 dark:border-[#1f3c32]">
            {(["all", "auto_vehicle", "industrial_generator_machinery"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setCatalogVertical(v)}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${catalogVertical === v
                  ? "bg-emerald-600 text-white"
                  : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                  }`}
              >
                {v === "all" ? tr(lang, "كل القطاعات", "All Sectors") : labelVertical(lang, v)}
              </button>
            ))}
          </div>

          <div className="w-full sm:w-64">
            <WorldBrandDropdown
              lang={lang}
              value={catalogBrandFilter}
              onChange={setCatalogBrandFilter}
              partsForCounts={publishedStoreParts}
              verticalFilter={catalogVertical}
              allLabelAr="كل الشركات والمصانع العالمية"
              allLabelEn="All World Brands & Factories"
              compact
            />
          </div>

          <input
            type="text"
            value={catalogSearch}
            onChange={(e) => setCatalogSearch(e.target.value)}
            placeholder={tr(
              lang,
              "بحث برقم OEM أو البديل أو الموديل أو kVA...",
              "Search SKU, OEM, interchange, model, kVA..."
            )}
            className="w-full sm:w-60 px-3.5 py-2 text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      {/* Saved Workshop Fleet Quick-Filter Strip */}
      {activeClient && activeClient.fleetAssets.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
          <span className="text-slate-500 dark:text-slate-400 font-semibold inline-flex items-center gap-1">
            <Wrench className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{tr(lang, "فلترة حسب أسطول الورشة:", "Filter by workshop fleet:")}</span>
          </span>
          <button
            type="button"
            onClick={() => setActiveFleetFilterId("")}
            className={`px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${activeFleetFilterId === ""
              ? "border-emerald-600 bg-emerald-600 text-white"
              : "border-slate-200 dark:border-[#214237] text-slate-600 dark:text-slate-300"
              }`}
          >
            {tr(lang, "عرض الكل", "All Parts")}
          </button>
          {activeClient.fleetAssets.map((asset) => (
            <button
              key={asset.id}
              type="button"
              onClick={() =>
                setActiveFleetFilterId((prev) => (prev === asset.id ? "" : asset.id))
              }
              className={`px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${activeFleetFilterId === asset.id
                ? "border-emerald-600 bg-emerald-600 text-white"
                : "border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] text-slate-700 dark:text-slate-200"
                }`}
            >
              {asset.label}
              {asset.makeModel ? ` (${asset.makeModel})` : ""}
            </button>
          ))}
        </div>
      )}

      <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
        <table className="w-full text-xs text-start">
          <thead className="bg-slate-50 dark:bg-[#091511] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-[#1c382f]">
            <tr>
              <th className="py-3 px-4 text-start font-semibold">
                {tr(lang, "الصنف والتوافق الفني", "Part & Technical Fitment")}
              </th>
              <th className="py-3 px-4 text-start font-semibold">SKU / OEM</th>
              <th className="py-3 px-4 text-start font-semibold">
                {tr(lang, "الوحدة والتعبئة", "Packaging Unit")}
              </th>
              <th className="py-3 px-4 text-end font-semibold">
                {tr(lang, "المتاح", "Available")}
              </th>
              <th className="py-3 px-4 text-end font-semibold">
                {tr(lang, "سعر الوحدة", "Unit Price")}
              </th>
              <th className="py-3 px-4 text-end font-semibold">
                {tr(lang, "طلب / مشاركة", "Order / Share")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
            {filteredParts.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">
                  {tr(
                    lang,
                    "لا توجد أصناف منشورة تطابق البحث الحالي. يمكنك رفع طلب توريد خاص (غير مدرج) من تبويب تسجيل الطلب.",
                    "No published SKUs match your filter. You can submit an unlisted OEM request from Place Order."
                  )}
                </td>
              </tr>
            ) : (
              filteredParts.map((part) => {
                const stock = getPartStockTotals(part.id);
                const unitOpts = getPartUnitOptions(part);
                const selectedUnit = selectedUnitByPart[part.id] || "piece";
                const activeOpt =
                  unitOpts.find((u) => u.code === selectedUnit) || unitOpts[0];
                const qty = qtyMap[part.id] ?? 1;
                const isRepeat = activeClient?.repeatPartIds.includes(part.id) ?? false;

                return (
                  <tr
                    key={part.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-[#0f241d]/50 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3">
                        {(() => {
                          const pMedia = partPublicMedia(part);
                          const extra = Math.max(0, pMedia.images.length - 1);
                          return (
                            <button
                              type="button"
                              onClick={() => setPortalLightboxPart(part)}
                              title={tr(lang, "معاينة الصور والفيديو", "Preview photos & video")}
                              className="relative group shrink-0 cursor-zoom-in rounded-md overflow-hidden border border-slate-200 dark:border-[#214237]"
                            >
                              <PartSchematicSvg
                                kind={part.schematic}
                                customImageUrl={pMedia.images[0] || part.customImageUrl}
                                className="w-11 h-9"
                              />
                              {(extra > 0 || pMedia.shortVideoUrl) && (
                                <span
                                  dir="ltr"
                                  className="absolute bottom-0.5 start-0.5 flex items-center gap-0.5"
                                >
                                  {extra > 0 && (
                                    <span className="px-1 rounded bg-slate-950/80 text-white text-[8px] font-bold">
                                      +{extra}
                                    </span>
                                  )}
                                  {pMedia.shortVideoUrl && (
                                    <span className="px-1 rounded bg-emerald-600/90 text-white text-[8px] font-bold">
                                      ▶ {formatPartDuration(pMedia.videoDurationSec)}
                                    </span>
                                  )}
                                </span>
                              )}
                            </button>
                          );
                        })()}
                        <div>
                          <div className="flex items-center gap-1.5">
                            <p className="font-semibold text-slate-900 dark:text-emerald-50">
                              {tr(lang, part.nameAr, part.nameEn)}
                            </p>
                            {activeClient && (
                              <button
                                type="button"
                                onClick={() => toggleClientRepeatPart(activeClient.id, part.id)}
                                title={tr(
                                  lang,
                                  "إضافة/إزالة من سلة الأصناف المتكررة",
                                  "Toggle repeat parts basket"
                                )}
                                className={`p-0.5 rounded ${isRepeat
                                  ? "text-amber-400"
                                  : "text-slate-400 hover:text-amber-400"
                                  }`}
                              >
                                <Star
                                  className="w-3.5 h-3.5"
                                  fill={isRepeat ? "currentColor" : "none"}
                                />
                              </button>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {part.brand} · {labelCondition(lang, part.condition)}
                            {part.fitments[0]
                              ? ` · ${part.fitments[0].make} ${part.fitments[0].model}`
                              : ""}
                            {part.kvaMin ? ` · ${part.kvaMin}–${part.kvaMax} kVA` : ""}
                          </p>
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-200">
                      <div className="font-semibold">{part.sku}</div>
                      <div className="text-[11px] text-slate-500">OEM {part.oemNumber}</div>
                    </td>

                    <td className="py-3 px-4">
                      <select
                        value={activeOpt.code}
                        onChange={(e) =>
                          setSelectedUnitByPart((prev) => ({
                            ...prev,
                            [part.id]: e.target.value as PackagingUnitCode,
                          }))
                        }
                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] text-xs font-semibold"
                      >
                        {unitOpts.map((u) => (
                          <option key={u.code} value={u.code}>
                            {tr(lang, u.labelAr, u.labelEn)}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="py-3 px-4 text-end font-mono font-semibold tabular-nums">
                      {stock.available}{" "}
                      <span className="text-[10px] text-slate-400">
                        {tr(lang, "حبة", "pcs")}
                      </span>
                    </td>

                    <td className="py-3 px-4 text-end font-mono font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                      {formatMoney(
                        activeOpt.unitPrice ?? part.unitPrice * activeOpt.factor,
                        part.currency
                      )}
                    </td>

                    <td className="py-3 px-4 text-end">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <input
                          type="number"
                          min={1}
                          value={qty}
                          onChange={(e) =>
                            setQtyMap((prev) => ({
                              ...prev,
                              [part.id]: Math.max(1, Number(e.target.value) || 1),
                            }))
                          }
                          className="w-14 px-2 py-1.5 text-center font-mono text-xs rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] tabular-nums"
                        />
                        {activeClient ? (
                          <button
                            type="button"
                            onClick={() => addPartToOrderBuilder(part, activeOpt.code, qty)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                          >
                            {tr(lang, "+ للطلب", "+ Order")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={stock.available <= 0}
                            onClick={() => addToCart(part.id, qty * activeOpt.factor)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                          >
                            {tr(lang, "للسلة", "Add")}
                          </button>
                        )}
                        <a
                          href={buildPartWhatsAppUrl({
                            lang,
                            store: activeStore,
                            storeSlug: activeStore.slug,
                            targetPhone: storeWaPhone,
                            part,
                            quantity: qty * activeOpt.factor,
                          })}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={tr(lang, "إرسال عبر واتساب", "Send via WhatsApp")}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-600/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-600 hover:text-white text-xs font-semibold transition-colors whitespace-nowrap"
                        >
                          <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                          <span className="hidden xl:inline">
                            {tr(lang, "إرسال عبر واتساب", "WhatsApp")}
                          </span>
                        </a>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#060f0c] text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Single Clean Store Client Portal Header (Matches Reference Screenshots 6 & 7) */}
      <header className="border-b border-slate-200 dark:border-[#183129] bg-white dark:bg-[#091713]">
        <div className="max-w-[1320px] mx-auto flex flex-wrap items-center justify-between gap-4 px-4 sm:px-6 py-3.5">
          {/* Store Identity & Client Portal Subtitle */}
          <button
            type="button"
            onClick={() => navigateTo("hub", activeStore.slug)}
            className="flex items-center gap-3 min-w-0 text-start"
          >
            <StoreLogo
              name={storeTitle}
              imageUrl={storeLogoUrl}
              className="w-10 h-10 shrink-0"
            />
            <span className="min-w-0">
              <span className="block text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-emerald-50 truncate">
                {storeTitle}
              </span>
              <span className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="truncate">
                  {tr(lang, "بوابة العملاء الإلكترونية", "Electronic Client Portal")}
                </span>
                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                  {activeStore.slug}
                </span>
              </span>
            </span>
          </button>

          {/* Client Portal Utility & Session Actions */}
          <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
            {(activeClient || portalToken) && (
              <NotificationCenterBell
                lang={lang}
                titleAr="تنبيهات الطلبات والمدفوعات"
                titleEn="Orders & Payment Alerts"
                items={portalNotifications}
                unreadCount={portalUnreadCount}
                showCountInline
                onRefresh={loadPortalNotifications}
                onMarkRead={handleMarkPortalNotificationRead}
                onMarkAllRead={handleMarkAllPortalNotificationsRead}
                onNavigate={(item) => {
                  const route = (item.targetRoute || item.category || "").toLowerCase();
                  if (route === "rfq" || route === "rfqs") setPortalTab("threads");
                  else if (route === "payment" || route === "payments") setPortalTab("payments");
                  else setPortalTab("orders");
                }}
                buttonClassName="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-semibold"
              />
            )}
            <HeaderStandaloneAndThemeControls />
            <button
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-medium"
            >
              {theme === "dark" ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                  <span className="hidden sm:inline">{tr(lang, "زمردي فاتح", "Light")}</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-slate-600" />
                  <span className="hidden sm:inline">{tr(lang, "داكن صخري", "Dark")}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setLang(lang === "ar" ? "en" : "ar")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-medium"
            >
              <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{lang === "ar" ? "English" : "العربية"}</span>
            </button>

            {storeCartCount > 0 && (
              <button
                type="button"
                onClick={() => setCartDrawerOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-600/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:border-emerald-500 transition-colors whitespace-nowrap shrink-0 font-semibold"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>{tr(lang, "السلة", "Cart")}</span>
                <span className="font-mono tabular-nums">({storeCartCount})</span>
              </button>
            )}

            {activeClient && (
              <button
                type="button"
                onClick={() => {
                  const tokToRevoke = portalToken;
                  try {
                    sessionStorage.removeItem(`spmp_portal_token:${activeStore.slug}`);
                  } catch {
                    // ignore
                  }
                  setPortalToken(null);
                  setPortalSessionVerified(false);
                  setPortalNotifications([]);
                  setPortalUnreadCount(0);
                  logoutWorkshopClient(activeStore.slug);
                  if (tokToRevoke && activeStore.slug) {
                    void fetch(
                      `/api/v1/stores/${encodeURIComponent(activeStore.slug)}/portal/logout`,
                      {
                        method: "POST",
                        headers: { Authorization: `Bearer ${tokToRevoke}` },
                      }
                    ).catch(() => undefined);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/60 bg-rose-500/10 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white font-bold transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{tr(lang, "خروج", "Sign Out")}</span>
              </button>
            )}

            <a
              href={buildWhatsAppHref(
                storeWaPhone,
                lang === "ar"
                  ? `${storeBranding.brandNameAr || activeStore.nameAr} — بوابة العملاء\n${portalPublicUrl}`
                  : `${storeBranding.brandNameEn || activeStore.nameEn} — Client Portal\n${portalPublicUrl}`
              )}
              target="_blank"
              rel="noopener noreferrer"
              title={tr(lang, "مشاركة رابط بوابة العملاء عبر واتساب", "Share Client Portal on WhatsApp")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-emerald-600/40 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-semibold"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{tr(lang, "واتساب", "WhatsApp")}</span>
            </a>

            <button
              type="button"
              onClick={() => setQuickRfqOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-all duration-150 whitespace-nowrap shrink-0 font-bold"
            >
              <ClipboardList className="w-3.5 h-3.5" />
              <span>{tr(lang, "طلب قطعة سريع", "Quick RFQ")}</span>
            </button>

            <button
              type="button"
              onClick={() => setOrderCheckOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 hover:bg-emerald-50/60 dark:hover:bg-[#112820] transition-colors whitespace-nowrap shrink-0 font-semibold"
            >
              <Search className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{tr(lang, "تتبع طلب", "Track Order")}</span>
            </button>

            <button
              type="button"
              onClick={() => navigateTo("storefront", activeStore.slug)}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-semibold"
            >
              <Store className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{tr(lang, "واجهة المتجر", "Storefront")}</span>
            </button>

            <button
              type="button"
              onClick={() => navigateTo("marketplace")}
              className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-semibold"
            >
              <ShoppingBag className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{tr(lang, "السوق الموحد", "Marketplace")}</span>
            </button>

            <button
              type="button"
              onClick={() => navigateTo("hub", activeStore.slug)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#1f3d33] bg-slate-50 dark:bg-[#0c1d17] text-slate-700 dark:text-slate-200 hover:border-emerald-600 transition-colors whitespace-nowrap shrink-0 font-semibold"
            >
              <ArrowRight className={`w-3.5 h-3.5 ${lang === "en" ? "rotate-180" : ""}`} />
              <span>{tr(lang, "الرئيسية", "Store Home")}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1320px] w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <StoreBrandBanner branding={storeBranding} lang={lang} />

        {/* ===================================================================== */}
        {/* MODE A: UNAUTHENTICATED PORTAL VIEW (Matches Reference Image 7)       */}
        {/* ===================================================================== */}
        {!activeClient && (
          <div className="space-y-6">
            {/* Top 2-Way Segmented Switcher: Client Login/Register vs Published Catalog */}
            <div className="max-w-2xl mx-auto p-1.5 rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setGuestTopTab("auth")}
                className={`py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${guestTopTab === "auth"
                  ? "bg-emerald-600 text-white"
                  : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#10261f]"
                  }`}
              >
                <LogIn className="w-4 h-4" />
                <span>{tr(lang, "دخول / تسجيل العميل", "Client Sign-In / Register")}</span>
              </button>

              <button
                type="button"
                onClick={() => setGuestTopTab("published_catalog")}
                className={`py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${guestTopTab === "published_catalog"
                  ? "bg-emerald-600 text-white"
                  : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#10261f]"
                  }`}
              >
                <Package className="w-4 h-4" />
                <span>
                  {tr(lang, "قائمة الأصناف والأسعار المنشورة", "Published Catalog & Prices")}
                </span>
              </button>
            </div>

            {guestTopTab === "published_catalog" ? (
              <div className="space-y-6">
                {renderPublishedCatalogSection()}

                {/* Preserved Quick-Order Live Preview Panel for B2B SKU Pasting */}
                <section
                  data-testid="spmp-client-portal-live-panel"
                  className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 space-y-3"
                >
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    {tr(
                      lang,
                      "فحص ومعاينة أرقام القطع بالجملة (SKU / OEM Batch Preview)",
                      "B2B Batch SKU / OEM Availability Preview"
                    )}
                  </h3>
                  <textarea
                    dir="ltr"
                    rows={3}
                    value={portalWorkflows.quickOrderRaw}
                    onChange={(e) => portalWorkflows.setQuickOrderRaw(e.target.value)}
                    placeholder="TOY-04465-0K350, 2"
                    className="w-full rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] p-3 text-xs font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => void portalWorkflows.runQuickOrderPreview()}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                  >
                    {tr(lang, "معاينة التوفر", "Preview Batch")} ({portalWorkflows.parsedQuickLines.length})
                  </button>
                </section>
              </div>
            ) : (
              <div className="max-w-2xl mx-auto space-y-5">
                <div className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-4 sm:p-7 space-y-5">
                  {/* 3-Way Auth Sub-Tabs: Login | Register | Forgot PIN */}
                  <div className="p-1 rounded-xl bg-slate-100 dark:bg-[#08130f] border border-slate-200 dark:border-[#1f3c32] grid grid-cols-1 sm:grid-cols-3 gap-1 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        setAuthError("");
                        setGuestAuthTab("login");
                      }}
                      className={`py-2 px-3 rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${guestAuthTab === "login"
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 dark:text-slate-300"
                        }`}
                    >
                      <LogIn className="w-3.5 h-3.5" />
                      <span>{tr(lang, "دخول العميل", "Client Login")}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setAuthError("");
                        setGuestAuthTab("register");
                      }}
                      className={`py-2 px-3 rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${guestAuthTab === "register"
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 dark:text-slate-300"
                        }`}
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>{tr(lang, "تسجيل عميل جديد", "Register Client")}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setAuthError("");
                        setGuestAuthTab("forgot");
                      }}
                      className={`py-2 px-3 rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${guestAuthTab === "forgot"
                        ? "bg-emerald-600 text-white"
                        : "text-slate-600 dark:text-slate-300"
                        }`}
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>{tr(lang, "نسيت رمز PIN", "Forgot PIN")}</span>
                    </button>
                  </div>

                  {authError && (
                    <p
                      role="alert"
                      className="rounded-lg border border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300"
                    >
                      {authError}
                    </p>
                  )}

                  {/* Sub-Tab 1: Client Sign-In */}
                  {guestAuthTab === "login" && (
                    <form onSubmit={handleClientLogin} className="space-y-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          {tr(
                            lang,
                            "رقم الجوال أو البريد الإلكتروني أو رقم الحساب الفرعي",
                            "Mobile Number, Email, or Sub-Ledger Code"
                          )}
                        </label>
                        <input
                          type="text"
                          required
                          dir="ltr"
                          value={loginId}
                          onChange={(e) => setLoginId(e.target.value)}
                          placeholder="client@example.com / 771450900 / 112111"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] text-sm focus:outline-none focus:border-emerald-500"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                            {tr(lang, "كلمة المرور / رمز PIN", "Password / PIN Code")}
                          </label>
                          <button
                            type="button"
                            onClick={() => setGuestAuthTab("forgot")}
                            className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                          >
                            {tr(lang, "نسيت رمز المرور؟", "Forgot PIN?")}
                          </button>
                        </div>
                        <input
                          type="password"
                          required
                          dir="ltr"
                          value={loginPin}
                          onChange={(e) => setLoginPin(e.target.value)}
                          placeholder="••••"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] text-sm focus:outline-none focus:border-emerald-500"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={loginSubmitting}
                        className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-bold transition-colors"
                      >
                        {loginSubmitting
                          ? tr(lang, "جارٍ تسجيل الدخول...", "Signing in...")
                          : tr(lang, "دخول إلى حساب العميل", "Sign In to Client Account")}
                      </button>
                    </form>
                  )}

                  {/* Sub-Tab 2: Register New Workshop Client */}
                  {guestAuthTab === "register" && (
                    <form
                      onSubmit={handleClientRegister}
                      className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs"
                    >
                      <div className="sm:col-span-2">
                        <label className="block font-semibold mb-1">
                          {tr(
                            lang,
                            "اسم الورشة / المركز الهندسي / التاجر *",
                            "Workshop / Company Name *"
                          )}
                        </label>
                        <input
                          type="text"
                          required
                          value={regNameAr}
                          onChange={(e) => setRegNameAr(e.target.value)}
                          placeholder={tr(
                            lang,
                            "مثال: ورشة الرواد الهندسية لصيانة الديزل",
                            "e.g. Al-Ruwad Diesel Workshop"
                          )}
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold mb-1">
                          {tr(lang, "اسم المهندس / المسؤول *", "Contact Person *")}
                        </label>
                        <input
                          type="text"
                          required
                          value={regContact}
                          onChange={(e) => setRegContact(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold mb-1">
                          {tr(lang, "رقم الجوال / واتساب *", "Mobile / WhatsApp *")}
                        </label>
                        <input
                          type="text"
                          required
                          dir="ltr"
                          value={regPhone}
                          onChange={(e) => setRegPhone(e.target.value)}
                          placeholder="+967 771 234 567"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold mb-1">
                          {tr(lang, "البريد الإلكتروني (اختياري)", "Email (Optional)")}
                        </label>
                        <input
                          type="email"
                          dir="ltr"
                          value={regEmail}
                          onChange={(e) => setRegEmail(e.target.value)}
                          placeholder="workshop@company.ye"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold mb-1">
                          {tr(lang, "المدينة / المنطقة *", "City *")}
                        </label>
                        <input
                          type="text"
                          required
                          value={regCity}
                          onChange={(e) => setRegCity(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold mb-1">
                          {tr(lang, "السجل التجاري / الضريبي", "CR / Tax Number")}
                        </label>
                        <input
                          type="text"
                          dir="ltr"
                          value={regTaxCr}
                          onChange={(e) => setRegTaxCr(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold mb-1">
                          {tr(lang, "رمز الدخول PIN (4+ خانات) *", "Choose PIN Code (4+ chars) *")}
                        </label>
                        <input
                          type="password"
                          required
                          minLength={4}
                          dir="ltr"
                          value={regPin}
                          onChange={(e) => setRegPin(e.target.value)}
                          placeholder="••••"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                        />
                      </div>

                      <div className="sm:col-span-2 pt-1">
                        <button
                          type="submit"
                          disabled={regSubmitting}
                          className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-bold transition-colors"
                        >
                          {regSubmitting
                            ? tr(lang, "جارٍ إنشاء الحساب...", "Creating account...")
                            : tr(
                                lang,
                                "إنشاء حساب العميل وفتح حساب فرعي (1121xx)",
                                "Create Workshop Account & Open AR Sub-Ledger"
                              )}
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Sub-Tab 3: Forgot PIN */}
                  {guestAuthTab === "forgot" && (
                    <div className="space-y-4 text-xs text-slate-600 dark:text-slate-300">
                      <p>
                        {tr(
                          lang,
                          "لإعادة تعيين رمز PIN الخاص بورشتك لدى المنشأة، تواصل مباشرة مع قسم حسابات العملاء عبر واتساب لإصدار رمز جديد فوراً.",
                          "To reset your workshop PIN code, contact the store's accounts receivable desk via WhatsApp for immediate verification."
                        )}
                      </p>
                      <a
                        href={buildWhatsAppHref(
                          storeWaPhone,
                          tr(
                            lang,
                            `مرحباً ${activeStore.nameAr}، أرجو إعادة تعيين رمز PIN لحساب ورشتنا في بوابة العملاء:\n${portalPublicUrl}`,
                            `Hello ${activeStore.nameEn}, please reset our workshop portal PIN:\n${portalPublicUrl}`
                          )
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold inline-flex items-center justify-center gap-2"
                      >
                        <MessageCircle className="w-4 h-4" />
                        <span>
                          {tr(
                            lang,
                            "طلب إعادة تعيين الرمز عبر واتساب المتجر",
                            "Request PIN Reset via Store WhatsApp"
                          )}
                        </span>
                      </a>
                    </div>
                  )}
                </div>

                {/* 1-Click Verified Store Workshop Client Demo Cards (Dev + Demo mode only) */}
                {import.meta.env.DEV && isDemoDataEnabled() && storeClients.length > 0 && (
                  <div className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-5 space-y-3">
                    <p className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                      <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span>
                        {tr(
                          lang,
                          `بطاقات دخول عملاء ${activeStore.nameAr} المعتمدة (دخول فوري بنقرة واحدة)`,
                          `Verified Workshop Accounts for ${activeStore.nameEn} (1-Click Access)`
                        )}
                      </span>
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {storeClients.map((client) => (
                        <button
                          key={client.id}
                          type="button"
                          onClick={() => loginWorkshopClientDemo(activeStore.slug, client.id)}
                          className="p-3 rounded-xl border border-slate-200 dark:border-[#1f3c32] bg-slate-50 dark:bg-[#091511] hover:border-emerald-500 flex items-center justify-between gap-2 text-start transition-colors"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                              {tr(lang, client.nameAr, client.nameEn)}
                            </p>
                            <p className="text-[11px] text-slate-500 font-mono truncate">
                              {client.coaSubAccountCode} · {client.phone}
                            </p>
                          </div>
                          <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap shrink-0">
                            {tr(lang, "دخول", "Enter")}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ===================================================================== */}
        {/* MODE B: AUTHENTICATED B2B WORKSHOP PORTAL (Matches Reference Image 6) */}
        {/* ===================================================================== */}
        {activeClient && statement && (
          <div className="space-y-6">
            {/* Workshop Command Header Card + Credit Limit & Balance Due + 7 Self-Service Tabs */}
            <section className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-5 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <span className="w-11 h-11 rounded-full bg-emerald-600 text-white font-extrabold text-base flex items-center justify-center shrink-0">
                    {(lang === "ar" ? activeClient.nameAr : activeClient.nameEn)
                      .trim()
                      .slice(0, 1)}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {tr(lang, "مرحباً بك في بوابة العملاء", "Welcome to Client Self-Service Portal")}
                    </p>
                    <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white truncate">
                      {tr(lang, activeClient.nameAr, activeClient.nameEn)}
                    </h1>
                    <p className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                      {activeClient.status === "active"
                        ? tr(lang, "حساب عميل مفعّل", "Active Verified Account")
                        : tr(lang, "بانتظار اعتماد الإدارة", "Pending Credit Approval")}{" "}
                      ·{" "}
                      <span className="font-mono text-slate-500 dark:text-slate-400">
                        COA-6 #{activeClient.coaSubAccountCode}
                      </span>
                    </p>
                  </div>
                </div>

                {/* Credit Limit & Balance Due Display */}
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <div className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#091511]">
                    <span className="text-slate-500 dark:text-slate-400">
                      {tr(lang, "الحد الائتماني:", "Credit Limit:")}{" "}
                    </span>
                    <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatMoney(statement.creditLimit, activeClient.currency)}
                    </strong>
                  </div>

                  <div
                    className={`px-3.5 py-2 rounded-xl border font-semibold ${statement.balanceDue > 0
                      ? "border-rose-400/50 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300"
                      : "border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300"
                      }`}
                  >
                    <span>{tr(lang, "الرصيد المستحق:", "Balance Due:")} </span>
                    <strong className="font-mono tabular-nums">
                      {formatMoney(statement.balanceDue, activeClient.currency)}
                    </strong>
                  </div>
                </div>
              </div>

              {/* 7 Self-Service Action Tabs */}
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-[#193229]">
                {portalTabs.map((tab) => {
                  const isActive = portalTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setPortalTab(tab.id)}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${isActive
                        ? "bg-emerald-600 text-white"
                        : tab.primary
                          ? "border border-emerald-500/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-600 hover:text-white"
                          : "border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] text-slate-700 dark:text-slate-200 hover:border-emerald-500"
                        }`}
                    >
                      {tab.icon}
                      <span>{tr(lang, tab.labelAr, tab.labelEn)}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* TAB 1: Price List & Multi-Unit Catalog */}
            {portalTab === "catalog" && renderPublishedCatalogSection()}

            {/* TAB 2: + Place Commercial Spare Parts Order (Reference Image 6) */}
            {portalTab === "new_order" && (
              <section className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 space-y-6">
                <div>
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                    {tr(
                      lang,
                      "تسجيل طلب — قطاع قطع الغيار والمعدات",
                      "Place Supply Order — Spare Parts & Equipment Sector"
                    )}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tr(
                      lang,
                      "طلب قطع الغيار بالجملة والتجزئة للسيارات والشاحنات والمولدات الصناعية مع حجز مخزني مباشر أو تسعير خاص.",
                      "Submit wholesale & retail spare-parts orders across automotive, heavy truck, and diesel generator sectors."
                    )}
                  </p>
                </div>

                <form onSubmit={handleSubmitPortalOrder} className="space-y-5">
                  {/* Highlighted Top Configuration Box (Order Mode + Sector Vertical) */}
                  <div className="p-4 rounded-xl border border-amber-500/35 bg-amber-50/40 dark:bg-amber-950/10 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                    <div>
                      <label className="block font-bold text-slate-800 dark:text-slate-200 mb-1.5">
                        {tr(
                          lang,
                          "تصنيف البضائع في قطاع قطع الغيار",
                          "Spare Parts Sector Classification"
                        )}
                      </label>
                      <select
                        value={orderVertical}
                        onChange={(e) => setOrderVertical(e.target.value as PartVertical)}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] font-semibold"
                      >
                        <option value="auto">
                          {tr(
                            lang,
                            "قطع غيار السيارات الخفيفة والرباعية (جملة وتجزئة)",
                            "Light & 4x4 Automotive Spare Parts"
                          )}
                        </option>
                        <option value="truck">
                          {tr(
                            lang,
                            "قطع غيار الشاحنات والنقل الثقيل والفرامل",
                            "Heavy Trucks & Commercial Fleet Parts"
                          )}
                        </option>
                        <option value="generator">
                          {tr(
                            lang,
                            "قطع المولدات الصناعية والديزل والكهرباء (kVA)",
                            "Industrial Diesel Generators & AVR Parts"
                          )}
                        </option>
                      </select>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-800 dark:text-slate-200 mb-1.5">
                        {tr(lang, "نوع تقديم الطلب التجاري", "Commercial Order Submission Mode")}
                      </label>
                      <select
                        value={orderMode}
                        onChange={(e) =>
                          setOrderMode(e.target.value as "catalog" | "custom_rfq")
                        }
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] font-semibold"
                      >
                        <option value="catalog">
                          {tr(
                            lang,
                            "طلب من كتالوج الأصناف المنشورة (مسعّر فورياً)",
                            "From Published Store Catalog (Instant Pricing)"
                          )}
                        </option>
                        <option value="custom_rfq">
                          {tr(
                            lang,
                            "طلب أصناف خاصة / غير مدرجة برقم OEM أو VIN (تسعير الإدارة)",
                            "Custom / Unlisted OEM or VIN Request (Admin Priced)"
                          )}
                        </option>
                      </select>
                    </div>
                  </div>

                  {/* Warehouse & Delivery Window Row */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        {tr(lang, "استلام / توريد من المستودع:", "Fulfillment Warehouse:")}
                      </label>
                      <select
                        value={orderWarehouseId}
                        onChange={(e) => setOrderWarehouseId(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-semibold"
                      >
                        {storeWarehouses.map((wh) => (
                          <option key={wh.id} value={wh.id}>
                            {tr(lang, wh.nameAr, wh.nameEn)} ({wh.code})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        {tr(lang, "طريقة الاستلام:", "Delivery Method:")}
                      </label>
                      <select
                        value={deliveryMode}
                        onChange={(e) =>
                          setDeliveryMode(e.target.value as "pickup" | "delivery")
                        }
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-semibold"
                      >
                        <option value="pickup">
                          {tr(lang, "استلام مباشر من المستودع", "Warehouse Counter Pickup")}
                        </option>
                        <option value="delivery">
                          {tr(lang, "توصيل إلى مقر الورشة", "Dispatch Delivery to Workshop")}
                        </option>
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        {tr(
                          lang,
                          "ملاحظات الاستلام / الموعد المفضل (اختياري)",
                          "Preferred Pickup / Delivery Window (Optional)"
                        )}
                      </label>
                      <input
                        type="text"
                        value={preferredWindow}
                        onChange={(e) => setPreferredWindow(e.target.value)}
                        placeholder={tr(
                          lang,
                          "مثال: الاستلام الساعة 1 ظهراً أو رقم الشاصي...",
                          "e.g. Today 1:00 PM or urgent workshop bay #3"
                        )}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                      />
                    </div>
                  </div>

                  {/* Line-Items Action Bar (+ Add Item | Repeat Basket | Bulk SKU Import) */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      {tr(lang, "أصناف الطلب", "Order Line Items")} ({draftLines.length})
                    </span>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setBulkModalOpen((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-500/50 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-600 hover:text-white text-xs font-bold transition-colors whitespace-nowrap"
                      >
                        <FileUp className="w-3.5 h-3.5" />
                        <span>{tr(lang, "استيراد أصناف بالجملة", "Bulk Import SKUs")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={loadRepeatPartsBasket}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] hover:border-emerald-500 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        <History className="w-3.5 h-3.5 text-amber-500" />
                        <span>
                          {tr(lang, "سلة الأصناف المتكررة", "Repeat Parts Basket")} (
                          {activeClient.repeatPartIds.length})
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setDraftLines((prev) => [
                            ...prev,
                            {
                              key: `line-${Date.now()}-${prev.length}`,
                              partId: publishedStoreParts[0]?.id || "",
                              customPartName: "",
                              customOemOrSpec: "",
                              unitCode: "piece",
                              quantity: 1,
                              note: "",
                            },
                          ])
                        }
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-emerald-600/60 bg-emerald-600/10 hover:bg-emerald-600 text-emerald-800 dark:text-emerald-300 hover:text-white text-xs font-bold transition-colors whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{tr(lang, "+ إضافة صنف", "+ Add Item")}</span>
                      </button>
                    </div>
                  </div>

                  {/* Collapsible Bulk SKU Import Box (preserving data-testid="spmp-client-portal-live-panel") */}
                  <div
                    data-testid="spmp-client-portal-live-panel"
                    className={`${bulkModalOpen ? "block" : "hidden"
                      } rounded-xl border border-indigo-500/40 bg-slate-50 dark:bg-[#091511] p-4 space-y-3 text-xs`}
                  >
                    <div className="flex items-center justify-between">
                      <p className="font-bold text-slate-900 dark:text-white">
                        {tr(
                          lang,
                          "استيراد أصناف بالجملة (SKU أو رقم OEM والكمية في كل سطر)",
                          "Paste Bulk SKUs / OEM Numbers & Quantities (one per line)"
                        )}
                      </p>
                      <button
                        type="button"
                        onClick={() => setBulkModalOpen(false)}
                        className="text-slate-500 hover:text-slate-800 dark:hover:text-white"
                      >
                        {tr(lang, "إغلاق", "Close")}
                      </button>
                    </div>
                    <textarea
                      dir="ltr"
                      rows={4}
                      value={portalWorkflows.quickOrderRaw}
                      onChange={(e) => portalWorkflows.setQuickOrderRaw(e.target.value)}
                      placeholder={"TOY-04465-0K350, 3\nDEN-23670-30400, 2\nPER-U5MW0206, 1"}
                      className="w-full rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#07110e] p-3 font-mono text-xs"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={applyBulkLinesToOrder}
                        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                      >
                        {tr(lang, "إدراج في جدول الطلب", "Insert into Order")} (
                        {portalWorkflows.parsedQuickLines.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => void portalWorkflows.runQuickOrderPreview()}
                        className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] font-semibold"
                      >
                        {tr(lang, "فحص التوفر عبر الخادم", "Check Live Stock")}
                      </button>
                    </div>
                  </div>

                  {/* Line Items List */}
                  <div className="space-y-3">
                    {draftCalculation.enriched.map((row, idx) => {
                      const { line, part, unitPrice, lineTotal, unitOptions } = row;
                      return (
                        <div
                          key={line.key}
                          className="rounded-xl border border-slate-200 dark:border-[#1f3c32] bg-slate-50/90 dark:bg-[#091511] p-4 space-y-3 text-xs"
                        >
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-bold text-slate-600 dark:text-slate-400">
                              {tr(lang, `الصنف #${idx + 1}`, `Item #${idx + 1}`)}
                            </span>
                            <div className="flex items-center gap-3">
                              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                {part && orderMode === "catalog"
                                  ? `${tr(lang, "التسعير المعتمد:", "Published Total:")} ${formatMoney(
                                    lineTotal,
                                    part.currency
                                  )}`
                                  : tr(
                                    lang,
                                    "التسعير: تقديري / يُحدد عند المراجعة",
                                    "Pricing: Estimated upon store review"
                                  )}
                              </span>
                              {draftLines.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDraftLines((prev) =>
                                      prev.filter((item) => item.key !== line.key)
                                    )
                                  }
                                  className="text-rose-600 dark:text-rose-400 hover:underline inline-flex items-center gap-1"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>{tr(lang, "حذف", "Remove")}</span>
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                            {/* Part Selection or Custom Unlisted OEM Input */}
                            {orderMode === "catalog" ? (
                              <div className="md:col-span-5">
                                <label className="block text-[11px] text-slate-500 mb-1">
                                  {tr(lang, "الصنف من الكتالوج المنشور *", "Published Spare Part *")}
                                </label>
                                <select
                                  value={line.partId}
                                  onChange={(e) =>
                                    setDraftLines((prev) =>
                                      prev.map((item) =>
                                        item.key === line.key
                                          ? { ...item, partId: e.target.value, unitCode: "piece" }
                                          : item
                                      )
                                    )
                                  }
                                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] font-semibold"
                                >
                                  {publishedStoreParts.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {tr(lang, p.nameAr, p.nameEn)} — [{p.sku}]
                                    </option>
                                  ))}
                                </select>
                              </div>
                            ) : (
                              <>
                                <div className="md:col-span-3">
                                  <label className="block text-[11px] text-slate-500 mb-1">
                                    {tr(lang, "اسم القطعة المطلوبة *", "Custom Part Name *")}
                                  </label>
                                  <input
                                    type="text"
                                    required
                                    value={line.customPartName}
                                    onChange={(e) =>
                                      setDraftLines((prev) =>
                                        prev.map((item) =>
                                          item.key === line.key
                                            ? { ...item, customPartName: e.target.value }
                                            : item
                                        )
                                      )
                                    }
                                    placeholder={tr(
                                      lang,
                                      "مثال: طقم بخاخات ديزل أو كرتير",
                                      "e.g. Perkins Turbo Gasket Kit"
                                    )}
                                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f]"
                                  />
                                </div>
                                <div className="md:col-span-2">
                                  <label className="block text-[11px] text-slate-500 mb-1">
                                    {tr(lang, "رقم OEM / VIN / kVA", "OEM / VIN / kVA")}
                                  </label>
                                  <input
                                    type="text"
                                    dir="ltr"
                                    value={line.customOemOrSpec}
                                    onChange={(e) =>
                                      setDraftLines((prev) =>
                                        prev.map((item) =>
                                          item.key === line.key
                                            ? { ...item, customOemOrSpec: e.target.value }
                                            : item
                                        )
                                      )
                                    }
                                    placeholder="23670-30400"
                                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] font-mono"
                                  />
                                </div>
                              </>
                            )}

                            {/* Quantity */}
                            <div className="md:col-span-2">
                              <label className="block text-[11px] text-slate-500 mb-1">
                                {tr(lang, "الكمية *", "Qty *")}
                              </label>
                              <input
                                type="number"
                                min={1}
                                required
                                value={line.quantity}
                                onChange={(e) =>
                                  setDraftLines((prev) =>
                                    prev.map((item) =>
                                      item.key === line.key
                                        ? {
                                          ...item,
                                          quantity: Math.max(1, Number(e.target.value) || 1),
                                        }
                                        : item
                                    )
                                  )
                                }
                                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] font-mono tabular-nums"
                              />
                            </div>

                            {/* Packaging Unit */}
                            <div className="md:col-span-2">
                              <label className="block text-[11px] text-slate-500 mb-1">
                                {tr(lang, "الوحدة *", "Unit *")}
                              </label>
                              <select
                                value={line.unitCode}
                                onChange={(e) =>
                                  setDraftLines((prev) =>
                                    prev.map((item) =>
                                      item.key === line.key
                                        ? {
                                          ...item,
                                          unitCode: e.target.value as PackagingUnitCode,
                                        }
                                        : item
                                    )
                                  )
                                }
                                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] font-semibold"
                              >
                                {orderMode === "catalog" && unitOptions.length > 0 ? (
                                  unitOptions.map((u) => (
                                    <option key={u.code} value={u.code}>
                                      {tr(lang, u.labelAr, u.labelEn)}
                                    </option>
                                  ))
                                ) : (
                                  <>
                                    <option value="piece">{tr(lang, "حبة / قطعة", "Piece")}</option>
                                    <option value="set">{tr(lang, "طقم", "Set / Kit")}</option>
                                    <option value="box">{tr(lang, "كرتون", "Carton / Box")}</option>
                                  </>
                                )}
                              </select>
                            </div>

                            {/* Unit Price Readout */}
                            <div className="md:col-span-1">
                              <label className="block text-[11px] text-slate-500 mb-1">
                                {tr(lang, "السعر", "Price")}
                              </label>
                              <div className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-100 dark:bg-[#07110e] font-mono text-[11px] tabular-nums truncate">
                                {orderMode === "catalog" && part
                                  ? formatMoney(unitPrice, part.currency)
                                  : tr(lang, "تقديري", "TBD")}
                              </div>
                            </div>

                            {/* Line Note */}
                            <div className="md:col-span-2">
                              <label className="block text-[11px] text-slate-500 mb-1">
                                {tr(lang, "ملاحظات", "Notes")}
                              </label>
                              <input
                                type="text"
                                value={line.note}
                                onChange={(e) =>
                                  setDraftLines((prev) =>
                                    prev.map((item) =>
                                      item.key === line.key
                                        ? { ...item, note: e.target.value }
                                        : item
                                    )
                                  )
                                }
                                placeholder={tr(lang, "اختياري", "Optional")}
                                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f]"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Estimated / Live Order Total Banner (Matches Reference Image 6) */}
                  <div className="rounded-xl border border-emerald-500/40 bg-emerald-50/60 dark:bg-emerald-950/25 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="space-y-0.5">
                      <p className="font-bold text-slate-900 dark:text-white text-sm">
                        {tr(
                          lang,
                          "الإجمالي الكلي للطلب (Σ Q × P):",
                          "Total Order Amount (Σ Q × P):"
                        )}{" "}
                        <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                          {draftCalculation.hasUnpriced
                            ? tr(
                              lang,
                              "تقديري (يُعتمد من الإدارة)",
                              "Estimated (Priced upon Store Review)"
                            )
                            : formatMoney(draftCalculation.total, activeStore.defaultCurrency)}
                        </span>
                      </p>
                      <p className="text-amber-700 dark:text-amber-400 text-[11px]">
                        {draftCalculation.hasUnpriced
                          ? tr(
                            lang,
                            "* الأصناف الخاصة غير المسعرة يتم تسعيرها واعتمادها فور مراجعة مهندس المبيعات.",
                            "* Unlisted OEM items are priced by the store sales desk before ledger posting."
                          )
                          : tr(
                            lang,
                            `الائتمان المتاح للورشة بعد الطلب: ${formatMoney(
                              Math.max(0, statement.availableCredit - draftCalculation.total),
                              activeClient.currency
                            )}`,
                            `Remaining Workshop Credit Limit: ${formatMoney(
                              Math.max(0, statement.availableCredit - draftCalculation.total),
                              activeClient.currency
                            )}`
                          )}
                      </p>
                    </div>

                    <button
                      type="submit"
                      className="px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition-colors whitespace-nowrap shrink-0"
                    >
                      {tr(lang, "إرسال الطلب", "Submit Order")}
                    </button>
                  </div>
                </form>
              </section>
            )}

            {/* TAB 3: Orders History & Status Tracking */}
            {portalTab === "orders" && (
              <section className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                      {tr(
                        lang,
                        "سجل الطلبات ومتابعة الحجز والتوصيل",
                        "Order History, Stock Reservation & POD Tracking"
                      )}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "جميع الفواتير والطلبات الصادرة مختومة برمز تحقق QR قابل للفحص الفوري.",
                        "Every order and commercial invoice carries a verifiable QR code stamp."
                      )}
                    </p>
                  </div>
                </div>

                {clientOrders.length === 0 ? (
                  <p className="py-10 text-center text-xs text-slate-500">
                    {tr(lang, "لا توجد طلبات مسجلة بعد.", "No orders submitted yet.")}
                  </p>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                    <table className="w-full text-xs text-start">
                      <thead className="bg-slate-50 dark:bg-[#091511] border-b border-slate-200 dark:border-[#1c382f]">
                        <tr>
                          <th className="py-3 px-4 text-start font-semibold">
                            {tr(lang, "رقم الطلب", "Order Ref")}
                          </th>
                          <th className="py-3 px-4 text-start font-semibold">
                            {tr(lang, "التاريخ", "Date")}
                          </th>
                          <th className="py-3 px-4 text-start font-semibold">
                            {tr(lang, "الأصناف", "Items")}
                          </th>
                          <th className="py-3 px-4 text-start font-semibold">
                            {tr(lang, "حالة الحجز والتوصيل", "Fulfillment Status")}
                          </th>
                          <th className="py-3 px-4 text-end font-semibold">
                            {tr(lang, "الإجمالي", "Total")}
                          </th>
                          <th className="py-3 px-4 text-end font-semibold">
                            {tr(lang, "الإجراءات", "Actions")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                        {clientOrders.map((ord) => (
                          <tr key={ord.id}>
                            <td className="py-3 px-4 font-mono font-bold text-slate-900 dark:text-emerald-50">
                              <div>{ord.orderNumber}</div>
                              {ord.deliveryMode && (
                                <div className="text-[10px] text-slate-500 font-sans">
                                  {ord.deliveryMode === "delivery"
                                    ? tr(lang, "توصيل للورشة", "Workshop Delivery")
                                    : tr(lang, "استلام مستودع", "Counter Pickup")}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                              {formatDateDdMmYyyy(ord.createdAt)}
                            </td>
                            <td className="py-3 px-4 text-slate-700 dark:text-slate-200 max-w-xs truncate">
                              {ord.items
                                .map(
                                  (i) =>
                                    `${i.quantity}× ${tr(lang, i.nameAr, i.nameEn)} (${i.unitLabel || i.sku
                                    })`
                                )
                                .join(" · ")}
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                                {labelOrderStatus(lang, ord.status)}
                              </div>
                              {ord.podStatus && (
                                <div className="text-[11px] text-slate-500">
                                  POD: {labelTripStatus(lang, ord.podStatus)}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 text-end font-mono font-bold tabular-nums whitespace-nowrap">
                              {ord.isEstimatedTotal && ord.totalAmount === 0
                                ? tr(lang, "تقديري (قيد التسعير)", "Pending Review")
                                : formatMoney(ord.totalAmount, ord.currency)}
                            </td>
                            <td className="py-3 px-4 text-end">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedOrderId(ord.id);
                                    setSelectedRequestChatRef(ord.orderNumber);
                                    setPortalTab("threads");
                                  }}
                                  className="px-2.5 py-1 rounded-lg border border-emerald-600/50 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:border-emerald-500 font-semibold whitespace-nowrap"
                                >
                                  {tr(lang, "محادثة ومرفقات", "Request Chat")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPrintDoc({ kind: "order", order: ord })}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-500 font-semibold whitespace-nowrap"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  <span>{tr(lang, "طباعة QR", "Print QR")}</span>
                                </button>
                                <a
                                  href={buildOrderWhatsAppUrl({
                                    lang,
                                    store: activeStore,
                                    targetPhone: storeWaPhone,
                                    order: ord,
                                  })}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-600/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 font-semibold whitespace-nowrap"
                                >
                                  <MessageCircle className="w-3.5 h-3.5" />
                                  <span>{tr(lang, "واتساب", "WhatsApp")}</span>
                                </a>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {/* TAB 4: Order Communication Center & Technical RFQs */}
            {portalTab === "threads" && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Order & RFQ Rich Multi-Modal Technical Chat (PDF / Pictures / Excel / Camera) */}
                <section className="lg:col-span-7 space-y-3">
                  <div className="rounded-xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-slate-900 dark:text-white">
                        {tr(
                          lang,
                          "محادثة طلب قطع الغيار والمرفقات الفنية",
                          "Spare Part Request Chat & Technical Attachments"
                        )}
                      </h2>
                      <p className="text-xs text-slate-500">
                        {tr(
                          lang,
                          "محادثة فورية مستقلة لكل طلب أو تسعير مدعومة بملفات PDF والصور وجداول Excel والتقاط الكاميرا.",
                          "Dedicated real-time chat per spare part order or RFQ with PDF, Pictures, Excel, and Live Camera."
                        )}
                      </p>
                    </div>

                    {availableChatRequests.length > 0 && (
                      <select
                        value={activeChatRequest?.refCode || ""}
                        onChange={(e) => setSelectedRequestChatRef(e.target.value)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono text-xs"
                      >
                        {availableChatRequests.map((reqItem) => (
                          <option key={reqItem.refCode} value={reqItem.refCode}>
                            {reqItem.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {activeChatRequest ? (
                    <SpmpRichChatPanel
                      lang={lang}
                      kind="request"
                      storeSlug={activeStore.slug}
                      targetKey={activeChatRequest.refCode}
                      titleAr={`محادثة الطلب ${activeChatRequest.refCode}`}
                      titleEn={`Request Thread ${activeChatRequest.refCode}`}
                      subtitleAr={activeChatRequest.subtitle}
                      subtitleEn={activeChatRequest.subtitle}
                      senderSide="client"
                      senderName={activeClient?.nameAr || tr(lang, "عميل بوابة المتجر", "Portal Client")}
                      senderRole={tr(lang, "عميل / ورشة معتمدة", "Verified Workshop Client")}
                      messagesMaxHeightClass="max-h-[420px]"
                    />
                  ) : (
                    <div className="rounded-xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-8 text-center text-xs text-slate-500">
                      {tr(
                        lang,
                        "سجّل طلب قطع غيار أو ارفع طلب عرض سعر (RFQ) لفتح قناة المحادثة والمرفقات.",
                        "Submit a spare part order or technical RFQ to start an attachment-enabled thread."
                      )}
                    </div>
                  )}
                </section>

                {/* Quick Technical RFQ & Store Quotes */}
                <section className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-5 space-y-4">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {tr(lang, "طلبات التسعير الخاصة وعروض المتجر (RFQ)", "Technical RFQs & Official Quotes")}
                  </h2>
                  <form onSubmit={handleRfqSubmit} className="space-y-2.5 text-xs">
                    <input
                      type="text"
                      required
                      value={rfqPartName}
                      onChange={(e) => setRfqPartName(e.target.value)}
                      placeholder={tr(lang, "اسم القطعة المطلوبة *", "Requested Part Name *")}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        dir="ltr"
                        value={rfqSkuOem}
                        onChange={(e) => setRfqSkuOem(e.target.value)}
                        placeholder="OEM / SKU"
                        className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                      />
                      <input
                        type="text"
                        dir="ltr"
                        value={rfqKva}
                        onChange={(e) => setRfqKva(e.target.value)}
                        placeholder="kVA (e.g. 250 kVA)"
                        className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={rfqVinNotes}
                        onChange={(e) => setRfqVinNotes(e.target.value)}
                        placeholder={tr(lang, "رقم الشاصي VIN", "17-char VIN / Serial")}
                        className="sm:col-span-2 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                      />
                      <input
                        type="number"
                        min={1}
                        value={rfqQty}
                        onChange={(e) => setRfqQty(Math.max(1, Number(e.target.value) || 1))}
                        className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                      />
                    </div>
                    <button
                      type="submit"
                      className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                    >
                      {tr(lang, "رفع طلب عرض سعر", "Submit Technical RFQ")}
                    </button>
                  </form>

                  <div className="divide-y divide-slate-200 dark:divide-[#1c382f] border-t border-slate-200 dark:border-[#1c382f] pt-2 max-h-60 overflow-y-auto">
                    {storeRfqs.map((rfq) => (
                      <div key={rfq.id} className="py-2.5 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-bold truncate">
                            {rfq.rfqNumber} · {rfq.partName}
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setSelectedRequestChatRef(rfq.rfqNumber)}
                              className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline"
                            >
                              {tr(lang, "محادثة الطلب", "Open Chat")}
                            </button>
                            <span className="text-slate-400">·</span>
                            <button
                              type="button"
                              onClick={() => setPrintDoc({ kind: "quote", rfq })}
                              className="text-slate-600 dark:text-slate-300 font-semibold hover:underline"
                            >
                              {tr(lang, "طباعة", "Print")}
                            </button>
                          </div>
                        </div>
                        {rfq.quotedPrice !== undefined && rfq.quotedCurrency && (
                          <p className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                            {formatMoney(rfq.quotedPrice, rfq.quotedCurrency)}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}

            {/* TAB 5: Invoices & Running Customer Account Statement (COA-6 Sub-Ledger) */}
            {portalTab === "statement" && (
              <section className="rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                      {tr(
                        lang,
                        `الفواتير وكشف الحساب المالي — حساب فرعي #${activeClient.coaSubAccountCode}`,
                        `Invoices & Statement of Account — Sub-Ledger #${activeClient.coaSubAccountCode}`
                      )}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {tr(
                        lang,
                        "كشف حساب تفصيلي مطابق لدفتر الأستاذ ذي الـ 6 أجيال (الرصيد الافتتاحي + الفواتير المعتمدة − سندات القبض).",
                        "Real-time running customer statement reconciled against the store's 6-tier Chart of Accounts."
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setPrintDoc({
                          kind: "statement",
                          client: activeClient,
                          statement,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors whitespace-nowrap"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>{tr(lang, "طباعة كشف الحساب QR", "Print QR Statement")}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleExportStatementCsv}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#214237] hover:border-emerald-500 text-xs font-semibold transition-colors whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{tr(lang, "تصدير CSV", "Export CSV")}</span>
                    </button>
                  </div>
                </div>

                {/* Statement KPI Summary Row */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1f3c32] bg-slate-50 dark:bg-[#091511]">
                    <p className="text-slate-500">{tr(lang, "الرصيد الافتتاحي", "Opening Balance")}</p>
                    <p className="text-base font-extrabold font-mono tabular-nums mt-1">
                      {formatMoney(statement.openingBalance, activeClient.currency)}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1f3c32] bg-slate-50 dark:bg-[#091511]">
                    <p className="text-slate-500">{tr(lang, "إجمالي الفواتير (مدين)", "Total Debits")}</p>
                    <p className="text-base font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
                      {formatMoney(statement.totalDebits, activeClient.currency)}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1f3c32] bg-slate-50 dark:bg-[#091511]">
                    <p className="text-slate-500">{tr(lang, "إجمالي المسدد (دائن)", "Total Credits")}</p>
                    <p className="text-base font-extrabold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
                      {formatMoney(statement.totalCredits, activeClient.currency)}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1f3c32] bg-slate-50 dark:bg-[#091511]">
                    <p className="text-slate-500">{tr(lang, "الرصيد النهائي المستحق", "Closing Balance Due")}</p>
                    <p className="text-base font-extrabold font-mono tabular-nums text-amber-600 dark:text-amber-400 mt-1">
                      {formatMoney(statement.balanceDue, activeClient.currency)}
                    </p>
                  </div>
                </div>

                {/* Running Ledger Table */}
                <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                  <table className="w-full text-xs text-start">
                    <thead className="bg-slate-50 dark:bg-[#091511] border-b border-slate-200 dark:border-[#1c382f]">
                      <tr>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "التاريخ", "Date")}
                        </th>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "المرجع", "Reference")}
                        </th>
                        <th className="py-3 px-4 text-start font-semibold">
                          {tr(lang, "البيان وتفاصيل الأصناف", "Description & Line Items")}
                        </th>
                        <th className="py-3 px-4 text-end font-semibold">
                          {tr(lang, "مدين (DR)", "Debit")}
                        </th>
                        <th className="py-3 px-4 text-end font-semibold">
                          {tr(lang, "دائن (CR)", "Credit")}
                        </th>
                        <th className="py-3 px-4 text-end font-semibold">
                          {tr(lang, "الرصيد التراكمي", "Running Balance")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                      {statement.rows.map((row) => (
                        <tr key={row.id}>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {row.date}
                          </td>
                          <td className="py-2.5 px-4 font-mono font-bold">{row.reference}</td>
                          <td className="py-2.5 px-4">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {tr(lang, row.descriptionAr, row.descriptionEn)}
                            </div>
                            {row.itemsSummary && (
                              <div className="text-[11px] text-slate-500">{row.itemsSummary}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-end font-mono tabular-nums">
                            {row.debit > 0 ? formatMoney(row.debit, activeClient.currency) : "—"}
                          </td>
                          <td className="py-2.5 px-4 text-end font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                            {row.credit > 0 ? formatMoney(row.credit, activeClient.currency) : "—"}
                          </td>
                          <td className="py-2.5 px-4 text-end font-mono font-bold tabular-nums">
                            {formatMoney(row.runningBalance, activeClient.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* TAB 6: Payments & QR Receipts */}
            {portalTab === "payments" && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 space-y-4">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {tr(lang, "إرسال إشعار سداد مالي", "Submit Payment Transfer Proof")}
                  </h2>
                  <div className="grid grid-cols-2 gap-2">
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
                      <button
                        key={m}
                        type="button"
                        onClick={() => setPayMethod(m)}
                        className={`py-2 px-3 rounded-lg border text-xs font-semibold text-start transition-colors ${payMethod === m
                          ? "border-emerald-600 bg-emerald-600 text-white"
                          : "border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                          }`}
                      >
                        {labelPaymentMethod(lang, m)}
                      </button>
                    ))}
                  </div>

                  <form onSubmit={handlePaymentSubmit} className="space-y-3 text-xs">
                    <div>
                      <label className="block font-semibold mb-1">
                        {tr(lang, "الطلب / الفاتورة المرتبطة", "Linked Invoice / Order")}
                      </label>
                      <select
                        value={payOrderNum || clientOrders[0]?.orderNumber || ""}
                        onChange={(e) => setPayOrderNum(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                      >
                        {clientOrders.map((ord) => (
                          <option key={ord.id} value={ord.orderNumber}>
                            {ord.orderNumber} — {formatMoney(ord.totalAmount, ord.currency)}
                          </option>
                        ))}
                        <option value="ACCOUNT-SETTLEMENT">
                          {tr(lang, "دفعة سداد على الحساب الجاري", "Running Account Payment")}
                        </option>
                      </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="number"
                        step="0.01"
                        min={1}
                        required
                        value={payAmount}
                        onChange={(e) => setPayAmount(e.target.value)}
                        placeholder={tr(lang, "المبلغ *", "Amount *")}
                        className="sm:col-span-2 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                      />
                      <select
                        value={payCurrency}
                        onChange={(e) => setPayCurrency(e.target.value as Currency)}
                        className="px-2 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                      >
                        <option value="YER">YER</option>
                        <option value="SAR">SAR</option>
                        <option value="USD">USD</option>
                      </select>
                    </div>

                    <input
                      type="text"
                      required
                      dir="ltr"
                      value={payRef}
                      onChange={(e) => setPayRef(e.target.value)}
                      placeholder={tr(
                        lang,
                        "رقم مرجع الحوالة / الإيداع *",
                        "Transfer Reference (e.g. KRM-889120) *"
                      )}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                    />

                    <input
                      type="text"
                      value={payNotes}
                      onChange={(e) => setPayNotes(e.target.value)}
                      placeholder={tr(lang, "بيان السداد (اختياري)", "Notes (Optional)")}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                    />

                    <button
                      type="submit"
                      className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                    >
                      {tr(lang, "إرسال إشعار السداد للمحاسب", "Submit Payment Proof")}
                    </button>
                  </form>
                </section>

                <section className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 space-y-4">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {tr(lang, "سندات القبض وإيصالات السداد", "Payment Receipts & Vouchers")}
                  </h2>
                  <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded-xl">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 dark:bg-[#091511] border-b border-slate-200 dark:border-[#1c382f]">
                        <tr>
                          <th className="py-2.5 px-3 text-start font-semibold">
                            {tr(lang, "السند", "Receipt")}
                          </th>
                          <th className="py-2.5 px-3 text-start font-semibold">
                            {tr(lang, "القناة والمرجع", "Channel & Ref")}
                          </th>
                          <th className="py-2.5 px-3 text-end font-semibold">
                            {tr(lang, "المبلغ", "Amount")}
                          </th>
                          <th className="py-2.5 px-3 text-end font-semibold">
                            {tr(lang, "الحالة", "Status")}
                          </th>
                          <th className="py-2.5 px-3 text-end font-semibold">
                            {tr(lang, "إيصال QR", "Receipt")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                        {clientProofs.map((pp) => (
                          <tr key={pp.id}>
                            <td className="py-2.5 px-3 font-mono font-bold">{pp.referenceCode}</td>
                            <td className="py-2.5 px-3">
                              <div>{labelPaymentMethod(lang, pp.method)}</div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {pp.transferReference}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-end font-mono font-bold tabular-nums">
                              {formatMoney(pp.amount, pp.currency)}
                            </td>
                            <td className="py-2.5 px-3 text-end font-semibold">
                              {pp.status === "approved"
                                ? tr(lang, "معتمد", "Approved")
                                : pp.status === "rejected"
                                  ? tr(lang, "مرفوض", "Rejected")
                                  : tr(lang, "قيد المراجعة", "Pending")}
                            </td>
                            <td className="py-2.5 px-3 text-end">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => setPrintDoc({ kind: "receipt", proof: pp })}
                                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#214237] hover:border-emerald-500 font-semibold"
                                >
                                  {tr(lang, "طباعة", "Print")}
                                </button>
                                <a
                                  href={buildReceiptWhatsAppUrl({
                                    lang,
                                    store: activeStore,
                                    targetPhone: storeWaPhone,
                                    proof: pp,
                                  })}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-2 py-1 rounded-lg border border-emerald-600/60 text-emerald-700 dark:text-emerald-300"
                                >
                                  <MessageCircle className="w-3.5 h-3.5" />
                                </a>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}

            {/* TAB 7: Workshop Profile & Saved Fleet Vehicles / Generators */}
            {portalTab === "profile" && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 space-y-4 text-xs">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>{tr(lang, "بيانات ملف الورشة / العميل", "Workshop Account Profile")}</span>
                  </h2>
                  <dl className="divide-y divide-slate-200 dark:divide-[#1c382f]">
                    <div className="py-2.5 flex justify-between gap-2">
                      <dt className="text-slate-500">{tr(lang, "الاسم التجاري:", "Account Name:")}</dt>
                      <dd className="font-bold">{tr(lang, activeClient.nameAr, activeClient.nameEn)}</dd>
                    </div>
                    <div className="py-2.5 flex justify-between gap-2">
                      <dt className="text-slate-500">{tr(lang, "المسؤول:", "Contact Person:")}</dt>
                      <dd className="font-semibold">{activeClient.contactPerson}</dd>
                    </div>
                    <div className="py-2.5 flex justify-between gap-2">
                      <dt className="text-slate-500">{tr(lang, "رقم الجوال:", "Phone:")}</dt>
                      <dd className="font-mono" dir="ltr">
                        {activeClient.phone}
                      </dd>
                    </div>
                    <div className="py-2.5 flex justify-between gap-2">
                      <dt className="text-slate-500">
                        {tr(lang, "رقم الحساب الفرعي (COA-6):", "COA-6 Sub-Account:")}
                      </dt>
                      <dd className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                        {activeClient.coaSubAccountCode}
                      </dd>
                    </div>
                    {activeClient.taxOrCrNumber && (
                      <div className="py-2.5 flex justify-between gap-2">
                        <dt className="text-slate-500">
                          {tr(lang, "السجل التجاري / الضريبي:", "CR / Tax No.:")}
                        </dt>
                        <dd className="font-mono">{activeClient.taxOrCrNumber}</dd>
                      </div>
                    )}
                  </dl>
                </section>

                <section className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-[#1b362d] bg-white dark:bg-[#0c1b16] p-6 space-y-4 text-xs">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <Truck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span>
                        {tr(
                          lang,
                          "أسطول المركبات والمولدات المسجلة للمطابقة الفورية",
                          "Saved Workshop Fleet Vehicles & Generators"
                        )}
                      </span>
                    </h2>
                    <p className="text-slate-500 mt-0.5">
                      {tr(
                        lang,
                        "احفظ المركبات أو المولدات المتكررة لفلترة كتالوج المتجر بنقرة واحدة.",
                        "Save recurring vehicles or diesel generators to filter compatible spare parts in 1 click."
                      )}
                    </p>
                  </div>

                  <div className="space-y-2">
                    {activeClient.fleetAssets.map((asset) => (
                      <div
                        key={asset.id}
                        className="p-3.5 rounded-xl border border-slate-200 dark:border-[#1f3c32] bg-slate-50 dark:bg-[#091511] flex flex-wrap items-center justify-between gap-3"
                      >
                        <div>
                          <p className="font-bold text-slate-900 dark:text-white">
                            {asset.label}
                            {asset.makeModel ? ` — ${asset.makeModel}` : ""}
                            {asset.year ? ` (${asset.year})` : ""}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500">
                            VIN/SN: {asset.vinOrSerial}
                            {asset.kvaRating ? ` · ${asset.kvaRating} kVA` : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveFleetFilterId(asset.id);
                            setPortalTab("catalog");
                          }}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap"
                        >
                          {tr(lang, "عرض القطع المطابقة", "Show Matching Parts")}
                        </button>
                      </div>
                    ))}
                  </div>

                  <form
                    onSubmit={handleAddFleetAsset}
                    className="pt-3 border-t border-slate-200 dark:border-[#193229] grid grid-cols-1 sm:grid-cols-2 gap-2.5"
                  >
                    <input
                      type="text"
                      required
                      value={assetLabel}
                      onChange={(e) => setAssetLabel(e.target.value)}
                      placeholder={tr(
                        lang,
                        "تسمية الأصل (مثال: مولد الفندق 250kVA)",
                        "Asset Label (e.g. Site Genset #2)"
                      )}
                      className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                    />
                    <input
                      type="text"
                      required
                      value={assetMakeModel}
                      onChange={(e) => setAssetMakeModel(e.target.value)}
                      placeholder={tr(
                        lang,
                        "الطراز (مثال: Toyota Hilux / Perkins 1106)",
                        "Make & Model (e.g. Toyota Hilux)"
                      )}
                      className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f]"
                    />
                    <input
                      type="text"
                      dir="ltr"
                      value={assetVinOrSerial}
                      onChange={(e) => setAssetVinOrSerial(e.target.value)}
                      placeholder="VIN / Engine Serial"
                      className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        value={assetYear}
                        onChange={(e) => setAssetYear(e.target.value)}
                        placeholder="2022"
                        className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                      />
                      <input
                        type="number"
                        value={assetKva}
                        onChange={(e) => setAssetKva(e.target.value)}
                        placeholder="kVA"
                        className="px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#08130f] font-mono"
                      />
                    </div>
                    <div className="sm:col-span-2 flex justify-end">
                      <button
                        type="submit"
                        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold inline-flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{tr(lang, "إضافة لأسطول الورشة", "Save to Workshop Fleet")}</span>
                      </button>
                    </div>
                  </form>
                </section>
              </div>
            )}

            {/* TAB 8: Live Google Maps Warehouse Locator & Workshop Delivery ETA */}
            {portalTab === "delivery_map" && (
              <SpmpGoogleMapsHub
                scope="store"
                storeCityQuery={tr(
                  lang,
                  `${activeClient.cityAr || activeStore.cityAr} قطع غيار وورش صيانة`,
                  `${activeStore.cityEn} spare parts workshops`
                )}
                titleAr={`خريطة مواقع مستودعات ${activeStore.nameAr} وحساب مسار التوصيل لورشتك`}
                titleEn={`${activeStore.nameEn} Warehouse Locator & Workshop Delivery Route Calculator`}
                onApplyRouteToForm={(summary) => {
                  setDeliveryMode("delivery");
                  setPreferredWindow(
                    `${summary.destinationLabel} (${summary.distanceKm} km · ~${summary.durationMinutes} min)`
                  );
                  setPortalTab("new_order");
                  showToast(
                    "تم نسخ مسار التوصيل ووقت الوصول المقدر إلى نموذج طلب التوريد",
                    "Applied delivery route & ETA into your Supply Order form"
                  );
                }}
              />
            )}
          </div>
        )}
      </main>

      <BrandedPrintModal
        lang={lang}
        store={activeStore}
        branding={storeBranding}
        document={printDoc}
        whatsappHref={
          printDoc?.kind === "order"
            ? buildOrderWhatsAppUrl({
              lang,
              store: activeStore,
              targetPhone: storeWaPhone,
              order: printDoc.order,
            })
            : printDoc?.kind === "quote"
              ? buildQuoteWhatsAppUrl({
                lang,
                store: activeStore,
                targetPhone: storeWaPhone,
                rfq: printDoc.rfq,
              })
              : printDoc?.kind === "receipt"
                ? buildReceiptWhatsAppUrl({
                  lang,
                  store: activeStore,
                  targetPhone: storeWaPhone,
                  proof: printDoc.proof,
                })
                : buildWhatsAppHref(
                  storeWaPhone,
                  tr(
                    lang,
                    `كشف حساب العميل — ${activeStore.nameAr}`,
                    `Customer Account Statement — ${activeStore.nameEn}`
                  )
                )
        }
        onClose={() => setPrintDoc(null)}
      />

      <CartDrawer storeSlugContext={activeStore.slug} />

      <OrderStatusLookupModal
        open={orderCheckOpen}
        onClose={() => setOrderCheckOpen(false)}
        storeSlugFilter={activeStore.slug}
      />

      <QuickPartRfqDrawer
        open={quickRfqOpen}
        onClose={() => setQuickRfqOpen(false)}
        lang={lang}
        stores={state.stores}
        defaultStoreSlug={activeStore.slug}
        lockStore
        initialPartQuery={catalogSearch}
        initialMake={catalogBrandFilter}
        defaultCustomerName={activeClient?.nameAr}
        defaultCustomerPhone={activeClient?.phone}
        onSubmitRfq={submitRfq}
      />
      {portalLightboxPart && (
        <ImageLightbox
          part={portalLightboxPart}
          qty={qtyMap[portalLightboxPart.id] ?? 1}
          onClose={() => setPortalLightboxPart(null)}
        />
      )}
    </div>
  );
};

export interface QuickOrderLineInput {
  rawSku: string;
  qty: number;
}

export function parseQuickOrderLines(rawText: string): QuickOrderLineInput[] {
  return rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [skuPart, qtyPart] = line.split(/[;,\t]+/).map((s) => s.trim());
      const parsedQty = Number.parseInt(qtyPart || "1", 10);
      return {
        rawSku: skuPart || "",
        qty: Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : 1,
      };
    })
    .filter((item) => item.rawSku.length > 0);
}

export interface QuickOrderPreviewLineResult {
  rawSku: string;
  qty: number;
  status: "RESOLVED" | "UNKNOWN_SKU" | "INSUFFICIENT_STOCK" | "MULTI_STORE_SPLIT";
  partId?: string;
  skuCanonical?: string;
  title?: string;
  storeId?: string;
  storeName?: string;
  unitPrice?: number;
  currencyCode?: string;
  tierApplied?: string;
  fitmentClassification?: "VERIFIED_FIT" | "CONDITIONAL_FIT" | "UNVERIFIED";
}

export async function previewQuickOrderBatch(
  rawText: string,
  vehicle: {
    make?: string;
    model?: string;
    year?: number;
    engine_spec?: string;
    chassis_code?: string;
  } | null,
  token?: string | null
): Promise<{ lines: QuickOrderPreviewLineResult[] }> {
  const parsed = parseQuickOrderLines(rawText);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch("/api/v1/quick-order/preview", {
    method: "POST",
    headers,
    body: JSON.stringify({
      lines: parsed.map((l) => ({
        sku: l.rawSku,
        qty: l.qty,
        ...(vehicle ?? {}),
      })),
    }),
  });
  if (!res.ok) {
    throw new Error(`Quick-order preview failed (${res.status})`);
  }
  return (await res.json()) as { lines: QuickOrderPreviewLineResult[] };
}

export async function fetchBuyerVehicles(token?: string | null) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch("/api/v1/me/vehicles", { headers });
  if (!res.ok) return [];
  return res.json();
}

export async function fetchBuyerOrders(cursor?: string | null, token?: string | null) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const params = new URLSearchParams({ buyer: "me", limit: "25" });
  if (cursor) params.set("cursor", cursor);
  const res = await fetch(`/api/v1/orders?${params.toString()}`, { headers });
  if (!res.ok) return { items: [], nextCursor: null };
  return res.json();
}

export async function createSubOrderRma(
  subOrderId: string,
  idempotencyKey: string,
  payload: Record<string, unknown>,
  token?: string | null
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api/v1/sub-orders/${encodeURIComponent(subOrderId)}/rmas`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`RMA request failed (${res.status})`);
  }
  return res.json();
}

export function useClientPortalWorkflows(token?: string | null) {
  const [quickOrderRaw, setQuickOrderRaw] = useState("");
  const [previewLines, setPreviewLines] = useState<QuickOrderPreviewLineResult[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const runQuickOrderPreview = useCallback(
    async (
      vehicle?: {
        make?: string;
        model?: string;
        year?: number;
        engine_spec?: string;
        chassis_code?: string;
      } | null
    ) => {
      setPreviewing(true);
      setPreviewError(null);
      try {
        const res = await previewQuickOrderBatch(quickOrderRaw, vehicle ?? null, token);
        setPreviewLines(res.lines ?? []);
      } catch (err) {
        setPreviewError(err instanceof Error ? err.message : "Failed to preview quick order");
      } finally {
        setPreviewing(false);
      }
    },
    [quickOrderRaw, token]
  );

  return {
    quickOrderRaw,
    setQuickOrderRaw,
    parsedQuickLines: parseQuickOrderLines(quickOrderRaw),
    previewLines,
    previewing,
    previewError,
    runQuickOrderPreview,
    fetchBuyerVehicles,
    fetchBuyerOrders,
    createSubOrderRma,
  };
}
