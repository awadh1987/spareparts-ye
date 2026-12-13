"""Effective-dated VAT & Withholding Tax (WHT) calculation engine."""

from __future__ import annotations

from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

MONEY_QUANT = Decimal("0.01")
RATE_QUANT = Decimal("0.0001")

# Default tax codes seeded idempotently per tenant on first tax query/posting.
# Note: default_sales_tax_code / default_purchase_tax_code remain NULL on tenants
# unless explicitly configured, preserving tax-free existing flows while enabling
# full opt-in effective-dated VAT & WHT workflows per SKU/order/bill/payment.
DEFAULT_TAX_CODES: tuple[
    tuple[str, str, str, str, bool, bool, Decimal], ...
] = (
    ("VAT5", "Standard VAT 5%", "ضريبة القيمة المضافة القياسية 5%", "VAT", False, False, Decimal("5.0000")),
    ("VAT0", "Zero-Rated VAT 0%", "خاضع لضريبة القيمة المضافة بنسبة صفر%", "VAT", False, True, Decimal("0.0000")),
    ("EXEMPT", "Tax Exempt", "معفى من الضريبة", "VAT", True, False, Decimal("0.0000")),
    ("WHT2", "Supplier Withholding Tax 2%", "ضريبة استقطاع من المنبع للموردين 2%", "WHT", False, False, Decimal("2.0000")),
    ("WHT5", "Services Withholding Tax 5%", "ضريبة استقطاع خدمات 5%", "WHT", False, False, Decimal("5.0000")),
)


async def ensure_default_tax_codes(db: AsyncSession, tenant_id: object) -> None:
    """Idempotently seed standard VAT/WHT codes and baseline effective-dated rates for a tenant."""
    for code, name_en, name_ar, tax_type, is_exempt, is_zero_rated, rate_pct in DEFAULT_TAX_CODES:
        inserted_id = await db.scalar(
            text(
                """
                INSERT INTO tax_codes (
                    tenant_id, code, name_en, name_ar, tax_type,
                    is_exempt, is_zero_rated
                )
                VALUES (
                    :tid, :code, :name_en, :name_ar, :tax_type,
                    :is_exempt, :is_zero_rated
                )
                ON CONFLICT (tenant_id, code) DO NOTHING
                RETURNING id
                """
            ),
            {
                "tid": tenant_id,
                "code": code,
                "name_en": name_en,
                "name_ar": name_ar,
                "tax_type": tax_type,
                "is_exempt": is_exempt,
                "is_zero_rated": is_zero_rated,
            },
        )
        if inserted_id is not None:
            await db.execute(
                text(
                    """
                    INSERT INTO tax_code_rates (
                        tenant_id, tax_code_id, rate_percent, effective_from, created_by
                    )
                    VALUES (:tid, :tcid, :rate, DATE '2020-01-01', 'system_seed')
                    ON CONFLICT (tax_code_id, effective_from) DO NOTHING
                    """
                ),
                {"tid": tenant_id, "tcid": inserted_id, "rate": rate_pct},
            )


async def resolve_effective_tax_rate(
    db: AsyncSession,
    *,
    tenant_id: object,
    tax_code: str,
    as_of_date: date,
    expected_type: str | None = None,
) -> tuple[str, Decimal, bool]:
    """Return `(normalized_code, rate_percent, is_exempt)` active on `as_of_date`."""
    await ensure_default_tax_codes(db, tenant_id)
    clean_code = tax_code.strip().upper()
    tc = (
        (
            await db.execute(
                text(
                    """
                    SELECT id, code, tax_type, is_exempt, is_zero_rated, is_active
                    FROM tax_codes
                    WHERE tenant_id = :tid AND UPPER(code) = :code
                    """
                ),
                {"tid": tenant_id, "code": clean_code},
            )
        )
        .mappings()
        .first()
    )
    if not tc or not tc["is_active"]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Unknown or inactive tax code: {clean_code}",
        )
    if expected_type and str(tc["tax_type"]) != expected_type:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Tax code {clean_code} has type {tc['tax_type']}, expected {expected_type}",
        )
    if tc["is_exempt"] or tc["is_zero_rated"]:
        return str(tc["code"]), Decimal("0.0000"), bool(tc["is_exempt"])

    rate_val = await db.scalar(
        text(
            """
            SELECT rate_percent
            FROM tax_code_rates
            WHERE tenant_id = :tid
              AND tax_code_id = :tcid
              AND effective_from <= :as_of
              AND (effective_to IS NULL OR effective_to >= :as_of)
            ORDER BY effective_from DESC, created_at DESC
            LIMIT 1
            """
        ),
        {"tid": tenant_id, "tcid": tc["id"], "as_of": as_of_date},
    )
    if rate_val is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"No effective tax rate configured for {clean_code} on {as_of_date.isoformat()}",
        )
    return str(tc["code"]), Decimal(str(rate_val)).quantize(RATE_QUANT, rounding=ROUND_HALF_UP), False


async def compute_line_vat(
    db: AsyncSession,
    *,
    tenant_id: object,
    line_subtotal: Decimal,
    as_of_date: date,
    line_tax_code: str | None = None,
    doc_tax_code: str | None = None,
    part_tax_code: str | None = None,
    default_tax_code: str | None = None,
    is_exempt: bool = False,
) -> tuple[str | None, Decimal, Decimal]:
    """Compute `(resolved_tax_code, rate_percent, tax_amount)` on `line_subtotal`."""
    clean_sub = line_subtotal.quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    if is_exempt:
        return "EXEMPT", Decimal("0.0000"), Decimal("0.00")

    chosen = next(
        (
            c.strip().upper()
            for c in (line_tax_code, part_tax_code, doc_tax_code, default_tax_code)
            if c and str(c).strip()
        ),
        None,
    )
    if not chosen:
        return None, Decimal("0.0000"), Decimal("0.00")

    code, rate_pct, exempt = await resolve_effective_tax_rate(
        db,
        tenant_id=tenant_id,
        tax_code=chosen,
        as_of_date=as_of_date,
        expected_type="VAT",
    )
    if exempt or rate_pct <= Decimal("0.0000") or clean_sub <= Decimal("0.00"):
        return code, rate_pct, Decimal("0.00")
    tax_amt = (clean_sub * rate_pct / Decimal("100")).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    return code, rate_pct, tax_amt
