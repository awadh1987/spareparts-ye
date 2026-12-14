"""Centralized COA-6 provisioning, sub-ledger allocation, and atomic Double-Entry PostingEngine."""

from __future__ import annotations

import hashlib
import json
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime, time
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.governance_audit import write_governance_audit
from app.notifications import emit_notification

MAX_JOURNAL_AMOUNT = Decimal("999999999999.99")
INTERMEDIATE_QUANT = Decimal("0.000001")
POSTED_QUANT = Decimal("0.01")
FX_QUANT = Decimal("0.00000001")

CONTROL_ACCOUNT_CODES: frozenset[str] = frozenset(
    {
        "112100",  # Accounts Receivable Control
        "114100",  # Merchandise Inventory Control
        "211100",  # Accounts Payable Control
        "212000",  # Customer Deposits & Advances Control
        "213000",  # Core Deposit Liability Control
        "214112",  # Goods Received Not Invoiced (GRNI) Control
    }
)

PAYMENT_METHOD_ACCOUNT_CODES: dict[str, str] = {
    "cash": "111111",
    "petty_cash": "111112",
    "kuraimi": "111211",
    "jawali": "111212",
    "onecash": "111213",
    "jeeb": "111214",
    "bank_transfer": "111215",
}

TREASURY_GUARDED_CODES: frozenset[str] = frozenset(
    {"111111", "111112", "111211", "111212", "111213", "111214", "111215"}
)

LEGACY_CODE_MAP: dict[str, str] = {
    "1000": "111111",
    "1010": "111311",
    "1100": "112100",
    "1200": "114100",
    "2000": "211100",
    "2100": "212000",
    "3000": "311111",
    "4000": "411111",
    "5000": "511111",
    "6000": "611111",
}

# Topological order (Level 1 -> Level 6) for clean deferred-FK insertion.
COA6_DEFAULT_ACCOUNTS: tuple[
    tuple[str, str | None, int, str, str, str, str, bool, bool, str | None], ...
] = (
    # code, parent_code, level, name_en, name_ar, category, normal_balance, is_postable, is_control_account, legacy_code
    ("100000", None, 1, "Assets", "الأصول", "asset", "debit", False, False, None),
    ("200000", None, 1, "Liabilities", "الالتزامات والخصوم", "liability", "credit", False, False, None),
    ("300000", None, 1, "Owner Equity", "حقوق الملكية", "equity", "credit", False, False, None),
    ("400000", None, 1, "Revenue", "الإيرادات", "revenue", "credit", False, False, None),
    ("500000", None, 1, "Cost of Goods Sold", "تكلفة البضاعة المباعة", "cogs", "debit", False, False, None),
    ("600000", None, 1, "Operating Expenses", "المصروفات التشغيلية", "expense", "debit", False, False, None),
    ("110000", "100000", 2, "Current Assets", "الأصول المتداولة", "asset", "debit", False, False, None),
    ("120000", "100000", 2, "Non-Current Assets", "الأصول غير المتداولة والثابتة", "asset", "debit", False, False, None),
    ("210000", "200000", 2, "Current Liabilities", "الالتزامات المتداولة", "liability", "credit", False, False, None),
    ("220000", "200000", 2, "Non-Current Liabilities", "الالتزامات غير المتداولة وطويلة الأجل", "liability", "credit", False, False, None),
    ("310000", "300000", 2, "Capital & Retained Earnings", "رأس المال والأرباح المبقاة", "equity", "credit", False, False, None),
    ("320000", "300000", 2, "Retained Earnings & Statutory Reserves", "الأرباح المبقاة والاحتياطيات النظامية", "equity", "credit", False, False, None),
    ("410000", "400000", 2, "Operating Sales Revenue", "إيرادات النشاط التجاري", "revenue", "credit", False, False, None),
    ("420000", "400000", 2, "Other Operating & FX Income", "إيرادات تشغيلية وفروقات عملة", "revenue", "credit", False, False, None),
    ("510000", "500000", 2, "Direct Cost of Sales", "التكلفة المباشرة للمبيعات", "cogs", "debit", False, False, None),
    ("610000", "600000", 2, "General & Operating Expenses", "المصروفات التشغيلية والإدارية", "expense", "debit", False, False, None),
    ("111000", "110000", 3, "Cash, Banks & E-Wallets", "النقدية والبنوك والمحافظ الإلكترونية", "asset", "debit", False, False, None),
    ("112000", "110000", 3, "Trade Accounts Receivable", "الذمم المدينة التجارية", "asset", "debit", False, False, None),
    ("114000", "110000", 3, "Spare Parts Inventory", "المخزون السلعي لقطع الغيار", "asset", "debit", False, False, None),
    ("115000", "110000", 3, "Tax Assets & Recoverable VAT", "الأصول الضريبية وضريبة المدخلات", "asset", "debit", False, False, None),
    ("121000", "120000", 3, "Property, Plant & Equipment", "الممتلكات والآلات والمعدات", "asset", "debit", False, False, None),
    ("122000", "120000", 3, "Long-Term Deposits & Intangibles", "ودائع وضمانات طويلة الأجل", "asset", "debit", False, False, None),
    ("211000", "210000", 3, "Trade Accounts Payable", "الذمم الدائنة التجارية", "liability", "credit", False, False, None),
    ("221000", "220000", 3, "Long-Term Borrowings & Facilities", "القروض والتسهيلات طويلة الأجل", "liability", "credit", False, False, None),
    ("212000", "210000", 3, "Customer deposits & advances control", "حساب مراقبة دفعات العملاء المقدمة", "liability", "credit", True, True, "2100"),
    ("213000", "210000", 3, "Core deposit liability control", "حساب مراقبة تأمين القطع المرتجعة (Core)", "liability", "credit", True, True, None),
    ("214000", "210000", 3, "Accrued Operating Liabilities", "المصروفات والالتزامات المستحقة", "liability", "credit", False, False, None),
    ("215000", "210000", 3, "Tax Liabilities & Statutory Dues", "الالتزامات الضريبية والزكوية المستحقة", "liability", "credit", False, False, None),
    ("311000", "310000", 3, "Paid-In Store Capital", "رأس المال المدفوع للمتجر", "equity", "credit", False, False, None),
    ("312000", "310000", 3, "Retained Earnings & Reserves", "الأرباح المبقاة والاحتياطيات", "equity", "credit", False, False, None),
    ("321000", "320000", 3, "Accumulated & Current Retained Earnings", "الأرباح المبقاة المتراكمة والمرحلة", "equity", "credit", False, False, None),
    ("411000", "410000", 3, "Spare Parts & Genset Sales", "مبيعات قطع الغيار والمولدات", "revenue", "credit", False, False, None),
    ("412000", "410000", 3, "Sales Returns & Allowances", "مردودات ومسموحات المبيعات", "revenue", "credit", False, False, None),
    ("421000", "420000", 3, "Core Forfeitures & Exchange Gains", "إيرادات مصادرة Core وأرباح العملات", "revenue", "credit", False, False, None),
    ("511000", "510000", 3, "Fulfilled Parts Cost of Sales", "تكلفة قطع الغيار المنصرفة", "cogs", "debit", False, False, None),
    ("611000", "610000", 3, "Warehouse & Branch Operating Expenses", "مصروفات المستودعات والفروع", "expense", "debit", False, False, None),
    ("111100", "111000", 4, "Cash Vaults", "الصناديق النقدية", "asset", "debit", False, False, None),
    ("111200", "111000", 4, "Banks & E-Wallets", "البنوك والمحافظ الإلكترونية", "asset", "debit", False, False, None),
    ("111300", "111000", 4, "Payment Clearing & Transit", "حسابات التحصيل والمقاصة", "asset", "debit", False, False, None),
    ("112100", "112000", 4, "Accounts receivable control", "حساب مراقبة ذمم العملاء", "asset", "debit", True, True, "1100"),
    ("112200", "112000", 4, "Warranty & Claims Receivables", "ذمم مطالبات الضمان والتعويضات", "asset", "debit", False, False, None),
    ("114100", "114000", 4, "Merchandise inventory control", "حساب مراقبة المخزون السلعي", "asset", "debit", True, True, "1200"),
    ("115100", "115000", 4, "VAT & Withholding Tax Receivables", "ذمم ضريبة القيمة المضافة والاستقطاع", "asset", "debit", False, False, None),
    ("121100", "121000", 4, "Warehouse & Delivery Fixed Assets", "أصول المستودعات ومركبات التوصيل", "asset", "debit", False, False, None),
    ("122100", "122000", 4, "Long-Term Security & Lease Deposits", "تأمينات الإيجار والضمانات طويلة الأجل", "asset", "debit", False, False, None),
    ("211100", "211000", 4, "Accounts payable control", "حساب مراقبة ذمم الموردين", "liability", "credit", True, True, "2000"),
    ("214100", "214000", 4, "Accrued Operating Payables", "مستحقات المصروفات التشغيلية", "liability", "credit", False, False, None),
    ("215100", "215000", 4, "VAT & Withholding Tax Payables", "التزامات ضريبة القيمة المضافة والاستقطاع", "liability", "credit", False, False, None),
    ("221100", "221000", 4, "Term Loans & Equipment Financing", "قروض الأجل وتمويل المعدات", "liability", "credit", False, False, None),
    ("311100", "311000", 4, "Founding Store Capital", "رأس المال التأسيسي", "equity", "credit", False, False, None),
    ("312100", "312000", 4, "Accumulated Retained Earnings", "الأرباح المحتجزة المتراكمة", "equity", "credit", False, False, None),
    ("321100", "321000", 4, "Retained Earnings", "الأرباح المبقاة", "equity", "credit", True, False, None),
    ("411100", "411000", 4, "Wholesale, Workshop & Portal Sales", "مبيعات الجملة والورش وبوابة العملاء", "revenue", "credit", False, False, None),
    ("412100", "412000", 4, "Customer Sales Returns", "مرتجعات مبيعات العملاء", "revenue", "credit", False, False, None),
    ("421100", "421000", 4, "Other Operating Gains", "أرباح تشغيلية أخرى", "revenue", "credit", False, False, None),
    ("511100", "511000", 4, "Delivered Inventory COGS", "تكلفة المخزون المسلّم للعملاء", "cogs", "debit", False, False, None),
    ("611100", "611000", 4, "Operations & Stock Variance", "مصروفات التشغيل وفروقات الجرد", "expense", "debit", False, False, None),
    ("111110", "111100", 5, "Main Branch Cash Vaults", "خزائن الفرع الرئيسي", "asset", "debit", False, False, None),
    ("111210", "111200", 5, "Commercial Banks & Mobile Wallets", "الحسابات البنكية والمحافظ", "asset", "debit", False, False, None),
    ("111310", "111300", 5, "Operational Payment Clearing", "مقاصة المدفوعات الإلكترونية", "asset", "debit", False, False, None),
    ("112210", "112200", 5, "Supplier Warranty Claims", "مطالبات ضمان الموردين", "asset", "debit", False, False, None),
    ("114110", "114100", 5, "Warehouse Merchandise Sub-Accounts", "حسابات مخزون المستودعات", "asset", "debit", False, False, None),
    ("115110", "115100", 5, "Recoverable Input Taxes", "ضرائب المدخلات القابلة للاسترداد", "asset", "debit", False, False, None),
    ("121110", "121100", 5, "Operating Equipment & Vehicles", "المعدات التشغيلية والمركبات", "asset", "debit", False, False, None),
    ("122110", "122100", 5, "Facility Security Deposits", "ودائع تأمين المنشآت", "asset", "debit", False, False, None),
    ("214110", "214100", 5, "Branch Accrued Expenses", "مصروفات الفروع المستحقة", "liability", "credit", False, False, None),
    ("215110", "215100", 5, "Statutory Tax Payables", "حسابات الضرائب المستحقة السداد", "liability", "credit", False, False, None),
    ("221110", "221100", 5, "Long-Term Bank Facilities", "تسهيلات بنكية طويلة الأجل", "liability", "credit", False, False, None),
    ("311110", "311100", 5, "Opening Capital Accounts", "رأس المال والأرصدة الافتتاحية", "equity", "credit", False, False, None),
    ("312110", "312100", 5, "Period Retained Earnings", "أرباح وخسائر محتجزة", "equity", "credit", False, False, None),
    ("411110", "411100", 5, "Branch Parts Sales Revenue", "إيرادات مبيعات الفروع", "revenue", "credit", False, False, None),
    ("412110", "412100", 5, "Branch Sales Returns", "مردودات مبيعات الفروع", "revenue", "credit", False, False, None),
    ("421110", "421100", 5, "Core & FX Realization Accounts", "حسابات مصادرة Core وفروقات الصرف", "revenue", "credit", False, False, None),
    ("511110", "511100", 5, "Branch Cost of Goods Sold", "تكلفة البضاعة المباعة بالفروع", "cogs", "debit", False, False, None),
    ("611110", "611100", 5, "Branch Operating Expenses", "مصروفات تشغيل الفروع", "expense", "debit", False, False, None),
    ("111111", "111110", 6, "Cash on hand (Main Vault)", "الصندوق النقدي الرئيسي", "asset", "debit", True, False, "1000"),
    ("111112", "111110", 6, "Petty Cash Imprest Fund", "صندوق العهدة النثرية", "asset", "debit", True, False, None),
    ("111211", "111210", 6, "Kuraimi Bank & M-Floos", "بنك الكريمي وإم فلوس", "asset", "debit", True, False, None),
    ("111212", "111210", 6, "Jawali Mobile Wallet", "محفظة جوالي الإلكترونية", "asset", "debit", True, False, None),
    ("111213", "111210", 6, "OneCash Digital Wallet", "محفظة ون كاش", "asset", "debit", True, False, None),
    ("111214", "111210", 6, "Jeeb Wallet", "محفظة جيب", "asset", "debit", True, False, None),
    ("111215", "111210", 6, "Corporate Bank Account", "الحساب البنكي التجاري", "asset", "debit", True, False, None),
    ("111311", "111310", 6, "Payment clearing account", "حسابات التحصيل والمقاصة", "asset", "debit", True, False, "1010"),
    ("111312", "111310", 6, "Cheques Under Collection (PDC Receivable)", "شيكات برسم التحصيل (مؤجلة واردة)", "asset", "debit", True, False, None),
    ("112211", "112210", 6, "Supplier Warranty Claims Receivable", "مطالبات ضمان الموردين المدينة", "asset", "debit", True, False, None),
    ("114111", "114110", 6, "Inventory Valuation Variance", "تسويات تقييم المخزون", "asset", "debit", True, False, None),
    ("115111", "115110", 6, "Input VAT Recoverable", "ضريبة القيمة المضافة للمدخلات (قابلة للخصم)", "asset", "debit", True, False, None),
    ("115112", "115110", 6, "Withholding Tax Receivable", "ضريبة الاستقطاع المخصومة عند المنبع (عملاء)", "asset", "debit", True, False, None),
    ("121111", "121110", 6, "Equipment, Vehicles & Warehouse Fixtures", "معدات ومركبات وتجهيزات المستودعات", "asset", "debit", True, False, None),
    ("121112", "121110", 6, "Accumulated Depreciation — PPE", "مجمع إهلاك الممتلكات والمعدات", "asset", "credit", True, False, None),
    ("121113", "121110", 6, "Right-of-Use (ROU) Leased Assets", "أصول حق الاستخدام المؤجرة (IFRS 16)", "asset", "debit", True, False, None),
    ("121114", "121110", 6, "Accumulated Amortization — ROU Assets", "مجمع إطفاء أصول حق الاستخدام (IFRS 16)", "asset", "credit", True, False, None),
    ("122111", "122110", 6, "Long-Term Security Deposits", "ودائع وضمانات طويلة الأجل", "asset", "debit", True, False, None),
    ("214111", "214110", 6, "Accrued Operating Expenses", "مصروفات تشغيلية مستحقة", "liability", "credit", True, False, None),
    ("214112", "214110", 6, "Goods Received Not Invoiced (GRNI) Control", "حساب مراقبة بضاعة مستلمة غير مفوترة (GRNI)", "liability", "credit", True, True, None),
    ("214113", "214110", 6, "Accrued Freight, Customs & Landed Cost Clearing", "مقاصة الشحن والجمارك والتكاليف المضافة", "liability", "credit", True, False, None),
    ("214114", "214110", 6, "Post-Dated Cheques Payable (PDC Issued)", "شيكات مؤجلة الدفع صادرة", "liability", "credit", True, False, None),
    ("215111", "215110", 6, "Output VAT Payable", "ضريبة القيمة المضافة للمخرجات (مستحقة)", "liability", "credit", True, False, None),
    ("215112", "215110", 6, "Withholding Tax (WHT) Payable", "ضريبة الاستقطاع من المنبع المستحقة (موردين)", "liability", "credit", True, False, None),
    ("215113", "215110", 6, "VAT Settlement & Return Clearing", "حساب تسوية وإقرار ضريبة القيمة المضافة", "liability", "credit", True, False, None),
    ("221111", "221110", 6, "Long-Term Bank & Equipment Loans", "قروض بنكية وتمويل معدات طويل الأجل", "liability", "credit", True, False, None),
    ("221112", "221110", 6, "IFRS 16 Lease Liabilities", "التزامات عقود الإيجار التمويلية (IFRS 16)", "liability", "credit", True, False, None),
    ("311111", "311110", 6, "Owner capital & opening equity", "رأس المال والأرصدة الافتتاحية", "equity", "credit", True, False, "3000"),
    ("311112", "311110", 6, "Owner Drawings & Distributions", "مسحوبات وتوزيعات المالك", "equity", "debit", True, False, None),
    ("312111", "312110", 6, "Retained Earnings", "الأرباح المبقاة", "equity", "credit", True, False, None),
    ("411111", "411110", 6, "Spare parts sales revenue", "إيرادات مبيعات قطع الغيار", "revenue", "credit", True, False, "4000"),
    ("412111", "412110", 6, "Sales returns & allowances", "مردودات ومسموحات المبيعات", "revenue", "credit", True, False, None),
    ("421111", "421110", 6, "Forfeited Core Deposit Income", "إيرادات مصادرة تأمين القطع المرتجعة (Core)", "revenue", "credit", True, False, None),
    ("421112", "421110", 6, "Realized FX Gain", "أرباح فروقات العملة المحققة", "revenue", "credit", True, False, None),
    ("421113", "421110", 6, "Unrealized FX Revaluation Gain", "أرباح إعادة تقييم العملات غير المحققة", "revenue", "credit", True, False, None),
    ("421114", "421110", 6, "Bank & Wallet Interest Income", "إيرادات فوائد وعمولات بنكية مكتسبة", "revenue", "credit", True, False, None),
    ("421115", "421110", 6, "Gain on Asset Disposal & Lease Termination", "أرباح استبعاد الأصول وإنهاء عقود الإيجار", "revenue", "credit", True, False, None),
    ("511111", "511110", 6, "Cost of goods sold", "تكلفة البضاعة المباعة", "cogs", "debit", True, False, "5000"),
    ("511112", "511110", 6, "Purchase Price Variance (PPV)", "فروقات أسعار الشراء (3-Way Match)", "cogs", "debit", True, False, None),
    ("611111", "611110", 6, "Operating & stock variance expenses", "المصروفات التشغيلية وتسويات المخزون", "expense", "debit", True, False, "6000"),
    ("611112", "611110", 6, "Damaged / Scrap & Warranty Loss Expense", "خسائر التالف والمرتجعات غير الصالحة للبيع", "expense", "debit", True, False, None),
    ("611113", "611110", 6, "Realized FX Loss", "خسائر فروقات العملة المحققة", "expense", "debit", True, False, None),
    ("611114", "611110", 6, "Unrealized FX Revaluation Loss", "خسائر إعادة تقييم العملات غير المحققة", "expense", "debit", True, False, None),
    ("611115", "611110", 6, "Bank, Wallet & Cheque Charges", "عمولات ومصروفات بنكية ومحافظ إلكترونية", "expense", "debit", True, False, None),
    ("611116", "611110", 6, "Depreciation Expense — PPE (IAS 16)", "مصروف إهلاك الأصول الثابتة (IAS 16)", "expense", "debit", True, False, None),
    ("611117", "611110", 6, "ROU Lease Amortization Expense (IFRS 16)", "مصروف إطفاء أصول حق الاستخدام (IFRS 16)", "expense", "debit", True, False, None),
    ("611118", "611110", 6, "Lease Interest Finance Expense (IFRS 16)", "مصروف فوائد التزامات الإيجار (IFRS 16)", "expense", "debit", True, False, None),
    ("611119", "611110", 6, "Loss on Asset Disposal & Lease Termination", "خسائر استبعاد الأصول وإنهاء عقود الإيجار", "expense", "debit", True, False, None),
)


async def ensure_default_accounts(db: AsyncSession, tenant_id: object) -> None:
    """Idempotently seed the canonical 6-level COA-6 hierarchy for a tenant."""
    for (
        code,
        parent_code,
        level,
        name_en,
        name_ar,
        category,
        normal_balance,
        is_postable,
        is_control_account,
        legacy_code,
    ) in COA6_DEFAULT_ACCOUNTS:
        await db.execute(
            text(
                """
                INSERT INTO accounting_accounts (
                    tenant_id, code, parent_code, level, name_en, name_ar, category,
                    normal_balance, account_nature, is_system, is_active,
                    is_postable, is_control_account, legacy_code
                )
                VALUES (
                    :tenant_id, :code, :parent_code, :level, :name_en, :name_ar, :category,
                    :normal_balance, :account_nature, TRUE, TRUE,
                    :is_postable, :is_control_account, :legacy_code
                )
                ON CONFLICT (tenant_id, code) DO NOTHING
                """
            ),
            {
                "tenant_id": tenant_id,
                "code": code,
                "parent_code": parent_code,
                "level": level,
                "name_en": name_en,
                "name_ar": name_ar,
                "category": category,
                "normal_balance": normal_balance,
                "account_nature": normal_balance.upper(),
                "is_postable": is_postable,
                "is_control_account": is_control_account,
                "legacy_code": legacy_code,
            },
        )


async def account_ids_by_code(
    db: AsyncSession, tenant_id: object, codes: Sequence[str]
) -> dict[str, uuid.UUID]:
    if not codes:
        return {}
    canonical_map = {code: LEGACY_CODE_MAP.get(code, code) for code in codes}
    lookup_codes = sorted(set(canonical_map.values()))
    rows = (
        (
            await db.execute(
                text(
                    """
                    SELECT code, id
                    FROM accounting_accounts
                    WHERE tenant_id = :tenant_id AND code = ANY(:codes) AND is_active = TRUE
                    """
                ),
                {"tenant_id": tenant_id, "codes": lookup_codes},
            )
        )
        .mappings()
        .all()
    )
    found = {str(row["code"]): row["id"] for row in rows}
    return {
        orig_code: found[resolved_code]
        for orig_code, resolved_code in canonical_map.items()
        if resolved_code in found
    }


async def provision_subledger_account(
    db: AsyncSession,
    *,
    tenant_id: object,
    subledger_type: Literal["customer", "vendor"],
    partner_ref: str,
    name_en: str,
    name_ar: str,
) -> Mapping[str, object]:
    """Allocate or return an active Level-6 partner sub-ledger account (`1121xxxx` or `2111xxxx`)."""
    clean_ref = partner_ref.strip()
    if not clean_ref:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="partner_ref is required")

    await ensure_default_accounts(db, tenant_id)
    lock_key = f"subledger:{tenant_id}:{subledger_type}"
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": lock_key})

    existing = (
        (
            await db.execute(
                text(
                    """
                    SELECT id::text AS id, code, parent_code, level, name_en, name_ar,
                           category, normal_balance, account_nature, is_system, is_active,
                           is_postable, is_control_account, subledger_type, partner_ref, legacy_code
                    FROM accounting_accounts
                    WHERE tenant_id = :tenant_id
                      AND subledger_type = :subledger_type
                      AND partner_ref = :partner_ref
                    LIMIT 1
                    """
                ),
                {"tenant_id": tenant_id, "subledger_type": subledger_type, "partner_ref": clean_ref},
            )
        )
        .mappings()
        .first()
    )
    if existing:
        return existing

    if subledger_type == "customer":
        prefix, parent_code, category, normal_balance, nature = "1121", "112100", "asset", "debit", "DEBIT"
    else:
        prefix, parent_code, category, normal_balance, nature = "2111", "211100", "liability", "credit", "CREDIT"

    used_codes = (
        await db.execute(
            text(
                """
                SELECT code FROM accounting_accounts
                WHERE tenant_id = :tenant_id AND code LIKE :pattern
                """
            ),
            {"tenant_id": tenant_id, "pattern": f"{prefix}%"},
        )
    ).scalars().all()
    next_seq = 1
    for c in used_codes:
        s = str(c)
        if len(s) == 8 and s.startswith(prefix) and s[4:].isdigit():
            next_seq = max(next_seq, int(s[4:]) + 1)
    if next_seq > 9999:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Sub-ledger sequence exhausted")
    code = f"{prefix}{next_seq:04d}"

    return (
        (
            await db.execute(
                text(
                    """
                    INSERT INTO accounting_accounts (
                        tenant_id, code, parent_code, level, name_en, name_ar, category,
                        normal_balance, account_nature, is_system, is_active,
                        is_postable, is_control_account, subledger_type, partner_ref
                    )
                    VALUES (
                        :tenant_id, :code, :parent_code, 6, :name_en, :name_ar, :category,
                        :normal_balance, :account_nature, FALSE, TRUE,
                        TRUE, FALSE, :subledger_type, :partner_ref
                    )
                    RETURNING id::text AS id, code, parent_code, level, name_en, name_ar,
                              category, normal_balance, account_nature, is_system, is_active,
                              is_postable, is_control_account, subledger_type, partner_ref, legacy_code
                    """
                ),
                {
                    "tenant_id": tenant_id,
                    "code": code,
                    "parent_code": parent_code,
                    "name_en": name_en.strip()[:120],
                    "name_ar": name_ar.strip()[:120],
                    "category": category,
                    "normal_balance": normal_balance,
                    "account_nature": nature,
                    "subledger_type": subledger_type,
                    "partner_ref": clean_ref,
                },
            )
        )
        .mappings()
        .one()
    )


async def check_accounting_period(
    db: AsyncSession,
    tenant_id: object,
    entry_date: date,
    *,
    allow_closed_period_for_year_end: bool = False,
) -> None:
    """Validate that `entry_date` does not fall inside a global lock date, locked period, or closed fiscal year."""
    if not allow_closed_period_for_year_end:
        settings = (
            (
                await db.execute(
                    text(
                        "SELECT period_lock_date FROM tenant_accounting_settings "
                        "WHERE tenant_id = :tenant_id"
                    ),
                    {"tenant_id": tenant_id},
                )
            )
            .mappings()
            .first()
        )
        if settings and settings["period_lock_date"] and entry_date <= settings["period_lock_date"]:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "accounting_period_locked",
                    "period_lock_date": settings["period_lock_date"].isoformat(),
                },
            )
        period = (
            (
                await db.execute(
                    text(
                        """
                        SELECT starts_on, ends_on, status FROM accounting_periods
                        WHERE tenant_id = :tenant_id AND starts_on <= :entry_date
                          AND ends_on >= :entry_date AND status IN ('locked', 'closed')
                        LIMIT 1
                        """
                    ),
                    {"tenant_id": tenant_id, "entry_date": entry_date},
                )
            )
            .mappings()
            .first()
        )
        if period:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "accounting_period_locked",
                    "status": period["status"],
                    "starts_on": period["starts_on"].isoformat(),
                    "ends_on": period["ends_on"].isoformat(),
                },
            )
    fy = (
        (
            await db.execute(
                text(
                    """
                    SELECT year_code, starts_on, ends_on FROM fiscal_years
                    WHERE tenant_id = :tenant_id AND starts_on <= :entry_date
                      AND ends_on >= :entry_date AND status = 'closed'
                    LIMIT 1
                    """
                ),
                {"tenant_id": tenant_id, "entry_date": entry_date},
            )
        )
        .mappings()
        .first()
    )
    if fy:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "fiscal_year_closed",
                "year_code": fy["year_code"],
                "starts_on": fy["starts_on"].isoformat(),
                "ends_on": fy["ends_on"].isoformat(),
            },
        )


async def get_tenant_base_currency(db: AsyncSession, tenant_id: object) -> str:
    raw = await db.scalar(
        text("SELECT default_currency FROM tenants WHERE id = :tenant_id"),
        {"tenant_id": tenant_id},
    )
    code = str(raw or "YER").strip().upper()
    return code if code in {"YER", "USD", "SAR"} else "YER"


def convert_money(amount: Decimal, rate: Decimal) -> Decimal:
    return (amount * rate).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)


async def resolve_spot_fx_rate(
    db: AsyncSession,
    *,
    tenant_id: object | None,
    from_currency: str,
    to_currency: str,
    as_of: datetime | None = None,
) -> tuple[Decimal, datetime, str]:
    """Resolve active spot FX rate `(rate, captured_at, source)` from `fx_rates`, raising 409 if missing."""
    from_curr = from_currency.strip().upper()
    to_curr = to_currency.strip().upper()
    if from_curr not in {"YER", "USD", "SAR"} or to_curr not in {"YER", "USD", "SAR"}:
        raise HTTPException(status_code=422, detail="Unsupported FX currency pair")
    effective_ref = as_of or datetime.now(UTC)
    if from_curr == to_curr:
        return Decimal("1.00000000"), effective_ref, "identity"

    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT from_currency, to_currency, rate, effective_at, source
                    FROM fx_rates
                    WHERE (tenant_id = :tenant_id OR tenant_id IS NULL)
                      AND effective_at <= :as_of
                      AND (
                          (from_currency = :fc AND to_currency = :tc)
                          OR (from_currency = :tc AND to_currency = :fc)
                      )
                    ORDER BY
                        (tenant_id IS NOT NULL) DESC,
                        effective_at DESC,
                        (from_currency = :fc AND to_currency = :tc) DESC,
                        created_at DESC
                    LIMIT 1
                    """
                ),
                {
                    "tenant_id": tenant_id,
                    "as_of": effective_ref,
                    "fc": from_curr,
                    "tc": to_curr,
                },
            )
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"No active spot FX rate configured for {from_curr} -> {to_curr}",
        )
    raw_rate = Decimal(str(row["rate"]))
    if str(row["from_currency"]) == from_curr and str(row["to_currency"]) == to_curr:
        resolved_rate = raw_rate.quantize(FX_QUANT, rounding=ROUND_HALF_UP)
    else:
        resolved_rate = (Decimal("1") / raw_rate).quantize(FX_QUANT, rounding=ROUND_HALF_UP)
    if resolved_rate <= 0:
        raise HTTPException(status_code=409, detail="Resolved spot FX rate must be positive")
    return resolved_rate, row["effective_at"], str(row["source"])


async def _has_explicit_fx_rate(
    db: AsyncSession,
    *,
    tenant_id: object,
    from_currency: str,
    to_currency: str,
    candidate: Decimal,
) -> bool:
    try:
        resolved, _, _ = await resolve_spot_fx_rate(
            db, tenant_id=tenant_id, from_currency=from_currency, to_currency=to_currency
        )
        return resolved == candidate.quantize(FX_QUANT, rounding=ROUND_HALF_UP)
    except HTTPException:
        return False


async def get_account_posted_base_balance(
    db: AsyncSession,
    *,
    tenant_id: object,
    account_id: uuid.UUID,
) -> Decimal:
    row = (
        (
            await db.execute(
                text(
                    """
                    SELECT a.account_nature,
                           COALESCE(SUM(l.base_debit), 0)::numeric(14,2) AS dr,
                           COALESCE(SUM(l.base_credit), 0)::numeric(14,2) AS cr
                    FROM accounting_accounts a
                    LEFT JOIN accounting_journal_lines l
                      ON l.tenant_id = a.tenant_id AND l.account_id = a.id
                    LEFT JOIN accounting_journal_entries e
                      ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
                     AND e.status = 'posted'
                    WHERE a.tenant_id = :tenant_id AND a.id = :account_id
                    GROUP BY a.account_nature
                    """
                ),
                {"tenant_id": tenant_id, "account_id": account_id},
            )
        )
        .mappings()
        .first()
    )
    if not row:
        return Decimal("0.00")
    dr = Decimal(str(row["dr"]))
    cr = Decimal(str(row["cr"]))
    return (dr - cr if str(row["account_nature"]) == "DEBIT" else cr - dr).quantize(
        POSTED_QUANT, rounding=ROUND_HALF_UP
    )


def _to_decimal(raw: object) -> Decimal:
    if isinstance(raw, float):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Floating-point journal amounts are disallowed; supply Decimal or string",
        )
    try:
        val = Decimal(str(raw))
    except (InvalidOperation, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid numeric journal amount",
        ) from exc
    if not val.is_finite():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Journal amounts must be finite numbers",
        )
    return val.quantize(INTERMEDIATE_QUANT, rounding=ROUND_HALF_UP)


class PostingEngine:
    """Centralized double-entry journal engine enforcing precision, FX, COA-6 locks, periods, idempotency, and SoD."""

    @classmethod
    async def _resolve_and_validate_lines(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        lines: Sequence[Mapping[str, object]],
        allow_control_accounts: bool,
        fx_rate_to_base: Decimal = Decimal("1.00000000"),
        allow_inactive_cost_centers: bool = False,
    ) -> tuple[list[dict[str, object]], Decimal, Decimal, Decimal, Decimal]:
        if len(lines) < 2:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="A journal entry must contain at least two lines",
            )

        await ensure_default_accounts(db, tenant_id)

        resolved_lines: list[dict[str, object]] = []
        requested_ids: set[uuid.UUID] = set()
        requested_codes: set[str] = set()
        requested_cc_ids: set[uuid.UUID] = set()
        requested_cc_codes: set[str] = set()
        debit_total_mid = Decimal("0.000000")
        credit_total_mid = Decimal("0.000000")
        base_debit_total = Decimal("0.00")
        base_credit_total = Decimal("0.00")

        for line in lines:
            raw_id = line.get("account_id")
            raw_code = line.get("account_code")
            acct_uuid: uuid.UUID | None = None
            acct_code: str | None = None
            if raw_id is not None and str(raw_id).strip():
                if isinstance(raw_id, uuid.UUID):
                    acct_uuid = raw_id
                else:
                    try:
                        acct_uuid = uuid.UUID(str(raw_id).strip())
                    except ValueError as exc:
                        raise HTTPException(
                            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail="Invalid account ID",
                        ) from exc
                requested_ids.add(acct_uuid)
            elif raw_code is not None and str(raw_code).strip():
                raw_c = str(raw_code).strip()
                acct_code = LEGACY_CODE_MAP.get(raw_c, raw_c)
                requested_codes.add(acct_code)
            else:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Each line must specify account_id or account_code",
                )

            mid_debit = _to_decimal(line.get("debit", 0))
            mid_credit = _to_decimal(line.get("credit", 0))
            debit = mid_debit.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
            credit = mid_credit.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)

            if debit < 0 or credit < 0 or (debit == 0) == (credit == 0):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Each journal line must have exactly one positive debit or credit",
                )
            if debit > MAX_JOURNAL_AMOUNT or credit > MAX_JOURNAL_AMOUNT:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Journal amount exceeds the supported maximum",
                )

            explicit_base_dr = line.get("base_debit")
            explicit_base_cr = line.get("base_credit")
            base_debit = (
                _to_decimal(explicit_base_dr).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
                if explicit_base_dr is not None
                else convert_money(debit, fx_rate_to_base)
            )
            base_credit = (
                _to_decimal(explicit_base_cr).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
                if explicit_base_cr is not None
                else convert_money(credit, fx_rate_to_base)
            )
            if (debit > 0 and base_debit <= 0) or (credit > 0 and base_credit <= 0):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Base-currency equivalent of each journal line must be positive",
                )
            debit_total_mid += debit
            credit_total_mid += credit
            base_debit_total += base_debit
            base_credit_total += base_credit
            raw_cc_id = line.get("cost_center_id")
            raw_cc_code = line.get("cost_center_code")
            cc_uuid: uuid.UUID | None = None
            cc_code: str | None = None
            if raw_cc_id is not None and str(raw_cc_id).strip():
                if isinstance(raw_cc_id, uuid.UUID):
                    cc_uuid = raw_cc_id
                else:
                    try:
                        cc_uuid = uuid.UUID(str(raw_cc_id).strip())
                    except ValueError as exc:
                        raise HTTPException(
                            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail="Invalid cost_center_id",
                        ) from exc
                requested_cc_ids.add(cc_uuid)
            elif raw_cc_code is not None and str(raw_cc_code).strip():
                cc_code = str(raw_cc_code).strip().upper()
                requested_cc_codes.add(cc_code)

            resolved_lines.append(
                {
                    "account_id": acct_uuid,
                    "account_code": acct_code,
                    "cost_center_id": cc_uuid,
                    "cost_center_code": cc_code,
                    "description": str(line.get("description") or "").strip() or None,
                    "debit": debit,
                    "credit": credit,
                    "base_debit": base_debit,
                    "base_credit": base_credit,
                }
            )

        debit_total = debit_total_mid.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        credit_total = credit_total_mid.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        if debit_total <= 0 or debit_total != credit_total:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail={
                    "code": "journal_unbalanced",
                    "debit_total": str(debit_total),
                    "credit_total": str(credit_total),
                },
            )

        # Reconcile small multi-line FX conversion rounding residual (<= 0.05) on largest lagging line.
        base_diff = (base_debit_total - base_credit_total).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
        if base_diff != Decimal("0.00"):
            if abs(base_diff) <= Decimal("0.05"):
                if base_diff > 0:
                    cr_lines = [ln for ln in resolved_lines if Decimal(str(ln["credit"])) > 0]
                    target_ln = max(cr_lines, key=lambda ln: Decimal(str(ln["base_credit"])))
                    target_ln["base_credit"] = (
                        Decimal(str(target_ln["base_credit"])) + base_diff
                    ).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
                    base_credit_total = (base_credit_total + base_diff).quantize(POSTED_QUANT)
                else:
                    dr_lines = [ln for ln in resolved_lines if Decimal(str(ln["debit"])) > 0]
                    target_ln = max(dr_lines, key=lambda ln: Decimal(str(ln["base_debit"])))
                    target_ln["base_debit"] = (
                        Decimal(str(target_ln["base_debit"])) - base_diff
                    ).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
                    base_debit_total = (base_debit_total - base_diff).quantize(POSTED_QUANT)
            else:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail={
                        "code": "journal_base_unbalanced",
                        "base_debit_total": str(base_debit_total),
                        "base_credit_total": str(base_credit_total),
                    },
                )

        acct_rows = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id, code, is_active, is_postable, is_control_account
                        FROM accounting_accounts
                        WHERE tenant_id = :tenant_id
                          AND (id = ANY(:ids) OR code = ANY(:codes))
                        """
                    ),
                    {
                        "tenant_id": tenant_id,
                        "ids": list(requested_ids),
                        "codes": list(requested_codes),
                    },
                )
            )
            .mappings()
            .all()
        )
        by_id = {row["id"]: row for row in acct_rows}
        by_code = {str(row["code"]): row for row in acct_rows}

        for item in resolved_lines:
            acct = (
                by_id.get(item["account_id"])
                if item["account_id"] is not None
                else by_code.get(str(item["account_code"]))
            )
            if not acct or not acct["is_active"]:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="One or more accounts are inactive or outside this tenant",
                )
            if not acct["is_postable"]:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Account {acct['code']} is a non-postable summary account",
                )
            if not allow_control_accounts and (
                acct["is_control_account"] or str(acct["code"]) in CONTROL_ACCOUNT_CODES
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Direct manual posting to control account {acct['code']} is forbidden; "
                        "post through sub-ledger workflows or customer/vendor sub-accounts"
                    ),
                )
            item["account_id"] = acct["id"]
            item["account_code"] = str(acct["code"])

        if requested_cc_ids or requested_cc_codes:
            cc_rows = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT id, code, is_active
                            FROM cost_centers
                            WHERE tenant_id = :tenant_id
                              AND (id = ANY(:cc_ids) OR upper(code) = ANY(:cc_codes))
                            """
                        ),
                        {
                            "tenant_id": tenant_id,
                            "cc_ids": list(requested_cc_ids),
                            "cc_codes": list(requested_cc_codes),
                        },
                    )
                )
                .mappings()
                .all()
            )
            cc_by_id = {row["id"]: row for row in cc_rows}
            cc_by_code = {str(row["code"]).upper(): row for row in cc_rows}
            for item in resolved_lines:
                if item["cost_center_id"] is None and item["cost_center_code"] is None:
                    continue
                cc = (
                    cc_by_id.get(item["cost_center_id"])
                    if item["cost_center_id"] is not None
                    else cc_by_code.get(str(item["cost_center_code"]))
                )
                if not cc or (not cc["is_active"] and not allow_inactive_cost_centers):
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail="One or more cost centers are inactive or outside this tenant",
                    )
                item["cost_center_id"] = cc["id"]
                item["cost_center_code"] = str(cc["code"])

        for item in resolved_lines:
            item.pop("cost_center_code", None)

        return resolved_lines, debit_total, credit_total, base_debit_total, base_credit_total

    @classmethod
    async def _assert_non_negative_treasury_balances(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        lines: Sequence[Mapping[str, object]],
    ) -> None:
        """Prevent posted journals from driving Cash, Petty Cash, E-Wallet, or Bank accounts negative."""
        net_by_acct: dict[uuid.UUID, Decimal] = {}
        for ln in lines:
            aid = ln["account_id"]
            if isinstance(aid, str):
                aid = uuid.UUID(aid)
            bdr = _to_decimal(ln.get("base_debit", 0)).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
            bcr = _to_decimal(ln.get("base_credit", 0)).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
            net_by_acct[aid] = net_by_acct.get(aid, Decimal("0.00")) + bdr - bcr

        outflow_ids = [aid for aid, delta in net_by_acct.items() if delta < Decimal("0.00")]
        if not outflow_ids:
            return

        guarded_rows = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id, code
                        FROM accounting_accounts
                        WHERE tenant_id = :tenant_id
                          AND id = ANY(:ids)
                          AND code = ANY(:codes)
                        ORDER BY code
                        FOR UPDATE
                        """
                    ),
                    {
                        "tenant_id": tenant_id,
                        "ids": outflow_ids,
                        "codes": sorted(TREASURY_GUARDED_CODES),
                    },
                )
            )
            .mappings()
            .all()
        )
        for grow in guarded_rows:
            avail = await get_account_posted_base_balance(
                db, tenant_id=tenant_id, account_id=grow["id"]
            )
            delta = net_by_acct[grow["id"]]
            if (avail + delta) < Decimal("0.00"):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": "insufficient_treasury_balance",
                        "account_code": str(grow["code"]),
                        "available_base_balance": str(avail),
                        "requested_outflow_base": str(-delta),
                    },
                )

    @staticmethod
    def _payload_signature(
        entry_date: date,
        currency: str,
        description: str,
        lines: Sequence[Mapping[str, object]],
    ) -> str:
        norm_lines = sorted(
            (
                {
                    "account_id": str(ln["account_id"]),
                    "cost_center_id": str(ln["cost_center_id"]) if ln.get("cost_center_id") else None,
                    "debit": str(_to_decimal(ln["debit"]).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)),
                    "credit": str(_to_decimal(ln["credit"]).quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)),
                }
                for ln in lines
            ),
            key=lambda x: (x["account_id"], x["cost_center_id"] or "", x["debit"], x["credit"]),
        )
        canonical = {
            "entry_date": entry_date.isoformat(),
            "currency": currency,
            "description": description.strip(),
            "lines": norm_lines,
        }
        return hashlib.sha256(json.dumps(canonical, sort_keys=True).encode("utf-8")).hexdigest()

    @classmethod
    async def create_journal(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        actor: str,
        entry_date: date,
        currency: str,
        description: str,
        lines: Sequence[Mapping[str, object]],
        status_target: Literal["draft", "pending_approval", "posted"] = "posted",
        allow_control_accounts: bool = False,
        source_type: str | None = None,
        source_id: str | None = None,
        counterparty_type: str | None = None,
        counterparty_ref: str | None = None,
        idempotency_key: str | None = None,
        reverses_entry_id: uuid.UUID | None = None,
        fx_rate_to_base: Decimal | None = None,
        fx_rate_captured_at: datetime | None = None,
        revalued_currency: str | None = None,
    ) -> uuid.UUID:
        curr = currency.strip().upper()
        if curr not in {"YER", "USD", "SAR"}:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Unsupported journal currency",
            )
        clean_desc = description.strip()
        if not clean_desc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Journal description must not be blank",
            )

        base_currency_code = await get_tenant_base_currency(db, tenant_id)
        if curr == base_currency_code:
            if fx_rate_to_base is not None and fx_rate_to_base.quantize(FX_QUANT) != Decimal("1.00000000"):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="fx_rate_to_base must equal 1.00000000 when transaction currency matches base currency",
                )
            resolved_fx = Decimal("1.00000000")
            resolved_fx_at = fx_rate_captured_at or datetime.now(UTC)
        elif fx_rate_to_base is None:
            resolved_fx, resolved_fx_at, _ = await resolve_spot_fx_rate(
                db,
                tenant_id=tenant_id,
                from_currency=curr,
                to_currency=base_currency_code,
                as_of=fx_rate_captured_at,
            )
        else:
            if fx_rate_to_base <= 0:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="fx_rate_to_base must be positive",
                )
            resolved_fx = fx_rate_to_base.quantize(FX_QUANT, rounding=ROUND_HALF_UP)
            if resolved_fx == Decimal("1.00000000") and not await _has_explicit_fx_rate(
                db,
                tenant_id=tenant_id,
                from_currency=curr,
                to_currency=base_currency_code,
                candidate=resolved_fx,
            ):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"fx_rate_to_base cannot silently default to 1 for {curr} -> {base_currency_code}",
                )
            resolved_fx_at = fx_rate_captured_at or datetime.now(UTC)

        (
            normalized_lines,
            debit_total,
            credit_total,
            base_debit_total,
            base_credit_total,
        ) = await cls._resolve_and_validate_lines(
            db,
            tenant_id=tenant_id,
            lines=lines,
            allow_control_accounts=allow_control_accounts,
            fx_rate_to_base=resolved_fx,
            allow_inactive_cost_centers=(source_type == "reversal"),
        )
        await check_accounting_period(
            db,
            tenant_id,
            entry_date,
            allow_closed_period_for_year_end=(source_type == "year_end_close"),
        )

        clean_actor = (actor or "system").strip()[:120]
        if idempotency_key:
            existing = (
                (
                    await db.execute(
                        text(
                            """
                            SELECT id, entry_date, currency, description
                            FROM accounting_journal_entries
                            WHERE tenant_id = :tenant_id AND idempotency_key = :idempotency_key
                            """
                        ),
                        {"tenant_id": tenant_id, "idempotency_key": idempotency_key},
                    )
                )
                .mappings()
                .first()
            )
            if existing:
                existing_lines = (
                    (
                        await db.execute(
                            text(
                                """
                                SELECT account_id, debit::numeric(14,2) AS debit, credit::numeric(14,2) AS credit
                                FROM accounting_journal_lines
                                WHERE tenant_id = :tenant_id AND journal_entry_id = :eid
                                ORDER BY id
                                """
                            ),
                            {"tenant_id": tenant_id, "eid": existing["id"]},
                        )
                    )
                    .mappings()
                    .all()
                )
                sig_new = cls._payload_signature(entry_date, curr, clean_desc, normalized_lines)
                sig_old = cls._payload_signature(
                    existing["entry_date"], str(existing["currency"]), str(existing["description"]), existing_lines
                )
                if sig_new == sig_old:
                    return existing["id"]
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="An entry already exists for this idempotency key with different payload",
                )

        if source_type and source_id:
            existing_src = await db.scalar(
                text(
                    """
                    SELECT id FROM accounting_journal_entries
                    WHERE tenant_id = :tenant_id AND source_type = :source_type
                      AND source_id = :source_id AND status <> 'rejected'
                    """
                ),
                {"tenant_id": tenant_id, "source_type": source_type, "source_id": source_id},
            )
            if existing_src:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A journal entry already exists for this source",
                )

        entry_id = uuid.uuid4()
        entry_number = f"JE-{entry_date:%Y%m}-{entry_id.hex[:10].upper()}"
        submitted_by = clean_actor if status_target == "pending_approval" else None
        posted_by = clean_actor if status_target == "posted" else None

        if status_target == "posted" and source_type != "fx_revaluation":
            await cls._assert_non_negative_treasury_balances(
                db, tenant_id=tenant_id, lines=normalized_lines
            )

        try:
            async with db.begin_nested():
                row = (
                    (
                        await db.execute(
                            text(
                                """
                                INSERT INTO accounting_journal_entries (
                                    id, tenant_id, entry_number, entry_date, currency, currency_code,
                                    base_currency_code, fx_rate_to_base, fx_rate_captured_at, revalued_currency,
                                    description, source_type, source_id, counterparty_type, counterparty_ref,
                                    idempotency_key, reverses_entry_id, status,
                                    created_by, created_at,
                                    submitted_by, submitted_at,
                                    posted_by, posted_at
                                )
                                VALUES (
                                    :id, :tenant_id, :entry_number, :entry_date, :currency, :currency_code,
                                    :base_currency_code, :fx_rate_to_base, :fx_rate_captured_at, :revalued_currency,
                                    :description, :source_type, :source_id, :counterparty_type, :counterparty_ref,
                                    :idempotency_key, :reverses_entry_id, :status,
                                    :created_by, NOW(),
                                    :submitted_by, CASE WHEN :is_submitted THEN NOW() ELSE NULL END,
                                    :posted_by, CASE WHEN :is_posted THEN NOW() ELSE NULL END
                                )
                                RETURNING id
                                """
                            ),
                            {
                                "id": entry_id,
                                "tenant_id": tenant_id,
                                "entry_number": entry_number,
                                "entry_date": entry_date,
                                "currency": curr,
                                "currency_code": curr,
                                "base_currency_code": base_currency_code,
                                "fx_rate_to_base": resolved_fx,
                                "fx_rate_captured_at": resolved_fx_at,
                                "revalued_currency": revalued_currency.strip().upper() if revalued_currency else None,
                                "description": clean_desc,
                                "source_type": source_type,
                                "source_id": source_id,
                                "counterparty_type": counterparty_type,
                                "counterparty_ref": counterparty_ref,
                                "idempotency_key": idempotency_key,
                                "reverses_entry_id": reverses_entry_id,
                                "status": status_target,
                                "created_by": clean_actor,
                                "submitted_by": submitted_by,
                                "is_submitted": status_target == "pending_approval",
                                "posted_by": posted_by,
                                "is_posted": status_target == "posted",
                            },
                        )
                    )
                    .mappings()
                    .one()
                )
                for line in normalized_lines:
                    await db.execute(
                        text(
                            """
                            INSERT INTO accounting_journal_lines
                                (tenant_id, journal_entry_id, account_id, cost_center_id, description,
                                 debit, credit, base_debit, base_credit)
                            VALUES
                                (:tenant_id, :entry_id, :account_id, :cost_center_id, :description,
                                 :debit, :credit, :base_debit, :base_credit)
                            """
                        ),
                        {"tenant_id": tenant_id, "entry_id": row["id"], **line},
                    )
        except IntegrityError as exc:
            constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
            if constraint in {
                "uq_accounting_journal_idempotency",
                "uq_accounting_journal_source_active",
                "uq_accounting_journal_reversal",
            }:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A journal entry already exists for this request or source",
                ) from exc
            raise

        audit_action = {
            "draft": "journal_draft_created",
            "pending_approval": "journal_submitted",
            "posted": "journal_posted",
        }[status_target]
        await write_governance_audit(
            db,
            tenant_id=tenant_id,
            entity_type="journal_entry",
            entity_id=str(entry_id),
            action=audit_action,
            actor=clean_actor,
            notes=clean_desc,
            details={
                "entry_number": entry_number,
                "entry_date": entry_date.isoformat(),
                "currency": curr,
                "base_currency_code": base_currency_code,
                "fx_rate_to_base": str(resolved_fx),
                "status": status_target,
                "source_type": source_type,
                "source_id": source_id,
                "debit_total": str(debit_total),
                "credit_total": str(credit_total),
                "base_debit_total": str(base_debit_total),
                "base_credit_total": str(base_credit_total),
            },
        )
        if status_target == "posted":
            await emit_notification(
                db,
                tenant_id=tenant_id,
                recipient_scope="staff",
                category="accounting",
                title_en="Journal entry posted",
                title_ar="تم ترحيل قيد محاسبي",
                body_en=f"{entry_number} · {debit_total:.2f} {curr} ({base_debit_total:.2f} {base_currency_code})",
                body_ar=f"{entry_number} · إجمالي {debit_total:.2f} {curr} ({base_debit_total:.2f} {base_currency_code})",
                entity_type="journal_entry",
                entity_id=str(entry_id),
            )
        return row["id"]

    @classmethod
    async def submit_journal(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        entry_id: uuid.UUID,
        actor: str,
    ) -> uuid.UUID:
        clean_actor = (actor or "staff").strip()[:120]
        entry = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id, entry_number, status, entry_date
                        FROM accounting_journal_entries
                        WHERE tenant_id = :tenant_id AND id = :entry_id
                        FOR UPDATE
                        """
                    ),
                    {"tenant_id": tenant_id, "entry_id": entry_id},
                )
            )
            .mappings()
            .first()
        )
        if not entry:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Journal entry not found")
        if entry["status"] != "draft":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Only draft journals can be submitted (current status: {entry['status']})",
            )
        await check_accounting_period(db, tenant_id, entry["entry_date"])
        await db.execute(
            text(
                """
                UPDATE accounting_journal_entries
                SET status = 'pending_approval',
                    submitted_by = :actor,
                    submitted_at = NOW()
                WHERE tenant_id = :tenant_id AND id = :entry_id
                """
            ),
            {"tenant_id": tenant_id, "entry_id": entry_id, "actor": clean_actor},
        )
        await write_governance_audit(
            db,
            tenant_id=tenant_id,
            entity_type="journal_entry",
            entity_id=str(entry_id),
            action="journal_submitted",
            actor=clean_actor,
            notes=str(entry["entry_number"]),
            details={"entry_number": entry["entry_number"]},
        )
        await emit_notification(
            db,
            tenant_id=tenant_id,
            recipient_scope="staff",
            category="accounting",
            title_en=f"Journal pending approval: {entry['entry_number']}",
            title_ar=f"قيد محاسبي بانتظار الاعتماد: {entry['entry_number']}",
            body_en=f"Submitted by {clean_actor} for Maker-Checker review.",
            body_ar=f"تم إرسال القيد بواسطة {clean_actor} للمراجعة والاعتماد.",
            entity_type="journal_entry",
            entity_id=str(entry_id),
            severity="warning",
            target_route="statements",
            dedup_key=f"journal_submit:{entry_id}",
        )
        return entry_id

    @classmethod
    async def approve_and_post_journal(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        entry_id: uuid.UUID,
        actor: str,
    ) -> uuid.UUID:
        clean_actor = (actor or "approver").strip()[:120]
        entry = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id, entry_number, entry_date, currency, source_type,
                               status, submitted_by, created_by
                        FROM accounting_journal_entries
                        WHERE tenant_id = :tenant_id AND id = :entry_id
                        FOR UPDATE
                        """
                    ),
                    {"tenant_id": tenant_id, "entry_id": entry_id},
                )
            )
            .mappings()
            .first()
        )
        if not entry:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Journal entry not found")
        if entry["status"] != "pending_approval":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Journal entry must be pending_approval to approve (current status: {entry['status']})",
            )
        maker = (entry["submitted_by"] or entry["created_by"] or "").strip()
        if not maker or maker == clean_actor:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Maker-Checker Segregation of Duties violation: approver must differ from submitter",
            )

        await check_accounting_period(db, tenant_id, entry["entry_date"])
        lines = (
            (
                await db.execute(
                    text(
                        """
                        SELECT l.account_id, a.code, a.is_active, a.is_postable, a.is_control_account,
                               l.debit, l.credit, l.base_debit, l.base_credit
                        FROM accounting_journal_lines l
                        JOIN accounting_accounts a
                          ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                        WHERE l.tenant_id = :tenant_id AND l.journal_entry_id = :entry_id
                        """
                    ),
                    {"tenant_id": tenant_id, "entry_id": entry_id},
                )
            )
            .mappings()
            .all()
        )
        allow_ctrl = bool(entry["source_type"] and entry["source_type"] != "manual")
        for ln in lines:
            if not ln["is_active"] or not ln["is_postable"]:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Account {ln['code']} is inactive or non-postable",
                )
            if not allow_ctrl and (ln["is_control_account"] or str(ln["code"]) in CONTROL_ACCOUNT_CODES):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Direct manual posting to control account {ln['code']} is forbidden",
                )

        if entry["source_type"] != "fx_revaluation":
            await cls._assert_non_negative_treasury_balances(
                db, tenant_id=tenant_id, lines=lines
            )

        debit_total = sum((Decimal(str(ln["debit"])) for ln in lines), Decimal("0.00"))
        await db.execute(
            text(
                """
                UPDATE accounting_journal_entries
                SET status = 'posted',
                    approved_by = :actor,
                    approved_at = NOW(),
                    posted_by = :actor,
                    posted_at = NOW()
                WHERE tenant_id = :tenant_id AND id = :entry_id
                """
            ),
            {"tenant_id": tenant_id, "entry_id": entry_id, "actor": clean_actor},
        )
        await write_governance_audit(
            db,
            tenant_id=tenant_id,
            entity_type="journal_entry",
            entity_id=str(entry_id),
            action="journal_approved_and_posted",
            actor=clean_actor,
            notes=str(entry["entry_number"]),
            details={
                "entry_number": entry["entry_number"],
                "submitted_by": maker,
                "approved_by": clean_actor,
                "debit_total": str(debit_total),
            },
        )
        await emit_notification(
            db,
            tenant_id=tenant_id,
            recipient_scope="staff",
            category="accounting",
            title_en="Journal entry approved & posted",
            title_ar="تم اعتماد وترحيل القيد المحاسبي",
            body_en=f"{entry['entry_number']} approved by {clean_actor}",
            body_ar=f"تم اعتماد القيد {entry['entry_number']} بواسطة {clean_actor}",
            entity_type="journal_entry",
            entity_id=str(entry_id),
        )
        return entry_id

    @classmethod
    async def reject_journal(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        entry_id: uuid.UUID,
        actor: str,
        reason: str,
    ) -> uuid.UUID:
        clean_actor = (actor or "reviewer").strip()[:120]
        clean_reason = reason.strip()[:300]
        if not clean_reason:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Rejection reason is required",
            )
        entry = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id, entry_number, status
                        FROM accounting_journal_entries
                        WHERE tenant_id = :tenant_id AND id = :entry_id
                        FOR UPDATE
                        """
                    ),
                    {"tenant_id": tenant_id, "entry_id": entry_id},
                )
            )
            .mappings()
            .first()
        )
        if not entry:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Journal entry not found")
        if entry["status"] not in {"draft", "pending_approval"}:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Posted or already-rejected journal entries cannot be rejected",
            )
        await db.execute(
            text(
                """
                UPDATE accounting_journal_entries
                SET status = 'rejected',
                    rejected_by = :actor,
                    rejected_at = NOW(),
                    rejection_reason = :reason
                WHERE tenant_id = :tenant_id AND id = :entry_id
                """
            ),
            {
                "tenant_id": tenant_id,
                "entry_id": entry_id,
                "actor": clean_actor,
                "reason": clean_reason,
            },
        )
        await write_governance_audit(
            db,
            tenant_id=tenant_id,
            entity_type="journal_entry",
            entity_id=str(entry_id),
            action="journal_rejected",
            actor=clean_actor,
            notes=clean_reason,
            details={"entry_number": entry["entry_number"]},
        )
        return entry_id

    @classmethod
    async def reverse_journal(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        entry_id: uuid.UUID,
        actor: str,
        entry_date: date,
        description: str | None = None,
    ) -> uuid.UUID:
        original = (
            (
                await db.execute(
                    text(
                        """
                        SELECT id, entry_number, currency, base_currency_code, fx_rate_to_base,
                               fx_rate_captured_at, revalued_currency, description, status,
                               counterparty_type, counterparty_ref
                        FROM accounting_journal_entries
                        WHERE id = :entry_id AND tenant_id = :tenant_id
                        FOR UPDATE
                        """
                    ),
                    {"entry_id": entry_id, "tenant_id": tenant_id},
                )
            )
            .mappings()
            .first()
        )
        if not original:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Journal entry not found")
        if original["status"] != "posted":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Only posted journal entries can be reversed",
            )
        if await db.scalar(
            text(
                "SELECT EXISTS(SELECT 1 FROM accounting_journal_entries "
                "WHERE tenant_id = :tenant_id AND reverses_entry_id = :entry_id)"
            ),
            {"tenant_id": tenant_id, "entry_id": entry_id},
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Journal entry has already been reversed",
            )
        original_lines = (
            (
                await db.execute(
                    text(
                        """
                        SELECT account_id, cost_center_id, description, debit, credit, base_debit, base_credit
                        FROM accounting_journal_lines
                        WHERE tenant_id = :tenant_id AND journal_entry_id = :entry_id
                        ORDER BY id
                        """
                    ),
                    {"tenant_id": tenant_id, "entry_id": entry_id},
                )
            )
            .mappings()
            .all()
        )
        return await cls.create_journal(
            db,
            tenant_id=tenant_id,
            actor=actor,
            entry_date=entry_date,
            currency=str(original["currency"]),
            description=description or f"Reversal of {original['entry_number']}",
            lines=[
                {
                    "account_id": line["account_id"],
                    "cost_center_id": line["cost_center_id"],
                    "description": line["description"],
                    "debit": line["credit"],
                    "credit": line["debit"],
                    "base_debit": line["base_credit"],
                    "base_credit": line["base_debit"],
                }
                for line in original_lines
            ],
            status_target="posted",
            allow_control_accounts=True,
            source_type="reversal",
            source_id=str(entry_id),
            counterparty_type=original["counterparty_type"],
            counterparty_ref=original["counterparty_ref"],
            idempotency_key=f"reversal:{entry_id}",
            reverses_entry_id=entry_id,
            fx_rate_to_base=Decimal(str(original["fx_rate_to_base"])),
            fx_rate_captured_at=original["fx_rate_captured_at"],
            revalued_currency=original["revalued_currency"],
        )

    @classmethod
    async def post_realized_fx_adjustment(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        partner_account_id: uuid.UUID,
        source_type: str,
        source_id: str,
        entry_date: date,
        doc_currency: str,
        historical_base_amount: Decimal,
        settlement_base_amount: Decimal,
        is_receivable: bool,
        counterparty_type: str | None,
        counterparty_ref: str | None,
        actor: str,
    ) -> tuple[uuid.UUID | None, Decimal]:
        """Post IAS 21 realized FX gain (`421112`) / loss (`611113`) when settlement FX differs from invoice/bill FX.

        Returns `(journal_id, signed_gain_loss_base)` where positive = Gain, negative = Loss.
        """
        diff = (settlement_base_amount - historical_base_amount).quantize(
            POSTED_QUANT, rounding=ROUND_HALF_UP
        )
        if diff == Decimal("0.00"):
            return None, Decimal("0.00")

        base_currency = await get_tenant_base_currency(db, tenant_id)
        await ensure_default_accounts(db, tenant_id)
        ids = await account_ids_by_code(db, tenant_id, ("421112", "611113"))
        abs_diff = abs(diff)
        is_gain = (diff > 0) if is_receivable else (diff < 0)
        signed_gain_loss = abs_diff if is_gain else -abs_diff

        if is_receivable:
            if is_gain:
                # Received more base currency than original AR carrying balance: DR AR / CR FX Gain
                lines = (
                    {"account_id": partner_account_id, "debit": abs_diff, "credit": Decimal("0.00")},
                    {"account_id": ids["421112"], "debit": Decimal("0.00"), "credit": abs_diff},
                )
            else:
                # Received less base currency than original AR carrying balance: DR FX Loss / CR AR
                lines = (
                    {"account_id": ids["611113"], "debit": abs_diff, "credit": Decimal("0.00")},
                    {"account_id": partner_account_id, "debit": Decimal("0.00"), "credit": abs_diff},
                )
        else:
            if is_gain:
                # Paid less base currency than original AP carrying balance: DR AP / CR FX Gain
                lines = (
                    {"account_id": partner_account_id, "debit": abs_diff, "credit": Decimal("0.00")},
                    {"account_id": ids["421112"], "debit": Decimal("0.00"), "credit": abs_diff},
                )
            else:
                # Paid more base currency than original AP carrying balance: DR FX Loss / CR AP
                lines = (
                    {"account_id": ids["611113"], "debit": abs_diff, "credit": Decimal("0.00")},
                    {"account_id": partner_account_id, "debit": Decimal("0.00"), "credit": abs_diff},
                )

        jid = await cls.create_journal(
            db,
            tenant_id=tenant_id,
            actor=actor,
            entry_date=entry_date,
            currency=base_currency,
            description=f"Realized FX {'Gain' if is_gain else 'Loss'} ({doc_currency} -> {base_currency}) on {source_type} {source_id}",
            lines=lines,
            status_target="posted",
            allow_control_accounts=True,
            source_type=source_type,
            source_id=source_id,
            counterparty_type=counterparty_type,
            counterparty_ref=counterparty_ref,
            idempotency_key=f"realized-fx:{source_type}:{source_id}",
            revalued_currency=doc_currency,
        )
        return jid, signed_gain_loss

    @classmethod
    async def run_period_end_fx_revaluation(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        valuation_date: date,
        actor: str,
    ) -> dict[str, object]:
        """Retranslate open foreign-currency monetary balances at closing FX rate (IAS 21.23)."""
        await check_accounting_period(db, tenant_id, valuation_date)
        await ensure_default_accounts(db, tenant_id)
        base_currency = await get_tenant_base_currency(db, tenant_id)
        fx_accounts = await account_ids_by_code(db, tenant_id, ("421113", "611114"))
        as_of_dt = datetime.combine(valuation_date, time.max, tzinfo=UTC)

        rows = (
            (
                await db.execute(
                    text(
                        """
                        SELECT a.id AS account_id,
                               a.code AS account_code,
                               a.name_en,
                               COALESCE(e.revalued_currency, e.currency_code) AS monetary_currency,
                               COALESCE(SUM(
                                   CASE WHEN e.revalued_currency IS NULL THEN (l.debit - l.credit) ELSE 0 END
                               ), 0)::numeric(14,2) AS open_fc_net,
                               COALESCE(SUM(l.base_debit - l.base_credit), 0)::numeric(14,2) AS carrying_base_net
                        FROM accounting_journal_entries e
                        JOIN accounting_journal_lines l
                          ON l.tenant_id = e.tenant_id AND l.journal_entry_id = e.id
                        JOIN accounting_accounts a
                          ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                        WHERE e.tenant_id = :tenant_id
                          AND e.status = 'posted'
                          AND e.entry_date <= :valuation_date
                          AND COALESCE(e.revalued_currency, e.currency_code) <> :base_currency
                          AND (
                              a.code LIKE '111%'
                              OR a.code LIKE '112%'
                              OR a.code LIKE '211%'
                              OR a.code IN ('212000', '213000', '214112')
                          )
                        GROUP BY a.id, a.code, a.name_en, COALESCE(e.revalued_currency, e.currency_code)
                        HAVING COALESCE(SUM(
                            CASE WHEN e.revalued_currency IS NULL THEN (l.debit - l.credit) ELSE 0 END
                        ), 0) <> 0
                        ORDER BY monetary_currency, a.code
                        """
                    ),
                    {
                        "tenant_id": tenant_id,
                        "valuation_date": valuation_date,
                        "base_currency": base_currency,
                    },
                )
            )
            .mappings()
            .all()
        )

        by_currency: dict[str, list[dict[str, object]]] = {}
        for row in rows:
            fc = str(row["monetary_currency"])
            open_fc_net = Decimal(str(row["open_fc_net"]))
            carrying_base_net = Decimal(str(row["carrying_base_net"]))
            closing_rate, _, _ = await resolve_spot_fx_rate(
                db,
                tenant_id=tenant_id,
                from_currency=fc,
                to_currency=base_currency,
                as_of=as_of_dt,
            )
            target_base_net = convert_money(open_fc_net, closing_rate)
            delta_base = (target_base_net - carrying_base_net).quantize(
                POSTED_QUANT, rounding=ROUND_HALF_UP
            )
            if delta_base == Decimal("0.00"):
                continue
            by_currency.setdefault(fc, []).append(
                {
                    "account_id": row["account_id"],
                    "account_code": str(row["account_code"]),
                    "currency": fc,
                    "closing_rate": str(closing_rate),
                    "open_fc_net": str(open_fc_net),
                    "carrying_base_net": str(carrying_base_net),
                    "target_base_net": str(target_base_net),
                    "delta_base": delta_base,
                }
            )

        posted_journals: list[str] = []
        run_details: list[dict[str, object]] = []
        total_net_gain_loss = Decimal("0.00")

        for fc, items in by_currency.items():
            lines: list[dict[str, object]] = []
            net_gain = Decimal("0.00")
            for item in items:
                delta = Decimal(str(item["delta_base"]))
                net_gain += delta
                if delta > 0:
                    lines.append(
                        {
                            "account_id": item["account_id"],
                            "debit": delta,
                            "credit": Decimal("0.00"),
                            "description": f"IAS 21 FX reval {fc} @ {item['closing_rate']}",
                        }
                    )
                else:
                    lines.append(
                        {
                            "account_id": item["account_id"],
                            "debit": Decimal("0.00"),
                            "credit": abs(delta),
                            "description": f"IAS 21 FX reval {fc} @ {item['closing_rate']}",
                        }
                    )
                run_details.append(
                    {
                        **item,
                        "account_id": str(item["account_id"]),
                        "delta_base": str(delta),
                    }
                )

            net_gain = net_gain.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP)
            if net_gain > 0:
                lines.append(
                    {
                        "account_id": fx_accounts["421113"],
                        "debit": Decimal("0.00"),
                        "credit": net_gain,
                        "description": f"Unrealized FX Gain ({fc} -> {base_currency})",
                    }
                )
            elif net_gain < 0:
                lines.append(
                    {
                        "account_id": fx_accounts["611114"],
                        "debit": abs(net_gain),
                        "credit": Decimal("0.00"),
                        "description": f"Unrealized FX Loss ({fc} -> {base_currency})",
                    }
                )
            # If line adjustments happened to net to zero across asset & liability accounts in same currency,
            # lines already balance without touching 421113/611114!
            if len(lines) >= 2:
                jid = await cls.create_journal(
                    db,
                    tenant_id=tenant_id,
                    actor=actor,
                    entry_date=valuation_date,
                    currency=base_currency,
                    description=f"Period-End Unrealized FX Revaluation ({fc} -> {base_currency}) as of {valuation_date.isoformat()}",
                    lines=lines,
                    status_target="posted",
                    allow_control_accounts=True,
                    source_type="fx_revaluation",
                    source_id=f"{valuation_date.isoformat()}:{fc}:{uuid.uuid4().hex[:8]}",
                    idempotency_key=f"fx-reval:{tenant_id}:{valuation_date.isoformat()}:{fc}:{uuid.uuid4().hex[:8]}",
                    revalued_currency=fc,
                )
                posted_journals.append(str(jid))
                total_net_gain_loss += net_gain

        run_id = uuid.uuid4()
        await db.execute(
            text(
                """
                INSERT INTO fx_revaluation_runs (
                    id, tenant_id, valuation_date, base_currency_code, journal_entry_id,
                    revalued_accounts_count, net_gain_loss_base, details_json, created_by
                )
                VALUES (
                    :id, :tenant_id, :valuation_date, :base_currency_code, :journal_entry_id,
                    :cnt, :net_gl, CAST(:details AS jsonb), :created_by
                )
                """
            ),
            {
                "id": run_id,
                "tenant_id": tenant_id,
                "valuation_date": valuation_date,
                "base_currency_code": base_currency,
                "journal_entry_id": uuid.UUID(posted_journals[0]) if posted_journals else None,
                "cnt": len(run_details),
                "net_gl": total_net_gain_loss.quantize(POSTED_QUANT, rounding=ROUND_HALF_UP),
                "details": json.dumps(run_details),
                "created_by": actor[:120],
            },
        )
        return {
            "run_id": str(run_id),
            "valuation_date": valuation_date.isoformat(),
            "base_currency_code": base_currency,
            "revalued_accounts_count": len(run_details),
            "net_gain_loss_base": f"{total_net_gain_loss.quantize(POSTED_QUANT):.2f}",
            "journal_entry_ids": posted_journals,
            "details": run_details,
        }


async def post_journal_entry(
    db: AsyncSession,
    *,
    tenant_id: object,
    actor: str,
    entry_date: date,
    currency: str,
    description: str,
    lines: Sequence[Mapping[str, object]],
    source_type: str | None = None,
    source_id: str | None = None,
    counterparty_type: str | None = None,
    counterparty_ref: str | None = None,
    idempotency_key: str | None = None,
    reverses_entry_id: uuid.UUID | None = None,
    allow_control_accounts: bool | None = None,
    fx_rate_to_base: Decimal | None = None,
    fx_rate_captured_at: datetime | None = None,
    revalued_currency: str | None = None,
) -> uuid.UUID:
    """Backward-compatible helper delegating to `PostingEngine.create_journal`."""
    allow_ctrl = (
        allow_control_accounts
        if allow_control_accounts is not None
        else bool(source_type and source_type != "manual")
    )
    return await PostingEngine.create_journal(
        db,
        tenant_id=tenant_id,
        actor=actor,
        entry_date=entry_date,
        currency=currency,
        description=description,
        lines=lines,
        status_target="posted",
        allow_control_accounts=allow_ctrl,
        source_type=source_type,
        source_id=source_id,
        counterparty_type=counterparty_type,
        counterparty_ref=counterparty_ref,
        idempotency_key=idempotency_key,
        reverses_entry_id=reverses_entry_id,
        fx_rate_to_base=fx_rate_to_base,
        fx_rate_captured_at=fx_rate_captured_at,
        revalued_currency=revalued_currency,
    )


async def post_payment_journal(
    db: AsyncSession,
    *,
    tenant_id: object,
    payment_id: object,
    amount: Decimal,
    currency: str,
    payment_method: str,
    actor: str,
    refund: bool = False,
    counterparty_ref: str | None = None,
    target_account_code: str = "212000",
    target_account_id: uuid.UUID | None = None,
    fx_rate_to_base: Decimal | None = None,
    entry_date: date | None = None,
    source_type_override: str | None = None,
    description_override: str | None = None,
) -> uuid.UUID:
    """Post balanced payment settlement or refund entry against COA-6 treasury and target AR/Deposit account."""
    await ensure_default_accounts(db, tenant_id)
    treasury_code = PAYMENT_METHOD_ACCOUNT_CODES.get(str(payment_method or "").strip().lower(), "111311")
    codes = [treasury_code] if target_account_id is not None else [treasury_code, target_account_code]
    account_ids = await account_ids_by_code(db, tenant_id, codes)
    resolved_target_id = target_account_id or account_ids.get(target_account_code)
    if treasury_code not in account_ids or resolved_target_id is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Default accounting accounts could not be initialized",
        )
    if refund:
        lines = (
            {"account_id": resolved_target_id, "debit": amount, "credit": 0},
            {"account_id": account_ids[treasury_code], "debit": 0, "credit": amount},
        )
        description = description_override or "Refund of customer payment"
        source_type = source_type_override or "payment_refund"
    else:
        lines = (
            {"account_id": account_ids[treasury_code], "debit": amount, "credit": 0},
            {"account_id": resolved_target_id, "debit": 0, "credit": amount},
        )
        description = description_override or "Settled customer payment"
        source_type = source_type_override or "payment_settlement"
    return await PostingEngine.create_journal(
        db,
        tenant_id=tenant_id,
        actor=actor,
        entry_date=entry_date or date.today(),
        currency=currency,
        description=description,
        lines=lines,
        status_target="posted",
        allow_control_accounts=True,
        source_type=source_type,
        source_id=str(payment_id),
        counterparty_type="client" if counterparty_ref else None,
        counterparty_ref=counterparty_ref,
        idempotency_key=f"{source_type}:{payment_id}",
        fx_rate_to_base=fx_rate_to_base,
    )
