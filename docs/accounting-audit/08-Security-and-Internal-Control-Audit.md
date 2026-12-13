# Enterprise Accounting & ERP Audit: Security, Internal Controls, RBAC, SoD & Multi-Tenant Isolation (`spareparts-ye`)

This report audits authentication, Role-Based Access Control (RBAC), Segregation of Duties (SoD), approval governance, fiscal period locks, reversal controls, audit trail immutability, backup/restore integrity, and multi-tenant / store-DB isolation.

---

## 1. Authentication & RBAC Architecture (Three-Way Split & Critical Bypasses)

| Control Layer | Mechanism & Exact Code Location | Verified Status | Security & Financial Risk |
| :--- | :--- | :---: | :--- |
| **Legacy Backend Staff/Admin Auth** | `verify_api_token` ([app/main.py:226-278](file:///var/www/spareparts-ye/app/main.py#L226-L278)) checks static `.env` `API_WRITE_TOKEN` / `API_ADMIN_TOKEN` via `X-API-Key` | `IMPLEMENTED BUT DEFECTIVE` | **1. Rejects real users:** `POST /api/v1/auth/login` (`identity_and_profiles.py:441`) issues `platform_user_sessions` tokens, which `verify_api_token` rejects with **401**! <br>**2. Zero individual accountability:** All requests using `API_WRITE_TOKEN` log `actor = "staff"` or `"admin"`. <br>**3. Cross-tenant impersonation:** Any holder of `API_WRITE_TOKEN` can read/post/reverse journals or unlock periods for **any** tenant simply by changing `X-Tenant-Slug` (`resolve_tenant_id`). |
| **Isolated RBAC (`spmp_store`)** | `ROLE_PERMISSIONS` ([app/store_rbac.py:28-44](file:///var/www/spareparts-ye/app/store_rbac.py#L28-L44)), `app/isolated/context.py` | `PARTIALLY IMPLEMENTED` | Uses `Authorization: Bearer` (`platform_user_sessions`), **but** is ignored by all legacy routers (`accounting_and_rfq.py`, `inventory_payments.py`, `store_backups.py`). `STORE_OWNER` has all permissions with no dual-control caps, and `resolve_rma` (`store_workflows.py:454`) requires `inventory:write` instead of `treasury:post` to issue financial refunds! |
| **Frontend Workspace Auth Bypass** | [StoreWorkspaceShell.tsx:728-750](file:///var/www/spareparts-ye/frontend/src/shells/StoreWorkspaceShell.tsx#L728-L750), `L1498-1508` | `IMPLEMENTED BUT DEFECTIVE` | On locked/unauthenticated store screens, UI renders **`"7-Role Enterprise RBAC Preview"`** buttons calling `setActiveStaffRole(role); setWorkspaceLocked(false);` (`L736-740`), granting immediate full ERP access with **zero credentials**! Even inside workspace, a role switcher lets any user switch to `store_admin` / `finance_controller` locally. |
| **Frontend Portal Impersonation** | [IsolatedStoreHubShell.tsx:680-713](file:///var/www/spareparts-ye/frontend/src/shells/IsolatedStoreHubShell.tsx#L680-L713), [StoreClientPortalShell.tsx:1616-1651](file:///var/www/spareparts-ye/frontend/src/shells/StoreClientPortalShell.tsx#L1616-L1651), `SpmpContext.tsx:5258` | `IMPLEMENTED BUT DEFECTIVE` | Exposes 1-click workshop customer login cards (`loginWorkshopClientDemo`) with **zero PIN or session authentication**, while `loginWorkshopClient` checks plaintext `c.accessPin` loaded into browser memory! |
| **Frontend Lock Enforcement** | [RbacLockBadge.tsx:5-67](file:///var/www/spareparts-ye/frontend/src/components/workspace/RbacLockBadge.tsx#L5-L67), `StoreWorkspaceShell.tsx:1580` | `IMPLEMENTED BUT DEFECTIVE` | `RbacReadOnlyBanner` discards its `permission` props (`void permission; void secondaryPermission;`) and returns `null` everywhere it is mounted (`7` views). `evaluateActionLock` is called once without `requiredPermission` or `periodStatus` (`L1580`) and never blocks mutations. |

---

## 2. Segregation of Duties (SoD) & Maker-Checker Governance

1. **Journal Posting & Reversal (`accounting_and_rfq.py:584, 663`):**
   - `ck_accounting_journal_status` forces `status = 'posted'` on insert (`20261219_0007:142`). There is no `draft -> submitted -> approved -> posted` maker-checker flow.
   - The same shared `API_WRITE_TOKEN` allows one person to post, reverse, and unlock periods with no SoD check.
2. **Governance Maker-Checker Requests (`app/routers/governance.py`, `20261215_0003:49-84`):**
   - `governance_requests` has **no DB constraint `CHECK (reviewed_by IS NULL OR reviewed_by <> submitted_by)`**. With shared `API_WRITE_TOKEN`, `submitted_by` and `reviewed_by` both default to `"staff"` or caller-supplied strings.
3. **Frontend Stock Approval Premature Backend Mutation (`SpmpContext.tsx:3305 vs 3319`):**
   - In `simulateStockOperation`, `persistLiveAction("/api/v1/stock/adjust" | "/transfers")` executes at `L3304-3315` **before** checking `if (input.requireApproval)` at `L3319`! Thus, an employee submitting a stock write-off for manager approval **immediately mutates backend PostgreSQL warehouse stock** before approval!
4. **RMA Refund Permission Mismatch (`store_workflows.py:454`):**
   - `resolve_rma` grants financial refund posting (`1000_CASH_PAYABLE`, `4100_SALES_RETURNS`) to `WAREHOUSE_KEEPER` (`inventory:write`), violating warehouse-vs-treasury Segregation of Duties.

---

## 3. Fiscal Period Locks & Reversal Controls

| Layer | Implementation | Critical Weaknesses |
| :--- | :--- | :--- |
| **Legacy DB (`accounting_periods`)** | `app/accounting.py:79-127`, `20261219_0007:40-67` | **Zero DB enforcement trigger.** Only checked by app helper `check_accounting_period`. `uq_accounting_period_range` allows overlapping open and locked periods (`2026-01-01..2026-01-31` locked alongside `2026-01-15..2026-02-15` open). Unlock endpoint `/periods/{id}/unlock` requires no reason and no SoD. |
| **Isolated DB (`trg_enforce_period_lock`)** | `alembic_store/0001:225-259`, `0002:16-37` | 1. Trusts user-supplied `NEW.period_code` without verifying `period_code = to_char(entry_date, 'YYYY-MM')` (backdated `entry_date` into closed month succeeds if open `period_code` supplied!). <br>2. Falls back to `current_date` when `period_code IS NULL` (allowing mutation of prior-month orders/POs lacking `entry_date`, while bricking `store_inventory` updates once current calendar month closes!). <br>3. **Unattached** to `stock_movements`, `rma_cases`, and `core_deposit_records`. <br>4. `period_locks.period_code ~ '^[0-9]{4}-[0-9]{2}$'` accepts invalid months (`2026-00`, `2026-99`), and `reopen_reason` is nullable. |
| **Frontend UI (`fiscalLockDate`)** | `RbacAndBackupView.tsx:108-124, 229-236`, `SpmpContext.tsx:3715` | `fiscalLockDate` is omitted from `PATCH /api/v1/tenants/{slug}/branding` (`L3715`), saved only in `localStorage`, and **never checked** by any journal, order, PO, GRN, or stock mutation. |

---

## 4. Audit Trail, Immutability & Backup/Reset Integrity

1. **Audit Log Tables Lack Append-Only Triggers:**
   - `governance_audit_log` (`20261215_0003:87`), `platform_audit_logs` (`alembic_platform/0001:193`), `store_audit_logs` (`alembic_store/0001:170`), and `payment_events` (`20261218_0006:217`) have **no `BEFORE UPDATE OR DELETE` immutability triggers**; `governance_audit_log.tenant_id` uses `ON DELETE SET NULL`.
2. **Legacy Journal Immutability Cascade Loophole (`20261219_0007:219-243`, `20261219_0009:24-57`):**
   - `reject_accounting_journal_mutation()` and `reject_accounting_account_delete()` exempt triggers when `pg_trigger_depth() > 1`, while `fk_accounting_journal_lines_tenant_account` is `ON DELETE CASCADE` and `assert_balanced_accounting_journal` is `AFTER INSERT` only. Cascaded deletion of an account breaks immutability and journal balance simultaneously.
3. **Isolated `ledger_entries` Mutable in Open Periods:**
   - Zero `BEFORE UPDATE OR DELETE` trigger exists on `spmp_store.ledger_entries` (`alembic_store/0001:154-164`).
4. **Destructive `/backups/reset` Orphaning Posted GL (`app/routers/store_backups.py:332, 345-401`):**
   - `POST /api/v1/stores/{slug}/backups/reset` deletes `orders`, `payment_transactions`, and `stock_movements` while **leaving `accounting_journal_entries` intact with dangling `source_id` pointers**, destroying audit traceability!
   - `/restore` (`L332`) explicitly skips `["orders", "payments", "accounting", "portal_clients", "stock", "unit_tiers"]`.
   - Frontend `createStoreBackupSnapshot` (`SpmpContext.tsx:5631`) serializes **all stores' data** (`state`) into a single `.spmpbak` export, leaking multi-tenant records across stores, while posting to `POST /api/v1/stores/{slug}/backups` (`405 Method Not Allowed`).

---

## 5. Multi-Tenant & Store-DB Isolation Assessment

| Isolation Vector | Finding | Severity | Evidence |
| :--- | :--- | :---: | :--- |
| **Shared-DB Token Tenant Spoofing** | Any user with `API_WRITE_TOKEN` can access/modify any tenant via `X-Tenant-Slug` header. | `CRITICAL` | `app/main.py:226-278`, `resolve_tenant_id` |
| **Missing Composite Tenant FKs (Legacy)** | `warehouse_stock` (`warehouse_id`, `part_id`), `order_items` (`part_id`), and `order_thread_messages` (`order_id`) reference parent PKs without `tenant_id` in composite FKs, permitting cross-tenant linkage if app bugs pass foreign UUIDs. | `HIGH` | `alembic/versions/20261209_0001:211-307` |
| **Global Idempotency Key PK (Platform)** | `order_idempotency(idempotency_key PK)` is not scoped by `buyer_user_id`; one user's key can collide with or probe another user's checkout retry (`409`/conflict). | `MEDIUM` | `alembic_platform/versions/20261220_0001:95-99` |
| **Client-Side Cross-Tenant `localStorage`** | `spmp_prototype_state_v5` and IndexedDB store all tenants in one browser blob; `.spmpbak` exports include other tenants. | `HIGH` | `SpmpContext.tsx:83, 5631` |
| **Noisy-Neighbor / Circuit-Breaker DoS** | `StoreConnectionRouter.store_session` (`router.py:217-222`) trips a 30s store outage (`503`) after 3 validation/`IntegrityError` rejections; unprovisioned `jlalslyh561` spams both shared workers every 2s. | `CRITICAL` | `app/db/router.py:217-222`, `journalctl -u spareparts-ye.service` |
