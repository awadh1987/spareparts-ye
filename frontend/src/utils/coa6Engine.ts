import { isDemoDataEnabled } from "../data/mockSpmpData.ts";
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
    isControlAccount = false,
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
    isControlAccount,
    linkedLegacyCode,
    linkedPartnerId,
  });

  const base: Coa6AccountNode[] = [
    mk("100000", null, 1, "الأصول", "Assets", "asset", "debit", false),
    mk("110000", "100000", 2, "الأصول المتداولة", "Current Assets", "asset", "debit", false),
    mk("111000", "110000", 3, "النقدية والبنوك والمحافظ الإلكترونية", "Cash, Banks & E-Wallets", "asset", "debit", false),
    mk("111100", "111000", 4, "الصناديق النقدية", "Cash Vaults", "asset", "debit", false),
    mk("111110", "111100", 5, "خزائن الفرع الرئيسي", "Main Branch Cash Vaults", "asset", "debit", false),
    mk("111111", "111110", 6, "الصندوق النقدي الرئيسي", "Cash on hand (Main Vault)", "asset", "debit", true, false, "1000"),
    mk("111200", "111000", 4, "البنوك والمحافظ الإلكترونية", "Banks & E-Wallets", "asset", "debit", false),
    mk("111210", "111200", 5, "الحسابات البنكية والمحافظ", "Commercial Banks & Mobile Wallets", "asset", "debit", false),
    mk("111211", "111210", 6, "بنك الكريمي وإم فلوس", "Kuraimi Bank & M-Floos", "asset", "debit", true),
    mk("111212", "111210", 6, "محفظة جوالي الإلكترونية", "Jawali Mobile Wallet", "asset", "debit", true),
    mk("111213", "111210", 6, "محفظة ون كاش", "OneCash Digital Wallet", "asset", "debit", true),
    mk("111214", "111210", 6, "محفظة جيب", "Jeeb Wallet", "asset", "debit", true),
    mk("111215", "111210", 6, "الحساب البنكي التجاري", "Corporate Bank Account", "asset", "debit", true),
    mk("111300", "111000", 4, "حسابات التحصيل والمقاصة", "Payment Clearing & Transit", "asset", "debit", false),
    mk("111310", "111300", 5, "مقاصة المدفوعات الإلكترونية", "Operational Payment Clearing", "asset", "debit", false),
    mk("111311", "111310", 6, "حسابات التحصيل والمقاصة", "Payment clearing account", "asset", "debit", true, false, "1010"),
    mk("112000", "110000", 3, "الذمم المدينة التجارية", "Trade Accounts Receivable", "asset", "debit", false),
    mk("112100", "112000", 4, "حساب مراقبة ذمم العملاء", "Accounts receivable control", "asset", "debit", true, true, "1100"),
    mk("114000", "110000", 3, "المخزون السلعي لقطع الغيار", "Spare Parts Inventory", "asset", "debit", false),
    mk("114100", "114000", 4, "حساب مراقبة المخزون السلعي", "Merchandise inventory control", "asset", "debit", true, true, "1200"),
    mk("200000", null, 1, "الالتزامات والخصوم", "Liabilities", "liability", "credit", false),
    mk("210000", "200000", 2, "الالتزامات المتداولة", "Current Liabilities", "liability", "credit", false),
    mk("211000", "210000", 3, "الذمم الدائنة التجارية", "Trade Accounts Payable", "liability", "credit", false),
    mk("211100", "211000", 4, "حساب مراقبة ذمم الموردين", "Accounts payable control", "liability", "credit", true, true, "2000"),
    mk("212000", "210000", 3, "حساب مراقبة دفعات العملاء المقدمة", "Customer deposits & advances control", "liability", "credit", true, true, "2100"),
    mk("213000", "210000", 3, "حساب مراقبة تأمين القطع المرتجعة (Core)", "Core deposit liability control", "liability", "credit", true, true),
    mk("214000", "210000", 3, "المصروفات والالتزامات المستحقة", "Accrued Operating Liabilities", "liability", "credit", false),
    mk("214100", "214000", 4, "مستحقات المصروفات التشغيلية", "Accrued Operating Payables", "liability", "credit", false),
    mk("214110", "214100", 5, "مصروفات الفروع المستحقة", "Branch Accrued Expenses", "liability", "credit", false),
    mk("214111", "214110", 6, "مصروفات تشغيلية مستحقة", "Accrued Operating Expenses", "liability", "credit", true),
    mk("300000", null, 1, "حقوق الملكية", "Owner Equity", "equity", "credit", false),
    mk("310000", "300000", 2, "رأس المال والأرباح المبقاة", "Capital & Retained Earnings", "equity", "credit", false),
    mk("311000", "310000", 3, "رأس المال المدفوع للمتجر", "Paid-In Store Capital", "equity", "credit", false),
    mk("311100", "311000", 4, "رأس المال التأسيسي", "Founding Store Capital", "equity", "credit", false),
    mk("311110", "311100", 5, "رأس المال والأرصدة الافتتاحية", "Opening Capital Accounts", "equity", "credit", false),
    mk("311111", "311110", 6, "رأس المال والأرصدة الافتتاحية", "Owner capital & opening equity", "equity", "credit", true, false, "3000"),
    mk("312000", "310000", 3, "الأرباح المبقاة والاحتياطيات", "Retained Earnings & Reserves", "equity", "credit", false),
    mk("312100", "312000", 4, "الأرباح المحتجزة المتراكمة", "Accumulated Retained Earnings", "equity", "credit", false),
    mk("312110", "312100", 5, "أرباح وخسائر محتجزة", "Period Retained Earnings", "equity", "credit", false),
    mk("312111", "312110", 6, "الأرباح المبقاة", "Retained Earnings", "equity", "credit", true),
    mk("400000", null, 1, "الإيرادات", "Revenue", "revenue", "credit", false),
    mk("410000", "400000", 2, "إيرادات النشاط التجاري", "Operating Sales Revenue", "revenue", "credit", false),
    mk("411000", "410000", 3, "مبيعات قطع الغيار والمولدات", "Spare Parts & Genset Sales", "revenue", "credit", false),
    mk("411100", "411000", 4, "مبيعات الجملة والورش وبوابة العملاء", "Wholesale, Workshop & Portal Sales", "revenue", "credit", false),
    mk("411110", "411100", 5, "إيرادات مبيعات الفروع", "Branch Parts Sales Revenue", "revenue", "credit", false),
    mk("411111", "411110", 6, "إيرادات مبيعات قطع الغيار", "Spare parts sales revenue", "revenue", "credit", true, false, "4000"),
    mk("500000", null, 1, "تكلفة البضاعة المباعة", "Cost of Goods Sold", "cogs", "debit", false),
    mk("510000", "500000", 2, "التكلفة المباشرة للمبيعات", "Direct Cost of Sales", "cogs", "debit", false),
    mk("511000", "510000", 3, "تكلفة البضاعة المباعة", "Parts Cost of Goods Sold", "cogs", "debit", false),
    mk("511100", "511000", 4, "تكلفة المخزون المسلّم للعملاء", "Delivered Inventory COGS", "cogs", "debit", false),
    mk("511110", "511100", 5, "تكلفة المبيعات بالفروع", "Branch Cost of Goods Sold", "cogs", "debit", false),
    mk("511111", "511110", 6, "تكلفة البضاعة المباعة", "Cost of goods sold", "cogs", "debit", true, false, "5000"),
    mk("600000", null, 1, "المصروفات التشغيلية", "Operating Expenses", "expense", "debit", false),
    mk("610000", "600000", 2, "المصروفات التشغيلية والإدارية", "General & Operating Expenses", "expense", "debit", false),
    mk("611000", "610000", 3, "مصروفات المستودعات والفروع", "Warehouse & Branch Operating Expenses", "expense", "debit", false),
    mk("611100", "611000", 4, "مصروفات التشغيل وفروقات الجرد", "Operations & Stock Variance", "expense", "debit", false),
    mk("611110", "611100", 5, "مصروفات تشغيل الفروع", "Branch Operating Expenses", "expense", "debit", false),
    mk("611111", "611110", 6, "المصروفات التشغيلية وتسويات المخزون", "Operating & stock variance expenses", "expense", "debit", true, false, "6000"),
  ];

  if (isDemoDataEnabled()) {
    for (const client of storeClients) {
      if (!base.some((n) => n.code === client.coaSubAccountCode)) {
        base.push(
          mk(
            client.coaSubAccountCode,
            "112100",
            6,
            `ذمة العميل: ${client.nameAr}`,
            `Customer AR: ${client.nameEn}`,
            "asset",
            "debit",
            true,
            false,
            undefined,
            client.id
          )
        );
      }
    }

    storeVendors.forEach((vendor, idx) => {
      const subCode = `2111${String(idx + 1).padStart(4, "0")}`;
      if (!base.some((n) => n.code === subCode)) {
        base.push(
          mk(
            subCode,
            "211100",
            6,
            `ذمة المورد: ${vendor.nameAr}`,
            `Vendor AP: ${vendor.nameEn}`,
            "liability",
            "credit",
            true,
            false,
            undefined,
            vendor.id
          )
        );
      }
    });
  }

  return base.sort((a, b) => a.code.localeCompare(b.code));
}

export function computeCoa6Rollup(
  nodes: Coa6AccountNode[],
  journals: JournalEntry[],
  clients: WorkshopClientAccount[] = [],
  _vendors: VendorRecord[] = []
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

  if (isDemoDataEnabled()) {
    for (const client of clients) {
      if (client.openingBalance > 0 && directMap.has(client.coaSubAccountCode)) {
        addDirect(client.coaSubAccountCode, client.openingBalance, 0);
        if (directMap.has("311111")) {
          addDirect("311111", 0, client.openingBalance);
        }
      }
    }
  }

  for (const jrn of journals) {
    if (jrn.status !== "posted") continue;
    for (const line of jrn.lines) {
      let targetCode = line.accountCode;
      if (!directMap.has(targetCode) && legacyToSix.has(line.accountCode)) {
        targetCode = legacyToSix.get(line.accountCode)!;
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
