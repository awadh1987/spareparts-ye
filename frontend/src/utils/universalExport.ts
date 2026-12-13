import type { Language } from "../types/spmp.ts";
import { getAuthToken } from "./authSession.ts";

export interface ExportColumnDef {
  key: string;
  headerAr: string;
  headerEn: string;
  align?: "start" | "end" | "center";
  isNumeric?: boolean;
  sumInFooter?: boolean;
}

export interface UniversalExportPayload {
  filenameBase: string;
  sheetName?: string;
  titleAr: string;
  titleEn: string;
  subtitleAr?: string;
  subtitleEn?: string;
  docCode?: string;
  entityNameAr: string;
  entityNameEn: string;
  entityHost?: string;
  taxOrCrNumber?: string;
  contactPhone?: string;
  footerAr?: string;
  footerEn?: string;
  lang: Language;
  columns: ExportColumnDef[];
  rows: Array<Record<string, string | number | boolean | null | undefined>>;
  summaryPairs?: Array<{ labelAr: string; labelEn: string; value: string }>;
}

function escapeXml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) on text cells while leaving
 * clean numeric values (including negative numbers like -1500.25) unquoted for calculations.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  const text = String(value);
  if (!text) return "";
  const first = text[0];
  if (first === "=" || first === "@" || first === "\t" || first === "\r") {
    return `'${text}`;
  }
  if ((first === "+" || first === "-") && !/^[-+]?\d+(?:\.\d+)?$/.test(text)) {
    return `'${text}`;
  }
  return text;
}

function escapeCsvField(raw: string): string {
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

export function buildSafeCsvContent(payload: UniversalExportPayload): string {
  const isAr = payload.lang === "ar";
  const headers = payload.columns.map((c) => escapeCsvField(sanitizeCsvCell(isAr ? c.headerAr : c.headerEn))).join(",");
  const lines = payload.rows.map((row) =>
    payload.columns
      .map((col) => {
        const val = row[col.key];
        if (col.isNumeric && typeof val === "string" && /^[-+]?\d+(?:\.\d+)?$/.test(val.trim())) {
          return val.trim();
        }
        return escapeCsvField(sanitizeCsvCell(val));
      })
      .join(",")
  );
  return `\uFEFF${[headers, ...lines].join("\r\n")}`;
}

export function exportToSafeCsv(payload: UniversalExportPayload): void {
  const csv = buildSafeCsvContent(payload);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const safeBase = payload.filenameBase.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "spmp-export";
  a.href = url;
  a.download = `${safeBase}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

export async function downloadAuthenticatedExport(
  url: string,
  storeSlug: string | undefined,
  fallbackFilename: string
): Promise<void> {
  const headers: Record<string, string> = {};
  if (storeSlug) headers["X-Tenant-Slug"] = storeSlug;
  const tok = getAuthToken();
  if (tok) {
    headers["Authorization"] = `Bearer ${tok}`;
    headers["X-API-Key"] = tok;
  }
  const resp = await fetch(url, { method: "GET", headers });
  if (!resp.ok) {
    let msg = `Export failed (HTTP ${resp.status})`;
    try {
      const data = (await resp.json()) as { detail?: unknown };
      if (data?.detail) {
        msg = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(msg);
  }
  const blob = await resp.blob();
  const cd = resp.headers.get("Content-Disposition") || "";
  const match = cd.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackFilename;
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
}

/**
 * Generates a native Excel SpreadsheetML (.xls) file supporting full UTF-8 Arabic RTL,
 * styled corporate headers, summary metadata rows, and numeric cell types.
 */
export function exportToExcelWorkbook(payload: UniversalExportPayload): void {
  const isAr = payload.lang === "ar";
  const title = isAr ? payload.titleAr : payload.titleEn;
  const subtitle = isAr ? payload.subtitleAr || "" : payload.subtitleEn || "";
  const entityName = isAr ? payload.entityNameAr : payload.entityNameEn;
  const sheetTitle = (payload.sheetName || "SPMP_Report").replace(/[\\/?*[\]:]/g, "").slice(0, 28) || "Report";
  const nowStr = new Date().toISOString().slice(0, 16).replace("T", " ");

  const colCount = Math.max(2, payload.columns.length);

  const summaryXml = (payload.summaryPairs || [])
    .map(
      (sp) => `
      <Row ss:Height="20">
        <Cell ss:StyleID="MetaLabel"><Data ss:Type="String">${escapeXml(
          isAr ? sp.labelAr : sp.labelEn
        )}</Data></Cell>
        <Cell ss:StyleID="MetaValue" ss:MergeAcross="${colCount - 2}"><Data ss:Type="String">${escapeXml(
          sp.value
        )}</Data></Cell>
      </Row>`
    )
    .join("");

  const headerCellsXml = payload.columns
    .map(
      (col) =>
        `<Cell ss:StyleID="TblHeader"><Data ss:Type="String">${escapeXml(
          isAr ? col.headerAr : col.headerEn
        )}</Data></Cell>`
    )
    .join("");

  const dataRowsXml = payload.rows
    .map((row) => {
      const cells = payload.columns
        .map((col) => {
          const val = row[col.key];
          if (typeof val === "number" && Number.isFinite(val)) {
            return `<Cell ss:StyleID="TblNum"><Data ss:Type="Number">${val}</Data></Cell>`;
          }
          if (col.isNumeric && typeof val === "string") {
            const parsed = Number(val.replace(/,/g, "").trim());
            if (val.trim() !== "" && Number.isFinite(parsed)) {
              return `<Cell ss:StyleID="TblNum"><Data ss:Type="Number">${parsed}</Data></Cell>`;
            }
          }
          const strVal =
            typeof val === "boolean"
              ? val
                ? isAr
                  ? "نعم"
                  : "Yes"
                : isAr
                  ? "لا"
                  : "No"
              : String(val ?? "—");
          return `<Cell ss:StyleID="TblText"><Data ss:Type="String">${escapeXml(strVal)}</Data></Cell>`;
        })
        .join("");
      return `<Row ss:Height="21">${cells}</Row>`;
    })
    .join("\n");

  const hasFooterSum = payload.rows.length > 0 && payload.columns.some((c) => c.sumInFooter);
  const footerRowXml = hasFooterSum
    ? `<Row ss:Height="24">${payload.columns
        .map((col, idx) => {
          if (idx === 0) {
            return `<Cell ss:StyleID="TblHeader"><Data ss:Type="String">${escapeXml(isAr ? "الإجمالي" : "TOTAL")}</Data></Cell>`;
          }
          if (col.sumInFooter) {
            const rSpan = payload.rows.length;
            return `<Cell ss:StyleID="TblNum" ss:Formula="=SUM(R[-${rSpan}]C:R[-1]C)"><Data ss:Type="Number">0</Data></Cell>`;
          }
          return `<Cell ss:StyleID="TblText"><Data ss:Type="String"></Data></Cell>`;
        })
        .join("")}</Row>`
    : "";

  const columnsWidthXml = payload.columns
    .map(() => `<Column ss:AutoFitWidth="1" ss:Width="145"/>`)
    .join("");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Default" ss:Name="Normal">
   <Alignment ss:Vertical="Center"/>
   <Font ss:FontName="Cairo" ss:Size="10" ss:Color="#0F172A"/>
  </Style>
  <Style ss:ID="BrandTitle">
   <Font ss:FontName="Cairo" ss:Size="14" ss:Bold="1" ss:Color="#065F46"/>
   <Interior ss:Color="#ECFDF5" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="SubTitle">
   <Font ss:FontName="Cairo" ss:Size="10" ss:Color="#475569"/>
  </Style>
  <Style ss:ID="MetaLabel">
   <Font ss:FontName="Cairo" ss:Size="10" ss:Bold="1" ss:Color="#1E293B"/>
   <Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
   </Borders>
  </Style>
  <Style ss:ID="MetaValue">
   <Font ss:FontName="IBM Plex Mono" ss:Size="10" ss:Bold="1" ss:Color="#059669"/>
   <Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
   </Borders>
  </Style>
  <Style ss:ID="TblHeader">
   <Font ss:FontName="Cairo" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/>
   <Interior ss:Color="#065F46" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#047857"/>
   </Borders>
  </Style>
  <Style ss:ID="TblText">
   <Font ss:FontName="Cairo" ss:Size="10" ss:Color="#0F172A"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#F1F5F9"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#F1F5F9"/>
   </Borders>
  </Style>
  <Style ss:ID="TblNum">
   <Font ss:FontName="IBM Plex Mono" ss:Size="10" ss:Bold="1" ss:Color="#0F172A"/>
   <NumberFormat ss:Format="#,##0.##"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
   </Borders>
  </Style>
 </Styles>
 <Worksheet ss:Name="${escapeXml(sheetTitle)}">
  <WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel">
   ${isAr ? "<DisplayRightToLeft/>" : ""}
  </WorksheetOptions>
  <Table>
   ${columnsWidthXml}
   <Row ss:Height="28">
    <Cell ss:StyleID="BrandTitle" ss:MergeAcross="${colCount - 1}">
     <Data ss:Type="String">${escapeXml(entityName)} — ${escapeXml(title)}</Data>
    </Cell>
   </Row>
   <Row ss:Height="20">
    <Cell ss:StyleID="SubTitle" ss:MergeAcross="${colCount - 1}">
     <Data ss:Type="String">${escapeXml(
       [
         subtitle,
         payload.docCode ? `Ref: ${payload.docCode}` : "",
         payload.taxOrCrNumber ? `CR/Tax: ${payload.taxOrCrNumber}` : "",
         `Exported: ${nowStr}`,
       ]
         .filter(Boolean)
         .join(" · ")
     )}</Data>
    </Cell>
   </Row>
   ${summaryXml}
   <Row ss:Height="10"/>
   <Row ss:Height="24">
    ${headerCellsXml}
   </Row>
   ${dataRowsXml}
   ${footerRowXml}
  </Table>
 </Worksheet>
</Workbook>`;

  const blob = new Blob(["\uFEFF" + xml], {
    type: "application/vnd.ms-excel;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const safeBase = payload.filenameBase.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "spmp-export";
  a.download = `${safeBase}-${nowStr.slice(0, 10)}.xls`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

/**
 * Extracts visible form inputs/selects/textareas AND/OR visible data table rows
 * from any container DOM node so every working form or active module view across
 * the platform and stores can export cleanly to PDF or Excel!
 */
export function extractStructuredPayloadFromDom(
  container: HTMLElement | null,
  meta: Omit<UniversalExportPayload, "columns" | "rows">
): UniversalExportPayload {
  const isAr = meta.lang === "ar";
  if (!container) {
    return {
      ...meta,
      columns: [
        { key: "field", headerAr: "البند", headerEn: "Field" },
        { key: "value", headerAr: "القيمة", headerEn: "Value" },
      ],
      rows: [
        {
          field: isAr ? meta.titleAr : meta.titleEn,
          value: new Date().toISOString().slice(0, 16).replace("T", " "),
        },
      ],
    };
  }

  // 1. Check if container has a populated visible <table> first
  const tables = Array.from(container.querySelectorAll("table"));
  const primaryTable = tables.find((t) => t.querySelectorAll("tbody tr").length > 0);

  // 2. Also collect form inputs/selects/textareas inside container
  const controls = Array.from(
    container.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      "input:not([type='hidden']):not([type='file']):not([type='password']), select, textarea"
    )
  );

  const formSummaryPairs: Array<{ labelAr: string; labelEn: string; value: string }> = [
    ...(meta.summaryPairs || []),
  ];

  const formFieldRows: Array<Record<string, string>> = [];
  controls.forEach((ctrl, idx) => {
    let labelText = "";
    if (ctrl.id) {
      const explicit = container.querySelector(`label[for="${CSS.escape(ctrl.id)}"]`);
      if (explicit) labelText = (explicit.textContent || "").trim();
    }
    if (!labelText) {
      const parentLabel = ctrl.closest("label");
      if (parentLabel) {
        labelText = (parentLabel.textContent || "").trim();
      } else {
        const prevLabel = ctrl.parentElement?.querySelector("label");
        if (prevLabel) labelText = (prevLabel.textContent || "").trim();
      }
    }
    if (!labelText) {
      labelText =
        ctrl.getAttribute("aria-label") ||
        ctrl.getAttribute("placeholder") ||
        `${isAr ? "حقل" : "Field"} #${idx + 1}`;
    }
    labelText = labelText.replace(/\s+/g, " ").slice(0, 70);

    let valText = "";
    if (ctrl instanceof HTMLInputElement && (ctrl.type === "checkbox" || ctrl.type === "radio")) {
      if (ctrl.type === "radio" && !ctrl.checked) return;
      valText = ctrl.checked ? (isAr ? "مفعّل (نعم)" : "Checked (Yes)") : isAr ? "غير مفعّل (لا)" : "Unchecked (No)";
    } else if (ctrl instanceof HTMLSelectElement) {
      valText = ctrl.options[ctrl.selectedIndex]?.text || ctrl.value || "—";
    } else {
      valText = ctrl.value?.trim() || "—";
    }

    formFieldRows.push({
      index: String(formFieldRows.length + 1),
      field: labelText,
      value: valText,
    });
  });

  if (primaryTable) {
    const ths = Array.from(primaryTable.querySelectorAll("thead th"));
    const usableColIndices: number[] = [];
    const cols: ExportColumnDef[] = [];

    ths.forEach((th, i) => {
      const txt = (th.textContent || "").replace(/\s+/g, " ").trim();
      // Skip pure checkbox or action-only empty columns
      if (!txt && i === 0) return;
      const label = txt || `${isAr ? "عمود" : "Col"} ${i + 1}`;
      usableColIndices.push(i);
      cols.push({
        key: `c_${i}`,
        headerAr: label,
        headerEn: label,
      });
    });

    if (cols.length > 0) {
      const trs = Array.from(primaryTable.querySelectorAll("tbody tr"));
      const extractedRows = trs.map((trEl) => {
        const tds = Array.from(trEl.querySelectorAll("td"));
        const obj: Record<string, string | number> = {};
        usableColIndices.forEach((colIdx) => {
          const cell = tds[colIdx];
          if (!cell) {
            obj[`c_${colIdx}`] = "—";
            return;
          }
          const explicitNum = cell.getAttribute("data-export-number");
          if (explicitNum !== null && explicitNum.trim() !== "" && Number.isFinite(Number(explicitNum))) {
            obj[`c_${colIdx}`] = Number(explicitNum);
            return;
          }
          // Prefer input value if an inline editor input exists inside the cell
          const inlineInput = cell.querySelector<HTMLInputElement | HTMLSelectElement>(
            "input:not([type='checkbox']), select"
          );
          const inlineCheckbox = cell.querySelector<HTMLInputElement>("input[type='checkbox']");
          if (inlineInput) {
            obj[`c_${colIdx}`] = inlineInput.value;
          } else if (inlineCheckbox && !(cell.textContent || "").trim()) {
            obj[`c_${colIdx}`] = inlineCheckbox.checked ? (isAr ? "نعم" : "Yes") : isAr ? "لا" : "No";
          } else {
            obj[`c_${colIdx}`] = (cell.textContent || "").replace(/\s+/g, " ").trim() || "—";
          }
        });
        return obj;
      });

      // Attach first few non-empty form filters into summaryPairs
      formFieldRows
        .filter((r) => r.value !== "—")
        .slice(0, 5)
        .forEach((r) => {
          formSummaryPairs.push({ labelAr: r.field, labelEn: r.field, value: r.value });
        });

      return {
        ...meta,
        columns: cols,
        rows: extractedRows,
        summaryPairs: formSummaryPairs,
      };
    }
  }

  // Fallback: Export all working form fields as a structured Form Specification Sheet!
  if (formFieldRows.length > 0) {
    return {
      ...meta,
      columns: [
        { key: "index", headerAr: "#", headerEn: "#" },
        { key: "field", headerAr: "حقل النموذج التشغيلي", headerEn: "Operational Form Field" },
        { key: "value", headerAr: "القيمة المدخلة / المعتمدة", headerEn: "Entered / Configured Value" },
      ],
      rows: formFieldRows,
      summaryPairs: formSummaryPairs,
    };
  }

  // Fallback: Extract KPI stat blocks or list items
  const kpiCards = Array.from(container.querySelectorAll("div.rounded-xl, section.rounded-xl")).slice(0, 20);
  const kpiRows = kpiCards
    .map((card, i) => ({
      index: String(i + 1),
      section: (card.textContent || "").replace(/\s+/g, " ").trim().slice(0, 180),
    }))
    .filter((r) => r.section.length > 3);

  return {
    ...meta,
    columns: [
      { key: "index", headerAr: "#", headerEn: "#" },
      { key: "section", headerAr: "بيانات النموذج / الملخص", headerEn: "Section / Record Summary" },
    ],
    rows: kpiRows.length > 0 ? kpiRows : [{ index: "1", section: isAr ? meta.titleAr : meta.titleEn }],
    summaryPairs: formSummaryPairs,
  };
}
