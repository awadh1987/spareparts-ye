"""Centralized COA-6 provisioning, sub-ledger allocation, and atomic Double-Entry PostingEngine."""

from __future__ import annotations

import hashlib
import json
import uuid
from collections.abc import Mapping, Sequence
from datetime import date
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

CONTROL_ACCOUNT_CODES: frozenset[str] = frozenset(
    {
        "112100",  # Accounts Receivable Control
        "114100",  # Merchandise Inventory Control
        "211100",  # Accounts Payable Control
        "212000",  # Customer Deposits & Advances Control
        "213000",  # Core Deposit Liability Control
    }
)

PAYMENT_METHOD_ACCOUNT_CODES: dict[str, str] = {
    "cash": "111111",
    "kuraimi": "111211",
    "jawali": "111212",
    "onecash": "111213",
    "jeeb": "111214",
    "bank_transfer": "111215",
}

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
    ("210000", "200000", 2, "Current Liabilities", "الالتزامات المتداولة", "liability", "credit", False, False, None),
    ("310000", "300000", 2, "Capital & Retained Earnings", "رأس المال والأرباح المبقاة", "equity", "credit", False, False, None),
    ("410000", "400000", 2, "Operating Sales Revenue", "إيرادات النشاط التجاري", "revenue", "credit", False, False, None),
    ("510000", "500000", 2, "Direct Cost of Sales", "التكلفة المباشرة للمبيعات", "cogs", "debit", False, False, None),
    ("610000", "600000", 2, "General & Operating Expenses", "المصروفات التشغيلية والإدارية", "expense", "debit", False, False, None),
    ("111000", "110000", 3, "Cash, Banks & E-Wallets", "النقدية والبنوك والمحافظ الإلكترونية", "asset", "debit", False, False, None),
    ("112000", "110000", 3, "Trade Accounts Receivable", "الذمم المدينة التجارية", "asset", "debit", False, False, None),
    ("114000", "110000", 3, "Spare Parts Inventory", "المخزون السلعي لقطع الغيار", "asset", "debit", False, False, None),
    ("211000", "210000", 3, "Trade Accounts Payable", "الذمم الدائنة التجارية", "liability", "credit", False, False, None),
    ("212000", "210000", 3, "Customer deposits & advances control", "حساب مراقبة دفعات العملاء المقدمة", "liability", "credit", True, True, "2100"),
    ("213000", "210000", 3, "Core deposit liability control", "حساب مراقبة تأمين القطع المرتجعة (Core)", "liability", "credit", True, True, None),
    ("214000", "210000", 3, "Accrued Operating Liabilities", "المصروفات والالتزامات المستحقة", "liability", "credit", False, False, None),
    ("311000", "310000", 3, "Paid-In Store Capital", "رأس المال المدفوع للمتجر", "equity", "credit", False, False, None),
    ("312000", "310000", 3, "Retained Earnings & Reserves", "الأرباح المبقاة والاحتياطيات", "equity", "credit", False, False, None),
    ("411000", "410000", 3, "Spare Parts & Genset Sales", "مبيعات قطع الغيار والمولدات", "revenue", "credit", False, False, None),
    ("412000", "410000", 3, "Sales Returns & Allowances", "مردودات ومسموحات المبيعات", "revenue", "credit", False, False, None),
    ("511000", "510000", 3, "Fulfilled Parts Cost of Sales", "تكلفة قطع الغيار المنصرفة", "cogs", "debit", False, False, None),
    ("611000", "610000", 3, "Warehouse & Branch Operating Expenses", "مصروفات المستودعات والفروع", "expense", "debit", False, False, None),
    ("111100", "111000", 4, "Cash Vaults", "الصناديق النقدية", "asset", "debit", False, False, None),
    ("111200", "111000", 4, "Banks & E-Wallets", "البنوك والمحافظ الإلكترونية", "asset", "debit", False, False, None),
    ("111300", "111000", 4, "Payment Clearing & Transit", "حسابات التحصيل والمقاصة", "asset", "debit", False, False, None),
    ("112100", "112000", 4, "Accounts receivable control", "حساب مراقبة ذمم العملاء", "asset", "debit", True, True, "1100"),
    ("114100", "114000", 4, "Merchandise inventory control", "حساب مراقبة المخزون السلعي", "asset", "debit", True, True, "1200"),
    ("211100", "211000", 4, "Accounts payable control", "حساب مراقبة ذمم الموردين", "liability", "credit", True, True, "2000"),
    ("214100", "214000", 4, "Accrued Operating Payables", "مستحقات المصروفات التشغيلية", "liability", "credit", False, False, None),
    ("311100", "311000", 4, "Founding Store Capital", "رأس المال التأسيسي", "equity", "credit", False, False, None),
    ("312100", "312000", 4, "Accumulated Retained Earnings", "الأرباح المحتجزة المتراكمة", "equity", "credit", False, False, None),
    ("411100", "411000", 4, "Wholesale, Workshop & Portal Sales", "مبيعات الجملة والورش وبوابة العملاء", "revenue", "credit", False, False, None),
    ("412100", "412000", 4, "Customer Sales Returns", "مرتجعات مبيعات العملاء", "revenue", "credit", False, False, None),
    ("511100", "511000", 4, "Delivered Inventory COGS", "تكلفة المخزون المسلّم للعملاء", "cogs", "debit", False, False, None),
    ("611100", "611000", 4, "Operations & Stock Variance", "مصروفات التشغيل وفروقات الجرد", "expense", "debit", False, False, None),
    ("111110", "111100", 5, "Main Branch Cash Vaults", "خزائن الفرع الرئيسي", "asset", "debit", False, False, None),
    ("111210", "111200", 5, "Commercial Banks & Mobile Wallets", "الحسابات البنكية والمحافظ", "asset", "debit", False, False, None),
    ("111310", "111300", 5, "Operational Payment Clearing", "مقاصة المدفوعات الإلكترونية", "asset", "debit", False, False, None),
    ("114110", "114100", 5, "Warehouse Merchandise Sub-Accounts", "حسابات مخزون المستودعات", "asset", "debit", False, False, None),
    ("214110", "214100", 5, "Branch Accrued Expenses", "مصروفات الفروع المستحقة", "liability", "credit", False, False, None),
    ("311110", "311100", 5, "Opening Capital Accounts", "رأس المال والأرصدة الافتتاحية", "equity", "credit", False, False, None),
    ("312110", "312100", 5, "Period Retained Earnings", "أرباح وخسائر محتجزة", "equity", "credit", False, False, None),
    ("411110", "411100", 5, "Branch Parts Sales Revenue", "إيرادات مبيعات الفروع", "revenue", "credit", False, False, None),
    ("412110", "412100", 5, "Branch Sales Returns", "مردودات مبيعات الفروع", "revenue", "credit", False, False, None),
    ("511110", "511100", 5, "Branch Cost of Goods Sold", "تكلفة البضاعة المباعة بالفروع", "cogs", "debit", False, False, None),
    ("611110", "611100", 5, "Branch Operating Expenses", "مصروفات تشغيل الفروع", "expense", "debit", False, False, None),
    ("111111", "111110", 6, "Cash on hand (Main Vault)", "الصندوق النقدي الرئيسي", "asset", "debit", True, False, "1000"),
    ("111211", "111210", 6, "Kuraimi Bank & M-Floos", "بنك الكريمي وإم فلوس", "asset", "debit", True, False, None),
    ("111212", "111210", 6, "Jawali Mobile Wallet", "محفظة جوالي الإلكترونية", "asset", "debit", True, False, None),
    ("111213", "111210", 6, "OneCash Digital Wallet", "محفظة ون كاش", "asset", "debit", True, False, None),
    ("111214", "111210", 6, "Jeeb Wallet", "محفظة جيب", "asset", "debit", True, False, None),
    ("111215", "111210", 6, "Corporate Bank Account", "الحساب البنكي التجاري", "asset", "debit", True, False, None),
    ("111311", "111310", 6, "Payment clearing account", "حسابات التحصيل والمقاصة", "asset", "debit", True, False, "1010"),
    ("114111", "114110", 6, "Inventory Valuation Variance", "تسويات تقييم المخزون", "asset", "debit", True, False, None),
    ("214111", "214110", 6, "Accrued Operating Expenses", "مصروفات تشغيلية مستحقة", "liability", "credit", True, False, None),
    ("311111", "311110", 6, "Owner capital & opening equity", "رأس المال والأرصدة الافتتاحية", "equity", "credit", True, False, "3000"),
    ("312111", "312110", 6, "Retained Earnings", "الأرباح المبقاة", "equity", "credit", True, False, None),
    ("411111", "411110", 6, "Spare parts sales revenue", "إيرادات مبيعات قطع الغيار", "revenue", "credit", True, False, "4000"),
    ("412111", "412110", 6, "Sales returns & allowances", "مردودات ومسموحات المبيعات", "revenue", "credit", True, False, None),
    ("511111", "511110", 6, "Cost of goods sold", "تكلفة البضاعة المباعة", "cogs", "debit", True, False, "5000"),
    ("611111", "611110", 6, "Operating & stock variance expenses", "المصروفات التشغيلية وتسويات المخزون", "expense", "debit", True, False, "6000"),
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


async def check_accounting_period(db: AsyncSession, tenant_id: object, entry_date: date) -> None:
    """Validate that `entry_date` does not fall inside a global lock date or locked fiscal period."""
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
                    SELECT starts_on, ends_on FROM accounting_periods
                    WHERE tenant_id = :tenant_id AND starts_on <= :entry_date
                      AND ends_on >= :entry_date AND status = 'locked'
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
                "starts_on": period["starts_on"].isoformat(),
                "ends_on": period["ends_on"].isoformat(),
            },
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
    """Centralized double-entry journal engine enforcing precision, COA-6 locks, periods, idempotency, and SoD."""

    @classmethod
    async def _resolve_and_validate_lines(
        cls,
        db: AsyncSession,
        *,
        tenant_id: object,
        lines: Sequence[Mapping[str, object]],
        allow_control_accounts: bool,
    ) -> tuple[list[dict[str, object]], Decimal, Decimal]:
        if len(lines) < 2:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="A journal entry must contain at least two lines",
            )

        await ensure_default_accounts(db, tenant_id)

        resolved_lines: list[dict[str, object]] = []
        requested_ids: set[uuid.UUID] = set()
        requested_codes: set[str] = set()
        debit_total_mid = Decimal("0.000000")
        credit_total_mid = Decimal("0.000000")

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
            debit_total_mid += debit
            credit_total_mid += credit
            resolved_lines.append(
                {
                    "account_id": acct_uuid,
                    "account_code": acct_code,
                    "description": str(line.get("description") or "").strip() or None,
                    "debit": debit,
                    "credit": credit,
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

        return resolved_lines, debit_total, credit_total

    @staticmethod
    def _payload_signature(
        entry_date: date,
        currency: str,
        description: str,
        lines: Sequence[Mapping[str, object]],
    ) -> str:
        canonical = {
            "entry_date": entry_date.isoformat(),
            "currency": currency,
            "description": description.strip(),
            "lines": [
                {
                    "account_id": str(ln["account_id"]),
                    "debit": str(ln["debit"]),
                    "credit": str(ln["credit"]),
                }
                for ln in lines
            ],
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
    ) -> uuid.UUID:
        if currency not in {"YER", "USD", "SAR"}:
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

        normalized_lines, debit_total, credit_total = await cls._resolve_and_validate_lines(
            db,
            tenant_id=tenant_id,
            lines=lines,
            allow_control_accounts=allow_control_accounts,
        )
        await check_accounting_period(db, tenant_id, entry_date)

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
                sig_new = cls._payload_signature(entry_date, currency, clean_desc, normalized_lines)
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

        try:
            async with db.begin_nested():
                row = (
                    (
                        await db.execute(
                            text(
                                """
                                INSERT INTO accounting_journal_entries (
                                    id, tenant_id, entry_number, entry_date, currency, description,
                                    source_type, source_id, counterparty_type, counterparty_ref,
                                    idempotency_key, reverses_entry_id, status,
                                    created_by, created_at,
                                    submitted_by, submitted_at,
                                    posted_by, posted_at
                                )
                                VALUES (
                                    :id, :tenant_id, :entry_number, :entry_date, :currency, :description,
                                    :source_type, :source_id, :counterparty_type, :counterparty_ref,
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
                                "currency": currency,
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
                                (tenant_id, journal_entry_id, account_id, description, debit, credit)
                            VALUES
                                (:tenant_id, :entry_id, :account_id, :description, :debit, :credit)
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
                "currency": currency,
                "status": status_target,
                "source_type": source_type,
                "source_id": source_id,
                "debit_total": str(debit_total),
                "credit_total": str(credit_total),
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
                body_en=f"{entry_number} · {debit_total:.2f} debits and credits",
                body_ar=f"{entry_number} · إجمالي المدين والدائن {debit_total:.2f}",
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
                               l.debit, l.credit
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
                        SELECT id, entry_number, currency, description, status,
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
                        SELECT account_id, description, debit, credit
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
                    "description": line["description"],
                    "debit": line["credit"],
                    "credit": line["debit"],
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
        )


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
) -> uuid.UUID:
    """Post balanced payment settlement or refund entry against COA-6 treasury and Customer Deposits Control (212000)."""
    await ensure_default_accounts(db, tenant_id)
    treasury_code = PAYMENT_METHOD_ACCOUNT_CODES.get(str(payment_method or "").strip().lower(), "111311")
    deposit_code = "212000"
    codes = (treasury_code, deposit_code)
    account_ids = await account_ids_by_code(db, tenant_id, codes)
    if len(account_ids) != len(set(codes)):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Default accounting accounts could not be initialized",
        )
    if refund:
        debit_code, credit_code = deposit_code, treasury_code
        description = "Refund of customer payment"
        source_type = "payment_refund"
    else:
        debit_code, credit_code = treasury_code, deposit_code
        description = "Settled customer payment"
        source_type = "payment_settlement"
    return await PostingEngine.create_journal(
        db,
        tenant_id=tenant_id,
        actor=actor,
        entry_date=date.today(),
        currency=currency,
        description=description,
        lines=(
            {"account_id": account_ids[debit_code], "debit": amount, "credit": 0},
            {"account_id": account_ids[credit_code], "debit": 0, "credit": amount},
        ),
        status_target="posted",
        allow_control_accounts=True,
        source_type=source_type,
        source_id=str(payment_id),
        counterparty_type="client" if counterparty_ref else None,
        counterparty_ref=counterparty_ref,
        idempotency_key=f"{source_type}:{payment_id}",
    )
