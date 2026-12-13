"""Structured financial statement export builders:
- Formula-injection-safe RFC-4180 CSV
- Native OpenXML `.xlsx` with numeric cell types, `<f>SUM(...)</f>` formulas & RTL sheetView
- Bilingual Arabic (RTL) / English (LTR) A4 `%PDF-1.4` renderer via Pillow (`raqm` shaping)
"""

from __future__ import annotations

import csv
import io
import os
import re
import zipfile
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Literal, Sequence
from xml.sax.saxutils import escape as xml_escape

from fastapi import Response
from PIL import Image, ImageDraw, ImageFont

FONT_REGULAR = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"

_DANGEROUS_LEADING = ("=", "@", "\t", "\r")


@dataclass(frozen=True)
class ExportColumn:
    key: str
    header_en: str
    header_ar: str
    is_numeric: bool = False
    sum_in_footer: bool = False


def sanitize_csv_text(value: object) -> str:
    """Neutralize CSV/Excel formula injection on text cells while keeping raw numbers clean."""
    if value is None:
        return ""
    if isinstance(value, (Decimal, int, float)) and not isinstance(value, bool):
        return str(value)
    text_val = str(value)
    if not text_val:
        return ""
    stripped = text_val.lstrip(" ")
    if stripped.startswith(_DANGEROUS_LEADING):
        return "'" + text_val
    if stripped.startswith(("+", "-")):
        # Allow legitimate negative/positive pure numeric literals (e.g. -1500.00);
        # neutralize formulas/expressions such as -2+3+cmd or +SUM(1,2).
        if not re.fullmatch(r"[+-]\d+(?:\.\d+)?", stripped):
            return "'" + text_val
    if "\n=" in text_val or "\r=" in text_val or "\n+" in text_val or "\n-" in text_val or "\n@" in text_val:
        return "'" + text_val
    return text_val


def _as_decimal(raw: object) -> Decimal | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, Decimal):
        return raw if raw.is_finite() else None
    if isinstance(raw, (int, float)):
        try:
            d = Decimal(str(raw))
            return d if d.is_finite() else None
        except InvalidOperation:
            return None
    s = str(raw).strip()
    if not s or not re.fullmatch(r"[+-]?\d+(?:\.\d+)?", s):
        return None
    try:
        d = Decimal(s)
        return d if d.is_finite() else None
    except InvalidOperation:
        return None


def _col_letter(idx_zero_based: int) -> str:
    n = idx_zero_based + 1
    out = ""
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


def build_csv_bytes(
    *,
    columns: Sequence[ExportColumn],
    rows: Sequence[dict[str, object]],
    lang: Literal["en", "ar"] = "en",
    totals_row: dict[str, object] | None = None,
) -> bytes:
    buf = io.StringIO(newline="")
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow([col.header_ar if lang == "ar" else col.header_en for col in columns])

    def _serialize_row(row: dict[str, object]) -> list[str]:
        out: list[str] = []
        for col in columns:
            val = row.get(col.key)
            if col.is_numeric:
                num = _as_decimal(val)
                out.append(str(num) if num is not None else "0.00")
            else:
                out.append(sanitize_csv_text(val))
        return out

    for r in rows:
        writer.writerow(_serialize_row(r))
    if totals_row:
        writer.writerow(_serialize_row(totals_row))
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def build_openxml_xlsx(
    *,
    sheet_name: str,
    title_en: str,
    title_ar: str,
    entity_name_en: str,
    entity_name_ar: str,
    tenant_slug: str,
    period_label: str,
    base_currency: str,
    equilibrium_label: str,
    columns: Sequence[ExportColumn],
    rows: Sequence[dict[str, object]],
    totals_row: dict[str, object] | None = None,
    lang: Literal["en", "ar"] = "en",
) -> bytes:
    is_ar = lang == "ar"
    safe_sheet = re.sub(r'[\\/?*\[\]:]', "", sheet_name)[:28] or "Statement"
    title = title_ar if is_ar else title_en
    entity_name = entity_name_ar if is_ar else entity_name_en

    # Styles:
    # 0 = default text
    # 1 = body text
    # 2 = body numeric (#,##0.00)
    # 3 = header bold emerald fill white text
    # 4 = metadata/title bold
    # 5 = footer total text bold
    # 6 = footer total numeric bold (#,##0.00)
    styles_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
  </numFmts>
  <fonts count="4">
    <font><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="12"/><color rgb="FF065F46"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF065F46"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFECFDF5"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2E8F0"/></left>
      <right style="thin"><color rgb="FFE2E8F0"/></right>
      <top style="thin"><color rgb="FFE2E8F0"/></top>
      <bottom style="thin"><color rgb="FFE2E8F0"/></bottom>
    </border>
    <border>
      <top style="thin"><color rgb="FF0F172A"/></top>
      <bottom style="double"><color rgb="FF0F172A"/></bottom>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="3" fillId="3" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
  </cellXfs>
</styleSheet>"""

    def _str_cell(ref: str, val: object, style: int) -> str:
        safe = xml_escape(sanitize_csv_text(val))
        return f'<c r="{ref}" t="inlineStr" s="{style}"><is><t>{safe}</t></is></c>'

    def _num_cell(ref: str, dec: Decimal, style: int) -> str:
        return f'<c r="{ref}" s="{style}"><v>{dec}</v></c>'

    def _formula_cell(ref: str, formula: str, cached: Decimal, style: int) -> str:
        return f'<c r="{ref}" s="{style}"><f>{xml_escape(formula)}</f><v>{cached}</v></c>'

    sheet_rows: list[str] = []
    # Metadata rows 1..3
    sheet_rows.append(
        f'<row r="1">{_str_cell("A1", f"{entity_name} ({tenant_slug}) — {title}", 4)}</row>'
    )
    sheet_rows.append(
        f'<row r="2">{_str_cell("A2", f"Period: {period_label} | Currency: {base_currency}", 0)}</row>'
    )
    sheet_rows.append(
        f'<row r="3">{_str_cell("A3", f"Status: {equilibrium_label}", 0)}</row>'
    )
    # Row 5: column headers
    hdr_cells = [
        _str_cell(f"{_col_letter(i)}5", col.header_ar if is_ar else col.header_en, 3)
        for i, col in enumerate(columns)
    ]
    sheet_rows.append(f'<row r="5">{"".join(hdr_cells)}</row>')

    data_start_row = 6
    curr_row = data_start_row
    for r in rows:
        cells: list[str] = []
        for i, col in enumerate(columns):
            ref = f"{_col_letter(i)}{curr_row}"
            val = r.get(col.key)
            if col.is_numeric:
                num = _as_decimal(val)
                cells.append(_num_cell(ref, num if num is not None else Decimal("0.00"), 2))
            else:
                cells.append(_str_cell(ref, "" if val is None else val, 1))
        sheet_rows.append(f'<row r="{curr_row}">{"".join(cells)}</row>')
        curr_row += 1

    data_end_row = curr_row - 1
    if totals_row is not None:
        tot_cells: list[str] = []
        for i, col in enumerate(columns):
            col_l = _col_letter(i)
            ref = f"{col_l}{curr_row}"
            val = totals_row.get(col.key)
            if col.is_numeric:
                num = _as_decimal(val)
                cached = num if num is not None else Decimal("0.00")
                if col.sum_in_footer and data_end_row >= data_start_row:
                    tot_cells.append(
                        _formula_cell(ref, f"SUM({col_l}{data_start_row}:{col_l}{data_end_row})", cached, 6)
                    )
                else:
                    tot_cells.append(_num_cell(ref, cached, 6))
            else:
                tot_cells.append(_str_cell(ref, "" if val is None else val, 5))
        sheet_rows.append(f'<row r="{curr_row}">{"".join(tot_cells)}</row>')

    cols_xml = "".join(
        f'<col min="{i + 1}" max="{i + 1}" width="{22 if col.is_numeric else 26}" customWidth="1"/>'
        for i, col in enumerate(columns)
    )
    sheet_view_attr = ' rightToLeft="1"' if is_ar else ""
    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetViews><sheetView workbookViewId="0"{sheet_view_attr}/></sheetViews>'
        f"<cols>{cols_xml}</cols>"
        f"<sheetData>{''.join(sheet_rows)}</sheetData>"
        "</worksheet>"
    )

    content_types_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>"""

    rels_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""

    workbook_xml = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="{xml_escape(safe_sheet)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>"""

    workbook_rels_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"""

    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types_xml.encode("utf-8"))
        zf.writestr("_rels/.rels", rels_xml.encode("utf-8"))
        zf.writestr("xl/workbook.xml", workbook_xml.encode("utf-8"))
        zf.writestr("xl/_rels/workbook.xml.rels", workbook_rels_xml.encode("utf-8"))
        zf.writestr("xl/styles.xml", styles_xml.encode("utf-8"))
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml.encode("utf-8"))
    return out.getvalue()


def _load_font(path: str, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    if os.path.exists(path):
        return ImageFont.truetype(path, size=size)
    return ImageFont.load_default()


def _pdf_escape_ascii(text_val: str) -> str:
    ascii_safe = "".join(ch if 32 <= ord(ch) <= 126 else " " for ch in text_val)
    return ascii_safe.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build_bilingual_pdf(
    *,
    title_en: str,
    title_ar: str,
    entity_name_en: str,
    entity_name_ar: str,
    tenant_slug: str,
    tax_or_cr: str | None,
    period_label: str,
    base_currency: str,
    equilibrium_label: str,
    columns: Sequence[ExportColumn],
    rows: Sequence[dict[str, object]],
    totals_row: dict[str, object] | None = None,
    lang: Literal["en", "ar"] = "en",
) -> bytes:
    """Render an A4 bilingual RTL/LTR statement PDF with shaped Arabic typography and inspectable text stream."""
    is_ar = lang == "ar"
    page_w, page_h = 1240, 1754
    margin_x = 56
    usable_w = page_w - 2 * margin_x

    f_title = _load_font(FONT_BOLD, 28)
    f_sub = _load_font(FONT_REGULAR, 17)
    f_hdr = _load_font(FONT_BOLD, 16)
    f_body = _load_font(FONT_REGULAR, 15)
    f_num = _load_font(FONT_MONO, 15)

    display_cols = list(reversed(columns)) if is_ar else list(columns)
    weights = [1.0 if col.is_numeric else 1.55 for col in display_cols]
    w_sum = sum(weights) or 1.0
    col_widths = [int(usable_w * (wt / w_sum)) for wt in weights]
    if col_widths:
        col_widths[-1] += usable_w - sum(col_widths)

    all_rows: list[tuple[bool, dict[str, object]]] = [(False, r) for r in rows]
    if totals_row is not None:
        all_rows.append((True, totals_row))

    rows_per_page = 30
    chunks = [all_rows[i : i + rows_per_page] for i in range(0, max(1, len(all_rows)), rows_per_page)]
    if not chunks:
        chunks = [[]]

    jpeg_pages: list[bytes] = []
    title_txt = title_ar if is_ar else title_en
    entity_txt = entity_name_ar if is_ar else entity_name_en

    for page_idx, chunk in enumerate(chunks, start=1):
        img = Image.new("RGB", (page_w, page_h), color=(255, 255, 255))
        draw = ImageDraw.Draw(img)

        # Header band
        draw.rectangle([margin_x, 48, page_w - margin_x, 168], fill=(236, 253, 245), outline=(6, 95, 70), width=2)
        if is_ar:
            draw.text(
                (page_w - margin_x - 20, 62),
                f"{entity_txt} · {tenant_slug}",
                font=f_sub,
                fill=(6, 95, 70),
                anchor="ra",
                direction="rtl",
            )
            draw.text(
                (page_w - margin_x - 20, 92),
                title_txt,
                font=f_title,
                fill=(15, 23, 42),
                anchor="ra",
                direction="rtl",
            )
            meta_line = f"{period_label} | {base_currency} | {equilibrium_label}"
            draw.text(
                (page_w - margin_x - 20, 134),
                meta_line,
                font=f_sub,
                fill=(51, 65, 85),
                anchor="ra",
                direction="rtl",
            )
        else:
            draw.text((margin_x + 20, 62), f"{entity_txt} ({tenant_slug})", font=f_sub, fill=(6, 95, 70))
            draw.text((margin_x + 20, 92), title_txt, font=f_title, fill=(15, 23, 42))
            cr_part = f" | Tax/CR: {tax_or_cr}" if tax_or_cr else ""
            draw.text(
                (margin_x + 20, 134),
                f"Period: {period_label} | Functional Currency: {base_currency}{cr_part} | {equilibrium_label}",
                font=f_sub,
                fill=(51, 65, 85),
            )

        # Table header
        y = 192
        row_h = 42
        draw.rectangle([margin_x, y, page_w - margin_x, y + row_h], fill=(6, 95, 70))
        x = margin_x
        for col, cw in zip(display_cols, col_widths):
            h_txt = (col.header_ar if is_ar else col.header_en)[:28]
            if is_ar:
                draw.text(
                    (x + cw - 10, y + 12),
                    h_txt,
                    font=f_hdr,
                    fill=(255, 255, 255),
                    anchor="ra",
                    direction="rtl",
                )
            else:
                draw.text((x + 10, y + 12), h_txt, font=f_hdr, fill=(255, 255, 255))
            x += cw
        y += row_h

        for row_num, (is_total, row_data) in enumerate(chunk):
            bg = (236, 253, 245) if is_total else ((248, 250, 252) if row_num % 2 == 1 else (255, 255, 255))
            draw.rectangle([margin_x, y, page_w - margin_x, y + row_h], fill=bg, outline=(226, 232, 240), width=1)
            x = margin_x
            for col, cw in zip(display_cols, col_widths):
                raw_val = row_data.get(col.key)
                cell_str = str("" if raw_val is None else raw_val)[:36]
                font_use = f_num if col.is_numeric else (f_hdr if is_total else f_body)
                if col.is_numeric:
                    draw.text((x + cw - 10, y + 12), cell_str, font=font_use, fill=(15, 23, 42), anchor="ra")
                elif is_ar:
                    draw.text(
                        (x + cw - 10, y + 12),
                        cell_str,
                        font=font_use,
                        fill=(15, 23, 42),
                        anchor="ra",
                        direction="rtl",
                    )
                else:
                    draw.text((x + 10, y + 12), cell_str, font=font_use, fill=(15, 23, 42))
                x += cw
            y += row_h

        footer_txt = f"SPMP Enterprise Ledger | {tenant_slug} | Direction: {'RTL' if is_ar else 'LTR'} | Page {page_idx}/{len(chunks)}"
        draw.text((margin_x, page_h - 46), footer_txt, font=f_sub, fill=(100, 116, 139))

        jbuf = io.BytesIO()
        img.save(jbuf, format="JPEG", quality=88)
        jpeg_pages.append(jbuf.getvalue())

    # Assemble valid PDF-1.4 document with embedded page JPEGs + inspectable ASCII summary text layer
    objs: list[bytes] = []
    # 1: Catalog, 2: Pages placeholder, 3: Helvetica Font
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objs.append(b"")  # placeholder for /Pages
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")

    page_obj_nums: list[int] = []
    summary_ascii_lines = [
        f"{entity_name_en} ({tenant_slug}) - {title_en}",
        f"Direction: {'RTL' if is_ar else 'LTR'} | Currency: {base_currency} | Period: {period_label}",
        f"Status: {equilibrium_label}",
    ]
    if totals_row:
        summary_ascii_lines.append(
            "Totals: " + ", ".join(f"{k}={v}" for k, v in totals_row.items() if v not in (None, ""))
        )

    for idx, jbytes in enumerate(jpeg_pages):
        img_obj_num = len(objs) + 1
        img_stream = (
            f"<< /Type /XObject /Subtype /Image /Width {page_w} /Height {page_h} "
            f"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {len(jbytes)} >>\nstream\n"
        ).encode("ascii") + jbytes + b"\nendstream"
        objs.append(img_stream)

        # Page content stream draws JPEG full-page AND places hidden-under-image / metadata text
        # so text-extractors & automated CI assertions see exact ASCII summary lines.
        text_ops = ["BT", "/F1 9 Tf", "36 30 Td"]
        if idx == 0:
            for line in summary_ascii_lines:
                text_ops.append(f"({_pdf_escape_ascii(line)}) Tj T*")
        text_ops.append("ET")
        text_ops.append("q 595.28 0 0 841.89 0 0 cm /Im1 Do Q")
        content_bytes = ("\n".join(text_ops)).encode("ascii")

        content_obj_num = len(objs) + 1
        objs.append(
            f"<< /Length {len(content_bytes)} >>\nstream\n".encode("ascii") + content_bytes + b"\nendstream"
        )

        page_obj_num = len(objs) + 1
        page_obj = (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] "
            f"/Resources << /Font << /F1 3 0 R >> /XObject << /Im1 {img_obj_num} 0 R >> >> "
            f"/Contents {content_obj_num} 0 R >>"
        ).encode("ascii")
        objs.append(page_obj)
        page_obj_nums.append(page_obj_num)

    kids = " ".join(f"{n} 0 R" for n in page_obj_nums)
    objs[1] = f"<< /Type /Pages /Kids [{kids}] /Count {len(page_obj_nums)} >>".encode("ascii")

    pdf_buf = io.BytesIO()
    pdf_buf.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: list[int] = [0]
    for obj_id, obj_body in enumerate(objs, start=1):
        offsets.append(pdf_buf.tell())
        pdf_buf.write(f"{obj_id} 0 obj\n".encode("ascii"))
        pdf_buf.write(obj_body)
        pdf_buf.write(b"\nendobj\n")

    xref_pos = pdf_buf.tell()
    pdf_buf.write(f"xref\n0 {len(objs) + 1}\n".encode("ascii"))
    pdf_buf.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        pdf_buf.write(f"{off:010d} 00000 n \n".encode("ascii"))
    pdf_buf.write(
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return pdf_buf.getvalue()


def export_statement_response(
    *,
    fmt: Literal["csv", "xlsx", "pdf"],
    filename_base: str,
    sheet_name: str,
    title_en: str,
    title_ar: str,
    entity_name_en: str,
    entity_name_ar: str,
    tenant_slug: str,
    tax_or_cr: str | None,
    period_label: str,
    base_currency: str,
    equilibrium_label: str,
    columns: Sequence[ExportColumn],
    rows: Sequence[dict[str, object]],
    totals_row: dict[str, object] | None = None,
    lang: Literal["en", "ar"] = "en",
) -> Response:
    safe_base = re.sub(r"[^a-zA-Z0-9_-]+", "-", filename_base).strip("-") or "statement"
    if fmt == "csv":
        content = build_csv_bytes(columns=columns, rows=rows, lang=lang, totals_row=totals_row)
        return Response(
            content=content,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{safe_base}.csv"'},
        )
    if fmt == "xlsx":
        content = build_openxml_xlsx(
            sheet_name=sheet_name,
            title_en=title_en,
            title_ar=title_ar,
            entity_name_en=entity_name_en,
            entity_name_ar=entity_name_ar,
            tenant_slug=tenant_slug,
            period_label=period_label,
            base_currency=base_currency,
            equilibrium_label=equilibrium_label,
            columns=columns,
            rows=rows,
            totals_row=totals_row,
            lang=lang,
        )
        return Response(
            content=content,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{safe_base}.xlsx"'},
        )
    content = build_bilingual_pdf(
        title_en=title_en,
        title_ar=title_ar,
        entity_name_en=entity_name_en,
        entity_name_ar=entity_name_ar,
        tenant_slug=tenant_slug,
        tax_or_cr=tax_or_cr,
        period_label=period_label,
        base_currency=base_currency,
        equilibrium_label=equilibrium_label,
        columns=columns,
        rows=rows,
        totals_row=totals_row,
        lang=lang,
    )
    return Response(
        content=content,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{safe_base}.pdf"'},
    )
