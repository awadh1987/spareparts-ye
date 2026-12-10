from __future__ import annotations

import unicodedata

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
_ARABIC_LETTERS = str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ة": "ه", "ى": "ي"})


def normalize_sku(value: str) -> str:
    """Normalize Latin/Arabic SKU tokens without losing Arabic letter identity."""
    normalized = (
        unicodedata.normalize("NFKC", value or "")
        .translate(_ARABIC_DIGITS)
        .translate(_ARABIC_LETTERS)
    )
    chars: list[str] = []
    for char in normalized:
        if char == "ـ" or unicodedata.category(char) in {"Mn", "Me", "Cf"}:
            continue
        char = char.upper()
        if char.isascii():
            if char.isalnum():
                chars.append(char)
        elif "\u0600" <= char <= "\u06ff" and char.isalnum():
            chars.append(char)
    return "".join(chars)


async def resolve_canonical_parts(
    db: AsyncSession, raw_sku: str
) -> tuple[list[dict[str, object]], str]:
    """Resolve in order: exact indexed token, supersession, equivalence, trigram."""
    key = normalize_sku(raw_sku)
    if not key:
        return [], "UNKNOWN_SKU"

    exact = (
        (
            await db.execute(
                text("""
              SELECT DISTINCT p.part_id,p.sku_canonical,p.sku_normalized,p.title,p.brand,p.category
              FROM canonical_parts p
              WHERE p.sku_normalized=:key
                 OR EXISTS (SELECT 1 FROM sku_aliases a WHERE a.part_id=p.part_id AND a.sku_normalized=:key)
              ORDER BY p.part_id
            """),
                {"key": key},
            )
        )
        .mappings()
        .all()
    )
    if exact:
        return [dict(row) for row in exact], "EXACT"

    superseded = (
        (
            await db.execute(
                text("""
              WITH RECURSIVE matched AS (
                SELECT part_id,supersedes_part_id,sku_canonical,sku_normalized,title,brand,category
                FROM canonical_parts WHERE sku_normalized=:key
                UNION ALL
                SELECT a.part_id,p.supersedes_part_id,p.sku_canonical,p.sku_normalized,p.title,p.brand,p.category
                FROM matched a JOIN canonical_parts p ON p.part_id=a.supersedes_part_id
                WHERE a.supersedes_part_id IS NOT NULL
              )
              SELECT DISTINCT part_id,sku_canonical,sku_normalized,title,brand,category FROM matched
            """),
                {"key": key},
            )
        )
        .mappings()
        .all()
    )
    if superseded:
        return [dict(row) for row in superseded], "SUPERSESSION"

    equivalent = (
        (
            await db.execute(
                text("""
              SELECT DISTINCT p.part_id,p.sku_canonical,p.sku_normalized,p.title,p.brand,p.category
              FROM sku_aliases a
              JOIN part_equivalents e ON e.source_part_id=a.part_id OR
                (e.direction='SYMMETRIC' AND e.target_part_id=a.part_id)
              JOIN canonical_parts p ON p.part_id=CASE WHEN e.source_part_id=a.part_id THEN e.target_part_id ELSE e.source_part_id END
              WHERE a.sku_normalized=:key
            """),
                {"key": key},
            )
        )
        .mappings()
        .all()
    )
    if equivalent:
        return [dict(row) for row in equivalent], "EQUIVALENT"

    fuzzy = (
        (
            await db.execute(
                text("""
              SELECT part_id,sku_canonical,sku_normalized,title,brand,category
              FROM canonical_parts
              WHERE sku_normalized % :key OR similarity(sku_normalized,:key) >= 0.35
              ORDER BY similarity(sku_normalized,:key) DESC, sku_normalized
              LIMIT 5
            """),
                {"key": key},
            )
        )
        .mappings()
        .all()
    )
    return ([dict(row) for row in fuzzy], "FUZZY" if fuzzy else "UNKNOWN_SKU")
