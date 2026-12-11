import type {
  Coa6AccountNode,
  GlAccountCategory,
  JournalEntry,
  VendorRecord,
  WorkshopClientAccount,
} from "../types/spmp.ts";

export interface Coa6RolledNode extends Coa6AccountNode {
  directDebit: number;
  directCredit: number;
  rolledDebit: number;
  rolledCredit: number;
  netBalance: number;
  childrenCount: number;
}

export function createStoreCoa6Nodes(
  storeSlug: string,
  clients: WorkshopClientAccount[],
  vendors: VendorRecord[]
): Coa6AccountNode[] {
  const storeClients = clients.filter((c) => c.storeSlug === storeSlug);
  const storeVendors = vendors.filter((v) => v.storeSlug === storeSlug);

  const mk = (
    code: string,
    parentCode: string | null,
    generation: 1 | 2 | 3 | 4 | 5 | 6,
    nameAr: string,
    nameEn: string,
    category: GlAccountCategory,
    nature: "debit" | "credit",
    isPostable: boolean,
    linkedLegacyCode?: string,
    linkedPartnerId?: string
  ): Coa6AccountNode => ({
    id: `coa-${storeSlug}-${code}`,
    storeSlug,
    code,
    parentCode,
    generation,
    nameAr,
    nameEn,
    category,
    nature,
    isPostable,
    linkedLegacyCode,
    linkedPartnerId,
  });

  const base: Coa6AccountNode[] = [
    // ================= 100000 ASSETS =================
    mk("100000", null, 1, "الأصول (Assets)", "Assets", "asset", "debit", false),
    mk("110000", "100000", 2, "الأصول المتداولة", "Current Assets", "asset", "debit", false),
    // Cash, Banks & Yemeni Wallets
    mk("111000", "110000", 3, "النقدية والبنوك والمحافظ الإلكترونية", "Cash, Banks & E-Wallets", "asset", "debit", false),
    mk("111100", "111000", 4, "الصناديق والمحافظ التشغيلية", "Operating Vaults & Wallets", "asset", "debit", false),
    mk("111110", "111100", 5, "خزائن ومحافظ الفرع الرئيسي", "Main Branch Cash & Wallets", "asset", "debit", false),
    mk("111111", "111110", 6, "خزينة النقد الرئيسية (Cash Vault)", "Main Cash Vault", "asset", "debit", true, "1110"),
    mk("111112", "111110", 6, "بنك الكريمي وام فلوس (Kuraimi)", "Kuraimi Bank & M-Floos", "asset", "debit", true, "1111"),
    mk("111113", "111110", 6, "محفظة جوالي الإلكترونية (Jawali)", "Jawali Mobile Wallet", "asset", "debit", true, "1112"),
    mk("111114", "111110", 6, "محفظة ون كاش (OneCash)", "OneCash Digital Wallet", "asset", "debit", true, "1113"),
    mk("111115", "111110", 6, "محفظة جيب الإلكترونية (Jeeb)", "Jeeb Wallet", "asset", "debit", true, "1114"),
    mk("111116", "111110", 6, "الحساب البنكي التجاري (Corporate Bank)", "Corporate Bank Account", "asset", "debit", true, "1115"),

    // Trade Receivables & Workshop Customer Sub-Ledgers
    mk("112000", "110000", 3, "الذمم المدينة التجارية", "Trade Accounts Receivable", "asset", "debit", false),
    mk("112100", "112000", 4, "ذمم عملاء الورش والأساطيل", "Workshop & Fleet Customers AR", "asset", "debit", false),
    mk("112110", "112100", 5, "دفاتر عملاء قطع الغيار المعتمدين", "Verified Workshop Customer Sub-Ledgers", "asset", "debit", false),
    mk("112199", "112110", 6, "ذمم عملاء المبيعات العامة والبوابة", "General Portal & Counter Customers AR", "asset", "debit", true, "1120"),

    // Merchandise Spare Parts Inventory
    mk("113000", "110000", 3, "المخزون السلعي لقطع الغيار والمولدات", "Spare Parts & Genset Inventory", "asset", "debit", false),
    mk("113100", "113000", 4, "مخزون المستودعات والفروع", "Warehouse Merchandise Stock", "asset", "debit", false),
    mk("113110", "113100", 5, "مستودعات قطع الغيار الأصلية والبديلة", "OEM & Aftermarket Parts Stock", "asset", "debit", false),
    mk("113111", "113110", 6, "مخزون قطع الغيار والمولدات المعتمد", "Spare Parts Merchandise Inventory", "asset", "debit", true, "1130"),

    // ================= 200000 LIABILITIES =================
    mk("200000", null, 1, "الالتزامات والخصوم (Liabilities)", "Liabilities", "liability", "credit", false),
    mk("210000", "200000", 2, "الالتزامات المتداولة", "Current Liabilities", "liability", "credit", false),
    mk("211000", "210000", 3, "الذمم الدائنة والموردون", "Accounts Payable", "liability", "credit", false),
    mk("211100", "211000", 4, "ذمم موردي قطع الغيار والوكالات", "Spare Parts Suppliers AP", "liability", "credit", false),
    mk("211110", "211100", 5, "حسابات الموردين المحليين والدوليين", "Local & Regional Vendors Sub-Ledgers", "liability", "credit", false),
    mk("211199", "211110", 6, "ذمم الموردين التجارية العامة", "General Vendor Accounts Payable", "liability", "credit", true, "2110"),

    // ================= 300000 EQUITY =================
    mk("300000", null, 1, "حقوق الملكية ورأس المال (Equity)", "Owner's Equity", "equity", "credit", false),
    mk("310000", "300000", 2, "رأس المال والأرباح المبقاة", "Capital & Retained Earnings", "equity", "credit", false),
    mk("311000", "310000", 3, "رأس المال العامل للمتجر", "Store Working Capital", "equity", "credit", false),
    mk("311100", "311000", 4, "حسابات الشركاء ورأس المال التأسيسي", "Founding Store Capital", "equity", "credit", false),
    mk("311110", "311100", 5, "رأس المال والأرصدة الافتتاحية", "Opening Capital & Equity", "equity", "credit", false),
    mk("311111", "311110", 6, "رأس مال المتجر والأرباح المبقاة", "Store Capital & Opening Equity", "equity", "credit", true, "3110"),

    // ================= 400000 REVENUE =================
    mk("400000", null, 1, "الإيرادات والمبيعات (Revenue)", "Revenue & Sales", "revenue", "credit", false),
    mk("410000", "400000", 2, "إيرادات النشاط التجاري", "Operating Sales Revenue", "revenue", "credit", false),
    mk("411000", "410000", 3, "مبيعات قطع الغيار والمولدات", "Spare Parts & Generator Sales", "revenue", "credit", false),
    mk("411100", "411000", 4, "مبيعات الجملة والورش وبوابة العملاء", "Wholesale, Workshop & Portal Sales", "revenue", "credit", false),
    mk("411110", "411100", 5, "إيرادات مبيعات الفروع والمستودعات", "Branch & Warehouse Parts Revenue", "revenue", "credit", false),
    mk("411111", "411110", 6, "إيرادات مبيعات قطع الغيار والمولدات", "Spare Parts & Genset Sales Revenue", "revenue", "credit", true, "4110"),

    // ================= 500000 COGS & EXPENSES =================
    mk("500000", null, 1, "التكاليف والمصروفات (COGS & Expenses)", "Cost of Sales & Expenses", "expense", "debit", false),
    mk("510000", "500000", 2, "تكلفة البضاعة المباعة (COGS)", "Cost of Goods Sold", "cogs", "debit", false),
    mk("511000", "510000", 3, "تكلفة مبيعات قطع الغيار المنصرفة", "Fulfilled Spare Parts COGS", "cogs", "debit", false),
    mk("511100", "511000", 4, "تكلفة المخزون المسلّم للعملاء", "Delivered Inventory Cost", "cogs", "debit", false),
    mk("511110", "511100", 5, "تكلفة البضاعة المباعة حسب الفرع", "Branch Cost of Goods Sold", "cogs", "debit", false),
    mk("511111", "511110", 6, "تكلفة البضاعة المباعة (COGS)", "Cost of Goods Sold (COGS)", "cogs", "debit", true, "5110"),

    mk("520000", "500000", 2, "المصروفات التشغيلية والإدارية", "Operating & Admin Expenses", "expense", "debit", false),
    mk("521000", "520000", 3, "مصروفات المستودعات والنقل والتسويات", "Warehouse, Dispatch & Variance Expenses", "expense", "debit", false),
    mk("521100", "521000", 4, "مصروفات التشغيل وفروقات الجرد", "Operations & Stock Variance", "expense", "debit", false),
    mk("521110", "521100", 5, "مصروفات تشغيل الفروع", "Branch Operating Expenses", "expense", "debit", false),
    mk("521111", "521110", 6, "مصروفات التشغيل وتسويات الفروقات", "Operating & Stock Variance Expenses", "expense", "debit", true, "5210"),
  ];

  // Dynamic Generation-6 Customer Sub-Ledgers under 112110
  for (const client of storeClients) {
    if (!base.some((n) => n.code === client.coaSubAccountCode)) {
      base.push(
        mk(
          client.coaSubAccountCode,
          "112110",
          6,
          `ذمة العميل: ${client.nameAr}`,
          `Customer AR: ${client.nameEn}`,
          "asset",
          "debit",
          true,
          undefined,
          client.id
        )
      );
    }
  }

  // Dynamic Generation-6 Vendor Sub-Ledgers under 211110
  storeVendors.forEach((vendor, idx) => {
    const subCode = `2111${String(idx + 11).padStart(2, "0")}`;
    if (!base.some((n) => n.code === subCode)) {
      base.push(
        mk(
          subCode,
          "211110",
          6,
          `ذمة المورد: ${vendor.nameAr}`,
          `Vendor AP: ${vendor.nameEn}`,
          "liability",
          "credit",
          true,
          undefined,
          vendor.id
        )
      );
    }
  });

  return base.sort((a, b) => a.code.localeCompare(b.code));
}

export function computeCoa6Rollup(
  nodes: Coa6AccountNode[],
  journals: JournalEntry[],
  clients: WorkshopClientAccount[] = [],
  vendors: VendorRecord[] = []
): {
  rolledNodes: Coa6RolledNode[];
  totalLeafDebit: number;
  totalLeafCredit: number;
  isBalanced: boolean;
} {
  const directMap = new Map<string, { debit: number; credit: number }>();
  const legacyToSix = new Map<string, string>();

  for (const node of nodes) {
    directMap.set(node.code, { debit: 0, credit: 0 });
    if (node.linkedLegacyCode) {
      legacyToSix.set(node.linkedLegacyCode, node.code);
    }
  }

  const addDirect = (code: string, dr: number, cr: number) => {
    const curr = directMap.get(code) || { debit: 0, credit: 0 };
    curr.debit = Math.round((curr.debit + dr) * 100) / 100;
    curr.credit = Math.round((curr.credit + cr) * 100) / 100;
    directMap.set(code, curr);
  };

  // Seed opening balances from workshop clients cleanly against Opening Equity (311111) so Σ DR = Σ CR holds
  for (const client of clients) {
    if (client.openingBalance > 0 && directMap.has(client.coaSubAccountCode)) {
      addDirect(client.coaSubAccountCode, client.openingBalance, 0);
      if (directMap.has("311111")) {
        addDirect("311111", 0, client.openingBalance);
      }
    }
  }

  for (const jrn of journals) {
    if (jrn.status !== "posted") continue;
    for (const line of jrn.lines) {
      let targetCode = line.accountCode;

      if (!directMap.has(targetCode)) {
        // Check if this is 1120 (Customer AR) with a matching workshop client sub-ledger
        if (line.accountCode === "1120" && jrn.partnerName) {
          const matchedClient = clients.find(
            (c) =>
              jrn.partnerName?.toLowerCase().includes(c.nameAr.toLowerCase()) ||
              jrn.partnerName?.toLowerCase().includes(c.nameEn.toLowerCase()) ||
              c.nameAr.toLowerCase().includes((jrn.partnerName || "").toLowerCase())
          );
          if (matchedClient && directMap.has(matchedClient.coaSubAccountCode)) {
            targetCode = matchedClient.coaSubAccountCode;
          } else if (legacyToSix.has("1120")) {
            targetCode = legacyToSix.get("1120")!;
          }
        } else if (line.accountCode === "2110" && jrn.partnerName) {
          const matchedVendor = vendors.find(
            (v) =>
              jrn.partnerName?.toLowerCase().includes(v.nameAr.toLowerCase()) ||
              jrn.partnerName?.toLowerCase().includes(v.nameEn.toLowerCase())
          );
          const vendorNode = matchedVendor
            ? nodes.find((n) => n.linkedPartnerId === matchedVendor.id)
            : undefined;
          if (vendorNode) {
            targetCode = vendorNode.code;
          } else if (legacyToSix.has("2110")) {
            targetCode = legacyToSix.get("2110")!;
          }
        } else if (legacyToSix.has(line.accountCode)) {
          targetCode = legacyToSix.get(line.accountCode)!;
        }
      }

      if (directMap.has(targetCode)) {
        addDirect(targetCode, line.debit, line.credit);
      }
    }
  }

  const childrenByParent = new Map<string, Coa6AccountNode[]>();
  for (const node of nodes) {
    if (node.parentCode) {
      const list = childrenByParent.get(node.parentCode) || [];
      list.push(node);
      childrenByParent.set(node.parentCode, list);
    }
  }

  const memo = new Map<string, { dr: number; cr: number }>();
  const computeRoll = (code: string): { dr: number; cr: number } => {
    const hit = memo.get(code);
    if (hit) return hit;
    const direct = directMap.get(code) || { debit: 0, credit: 0 };
    let dr = direct.debit;
    let cr = direct.credit;
    const kids = childrenByParent.get(code) || [];
    for (const kid of kids) {
      const sub = computeRoll(kid.code);
      dr = Math.round((dr + sub.dr) * 100) / 100;
      cr = Math.round((cr + sub.cr) * 100) / 100;
    }
    const res = { dr, cr };
    memo.set(code, res);
    return res;
  };

  let totalLeafDebit = 0;
  let totalLeafCredit = 0;

  const rolledNodes: Coa6RolledNode[] = nodes.map((node) => {
    const direct = directMap.get(node.code) || { debit: 0, credit: 0 };
    totalLeafDebit = Math.round((totalLeafDebit + direct.debit) * 100) / 100;
    totalLeafCredit = Math.round((totalLeafCredit + direct.credit) * 100) / 100;
    const rolled = computeRoll(node.code);
    const netBalance =
      node.nature === "debit"
        ? Math.round((rolled.dr - rolled.cr) * 100) / 100
        : Math.round((rolled.cr - rolled.dr) * 100) / 100;
    return {
      ...node,
      directDebit: direct.debit,
      directCredit: direct.credit,
      rolledDebit: rolled.dr,
      rolledCredit: rolled.cr,
      netBalance,
      childrenCount: (childrenByParent.get(node.code) || []).length,
    };
  });

  return {
    rolledNodes,
    totalLeafDebit,
    totalLeafCredit,
    isBalanced: Math.abs(totalLeafDebit - totalLeafCredit) < 0.01,
  };
}
