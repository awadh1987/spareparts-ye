import type {
  ConditionGrade,
  Currency,
  DispatchTripStatus,
  GlAccountCategory,
  Language,
  OrderStatus,
  PartVertical,
  PaymentMethod,
  PurchaseOrderStatus,
  RbacPermissionKey,
  StaffRoleId,
  WarehouseStockBucket,
} from "../types/spmp.ts";

export function normalizePartCode(raw: string): string {
  return String(raw || "")
    .replace(/[\s\-./_]+/g, "")
    .toUpperCase();
}

export function formatMoney(amount: number, currency: Currency): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const decimals = currency === "YER" && Number.isInteger(safe) ? 0 : 2;
  const formatted = safe.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: 2,
  });
  return `${formatted} ${currency}`;
}

export function formatDateDdMmYyyy(raw: string): string {
  const clean = String(raw || "").trim();
  if (!clean) return "09 / 12 / 2026";
  // Already dd / mm / yyyy
  const slashMatch = clean.match(/^(\d{2})\s*\/\s*(\d{2})\s*\/\s*(\d{4})/);
  if (slashMatch) {
    return `${slashMatch[1]} / ${slashMatch[2]} / ${slashMatch[3]}`;
  }
  // ISO yyyy-mm-dd [HH:mm]
  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[3]} / ${isoMatch[2]} / ${isoMatch[1]}`;
  }
  return clean;
}

export function formatDateTimeDdMmYyyy(dateObj: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(dateObj.getDate())} / ${pad(dateObj.getMonth() + 1)} / ${dateObj.getFullYear()} ${pad(
    dateObj.getHours()
  )}:${pad(dateObj.getMinutes())}`;
}

export function computeAvailableBucket(
  bucket: Pick<WarehouseStockBucket, "onHand" | "reserved" | "staged" | "damaged">
): number {
  return Math.max(0, bucket.onHand - bucket.reserved - bucket.staged - (bucket.damaged ?? 0));
}

export function tr(lang: Language, ar: string, en: string): string {
  return lang === "ar" ? ar : en;
}

export function labelCondition(lang: Language, grade: ConditionGrade): string {
  const labels: Record<ConditionGrade, { ar: string; en: string }> = {
    oem: { ar: "أصلي وكالة (OEM)", en: "Genuine OEM" },
    aftermarket: { ar: "بديل تجاري (Aftermarket)", en: "Aftermarket" },
    refurbished: { ar: "مجدد مفحوص", en: "Refurbished" },
    used: { ar: "مستعمل نظيف", en: "Used / Recycled" },
  };
  return labels[grade][lang];
}

export function labelVertical(lang: Language, vertical: PartVertical): string {
  const labels: Record<PartVertical, { ar: string; en: string }> = {
    auto_vehicle: { ar: "السيارات والمركبات", en: "Automotive & Vehicles" },
    industrial_generator_machinery: {
      ar: "المولدات والمعدات الصناعية",
      en: "Generators & Heavy Machinery",
    },
  };
  return labels[vertical][lang];
}

export function labelPaymentMethod(lang: Language, method: PaymentMethod): string {
  const labels: Record<PaymentMethod, { ar: string; en: string }> = {
    kuraimi: { ar: "بنك الكريمي (Kuraimi)", en: "Kuraimi Bank" },
    jawali: { ar: "محفظة جوالي (Jawali)", en: "Jawali Wallet" },
    onecash: { ar: "ون كاش (OneCash)", en: "OneCash" },
    jeeb: { ar: "محفظة جيب (Jeeb)", en: "Jeeb Wallet" },
    bank_transfer: { ar: "تحويل بنكي (Bank Transfer)", en: "Bank Transfer" },
    cash: { ar: "خزينة النقد (Cash Vault)", en: "Cash Vault" },
  };
  return labels[method][lang];
}

export function paymentMethodToGlAccount(method: PaymentMethod): {
  code: string;
  nameAr: string;
  nameEn: string;
} {
  switch (method) {
    case "cash":
      return {
        code: "111111",
        nameAr: "الصندوق النقدي الرئيسي (Cash Vault)",
        nameEn: "Cash on hand (Main Vault)",
      };
    case "kuraimi":
      return {
        code: "111211",
        nameAr: "بنك الكريمي وإم فلوس (Kuraimi)",
        nameEn: "Kuraimi Bank & M-Floos",
      };
    case "jawali":
      return {
        code: "111212",
        nameAr: "محفظة جوالي الإلكترونية (Jawali)",
        nameEn: "Jawali Mobile Wallet",
      };
    case "onecash":
      return {
        code: "111213",
        nameAr: "محفظة ون كاش (OneCash)",
        nameEn: "OneCash Digital Wallet",
      };
    case "jeeb":
      return {
        code: "111214",
        nameAr: "محفظة جيب (Jeeb)",
        nameEn: "Jeeb Wallet",
      };
    case "bank_transfer":
      return {
        code: "111215",
        nameAr: "الحساب البنكي التجاري (Corporate Bank)",
        nameEn: "Corporate Bank Account",
      };
  }
}

export interface GlAccountMeta {
  code: string;
  nameAr: string;
  nameEn: string;
  category: GlAccountCategory;
  paymentMethod?: PaymentMethod;
  isControlAccount?: boolean;
}

export const STANDARD_CHART_OF_ACCOUNTS: GlAccountMeta[] = [
  {
    code: "111111",
    nameAr: "الصندوق النقدي الرئيسي (Cash Vault)",
    nameEn: "Cash on hand (Main Vault)",
    category: "asset",
    paymentMethod: "cash",
  },
  {
    code: "111112",
    nameAr: "صندوق العهدة النقدية المستديمة",
    nameEn: "Petty Cash Imprest Fund",
    category: "asset",
  },
  {
    code: "111211",
    nameAr: "بنك الكريمي وإم فلوس (Kuraimi)",
    nameEn: "Kuraimi Bank & M-Floos",
    category: "asset",
    paymentMethod: "kuraimi",
  },
  {
    code: "111212",
    nameAr: "محفظة جوالي الإلكترونية (Jawali)",
    nameEn: "Jawali Mobile Wallet",
    category: "asset",
    paymentMethod: "jawali",
  },
  {
    code: "111213",
    nameAr: "محفظة ون كاش (OneCash)",
    nameEn: "OneCash Digital Wallet",
    category: "asset",
    paymentMethod: "onecash",
  },
  {
    code: "111214",
    nameAr: "محفظة جيب (Jeeb)",
    nameEn: "Jeeb Wallet",
    category: "asset",
    paymentMethod: "jeeb",
  },
  {
    code: "111215",
    nameAr: "الحساب البنكي التجاري (Corporate Bank)",
    nameEn: "Corporate Bank Account",
    category: "asset",
    paymentMethod: "bank_transfer",
  },
  {
    code: "111311",
    nameAr: "حسابات التحصيل والمقاصة",
    nameEn: "Payment clearing account",
    category: "asset",
  },
  {
    code: "111312",
    nameAr: "شيكات برسم التحصيل",
    nameEn: "Cheques Under Collection",
    category: "asset",
  },
  {
    code: "112100",
    nameAr: "حساب مراقبة ذمم العملاء (AR Control)",
    nameEn: "Accounts receivable control",
    category: "asset",
    isControlAccount: true,
  },
  {
    code: "114100",
    nameAr: "حساب مراقبة المخزون السلعي (Inventory Control)",
    nameEn: "Merchandise inventory control",
    category: "asset",
    isControlAccount: true,
  },
  {
    code: "115111",
    nameAr: "ضريبة القيمة المضافة على المدخلات",
    nameEn: "Input VAT Recoverable",
    category: "asset",
  },
  {
    code: "115112",
    nameAr: "رصيد ضريبة الاستقطاع لدى العملاء",
    nameEn: "WHT Receivable / Tax Credits",
    category: "asset",
  },
  {
    code: "121111",
    nameAr: "معدات ومركبات وتجهيزات المستودعات",
    nameEn: "Equipment, Vehicles & Warehouse Fixtures",
    category: "asset",
  },
  {
    code: "121112",
    nameAr: "مجمع إهلاك الممتلكات والمعدات",
    nameEn: "Accumulated Depreciation — PPE",
    category: "asset",
  },
  {
    code: "122111",
    nameAr: "ودائع وضمانات طويلة الأجل",
    nameEn: "Long-Term Security Deposits",
    category: "asset",
  },
  {
    code: "211100",
    nameAr: "حساب مراقبة ذمم الموردين (AP Control)",
    nameEn: "Accounts payable control",
    category: "liability",
    isControlAccount: true,
  },
  {
    code: "212000",
    nameAr: "حساب مراقبة دفعات العملاء المقدمة",
    nameEn: "Customer deposits & advances control",
    category: "liability",
    isControlAccount: true,
  },
  {
    code: "213000",
    nameAr: "حساب مراقبة تأمين القطع المرتجعة (Core)",
    nameEn: "Core deposit liability control",
    category: "liability",
    isControlAccount: true,
  },
  {
    code: "214111",
    nameAr: "مصروفات تشغيلية مستحقة",
    nameEn: "Accrued Operating Expenses",
    category: "liability",
  },
  {
    code: "214114",
    nameAr: "شيكات مؤجلة الدفع للموردين (PDC)",
    nameEn: "Post-Dated Cheques Payable",
    category: "liability",
  },
  {
    code: "215111",
    nameAr: "ضريبة القيمة المضافة على المبيعات",
    nameEn: "Output VAT Payable",
    category: "liability",
  },
  {
    code: "215112",
    nameAr: "ضريبة الاستقطاع في المنبع المستحقة",
    nameEn: "Withholding Tax (WHT) Payable",
    category: "liability",
  },
  {
    code: "215113",
    nameAr: "حساب تسوية إقرار ضريبة القيمة المضافة",
    nameEn: "Net VAT Settlement Clearing",
    category: "liability",
  },
  {
    code: "221111",
    nameAr: "قروض بنكية وتمويل معدات طويل الأجل",
    nameEn: "Long-Term Bank & Equipment Loans",
    category: "liability",
  },
  {
    code: "311111",
    nameAr: "رأس المال والأرصدة الافتتاحية",
    nameEn: "Owner capital & opening equity",
    category: "equity",
  },
  {
    code: "311112",
    nameAr: "مسحوبات وتوزيعات المالك",
    nameEn: "Owner Drawings & Distributions",
    category: "equity",
  },
  {
    code: "312111",
    nameAr: "الأرباح المبقاة",
    nameEn: "Retained Earnings",
    category: "equity",
  },
  {
    code: "321100",
    nameAr: "الأرباح المبقاة ونتائج السنوات السابقة",
    nameEn: "Retained Earnings",
    category: "equity",
  },
  {
    code: "411111",
    nameAr: "إيرادات مبيعات قطع الغيار",
    nameEn: "Spare parts sales revenue",
    category: "revenue",
  },
  {
    code: "412111",
    nameAr: "مردودات ومسموحات المبيعات",
    nameEn: "Sales returns & allowances",
    category: "revenue",
  },
  {
    code: "421114",
    nameAr: "فوائد بنكية وإيرادات تسويات مصرفية",
    nameEn: "Bank Interest & Reconciliation Income",
    category: "revenue",
  },
  {
    code: "511111",
    nameAr: "تكلفة البضاعة المباعة (COGS)",
    nameEn: "Cost of goods sold",
    category: "cogs",
  },
  {
    code: "611111",
    nameAr: "المصروفات التشغيلية وتسويات المخزون",
    nameEn: "Operating & stock variance expenses",
    category: "expense",
  },
  {
    code: "611115",
    nameAr: "عمولات ومصاريف بنكية ومحافظ إلكترونية",
    nameEn: "Bank & Wallet Charges & Commissions",
    category: "expense",
  },
];

export function classifyGlAccount(code: string): GlAccountMeta {
  const exact = STANDARD_CHART_OF_ACCOUNTS.find((a) => a.code === code);
  if (exact) return exact;
  if (code.startsWith("1")) {
    return { code, nameAr: `أصل متداول (${code})`, nameEn: `Current Asset (${code})`, category: "asset" };
  }
  if (code.startsWith("2")) {
    return { code, nameAr: `التزامات (${code})`, nameEn: `Liability (${code})`, category: "liability" };
  }
  if (code.startsWith("3")) {
    return { code, nameAr: `حقوق ملكية (${code})`, nameEn: `Equity (${code})`, category: "equity" };
  }
  if (code.startsWith("4")) {
    return { code, nameAr: `إيرادات مبيعات (${code})`, nameEn: `Sales Revenue (${code})`, category: "revenue" };
  }
  if (code.startsWith("5") && code !== "5210") {
    return { code, nameAr: `تكلفة مبيعات (${code})`, nameEn: `Cost of Goods Sold (${code})`, category: "cogs" };
  }
  return { code, nameAr: `مصروفات (${code})`, nameEn: `Operating Expense (${code})`, category: "expense" };
}

export function labelOrderStatus(lang: Language, status: OrderStatus): string {
  const labels: Record<OrderStatus, { ar: string; en: string }> = {
    submitted: { ar: "طلب جديد", en: "Submitted" },
    confirmed: { ar: "مؤكد ومحجوز", en: "Confirmed & Reserved" },
    staged: { ar: "مجهز للصرف", en: "Staged for Dispatch" },
    fulfilled: { ar: "تم التسليم", en: "Fulfilled" },
    cancelled: { ar: "ملغي", en: "Cancelled" },
  };
  return labels[status][lang];
}

export function labelPoStatus(lang: Language, status: PurchaseOrderStatus): string {
  const labels: Record<PurchaseOrderStatus, { ar: string; en: string }> = {
    po_draft: { ar: "مسودة أمر شراء (po_draft)", en: "Draft PO (po_draft)" },
    po_sent: { ar: "مرسل للمورد (po_sent)", en: "Sent to Vendor (po_sent)" },
    grn_receiving: { ar: "قيد الفحص والاستلام (grn_receiving)", en: "QC & Receiving (grn_receiving)" },
    grn_posted: { ar: "تم الاستلام والترحيل (grn_posted)", en: "GRN Posted (grn_posted)" },
  };
  return labels[status][lang];
}

export function labelTripStatus(lang: Language, status: DispatchTripStatus): string {
  const labels: Record<DispatchTripStatus, { ar: string; en: string }> = {
    trip_planned: { ar: "رحلة مجدولة (trip_planned)", en: "Planned Trip (trip_planned)" },
    in_transit: { ar: "في الطريق للعميل (in_transit)", en: "In Transit (in_transit)" },
    delivered: { ar: "تم التسليم POD (delivered)", en: "POD Delivered (delivered)" },
    partial_return: { ar: "تسليم جزئي / مرتجع (partial_return)", en: "Partial Return POD (partial_return)" },
  };
  return labels[status][lang];
}

export interface StaffRoleDefinition {
  id: StaffRoleId;
  nameAr: string;
  nameEn: string;
  summaryAr: string;
  summaryEn: string;
  financialApprove?: boolean;
  glPosting?: boolean;
  periodClosing?: boolean;
  readOnlyFlag?: boolean;
  permissions: Record<RbacPermissionKey, boolean>;
}

export const STAFF_ROLES: StaffRoleDefinition[] = [
  {
    id: "store_admin",
    nameAr: "مالك / مدير المتجر (Store Owner)",
    nameEn: "Store Owner / Admin",
    summaryAr: "صلاحية كاملة على الكتالوج والمشتريات والمستودعات والتوصيل والمحاسبة وإقفال الفترات",
    summaryEn: "Full operational, financial, period-closing, governance, and backup permissions",
    financialApprove: true,
    glPosting: true,
    periodClosing: true,
    readOnlyFlag: false,
    permissions: {
      manage_catalog: true,
      manage_sales_rfqs: true,
      manage_procurement: true,
      manage_warehouse_stock: true,
      manage_dispatch_pod: true,
      manage_treasury_accounting: true,
      manage_governance: true,
      manage_settings_backup: true,
    },
  },
  {
    id: "accountant",
    nameAr: "كبير المحاسبين (Chief Accountant)",
    nameEn: "Chief Accountant",
    summaryAr: "إدارة شجرة الحسابات السداسية COA-6، القيود، سندات القبض، الموردين، والقوائم المالية",
    summaryEn: "Manages COA-6 tree, GL journals, customer receipts, vendor bills, and financial statements",
    financialApprove: true,
    glPosting: true,
    periodClosing: true,
    readOnlyFlag: false,
    permissions: {
      manage_catalog: false,
      manage_sales_rfqs: false,
      manage_procurement: false,
      manage_warehouse_stock: false,
      manage_dispatch_pod: false,
      manage_treasury_accounting: true,
      manage_governance: false,
      manage_settings_backup: false,
    },
  },
  {
    id: "sales_reviewer",
    nameAr: "مبيعات وبوابة العملاء (Sales & Portal)",
    nameEn: "Sales & Portal Officer",
    summaryAr: "اعتماد طلبات الورش وبوابة العملاء، تسعير RFQ، والمحادثة الفنية مع العملاء",
    summaryEn: "Confirms workshop portal orders, prices RFQs, and manages technical threads",
    financialApprove: false,
    glPosting: false,
    periodClosing: false,
    readOnlyFlag: false,
    permissions: {
      manage_catalog: false,
      manage_sales_rfqs: true,
      manage_procurement: false,
      manage_warehouse_stock: false,
      manage_dispatch_pod: false,
      manage_treasury_accounting: false,
      manage_governance: false,
      manage_settings_backup: false,
    },
  },
  {
    id: "purchasing_officer",
    nameAr: "مسؤول المشتريات والتوريد (Procurement)",
    nameEn: "Procurement Officer",
    summaryAr: "إدارة الموردين، أوامر الشراء PO، قيد استلام وارد GRN، وتحديث الأصناف",
    summaryEn: "Manages vendor directory, PO lifecycle, direct GRN receiving, and catalog onboarding",
    financialApprove: false,
    glPosting: false,
    periodClosing: false,
    readOnlyFlag: false,
    permissions: {
      manage_catalog: true,
      manage_sales_rfqs: false,
      manage_procurement: true,
      manage_warehouse_stock: false,
      manage_dispatch_pod: false,
      manage_treasury_accounting: false,
      manage_governance: false,
      manage_settings_backup: false,
    },
  },
  {
    id: "warehouse_operator",
    nameAr: "أمين المستودع (Warehouse Keeper)",
    nameEn: "Warehouse Operator",
    summaryAr: "استلام وفحص GRN، الأرصدة الأربعة، التحويلات المخزنية، وتجزئة الوحدات",
    summaryEn: "Handles GRN receiving, 4-bucket stock transfers, pick/pack staging, and unit splits",
    financialApprove: false,
    glPosting: false,
    periodClosing: false,
    readOnlyFlag: false,
    permissions: {
      manage_catalog: false,
      manage_sales_rfqs: false,
      manage_procurement: true,
      manage_warehouse_stock: true,
      manage_dispatch_pod: false,
      manage_treasury_accounting: false,
      manage_governance: false,
      manage_settings_backup: false,
    },
  },
  {
    id: "dispatch_coordinator",
    nameAr: "منسق الإرساليات والتوصيل (Dispatch & POD)",
    nameEn: "Dispatch Coordinator",
    summaryAr: "جدولة رحلات التوصيل، إصدار بوالص الحمولة، وتأكيد إثبات التسليم POD",
    summaryEn: "Plans dispatch trips, prints manifests, and records POD deliveries/returns",
    financialApprove: false,
    glPosting: false,
    periodClosing: false,
    readOnlyFlag: false,
    permissions: {
      manage_catalog: false,
      manage_sales_rfqs: false,
      manage_procurement: false,
      manage_warehouse_stock: false,
      manage_dispatch_pod: true,
      manage_treasury_accounting: false,
      manage_governance: false,
      manage_settings_backup: false,
    },
  },
  {
    id: "auditor_readonly",
    nameAr: "مراجع رقابي — قراءة فقط (Auditor)",
    nameEn: "Internal Auditor (Read-Only)",
    summaryAr: "تصفح ومراجعة كافة القيود والمخازن وسجل التدقيق دون أي صلاحية تعديل أو ترحيل",
    summaryEn: "Full read-only audit visibility across GL, stock, and logs with zero write access",
    financialApprove: false,
    glPosting: false,
    periodClosing: false,
    readOnlyFlag: true,
    permissions: {
      manage_catalog: false,
      manage_sales_rfqs: false,
      manage_procurement: false,
      manage_warehouse_stock: false,
      manage_dispatch_pod: false,
      manage_treasury_accounting: false,
      manage_governance: false,
      manage_settings_backup: false,
    },
  },
];

export const RBAC_PERMISSION_LABELS: Record<
  RbacPermissionKey,
  { ar: string; en: string }
> = {
  manage_catalog: { ar: "إدارة الكتالوج وإضافة القطع", en: "Catalog & + Add Part" },
  manage_sales_rfqs: { ar: "تأكيد الطلبات وتسعير RFQ", en: "Order Confirmation & RFQs" },
  manage_procurement: { ar: "الموردون وأوامر الشراء وGRN", en: "Vendors, POs & GRN Receiving" },
  manage_warehouse_stock: { ar: "الأرصدة والتحضير وتجزئة الوحدات", en: "Stock Transfers, Pick/Pack & Split" },
  manage_dispatch_pod: { ar: "رحلات التوصيل وإثبات التسليم POD", en: "Dispatch Trips & POD Sync" },
  manage_treasury_accounting: { ar: "الخزائن والسداد والقيود والقوائم", en: "Treasury, Bills & GL Statements" },
  manage_governance: { ar: "اعتماد طلبات الحوكمة", en: "Governance Maker-Checker Approvals" },
  manage_settings_backup: { ar: "هوية المتجر والنسخ الاحتياطي", en: "Store Settings & JSON Backup" },
};

export function labelStaffRole(lang: Language, roleId: StaffRoleId): string {
  const found = STAFF_ROLES.find((r) => r.id === roleId) || STAFF_ROLES[0];
  return lang === "ar" ? found.nameAr : found.nameEn;
}

export function canStaffRole(roleId: StaffRoleId, perm: RbacPermissionKey): boolean {
  const found = STAFF_ROLES.find((r) => r.id === roleId);
  return found ? Boolean(found.permissions[perm]) : false;
}

// --- Hardened Bidi & Multi-Currency Helpers (Doc 02 / Doc 04 / Doc 05) ---
export function formatBidiCode(code: string | null | undefined): string {
  if (!code) return "";
  return `\u2066${code.trim()}\u2069`; // LRI ... PDI bidi isolation for SKUs/references/VINs inside RTL text
}

export function getBidiCodeProps(code: string | null | undefined) {
  return {
    dir: "ltr" as const,
    className: "font-mono tabular-nums inline-block [unicode-bidi:isolate]",
    children: code ?? "",
  };
}

export function formatCurrencyAmount(
  amount: number,
  currencyCode: string,
  locale: Language = "ar",
  options?: { isIndicative?: boolean; fxRateToBase?: number },
): string {
  const numLocale = locale === "ar" ? "ar-YE-u-nu-latn" : "en-US";
  const formatted = new Intl.NumberFormat(numLocale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
  const baseLabel = `${formatted} ${currencyCode}`;
  if (options?.isIndicative) {
    return locale === "ar" ? `≈ ${baseLabel} (تقديري)` : `≈ ${baseLabel} (Indicative)`;
  }
  return baseLabel;
}
