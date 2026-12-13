# Enterprise Accounting & ERP Audit: Accounting Requirements Matrix (Domains A–P)

**Status Legend:** `IMPLEMENTED` | `PARTIALLY IMPLEMENTED` | `IMPLEMENTED BUT DEFECTIVE` | `MISSING` | `NOT VERIFIED` | `NOT APPLICABLE`  
**Severity Legend:** `CRITICAL` | `HIGH` | `MEDIUM` | `LOW`

This matrix evaluates every functional, accounting, standards, and integration requirement across all 16 audited domains (**A–P**) with strict end-to-end verification (Frontend -> API -> Domain -> Worker -> Database/Migrations). UI-only or browser-local mocks are **not** credited as backend ERP functionality.

---

## Domain A: Financial Foundation & Accounting Configuration (Domain Score: `28 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **A-01** | Legal entity / store accounting setup | `PARTIALLY IMPLEMENTED` | `HIGH` | `tenants` (`20261209_0001:52-79`), `tenant_accounting_settings` (`20261219_0007:22-38`), `store_settings` (`alembic_store/0001:16-21`), `app/routers/accounting_and_rfq.py` | Split across legacy `tenants` + `tenant_accounting_settings` and unprovisioned `spmp_store.store_settings`. Lacks tax registration validation, fiscal year start month, costing policy, and control-account config. |
| **A-02** | Unified Chart of Accounts (COA) structure & levels | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `app/accounting.py:16-27`, `alembic_store/0001:154-164`, `formatters.ts:151-236`, `coa6Engine.ts:52-158` | Four incompatible COAs exist (`1000..6000` flat, `spmp_store` unconstrained free-text `VARCHAR(32)` with no COA table, frontend 4-digit `1110..5210`, frontend 6-digit `100000..521111`). |
| **A-03** | Account nature (debit/credit) & classification | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `accounting_accounts` (`20261219_0007:96-102`), `coa6Engine.ts:26-50` | Legacy DB enforces `category` and `normal_balance` CHECKs, **but lacks an `UPDATE` trigger** blocking reclassification after postings exist; `spmp_store` has zero account metadata. |
| **A-04** | Summary vs. postable levels & control-account protection | `MISSING` | `CRITICAL` | `accounting_accounts` (`20261219_0007:69-108`), `app/accounting.py:211-230` | Legacy DB has flat postable accounts (no `parent_account_id`, no `is_postable`, no `is_control_account` lock preventing manual journals to AR/AP/Inventory). Frontend `Coa6TreeView` flags `isPostable` in memory only. |
| **A-05** | Centralized automated posting rules table | `MISSING` | `CRITICAL` | `app/accounting.py:328-395`, `app/isolated/*` | Account codes are hardcoded string literals inside `post_payment_journal` (`1000`, `1010`, `2100`) and isolated workers (`1400_INVENTORY`, `2110_CORE_DEPOSIT_LIABILITY`, etc.). No configurable posting-rule engine exists. |
| **A-06** | Default system accounts mapping per store | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `app/accounting.py:16-56`, `scripts/seed_demo.py` | `seed_default_accounts` seeds 10 flat legacy accounts only when `POST /accounting/accounts` or `seed_default_accounts` is triggered; `seed_demo.py` omits them completely. Zero mapping in `tenant_accounting_settings`. |
| **A-07** | Functional currency & decimal rounding precision | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `20261209_0001:62`, `20261219_0007:126,185`, `alembic_store/0001:18,160`, `formatters.ts:22-30` | Legacy & store DBs store `NUMERIC(14,2)`/`(14,3)` (`0` float columns in DDL), **but** legacy lacks immutable base currency & FX columns, `store_inventory.unit_cost_avg` `NUMERIC(14,2)` drifts on WAC, and frontend uses IEEE-754 JS `number` (`TreasuryAndStatementsView.tsx:187-190`). |
| **A-08** | Fiscal years & accounting period configuration | `PARTIALLY IMPLEMENTED` | `HIGH` | `accounting_periods` (`20261219_0007:40-67`), `period_locks` (`alembic_store/0001:22-25`) | Legacy `accounting_periods` has no Fiscal Year entity and allows overlapping date ranges (`uq_accounting_period_range` is exact match only). Store `period_locks` allows invalid months like `2026-00` or `2026-99`. |
| **A-09** | Financial dimensions (branch, warehouse, cost/profit center) | `MISSING` | `HIGH` | `accounting_journal_lines` (`20261219_0007:178-216`), `ledger_entries` (`alembic_store/0001:154-164`) | Journal lines have zero `warehouse_id`, `branch_id`, `cost_center_id`, or `project_id` dimension columns (`spmp_store` even drops `warehouses` table altogether). |
| **A-10** | Accounting policies governance (costing method, rev rec) | `MISSING` | `HIGH` | `tenant_accounting_settings`, `store_settings` | No stored policy for WAVCO vs FIFO, tax basis, or revenue-recognition trigger point; policies cannot be locked against drift (`IAS 8`). |
| **A-11** | Gap-free sequential accounting document numbering | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `app/accounting.py:163-195`, `orders_and_threads.py`, `SpmpContext.tsx` | Legacy `entry_number` is unique per tenant (`uq_accounting_journal_entry_number`), **but** generated from timestamps/UUID fragments or client `Date.now()` (`jrn-17...`, `ORD-PRT-...`) rather than contiguous fiscal-year sequences. |

---

## Domain B: General Ledger (Domain Score: `35 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **B-01** | Manual journal entry (Backend & Frontend UI) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `POST /api/v1/accounting/journals` (`accounting_and_rfq.py:584`), `TreasuryAndStatementsView.tsx` | Legacy backend supports manual journals (`1000..6000`), **but frontend has ZERO UI form or context action for manual journals**, and `liveState.ts:251` drops `lines: []` on load. `spmp_store` has no manual journal endpoint or header table. |
| **B-02** | Double-entry balance enforcement (`Σ DR = Σ CR`) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `assert_balanced_accounting_journal()` (`20261219_0007:248-315`), `alembic_store/0001:154-164` | Legacy trigger works for direct `INSERT`, **but fires `AFTER INSERT` only** (allowing partial unbalanced `CASCADE` deletes at `pg_trigger_depth() > 1`). Isolated `spmp_store.ledger_entries` has **ZERO** balance trigger or journal header. |
| **B-03** | Immutability of posted entries & reversal mechanism | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `reject_accounting_journal_mutation()` (`20261219_0007:219-243`), `POST /journals/{id}/reverse` (`accounting_and_rfq.py:663`), `alembic_store/0001:154-164` | Legacy allows `pg_trigger_depth() > 1` cascaded deletes and `TRUNCATE`; `uq_accounting_journal_source` blocks re-posting corrected entry for same `(source_type, source_id)` after reversal. Isolated `ledger_entries` allows open-period `UPDATE`/`DELETE`. Frontend has zero reversal UI. |
| **B-04** | Recurring, reversing (auto-reversing), accrual & adjustment journals | `MISSING` | `HIGH` | `accounting_journal_entries`, `app/accounting.py`, `TreasuryAndStatementsView.tsx` | Zero recurring journal templates, zero scheduled auto-reversing accruals, and zero period-end accrual/adjustment workflows. |
| **B-05** | Opening balance journal import & verification | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `coa6Engine.ts:191-199`, `scripts/seed_demo.py` | No structured Opening Balance wizard/API exists. Frontend `coa6Engine.ts` injects unjournaled client `openingBalance` values into COA-6 only, causing `Coa6TreeView` and `TreasuryAndStatementsView` to disagree. |
| **B-06** | Journal draft & maker-checker approval workflow | `MISSING` | `HIGH` | `ck_accounting_journal_status` (`status = 'posted'`, `20261219_0007:142`), `spmp.ts:133`, `SpmpContext.tsx:6261-6316` | DB CHECK literally forbids `'draft'` or `'pending_approval'` journals (`status = 'posted'`). Frontend `ApprovalActionType` defines `"post_manual_journal"` with no implementation. |
| **B-07** | General Ledger listing, account ledger & balance reconciliation | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `GET /api/v1/accounting/journals` (`accounting_and_rfq.py:570`), `liveState.ts:247-252` | Backend journal list hard-caps `LIMIT 100` (`L570`), has no account-ledger endpoint (`transactions by account with running balance`), and `liveState.ts:251` strips `lines: []`. |
| **B-08** | Trial Balance generation & reconciliation | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `GET /api/v1/accounting/trial-balance` (`accounting_and_rfq.py:725`), `TreasuryAndStatementsView.tsx:175-200` | Backend TB takes `as_of` only (no opening/movement/closing 6 columns) and sums mixed `YER`/`USD`/`SAR` lines directly; frontend never calls `/trial-balance` and reports `0 === 0` "Verified" when backend lines are stripped. |
| **B-09** | Suspense / clearing accounts management | `MISSING` | `MEDIUM` | `app/accounting.py`, `alembic_store/0001` | Zero GRNI (Goods Received Not Invoiced), unapplied cash clearing, or suspense reconciliation workflows. |
| **B-10** | Intercompany journal entries | `MISSING` | `MEDIUM` | Cross-database architecture | Zero intercompany accounts or paired cross-entity posting support. |
| **B-11** | Full GL audit trail & source document traceability | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `accounting_journal_entries.posted_by`, `source_type`, `source_id`, `session_config_verify.py:295` | Shared `API_WRITE_TOKEN` logs anonymous `"staff"`/`"admin"` instead of individual users; `GET /public/verify/{code}` lies (`"gl_posted": true`) without checking `accounting_journal_entries`. |

---

## Domain C: Accounts Receivable — AR (Domain Score: `18 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **C-01** | Customer master & dedicated AR subledger accounts | `PARTIALLY IMPLEMENTED` | `HIGH` | `portal_clients` (`20261222_0015:21-53`), `store_b2b_accounts` (`alembic_store/0001:42-49`), `coa6Engine.ts:74-86` | `portal_clients.coa_account_code` uses a regex (`^1121[0-9]{2,6}$`) with **no FK** to `accounting_accounts`; `store_b2b_accounts` has no COA link. |
| **C-02** | Automated Sales Invoice AR/Revenue posting | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `orders_and_threads.py`, `erp_and_marketplace.py:726-876`, `SpmpContext.tsx:1921-1953` | Legacy backend posts **ZERO** AR (`1100`) or Revenue (`4000`) entries at any order stage. Frontend posts AR/Revenue prematurely on `"confirmed"` (before delivery/`IFRS 15` transfer of control) cleanly locally only. |
| **C-03** | Customer debit / credit memos & return reversals | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `store_workflows.py:522`, `SpmpContext.tsx:1886, 2727, 3048-3155`, `app/accounting.py` | Legacy DB has zero credit/debit memos; isolated `resolve_rma` (`L522`) skips return/refund ledger posting on `RESTOCK_SELLABLE`; frontend fails to reverse AR/Revenue on order cancel, short-pick, or POD `partial_return`. |
| **C-04** | Customer receipts & payment proof verification | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `inventory_payments.py` (`/payments/{id}/settle`), `SpmpContext.tsx:1994-2228` | Legacy backend posts `DR 1000/1010 / CR 2100 Customer deposits` on settlement. Frontend `submitPaymentProof` skips API without `sessionStorage` order token, and `reviewPaymentProof` makes **zero** backend calls for `buyer_order`. |
| **C-05** | Customer advances / deposits accounting (`2100` clearing) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `app/accounting.py:328-395` | Customer settlements credit `2100 Customer deposits` indefinitely with no mechanism to apply/clear deposits against AR (`1100`) or recognized Sales (`4000`). |
| **C-06** | Invoice-level payment allocation & settlement matching | `MISSING` | `HIGH` | `payment_transactions` (`20261218_0006:141-214`), `portal_clients.py` | Only 1:1 `order_id` or `invoice_ref` string link exists; no multi-invoice allocation, partial open-item tracking, or unapplied cash matching. |
| **C-07** | AR Aging analysis (30 / 60 / 90 / 120+ days) | `MISSING` | `HIGH` | `TreasuryAndStatementsView.tsx`, `CustomersAndPortalDeskView.tsx`, `accounting_and_rfq.py` | Completely absent across backend and frontend. |
| **C-08** | Credit limit enforcement | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `portal_clients.py:98`, `CustomersAndPortalDeskView.tsx:419-433`, `SpmpContext.tsx:5391-5556` | Backend `portal_clients.py:98` hardcodes `available_credit = credit_limit` (ignoring unpaid orders); checkout and `placeWorkshopPortalOrder` never enforce credit limits. |
| **C-09** | Customer statements & reconciliation | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `accounting_and_rfq.py:802-848`, `TreasuryAndStatementsView.tsx:310-339`, `SpmpContext.tsx:5274-5389` | Backend `_counterparty_statement` returns all lines netting to `0.00`. Frontend has split-brain statements (`TreasuryAndStatementsView` ignores `openingBalance`; `computeClientStatement` ignores GL `state.journals` and bills unconfirmed `"submitted"` orders). |
| **C-10** | Expected Credit Loss (ECL) / bad debt provision & write-offs | `MISSING` | `HIGH` | Backend & Frontend | Zero `IFRS 9` bad-debt allowance (`1129`), aging-bucket ECL matrix, or approved AR write-off workflow. |

---

## Domain D: Accounts Payable — AP (Domain Score: `10 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **D-01** | Vendor master directory & AP subledgers | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Legacy DB (`0` tables), `alembic_store/0001:78-93` (`supplier_name VARCHAR`), `InboundProcurementView.tsx`, `SpmpContext.tsx:2233` | Zero vendor table in both legacy `spareparts_ye` AND isolated `spmp_store` (`procurement_orders.supplier_name` is free text!). Frontend `vendors` is 100% `localStorage`. |
| **D-02** | Purchase Orders (POs) — multi-line & approvals | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `alembic_store/0001:78-93`, `InboundProcurementView.tsx:914-1070`, `SpmpContext.tsx:2273` | Isolated `procurement_orders` exists in unused `spmp_store`. Frontend PO UI creates single-line POs in browser `localStorage` only; `advancePurchaseOrderStatus` has zero backend API call. |
| **D-03** | Goods Receipt Notes (GRN) & QC inspection | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `store_workflows.py`, `InboundProcurementView.tsx:125-131`, `SpmpContext.tsx:2367-2546` | Isolated store mutates `procurement_lines.received_qty` in place (no separate GRN header/lines table). Frontend `openGrnModal` & `postGrnReceipt` are browser-local and **truncate multi-line POs to `po.lines[0]`**, ignoring lines `1..n`! |
| **D-04** | Supplier Purchase Bills & Debit/Credit Memos | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Legacy DB (`0` tables), `spmp_store` (`0` tables), `SpmpContext.tsx:2456-2493` | Zero backend vendor bill / AP invoice or vendor debit memo tables. Frontend `postGrnReceipt` auto-generates `VendorBillRecord` locally at PO cost without supplier invoice entry. |
| **D-05** | 2-Way & 3-Way Matching (PO ↔ GRN ↔ Vendor Bill) | `MISSING` | `CRITICAL` | `InboundProcurementView.tsx`, `SpmpContext.tsx:2456-2493` | Auto-fabricating `VendorBill` from `acceptedQty * poPrice` bypasses 3-way invoice price/qty variance checks and GRNI clearing entirely. |
| **D-06** | Supplier payments, advances & payment schedules | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `spmp_store` (`0` payment tables), `InboundProcurementView.tsx:1200-1289`, `SpmpContext.tsx:2548-2627` | Zero backend AP payment endpoints or tables. Frontend `settleVendorBill` is 100% browser-local and hardcodes 100% full-bill payment (no partial payments or payment schedules). |
| **D-07** | Vendor reconciliation, AP Aging & supplier statements | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `accounting_and_rfq.py:802-848`, `TreasuryAndStatementsView.tsx:1017-1100` | Backend `/statements/vendors/{ref}` suffers the `0.00`-netting `_counterparty_statement` defect. Zero AP Aging or vendor statement reconciliation exists. |
| **D-08** | Withholding tax (WHT) & duplicate bill detection | `MISSING` | `HIGH` | Backend & Frontend | Zero WHT deduction on AP bills/payments and zero duplicate supplier-invoice `(vendor_id, supplier_invoice_no)` unique checks. |

---

## Domain E: Cash & Bank Management (Domain Score: `22 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **E-01** | Cash & Bank / Yemeni E-Wallet accounts setup | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `app/accounting.py:16-17,328`, `formatters.ts:151-175`, `TreasuryAndStatementsView.tsx:51-58` | Frontend defines 6 wallets (`1110` Cash, `1111` Kuraimi, `1112` Jawali, `1113` OneCash, `1114` Jeeb, `1115` Bank), **but legacy backend lumps all non-cash methods into one `1010 Bank & Mobile Wallets` account** and `spmp_store` uses generic `1000_CASH_RECEIVABLE` / `PAYABLE`. |
| **E-02** | Cash & E-Wallet receipts and payments | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `inventory_payments.py` (`/payments/{id}/settle`, `/refund`), `payment_transactions` (`20261218_0006:141-214`) | Backend `payment_transactions` settles/refunds into `1000`/`1010` vs `2100`. Frontend `reviewPaymentProof` for `buyer_order` never calls backend `/payments/{id}/settle`. |
| **E-03** | Inter-wallet / bank transfers | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `SpmpContext.tsx:3231-3293`, `TreasuryAndStatementsView.tsx:553-638` | `transferBetweenTreasury` is 100% browser-local (zero backend call) and performs **no balance check**, allowing negative cash/wallet balances. |
| **E-04** | Cheques & Post-Dated Cheques (PDCs) lifecycle | `MISSING` | `MEDIUM` | Backend & Frontend | Zero cheque book register, PDC custody/maturity/bounce tracking, or clearing accounts. |
| **E-05** | Bank reconciliation & statement import/matching | `MISSING` | `HIGH` | Backend & Frontend | Zero bank statement CSV/OFX import, auto-matching rules, bank fee/interest adjustments, or reconciliation sign-off. |
| **E-06** | Petty cash custodian & replenishment | `MISSING` | `MEDIUM` | Backend & Frontend | Zero petty cash imprest limit, voucher entry, or replenishment workflow. |
| **E-07** | Real-time cash position & cash flow forecasting | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `TreasuryAndStatementsView.tsx:470-479` | Treasury KPI sums browser-local `1110..1115` without currency separation or backend sync; zero cash flow forecasting exists. |

---

## Domain F: Multi-Currency Management (Domain Score: `12 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **F-01** | Base (functional), transaction & display currencies | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `tenants.default_currency`, `accounting_journal_entries.currency`, `alembic_store/0001:18,159`, `formatters.ts:491-507` | Supports codes `YER`, `USD`, `SAR`. Legacy GL lacks functional-currency `base_amount`; isolated `store_settings.base_currency_code` has no immutability guard; frontend `formatCurrencyAmount` ignores `options.fxRateToBase`. |
| **F-02** | FX rate table, effective dates & API management | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `alembic_platform/0001:155-159` (`fx_rates`), live `spareparts_ye` inspection | Legacy DB has zero `fx_rates` table. Live `spareparts_ye` **is missing `fx_rates`** from out-of-band merge! Platform `fx_rates` lacks `(from, to, effective_at DESC)` index & immutability. Frontend has zero FX rate management (only hardcoded `535`/`142` in `PlatformAdminShell.tsx:958`). |
| **F-03** | Historical FX snapshot & checkout currency integrity | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `orders_and_threads.py:367-440`, `store_workflows.py:291`, `catalog_orders.py` | **CRITICAL:** Legacy `create_order` charges raw `spare_parts.unit_price` in arbitrary `payload.currency` (`50,000 YER` sold as `50,000 USD`!). Isolated `accept_quote` hardcodes `fx_rate_to_base = "1"`! |
| **F-04** | Dual-currency GL lines & functional translation | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `20261219_0007:178-216`, `alembic_store/0001:154-164`, `TreasuryAndStatementsView.tsx:112-153` | Legacy GL and frontend sum raw `YER + USD + SAR` without translation. Isolated `ledger_entries` enforces `base_amount = round(amount * fx_rate_to_base, 2)` on `amount`, **but fails to verify `amount = debit + credit` and has no `base_debit`/`base_credit` balance trigger**. |
| **F-05** | Realized FX gain/loss on AP/AR/wallet settlement | `MISSING` | `CRITICAL` | `inventory_payments.py`, `app/accounting.py`, `app/isolated/*` | Zero realized FX gain/loss account or delta computation when payment FX rate differs from invoice/bill FX rate. |
| **F-06** | Month-end unrealized FX revaluation & FX reconciliation | `MISSING` | `CRITICAL` | Backend & Frontend | Zero monetary-account (`AR`, `AP`, Cash/Bank, Loans) month-end revaluation batch or FX gain/loss reversal/reconciliation (`IAS 21.23`). |
| **F-07** | Currency rounding rules (`YER` vs `USD`/`SAR`) | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `formatters.ts:22-30`, `20261219_0007:186-187` | DB stores `NUMERIC(14,2)` uniformly; UI `formatMoney` hides `YER` decimals (`Number.isInteger(safe) ? 0 : 2`), potentially masking sub-riyal rounding differences. |

---

## Domain G: Fixed Assets Management (Domain Score: `0 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **G-01** | Fixed Asset Register & Categories (`IAS 16`) | `MISSING` | `MEDIUM` | Entire repository | Zero asset register, serial/tag tracking, asset classes (vehicles, warehouse racking, generators, IT), or COA asset/accumulated-depreciation accounts. |
| **G-02** | Acquisition, AP capitalization & WIP projects | `MISSING` | `MEDIUM` | Entire repository | No asset capitalization from supplier invoices or construction-in-progress. |
| **G-03** | Depreciation methods, monthly run & GL posting | `MISSING` | `MEDIUM` | Entire repository | No straight-line, declining-balance, or units-of-production depreciation schedule or monthly batch posting. |
| **G-04** | Asset transfers, disposals, revaluation, impairment (`IAS 36`), maintenance, components & leases (`IFRS 16`) | `MISSING` | `MEDIUM` | Entire repository | Zero fixed-asset lifecycle, gain/loss on disposal, impairment testing, componentization, or lease-liability ROU accounting. |

---

## Domain H: Cost & Management Accounting (Domain Score: `10 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **H-01** | Inventory valuation & Weighted Average Cost (`WAC`) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Legacy DB (`0` cost cols), `alembic_store/0001:57`, `SpmpContext.tsx:2367, 4918` | Legacy `spare_parts`/`warehouse_stock` lack any cost column. Isolated `store_inventory.unit_cost_avg` is `NUMERIC(14,2)` (loses precision). Frontend never computes WAC on PO GRN, overwrites last cost on direct GRN (revaluing stock without GL), and fabricates `70%`/`72%` costs! |
| **H-02** | Spare-parts Landed Cost (freight, customs, port handling, insurance) | `MISSING` | `CRITICAL` | `InboundProcurementView.tsx`, `alembic_store/0001:78-93` | No landed-cost charges allocation by value/weight/qty onto imported spare-parts inventory receipts—understates COGS & inventory asset value in Yemen/GCC import trade. |
| **H-03** | Packaging unit conversions & kit/assembly costing | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `part_unit_tiers` (`20261218_0006:82-108`), `SpmpContext.tsx:2777, 5436-5487` | DB stores `part_unit_tiers`, **but** frontend `placeWorkshopPortalOrder` / dispatch deducts `qty` instead of `qty * unitFactor` from stock and COGS (11x COGS understatement on boxes of 12). |
| **H-04** | Core deposits / exchange returns cost accounting | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `store_workflows.py:789`, `workers.py:132-168, 434` | `workers.py:152` credits `core_amount * qty`, while return (`store_workflows.py:789`) & forfeiture (`workers.py:438`) debit only `1 * core_amount`, permanently stranding `(qty - 1) * core_amount` liability. |
| **H-05** | Cost centers, profit centers & cost elements | `MISSING` | `HIGH` | Entire repository | Zero cost/profit center master or journal-line allocation. |
| **H-06** | Direct/indirect overhead allocation, job/project costing & variance analysis | `MISSING` | `MEDIUM` | Entire repository | Zero overhead absorption rules, workshop job-order costing, or standard vs actual cost variance reporting. |

---

## Domain I: Budgeting & Financial Planning (Domain Score: `0 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **I-01** | Annual, department, branch, project & cost-center budgets | `MISSING` | `LOW` | Entire repository | Zero budget tables, endpoints, or UI screens. |
| **I-02** | Budget approval, revisions, encumbrance controls & variance alerts | `MISSING` | `LOW` | Entire repository | Zero hard/soft commitment checks on POs or expense approvals, zero Actual-vs-Budget reports or forecasting. |

---

## Domain J: Tax Management (Domain Score: `2 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **J-01** | Tax setup, effective-dated rates, VAT & exemptions | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `tenant_branding.tax_or_cr_number` (`20261211_0011`), `store_b2b_accounts.tax_exempt` (`alembic_store/0001:46`), `parent_orders` | Only decorative `tax_or_cr_number` string and unused `tax_exempt` boolean exist. Zero tax codes, effective dates, VAT percentages, or sales/purchase tax columns on orders, order lines, or POs. |
| **J-02** | Input VAT / Output VAT / Withholding tax posting & returns | `MISSING` | `CRITICAL` | `app/accounting.py`, `app/isolated/*`, `SpmpContext.tsx` | Zero VAT payable/recoverable GL accounts, zero invoice tax computation, zero WHT deduction, zero VAT return/audit reports. |

---

## Domain K: Financial Closing & Fiscal Year Management (Domain Score: `20 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **K-01** | Period open / close / lock enforcement | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `app/accounting.py:79-127`, `alembic_store/0001:225-259`, `SpmpContext.tsx:3715` | Legacy `accounting_periods` has **no DB trigger** (app check only, overlapping periods allowed). Store `trg_enforce_period_lock` trusts spoofable `period_code`, falls back to `current_date` when NULL, and leaves `stock_movements`/`rma_cases`/`core_deposit_records` unlocked. Frontend `fiscalLockDate` is local-only. |
| **K-02** | Month-end close checklist (accruals, depreciation, FX, inventory recon) | `MISSING` | `HIGH` | `accounting_and_rfq.py`, `workspace_admin.py` | Closing a period sets a boolean/status only—no pre-close checks for unapproved requests, unposted GRNs, open discrepancies, FX revaluation, or inventory-to-GL tie-out. |
| **K-03** | Fiscal year setup & automated Year-End P&L close to Retained Earnings | `MISSING` | `CRITICAL` | `accounting_periods`, `TreasuryAndStatementsView.tsx:246` | No fiscal year master; no year-end closing entry zeroing `4xxx`–`6xxx` nominal accounts into Retained Earnings; UI fabricates `"Current Period Net Income"` inline on Balance Sheet. |
| **K-04** | Balance carry-forward, prior-period adjustments & post-close TB | `MISSING` | `HIGH` | Backend & Frontend | No opening balance carry-forward batch across fiscal years, no prior-period adjustment tagging (`IAS 8`), and no post-close vs pre-close TB toggle. |

---

## Domain L: Financial Statements & Reporting (Domain Score: `22 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **L-01** | Balance Sheet & Income Statement (P&L) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Backend (`MISSING`), `TreasuryAndStatementsView.tsx:203-286` | Backend has **zero** Balance Sheet or Income Statement endpoints. Frontend renders them purely in browser JS over incomplete/currency-mixed local journals (`liveState.ts:251` drops server `lines: []`). |
| **L-02** | Statement of Cash Flows (`IAS 7`) & Statement of Changes in Equity | `MISSING` | `HIGH` | Backend & Frontend | Neither report exists anywhere in backend or frontend. |
| **L-03** | Financial Statement Notes & Ratios / Profitability | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | Backend (`MISSING`), `PlatformAdminShell.tsx:952-975` | Zero statutory financial notes or liquidity/solvency ratios. Admin GMV KPI fabricates `totalInventoryValuationYer * 0.35` when orders sum to `0` (`L974`). |
| **L-04** | Operational financial reports (AR/AP Aging, Bank, FA, Cost, Budget, Tax) | `MISSING` | `HIGH` | `accounting_and_rfq.py`, `TreasuryAndStatementsView.tsx` | Zero AR/AP aging, bank recon, fixed asset, cost center, budget variance, or tax reports. |
| **L-05** | Interactive drill-down to source documents | `MISSING` | `HIGH` | `TreasuryAndStatementsView.tsx`, `Coa6TreeView.tsx` | Clicking any line in Trial Balance, P&L, Balance Sheet, or COA-6 does nothing—no account ledger or voucher drill-down. |
| **L-06** | Comparative & consolidated statements | `MISSING` | `MEDIUM` | Backend & Frontend | Zero YoY/MoM/period-over-period comparative columns or multi-entity consolidation. |
| **L-07** | Excel / PDF / CSV exports integrity | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `universalExport.ts:215-386`, `accounting_and_rfq.py:802-848`, `BrandedPrintModal.tsx` | DOM-scraped Excel outputs formatted money strings as `<Data ss:Type="String">` instead of numbers; backend statement CSV omits `currency` and lacks formula-injection escaping (`=`,`+`,`-`,`@`); no true PDF engine (`window.print()` only). |

---

## Domain M: Financial Consolidation & Multi-Company (Domain Score: `0 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **M-01** | Multi-company legal entity hierarchy & Group COA mapping | `MISSING` | `MEDIUM` | `tenants` / `stores`, `accounting_accounts` | Platform supports isolated SaaS merchant stores (`tenants` / `stores`), **not** consolidated holding/subsidiary accounting (`NOT APPLICABLE` for standalone single-store merchants; `MISSING` for multi-branch corporate groups). |
| **M-02** | Intercompany reconciliation, eliminations & consolidated statements | `MISSING` | `MEDIUM` | Entire repository | Zero due-to/due-from intercompany eliminations, non-controlling interest, or `IAS 21` closing-rate translation reserve. |

---

## Domain N: Internal Control & Financial Governance (Domain Score: `22 / 100`)

| Req ID | Requirement | Status | Severity | Concrete Evidence (Files, Lines, Tables, Endpoints) | Audit Notes |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **N-01** | Personal authentication & RBAC enforcement | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `app/main.py:226-278`, `StoreWorkspaceShell.tsx:728-750`, `RbacLockBadge.tsx:56-67` | Legacy shared `API_WRITE_TOKEN` allows cross-tenant access (`X-Tenant-Slug`) with zero personal attribution. Frontend offers 1-click `"7-Role Enterprise RBAC Preview"` login bypass and passwordless client login (`loginWorkshopClientDemo`), while `RbacReadOnlyBanner` is dead (`void permission`). |
| **N-02** | Segregation of Duties (SoD) & multi-level approvals | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `governance.py`, `SpmpContext.tsx:3305 vs 3319`, `store_workflows.py:454` | Shared tokens allow self-approval (`governance_requests` has no DB `CHECK (reviewed_by <> submitted_by)`); frontend `simulateStockOperation` mutates backend stock BEFORE approval; isolated `resolve_rma` lets warehouse keeper approve financial refunds. |
| **N-03** | Posting, period-lock & reversal controls | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `accounting_and_rfq.py`, `alembic_store/0001:225`, `TreasuryAndStatementsView.tsx` | Any `API_WRITE_TOKEN` holder can unlock periods or post/reverse journals without dual approval; isolated `period_locks` lacks reopen reason requirement at DB level. |
| **N-04** | Tamper-evident audit trail & change history | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `governance_audit_log`, `platform_audit_logs`, `store_audit_logs`, `store_backups.py:345` | Audit tables lack append-only `BEFORE UPDATE OR DELETE` immutability triggers; shared tokens record `"staff"`/`"admin"`; `/backups/reset` deletes operational records while orphaning posted GL journals. |
| **N-05** | Duplicate, unauthorized posting & exception/fraud checks | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `session_config_verify.py:295`, `localDbSyncEngine.ts:285`, `app/accounting.py` | Public QR verify falsifies `"gl_posted": true`; offline sync falsely marks failed mutations `"synced"`; zero exception checks for negative cash, uninvoiced shipments, or duplicate vendor bills. |
| **N-06** | Multi-tenant & store-DB isolation | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `resolve_tenant_id`, `20261209_0001` (`warehouse_stock`, `order_items`), `alembic_platform/0001:95`, `SpmpContext.tsx:5631` | Shared token bypasses tenant boundary via `X-Tenant-Slug` header; legacy `warehouse_stock` & `order_items` lack composite tenant FKs; `order_idempotency` PK isn't buyer-scoped; client `.spmpbak` downloads dump all stores; `router.py:217` trips store DoS on validation errors. |

---

## Domain O: Accounting Standards & Compliance (`IAS` / `IFRS`) (Domain Score: `14 / 100`)

| Req ID | Standard | Status | Severity | Key Gap Summary (See Report `09` for Full Breakdown) |
| :--- | :--- | :---: | :---: | :--- |
| **O-01** | `IAS 1` (Presentation of Financial Statements) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | No backend Balance Sheet/P&L/Equity statement; accrual basis broken (customer settlements trapped in `2100` liability); unjournaled client opening balances. |
| **O-02** | `IAS 2` (Inventories) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Missing cost column in legacy DB; missing landed cost; frontend fabricates `70%`/`72%` COGS & overwrites last cost on direct GRN; `NUMERIC(14,2)` WAC rounding drift; no NRV/obsolescence provision. |
| **O-03** | `IAS 7` (Statement of Cash Flows) | `MISSING` | `HIGH` | Zero Cash Flow Statement (direct or indirect), cash-equivalents policy, or restricted cash disclosure. |
| **O-04** | `IAS 8` (Accounting Policies, Estimates & Errors) | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | No locked costing/rev-rec policy table; silent cost overwrites without retrospective/prospective audit; no prior-period error adjustment mechanism. |
| **O-05** | `IAS 10` (Events After Reporting Period) | `MISSING` | `MEDIUM` | No soft-close vs hard-close cutoff workflow distinguishing adjusting vs non-adjusting post-period events. |
| **O-06** | `IAS 12` (Income Taxes) | `MISSING` | `HIGH` | Zero corporate tax provision, tax computation, or deferred tax asset/liability tracking. |
| **O-07** | `IAS 16` (Property, Plant & Equipment) | `MISSING` | `MEDIUM` | Zero Fixed Assets register, capitalization, or depreciation. |
| **O-08** | `IAS 19` (Employee Benefits) | `MISSING` | `MEDIUM` | Zero payroll, sales commission accruals, or statutory end-of-service indemnity liabilities. |
| **O-09** | `IAS 21` (Foreign Exchange Rates) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Currency-blind GL summation, raw-price cross-currency checkout bug, missing `fx_rates` on live DB, hardcoded `fx="1"` in `accept_quote`, zero realized/unrealized FX revaluation. |
| **O-10** | `IAS 36` (Impairment of Assets) | `MISSING` | `MEDIUM` | Zero impairment testing or write-down workflows. |
| **O-11** | `IAS 37` (Provisions & Contingencies) | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | No warranty/RMA dispute provision engine; core deposit liability leaks `(qty-1)*deposit` indefinitely. |
| **O-12** | `IFRS 9` (Financial Instruments — AR & ECL) | `MISSING` | `HIGH` | Zero ECL allowance matrix, bad-debt write-off, or credit-risk aging. |
| **O-13** | `IFRS 15` (Revenue from Contracts) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Legacy backend recognizes **0** revenue; frontend recognizes revenue prematurely at `"confirmed"` before delivery and fails to reverse on cancel/short-pick/POD return; isolated `resolve_rma` skips `RESTOCK_SELLABLE` return deduction. |
| **O-14** | `IFRS 16` (Leases) | `MISSING` | `MEDIUM` | Zero lease liability / ROU asset tracking for rented warehouses/showrooms. |

---

## Domain P: ERP Financial Integration (Domain Score: `16 / 100`)

| Req ID | ERP Module -> Finance Flow | Status | Severity | Evidence & Defect Summary (See Report `06` for Full Trace) |
| :--- | :--- | :---: | :---: | :--- |
| **P-01** | Marketplace & B2B Sales Orders -> AR & Revenue | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Legacy `orders_and_threads.py` & `erp_and_marketplace.py:726` post **zero GL entries**; isolated `catalog_orders.py:516,578` crashes on `GET` (`await platform_factory`), and `create_split_order` omits `core_total` from routing index; frontend `placeWorkshopPortalOrder` is 100% browser-local. |
| **P-02** | RFQ Quote Acceptance -> Sub-order & FX | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Isolated `accept_quote` (`store_workflows.py:255-317`) sets `grand_total = unit_price` ignoring `quantity_needed` and hardcodes `fx_rate_to_base = "1"`. |
| **P-03** | Purchasing (PO -> GRN -> Vendor Bill -> AP Payment) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Legacy DB has zero procurement tables; isolated `procurement` lacks GRN & AP bill ledger; frontend truncates multi-line POs to `lines[0]` and never calls backend API. |
| **P-04** | Inventory (Adjustments, Transfers, 4-Bucket, Bulk Split, Cycle Count) -> Inventory GL | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Legacy `stock/adjust` & `governance_execution.py:331` post zero GL; frontend skips approval (`L3305 vs L3319`), deducts `qty` instead of `qty * unitFactor`, ignores `damaged` in `computeAvailableBucket`, and backend `list_parts` omits `qty_staged`. |
| **P-05** | Dispatch, Fulfillment & POD / Partial Return -> COGS & Return Credit Note | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Legacy dispatch/fulfill post zero COGS; isolated `workers.py` & `dispatch` lack COA/balance/immutability triggers on `ledger_entries`; frontend fabricates `70%` COGS and omits AR/Revenue reversal on POD `partial_return`. |
| **P-06** | RMA & Core Deposits -> Liability & Forfeiture Revenue | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Legacy DB has zero RMA/Core tables; isolated `resolve_rma` skips refund ledger on `RESTOCK_SELLABLE` and allows repeat calls; core-deposit `workers.py` vs `store_workflows.py:789` strands `(qty-1)*deposit`. |
| **P-07** | POS / Payroll / HR / Fixed Assets / Projects / Expenses | `MISSING` | `HIGH` | Zero POS cashier shift-close (`NOT APPLICABLE` only if pure B2B/online wholesale is confirmed; `MISSING` otherwise), zero Payroll (`IAS 19`), zero Fixed Assets (`IAS 16`), zero Projects/Job Costing, zero Operating Expense Vouchers. |
| **P-08** | SaaS Platform Billing -> Platform Revenue Recognition | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `erp_and_marketplace.py` / `saas_admin.py` record `saas_payments` and extend `tenants` subscription, **but** platform itself has no GL ledger recording deferred vs earned SaaS revenue. |
| **P-09** | Outbox / Inbox Asynchronous Event Delivery | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `workers.py` outbox/dedup pipeline crashes live every 2s (`SQLSTATE 3D000` on `spmp_store_jlalslyh561`); `FAILED` dead-letter rows have no operational replay/alerting API. |
