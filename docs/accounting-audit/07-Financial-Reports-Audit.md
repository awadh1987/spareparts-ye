# Enterprise Accounting & ERP Audit: Financial Reports, Statements & Exports Audit (`spareparts-ye`)

This report audits every General Ledger report, Trial Balance, Financial Statement, Subledger/Counterparty Statement, Management KPI, Drill-Down capability, and Print/Export pipeline across Backend and Frontend.

---

## 1. Backend Reports Inventory & Audit (`app/routers/*`)

| Endpoint & Location | Intended Report | Verified Status | Exact Technical & Accounting Defects |
| :--- | :--- | :---: | :--- |
| `GET /api/v1/accounting/journals` ([accounting_and_rfq.py:570](file:///var/www/spareparts-ye/app/routers/accounting_and_rfq.py#L570)) | General Ledger Journal Register | `PARTIALLY IMPLEMENTED` | Hard-caps results at **`LIMIT 100`** (`L570`) with no cursor/offset pagination for high-volume ledgers; no date/account/source filter combinations; frontend `liveState.ts:247-252` strips `lines: []`. |
| `GET /api/v1/accounting/trial-balance` ([accounting_and_rfq.py:725](file:///var/www/spareparts-ye/app/routers/accounting_and_rfq.py#L725)) | Trial Balance | `IMPLEMENTED BUT DEFECTIVE` | Accepts only `as_of` date (lacks Opening Balance + Period Movement + Closing 6-column structure). **Critical FX flaw:** sums `debit`/`credit` across `YER`, `USD`, and `SAR` lines without FX translation into functional currency. Never called by frontend! |
| `GET /api/v1/accounting/statements/clients/{ref}` & `/vendors/{ref}` (`_counterparty_statement`, [accounting_and_rfq.py:802-848](file:///var/www/spareparts-ye/app/routers/accounting_and_rfq.py#L802-L848)) | Customer AR & Vendor AP Ledger Statements | `IMPLEMENTED BUT DEFECTIVE` | **Mathematical failure:** returns **all debit and credit lines** of every journal matching header `counterparty_ref` instead of filtering to AR (`1100`) / AP (`2000`) control accounts! Because every journal balances (`DR = CR`), **every statement nets to `0.00`!** Also has no running balance, no aging, CSV omits `currency`, and lacks CSV formula-injection escaping (`=`, `+`, `-`, `@`). |
| `GET /api/v1/public/verify/{code}` ([session_config_verify.py:261-295](file:///var/www/spareparts-ye/app/routers/session_config_verify.py#L261-L295)) | Public QR Receipt / Invoice GL Verification | `IMPLEMENTED BUT DEFECTIVE` | Casts `total_amount` to Python `float` (`L261`) and fabricates **`"gl_posted": r["status"] in {"confirmed", "fulfilled"}`** (`L295`) without ever querying `accounting_journal_entries`! Falsely attests GL compliance on orders with zero posted journals. |
| Backend BS, P&L, Cash Flow (`IAS 7`), Equity Changes, AR/AP Aging, Bank Recon, Tax Returns, Cost Variance | Core Statutory & Operational Statements | `MISSING` | **Zero** backend endpoints exist for Balance Sheet, Income Statement, Cash Flow Statement, Changes in Equity, Financial Notes, AR/AP Aging, Bank Recon, Inventory-to-GL Recon, Fixed Asset Schedules, or Tax Returns. |

---

## 2. Frontend Financial Statements Audit (`TreasuryAndStatementsView.tsx`, `Coa6TreeView.tsx`, `SpmpContext.tsx`)

### 2.1 Why Frontend Statements Cannot Be Trusted
1. **Zero Backend Reporting API Calls:** `TreasuryAndStatementsView.tsx` (`lines 85–393`) computes every report client-side via React `useMemo` hooks over `state.journals` (`status === "posted"`).
2. **Backend Journals Have `0.00` Lines (`liveState.ts:247-252`):** `loadLiveState` maps `/api/v1/accounting/journals` with `lines: []`, so server journals contribute **`0.00` DR / `0.00` CR** to every frontend statement. Meanwhile, `0 === 0` evaluates `Math.abs(0 - 0) < 0.01`, causing Trial Balance & Balance Sheet to falsely display `"Trial Balance Verified (Debits = Credits)"` when empty!
3. **Currency-Blind JS `number` Summation:** `glTotalsByCode` (`TreasuryAndStatementsView.tsx:112-153`) sums `line.debit` and `line.credit` across all journals regardless of `jrn.currency`, labeling totals with `activeStore.defaultCurrency` (`line 78`). Thus `100 USD + 50,000 YER` renders as **`50,100 YER`**. Additionally, `trialBalanceData` (`L187-190`) and `totalTreasuryLiquidity` (`L170`) use unrounded IEEE-754 `.reduce(...)` additions.
4. **Cosmetic Refresh Placebo (`L415-421`):** Clicking `"Updated HH:MM:SS"` only updates local `lastRefreshedAt` timestamp and shows a toast claiming `"Statements recalculated from double-entry ledger"` without fetching backend data.

### 2.2 Report-by-Report Frontend Findings

| UI Report / Widget | Source Location | Formula & Behavior Observed | Verified Defects |
| :--- | :--- | :--- | :--- |
| **Trial Balance** | `TreasuryAndStatementsView.tsx:175-200, 752-839` | `net = round((debit - credit)*100)/100`; `isBalanced = Math.abs(sumDr - sumCr) < 0.01`. | Currency-blind; reads only `4-digit` journals; `lines: []` on server journals -> empty `0 === 0` green check; no period/date filter; no opening/movement/closing 6-col view; no account click drill-down. |
| **Income Statement (P&L)** | `TreasuryAndStatementsView.tsx:203-229, 842-927` | Uses `classifyGlAccount(code)` (`4*` rev, `51*` cogs, `5*` exp); `grossProfit = rev - cogs`, `netIncome = grossProfit - exp`. | Overstates revenue on `"confirmed"` orders without reversal on cancel/short-pick/POD partial return; COGS fabricated at `70%` when `unitCost` missing (`SpmpContext.tsx:1850`); currency-blind; no comparative prior period. |
| **Balance Sheet** | `TreasuryAndStatementsView.tsx:232-286, 930-1014` | `Assets (1xxx)` vs `Liabilities (2xxx) + Opening Equity (3xxx) + inline incomeStatementData.netIncome`. | Not hardcoded/plugged, **but** omits `workshopClients.openingBalance` (unlike `Coa6TreeView`), includes negative cash balances if over-transferred, and relies on inline `netIncome` because Year-End P&L Close does not exist. |
| **COA-6 Hierarchical Rollup** | `Coa6TreeView.tsx`, `coa6Engine.ts:162-300` | Translates `4-digit` journal lines into `6-digit` leaves; maps `1120`/`2110` via case-insensitive `partnerName` substring match (`L207-236`). | **Disagrees with Balance Sheet:** injects synthetic unjournaled `client.openingBalance > 0` (`CR 311111`) (`L191-199`); drops backend `1000..6000` codes completely; initializes to `0` nodes (`coa6Nodes: []`) in live production (`mockSpmpData.ts:2270`). |
| **Partner Statement (Split-Brain)** | `TreasuryAndStatementsView.tsx:310-339` vs `SpmpContext.tsx:5274-5389` | `TreasuryAndStatementsView` filters `state.journals` (`1120`/`2110`) by exact `partnerName`. `computeClientStatement` ignores `state.journals` and sums all non-cancelled `orders` (including `"submitted"`) minus approved `paymentProofs` + `openingBalance`. | `TreasuryAndStatementsView` omits `openingBalance`; `computeClientStatement` (used by `CustomersAndPortalDeskView` & `StoreClientPortalShell`) bills unconfirmed `"submitted"` orders that have **zero GL `1120` entries**, breaking AR-to-GL tie-out. |
| **Cash Flow Statement (`IAS 7`) & AR/AP Aging** | Absent | — | Completely `MISSING` from both `TreasuryAndStatementsView` and `CustomersAndPortalDeskView`. |
| **Admin Fleet GMV & Stock Valuation** | `PlatformAdminShell.tsx:952-975` | Sums `orders + purchaseOrders`; uses static `USD=535, SAR=142`; fallback `sum || totalInventoryValuationYer * 0.35` (`L974`). | Fabricates missing `unitCost` at `0.72 * unitPrice`, conflates purchases with sales as "GMV", and invents fake GMV (`35%` of inventory) when order volume is zero! |

---

## 3. Drill-Down, Print & Export Pipeline Audit (`universalExport.ts`, `BrandedPrintModal.tsx`)

1. **Zero Interactive Drill-Down:** None of the financial statement rows in Trial Balance, Income Statement, Balance Sheet, COA-6 Tree, or Partner Statements support clicking an account/balance to inspect filtered general-ledger transactions or navigate to the underlying Sales Order, GRN, Payment Proof, or Stock Movement.
2. **DOM-Scraping SpreadsheetML Export Bug ([universalExport.ts:44-386](file:///var/www/spareparts-ye/frontend/src/utils/universalExport.ts#L44-L386)):**
   - `extractStructuredPayloadFromDom` (`L215-386`) scrapes live DOM `<table>` text cells (falling back to `<input>`/`<select>` scraping).
   - Because visible UI table cells contain formatted strings with currency suffixes and thousands commas (e.g., `"1,650,000 YER"`), `typeof val === "number"` (`L82`) evaluates `false`, so **`exportToExcelWorkbook` outputs all financial figures scraped from tables as `<Data ss:Type="String">` text** rather than numeric SpreadsheetML cells—preventing `SUM()` formulas in Excel!
   - Also lacks CSV formula-injection protection (cells starting with `=`, `+`, `-`, `@`).
3. **CSV Raw `<pre>` Print & No Server PDF Engine:**
   - `TreasuryAndStatementsView.tsx:1376-1428` prints financial statements by dumping raw comma-separated CSV text into a `<pre>` block (`L1423`) and calling `window.print()`.
   - `package.json` contains **zero** PDF generation libraries (`jspdf`, `pdfmake`, WeasyPrint on backend, etc.); `BrandedPrintModal.tsx` and `UniversalPdfPrintOverlay` rely solely on browser HTML print dialogs, and `BrandedPrintModal` stamps a deterministic hash SVG pseudo-QR (`src/utils/qrVerify.tsx`) linked to the defective `/api/v1/public/verify/{code}` endpoint.
