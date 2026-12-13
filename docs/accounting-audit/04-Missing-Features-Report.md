# Enterprise Accounting & ERP Audit: Missing Features Report (`spareparts-ye`)

This report catalogs enterprise accounting modules, subledgers, statutory controls, and domain features that are **completely `MISSING`** (or exist only as unbacked UI placeholders / cosmetic fields) in `/var/www/spareparts-ye`, explaining why each gap matters specifically for a multi-currency Yemeni/GCC spare-parts marketplace & wholesale ERP and its business/accounting impact.

---

## 1. Summary of Completely Missing Enterprise Domains & Subledgers

| Missing Capability / Module | Current State in Codebase | IFRS / Statutory Driver | Business & Accounting Impact |
| :--- | :--- | :--- | :--- |
| **1. Tax Management Engine (VAT, WHT, Tax Returns)** | Only `tenant_branding.tax_or_cr_number` display string & unused `store_b2b_accounts.tax_exempt` boolean | Statutory VAT/Sales Tax, `IAS 12` | **CRITICAL:** Cannot issue tax-compliant invoices, track Input VAT credits on imports/purchases vs Output VAT payable, withhold supplier tax (WHT), or file tax returns. |
| **2. Multi-Currency Revaluation & Realized FX Engine** | Currency-blind journals + missing `fx_rates` table on live DB | `IAS 21` | **CRITICAL:** In Yemen (`YER` / `USD` / `SAR` multi-currency trade), exchange fluctuations distort AR, AP, inventory, and cash balances, and P&L lacks realized/unrealized FX gain/loss. |
| **3. Landed Cost & Import Capitalization (Freight, Customs, Duties)** | Completely absent from PO/GRN/Inventory schemas and UI | `IAS 2.11` | **CRITICAL:** Auto & diesel-generator spare parts are heavily imported; omitting customs, sea/land freight, clearance, and insurance understates Inventory Asset and overstates Gross Margin. |
| **4. Backend Procurement-to-Pay (Vendors, GRN, Supplier Bills, 3-Way Match, AP Payments)** | Legacy DB has `0` AP tables; Isolated DB has `procurement_orders` with free-text supplier & zero GRN/Bills; Frontend is `localStorage`-only | Internal Controls & Accrual Accounting (`IAS 1`) | **CRITICAL:** Accounts Payable liabilities, GRNI accruals, and supplier statements cannot be tracked or reconciled on the server; multi-line GRNs are dropped cleanly in UI. |
| **5. Backend Sales Invoicing, Credit/Debit Notes & AR Payment Allocation** | Legacy orders never post invoices/AR (`2100` deposit trap); no open-item settlement matching | `IFRS 15`, `IFRS 9` | **CRITICAL:** No legal tax/commercial invoice ledger, no partial invoice allocation, no automated credit note linkage on returns/short-picks, and no customer advance clearing. |
| **6. Bank Reconciliation, PDCs/Cheques & Petty Cash** | Zero bank statements, zero cheque/PDC tables, zero petty cash imprest | `IAS 1`, Cash Controls | **HIGH:** Bank & Yemeni e-wallet balances (`Kuraimi`, `Jawali`, `OneCash`, `Jeeb`) cannot be reconciled to external statements; post-dated cheques & cashier floats are unmonitored. |
| **7. Year-End Closing & Fiscal Year Lifecycle** | Only month/date lock flags (`accounting_periods`, `period_locks`); `0` year-end close logic | `IAS 1`, `IAS 8` | **CRITICAL:** Nominal accounts (`4xxx`–`6xxx`) never close into Retained Earnings; fiscal years are never rolled forward with verified post-close opening balances. |
| **8. Server-Authoritative Financial Statements (`IAS 1`, `IAS 7`) & Aging** | Backend has `0` BS/P&L/Cash Flow/Aging endpoints; Frontend lacks Cash Flow & Aging completely | `IAS 1`, `IAS 7`, `IFRS 9` | **CRITICAL:** Owners, auditors, banks, and tax authorities cannot extract reliable statutory Balance Sheets, Income Statements, Cash Flows, Changes in Equity, or AR/AP Aging. |
| **9. Fixed Assets Register & Depreciation (`IAS 16`, `IAS 36`, `IFRS 16`)** | Zero asset register, depreciation run, disposal, or lease accounting | `IAS 16`, `IAS 36`, `IFRS 16` | **MEDIUM:** Delivery trucks, warehouse racking, forklifts, diagnostic equipment, and leased warehouses/showrooms are expensed immediately or kept completely off-books. |
| **10. Expected Credit Loss (ECL) & Bad Debt Allowance** | Zero aging buckets, zero `1129 Allowance for Doubtful Accounts`, zero write-off approval | `IFRS 9` | **HIGH:** Overstated B2B workshop receivables; zero risk provisioning for overdue garage credit accounts. |
| **11. Cost Centers, Profit Centers, Overhead Allocation & Job Costing** | Zero dimensions on journal lines (`accounting_journal_lines` / `ledger_entries`) | Management Accounting | **HIGH:** Multi-branch or dual-vertical (`auto_vehicle` vs `industrial_generator_machinery`) stores cannot measure branch, warehouse, or division profitability. |
| **12. Budgeting & Encumbrance Control** | Zero budget tables, endpoints, or UI | Governance & FP&A | **LOW–MEDIUM:** No spending caps or Actual-vs-Budget variance warnings for procurement or operating expenses. |
| **13. Payroll, Sales Commissions & End-of-Service Indemnity (`IAS 19`)** | Zero employee payroll/commission/indemnity tables or vouchers | `IAS 19` | **MEDIUM:** Operating expenses lack payroll accruals, sales rep commission liabilities, and statutory end-of-service benefit provisions. |
| **14. Expense Vouchers / Non-PO Operating Bills** | No OPEX voucher workflow in legacy/isolated DBs or UI | `IAS 1` Accrual Basis | **HIGH:** Rent, utilities, generator fuel, courier fees, and marketing expenses cannot be entered via AP/Expense vouchers because manual journal UI is also missing. |
| **15. Multi-Company Consolidation & Intercompany Eliminations** | Isolated tenants/stores are separate merchant accounts, not consolidated group subsidiaries | `IFRS 10`, `IAS 21` | **MEDIUM:** Applicable whenever a single holding group operates multiple legal spare-parts entities/branches (`NOT APPLICABLE` for independent SaaS merchant tenants). |

---

## 2. Detailed Impact Analysis of High-Priority Missing Capabilities

### 2.1 Missing Tax Engine (VAT, WHT & Statutory Reporting)
- **What Is Missing:** No `tax_codes` master (standard rate, zero-rated, exempt), no effective-dated rate history, no tax calculation on `order_items`, `procurement_lines`, or `vendor_bills`, no `Input VAT Recoverable` / `Output VAT Payable` / `Withholding Tax Payable` system accounts, and no VAT Return summary report.
- **Why It Matters:** Spare-parts merchants dealing with corporate fleets, NGOs, industrial generator contractors, and imports require tax-separated invoices and supplier WHT deductions. Currently, `parent_orders` and `orders` store only unseparated totals while `tenant_branding.tax_or_cr_number` is printed on receipts with zero tax math behind it.

### 2.2 Missing Spare-Parts Landed Cost & Backend Costing (`IAS 2`)
- **What Is Missing:** While the system captures spare-parts packaging unit tiers (`part_unit_tiers`) and non-sellable stock states (`non_sellable_stock_items`), **legacy `spare_parts` has zero `unit_cost` column**, **neither backend supports freight/customs/clearance landed-cost allocation on PO receipts**, and **neither backend enforces a period-end NRV / slow-moving parts write-down workflow**.
- **Why It Matters:** Imported automotive/generator spare parts routinely incur `15%–35%` landed costs (shipping, customs, port handling, inland haulage). Charging customs to period expenses or fabricating COGS at `70%`/`72%` of retail price (as the frontend currently does) distorts inventory valuation and gross margin completely.

### 2.3 Missing Cash Flow (`IAS 7`), AR/AP Aging, Bank Recon & PDCs
- **What Is Missing:**
  - **Bank Reconciliation:** Stores collect via cash drawers, Al-Kuraimi Bank, Jawali, OneCash, Jeeb, and corporate bank transfers (`payment_transactions.payment_method`), yet there is no statement upload/matching engine to reconcile internal ledger cash/wallet balances against real bank/wallet statements, record bank transfer fees, or catch missing/duplicate proofs.
  - **PDCs / Cheques:** Wholesale B2B garage trade frequently settles on post-dated cheques (`Cheques Under Collection` / `Cheques Issued`), which are wholly absent.
  - **`IAS 7` Cash Flow Statement & Aging:** Neither backend nor frontend produces an Operating/Investing/Financing cash flow statement or 30/60/90/120+ day AR/AP aging schedules.

### 2.4 Missing Automated Closing Cycle & Prior-Period Governance
- **What Is Missing:** A fiscal year entity (`2026`), closing checklist (verify all drafts posted/rejected, clear GRNI/suspense, run FX revaluation, run depreciation, reconcile AR/AP/Inventory subledgers to GL control accounts), automated Year-End Closing entry transferring Net Income/Loss (`4xxx`–`6xxx`) into `3xxx Retained Earnings`, and carry-forward opening entries.
- **Business Impact:** Balance Sheet equity only balances in the frontend UI because `TreasuryAndStatementsView.tsx:246` manually adds `incomeStatementData.netIncome` inline; across fiscal years, historical P&L accounts would keep accumulating indefinitely without closing.

### 2.5 Missing Client-Side & Backend Operating Expense Vouchers & Manual Journal UI
- **What Is Missing:** Because **both** (a) a Manual Journal Entry UI form (`TreasuryAndStatementsView.tsx` has zero journal creation UI) and (b) an Operating Expense / Non-PO Bill Voucher module are missing, an accountant using the live web application **cannot record rent, salaries, electricity, customs fees, bad-debt write-offs, or audit adjustments at all** through the UI—even though `POST /api/v1/accounting/journals` exists on the legacy backend!
