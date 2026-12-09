from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import date
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.governance_audit import write_governance_audit
from app.notifications import emit_notification

DEFAULT_ACCOUNTS = (
    ("1000", "Cash on hand", "نقدية بالصندوق", "asset", "debit"),
    ("1010", "Payment clearing", "حسابات التحصيل", "asset", "debit"),
    ("1100", "Accounts receivable", "ذمم العملاء", "asset", "debit"),
    ("1200", "Inventory", "المخزون", "asset", "debit"),
    ("2000", "Accounts payable", "ذمم الموردين", "liability", "credit"),
    ("2100", "Customer deposits", "دفعات مقدمة من العملاء", "liability", "credit"),
    ("3000", "Owner equity", "حقوق الملكية", "equity", "credit"),
    ("4000", "Sales revenue", "إيرادات المبيعات", "revenue", "credit"),
    ("5000", "Cost of goods sold", "تكلفة البضاعة المباعة", "cogs", "debit"),
    ("6000", "Operating expenses", "المصروفات التشغيلية", "expense", "debit"),
)

MAX_JOURNAL_AMOUNT = Decimal("999999999999.99")


async def ensure_default_accounts(db: AsyncSession, tenant_id: object) -> None:
    for code, name_en, name_ar, category, normal_balance in DEFAULT_ACCOUNTS:
        await db.execute(
            text(
                """
                INSERT INTO accounting_accounts
                    (tenant_id, code, name_en, name_ar, category, normal_balance, is_system)
                VALUES
                    (:tenant_id, :code, :name_en, :name_ar, :category, :normal_balance, TRUE)
                ON CONFLICT (tenant_id, code) DO NOTHING
                """
            ),
            {
                "tenant_id": tenant_id,
                "code": code,
                "name_en": name_en,
                "name_ar": name_ar,
                "category": category,
                "normal_balance": normal_balance,
            },
        )


async def account_ids_by_code(
    db: AsyncSession, tenant_id: object, codes: Sequence[str]
) -> dict[str, uuid.UUID]:
    if not codes:
        return {}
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
                {"tenant_id": tenant_id, "codes": list(codes)},
            )
        )
        .mappings()
        .all()
    )
    return {str(row["code"]): row["id"] for row in rows}


async def check_accounting_period(db: AsyncSession, tenant_id: object, entry_date: date) -> None:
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
) -> uuid.UUID:
    if len(lines) < 2:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A journal entry must contain at least two lines",
        )
    normalized_lines: list[dict[str, object]] = []
    debit_total = Decimal("0.00")
    credit_total = Decimal("0.00")
    account_ids: set[uuid.UUID] = set()
    for line in lines:
        account_id = line["account_id"]
        if not isinstance(account_id, uuid.UUID):
            try:
                account_id = uuid.UUID(str(account_id))
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Invalid account ID",
                ) from exc
        raw_debit = Decimal(str(line["debit"]))
        raw_credit = Decimal(str(line["credit"]))
        if not raw_debit.is_finite() or not raw_credit.is_finite():
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Journal amounts must be finite numbers",
            )
        debit = raw_debit.quantize(Decimal("0.01"))
        credit = raw_credit.quantize(Decimal("0.01"))
        if debit != raw_debit or credit != raw_credit:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Journal amounts support a maximum of two decimal places",
            )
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
        debit_total += debit
        credit_total += credit
        account_ids.add(account_id)
        normalized_lines.append(
            {
                "account_id": account_id,
                "description": str(line.get("description") or "").strip() or None,
                "debit": debit,
                "credit": credit,
            }
        )
    if debit_total <= 0 or debit_total != credit_total:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "journal_unbalanced",
                "debit_total": str(debit_total),
                "credit_total": str(credit_total),
            },
        )
    if currency not in {"YER", "USD", "SAR"}:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Unsupported journal currency",
        )
    if not description.strip():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Journal description must not be blank",
        )
    active_accounts = await db.scalar(
        text(
            """
            SELECT COUNT(*) FROM accounting_accounts
            WHERE tenant_id = :tenant_id AND id = ANY(:account_ids) AND is_active = TRUE
            """
        ),
        {"tenant_id": tenant_id, "account_ids": list(account_ids)},
    )
    if int(active_accounts or 0) != len(account_ids):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="One or more accounts are inactive or outside this tenant",
        )
    await check_accounting_period(db, tenant_id, entry_date)

    if idempotency_key:
        existing = await db.scalar(
            text(
                """
                SELECT id FROM accounting_journal_entries
                WHERE tenant_id = :tenant_id AND idempotency_key = :idempotency_key
                """
            ),
            {"tenant_id": tenant_id, "idempotency_key": idempotency_key},
        )
        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="An entry already exists for this idempotency key",
            )
    if source_type and source_id:
        existing = await db.scalar(
            text(
                """
                SELECT id FROM accounting_journal_entries
                WHERE tenant_id = :tenant_id AND source_type = :source_type
                  AND source_id = :source_id
                """
            ),
            {"tenant_id": tenant_id, "source_type": source_type, "source_id": source_id},
        )
        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A journal entry already exists for this source",
            )

    entry_id = uuid.uuid4()
    entry_number = f"JE-{entry_date:%Y%m}-{entry_id.hex[:10].upper()}"
    try:
        row = (
            (
                await db.execute(
                    text(
                        """
                    INSERT INTO accounting_journal_entries (
                        id, tenant_id, entry_number, entry_date, currency, description,
                        source_type, source_id, counterparty_type, counterparty_ref,
                        idempotency_key, reverses_entry_id, posted_by
                    )
                    VALUES (
                        :id, :tenant_id, :entry_number, :entry_date, :currency, :description,
                        :source_type, :source_id, :counterparty_type, :counterparty_ref,
                        :idempotency_key, :reverses_entry_id, :posted_by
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
                        "description": description.strip(),
                        "source_type": source_type,
                        "source_id": source_id,
                        "counterparty_type": counterparty_type,
                        "counterparty_ref": counterparty_ref,
                        "idempotency_key": idempotency_key,
                        "reverses_entry_id": reverses_entry_id,
                        "posted_by": actor,
                    },
                )
            )
            .mappings()
            .one()
        )
    except IntegrityError as exc:
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if constraint in {
            "uq_accounting_journal_idempotency",
            "uq_accounting_journal_source",
            "uq_accounting_journal_reversal",
        }:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A journal entry already exists for this request or source",
            ) from exc
        raise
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
            {
                "tenant_id": tenant_id,
                "entry_id": row["id"],
                **line,
            },
        )
    await write_governance_audit(
        db,
        tenant_id=tenant_id,
        entity_type="journal_entry",
        entity_id=str(entry_id),
        action="journal_posted",
        actor=actor,
        notes=description.strip(),
        details={
            "entry_number": entry_number,
            "entry_date": entry_date.isoformat(),
            "currency": currency,
            "source_type": source_type,
            "source_id": source_id,
            "debit_total": str(debit_total),
            "credit_total": str(credit_total),
        },
    )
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
    await ensure_default_accounts(db, tenant_id)
    codes = ("1000",) if payment_method == "cash" else ("1010",)
    codes = (*codes, "2100")
    account_ids = await account_ids_by_code(db, tenant_id, codes)
    if len(account_ids) != len(set(codes)):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Default accounting accounts could not be initialized",
        )
    cash_code = codes[0]
    deposit_code = "2100"
    if refund:
        debit_code, credit_code = deposit_code, cash_code
        description = "Refund of customer payment"
        source_type = "payment_refund"
    else:
        debit_code, credit_code = cash_code, deposit_code
        description = "Settled customer payment"
        source_type = "payment_settlement"
    return await post_journal_entry(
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
        source_type=source_type,
        source_id=str(payment_id),
        counterparty_type="client" if counterparty_ref else None,
        counterparty_ref=counterparty_ref,
        idempotency_key=f"{source_type}:{payment_id}",
    )
