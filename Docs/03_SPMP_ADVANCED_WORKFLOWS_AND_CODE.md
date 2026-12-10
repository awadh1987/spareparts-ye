# SPMP Advanced Workflows, Hardened Reference Implementations & Resilience Addendum (Hardened v2)

This specification replaces the earlier draft of `03_SPMP_ADVANCED_WORKFLOWS_AND_CODE.md` and closes every architectural, concurrency, security, and contract gap identified in the review:
1. **Hardened `StoreConnectionRouter` (True LRU, Async Engine Disposal, Concurrency Lock, Secret Provider + `URL.create`, Circuit Breaker, Health Check & Invalidation)**
2. **Cross-DB RFQ & Counter-Offer Workflow (RFQ Outbox + Store Inbox Projection, Negotiation History, Quote-to-Sub-Order Conversion, RBAC, Attachment Keys & Expiry Sweep)**
3. **Symmetric/Directional Part Equivalents & Outbox-Driven Bulk CSV Import Pipeline**
4. **Job-Tracked Post-Restore Reconciliation (`store_restore_jobs`, Advisory Locks, Outbox Quiesce, Source-of-Truth Precedence & Exception Resolution)**
5. **Canonical `spmp.ts` Types (Aligned with Hardened Doc 01 & Doc 02)**

---

## 1. Hardened `StoreConnectionRouter` (`app/db/router.py`)

Fixes all 12 issues identified in the review:
- **True LRU Eviction (`OrderedDict` + `move_to_end`)** on every access, protected by `asyncio.Lock` so concurrent coroutines never race on `_pools` or exceed `max_pools`.
- **Proper Async Disposal (`await engine.dispose()`)** outside the lock when an engine is evicted, invalidated (`invalidate(store_id)`), or expired by `engine_ttl_seconds` (supporting secret rotation).
- **Safe Secret Resolution (`URL.create`)**: `db_secret_ref` is resolved via an injected `SecretResolver` (`async def resolve(secret_ref: str) -> str`), never interpolated into raw loggable strings.
- **Connection Caps & Circuit Breaker**: Uses conservative per-store pool defaults (`pool_size=2, max_overflow=3`) compatible with managed Postgres / PgBouncer, connect/statement timeouts, per-store failure counters with circuit-breaker cooldown (`StoreUnavailableError` -> HTTP `503`), and `check_store_db(store_id)` health probe.
- **Status Separation**: Rejects `SUSPENDED` and `PENDING` (DB not ready) at routing time, while returning `store_status` (`ACTIVE` | `READ_ONLY`) so endpoint guards enforce read-only semantics cleanly.

```python
import asyncio
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator, Awaitable, Callable, Dict, Tuple
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.engine import URL
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)


class StoreUnavailableError(RuntimeError):
    """Raised when a store DB is pending, suspended, or circuit-broken."""


@dataclass
class _PoolEntry:
    engine: AsyncEngine
    session_maker: async_sessionmaker[AsyncSession]
    secret_ref: str
    created_at: float


@dataclass
class _CircuitState:
    consecutive_failures: int = 0
    opened_until: float = 0.0


SecretResolver = Callable[[str], Awaitable[str]]


class StoreConnectionRouter:
    """
    Coroutine-safe bounded LRU router mapping store_id -> isolated Store DB.
    Disposes evicted/rotated engines asynchronously and short-circuits downed stores.
    """

    def __init__(
        self,
        platform_session_factory: async_sessionmaker[AsyncSession],
        secret_resolver: SecretResolver,
        *,
        db_user: str = "spmp_store_user",
        max_pools: int = 64,
        pool_size: int = 2,
        max_overflow: int = 3,
        pool_timeout: float = 5.0,
        statement_timeout_ms: int = 15000,
        engine_ttl_seconds: float = 900.0,
        circuit_failure_threshold: int = 3,
        circuit_cooldown_seconds: float = 30.0,
    ) -> None:
        self._platform_session_factory = platform_session_factory
        self._secret_resolver = secret_resolver
        self._db_user = db_user
        self._max_pools = max_pools
        self._pool_size = pool_size
        self._max_overflow = max_overflow
        self._pool_timeout = pool_timeout
        self._statement_timeout_ms = statement_timeout_ms
        self._engine_ttl_seconds = engine_ttl_seconds
        self._circuit_failure_threshold = circuit_failure_threshold
        self._circuit_cooldown_seconds = circuit_cooldown_seconds

        self._lock = asyncio.Lock()
        self._pools: OrderedDict[UUID, _PoolEntry] = OrderedDict()
        self._circuits: Dict[UUID, _CircuitState] = {}

    def _check_circuit(self, store_id: UUID) -> None:
        state = self._circuits.get(store_id)
        if state and state.opened_until > time.monotonic():
            raise StoreUnavailableError(f"Circuit open for store {store_id}")

    def _record_success(self, store_id: UUID) -> None:
        self._circuits.pop(store_id, None)

    def _record_failure(self, store_id: UUID) -> None:
        state = self._circuits.setdefault(store_id, _CircuitState())
        state.consecutive_failures += 1
        if state.consecutive_failures >= self._circuit_failure_threshold:
            state.opened_until = time.monotonic() + self._circuit_cooldown_seconds

    async def _fetch_store_routing(self, store_id: UUID) -> Dict[str, object]:
        async with self._platform_session_factory() as session:
            row = (
                await session.execute(
                    text(
                        """
                        SELECT status, provisioning_state, db_name, db_host, db_port, db_secret_ref
                        FROM stores
                        WHERE store_id = :store_id
                        """
                    ),
                    {"store_id": str(store_id)},
                )
            ).mappings().first()

        if not row:
            raise LookupError(f"Unknown store_id: {store_id}")
        if row["provisioning_state"] != "READY":
            raise StoreUnavailableError(
                f"Store {store_id} database is not ready ({row['provisioning_state']})"
            )
        if row["status"] in ("SUSPENDED", "PENDING"):
            raise StoreUnavailableError(f"Store {store_id} is {row['status']}")
        return dict(row)

    async def _get_or_create_entry(
        self, store_id: UUID, meta: Dict[str, object]
    ) -> _PoolEntry:
        now = time.monotonic()
        secret_ref = str(meta["db_secret_ref"])
        evicted_engines: list[AsyncEngine] = []

        async with self._lock:
            existing = self._pools.get(store_id)
            if existing is not None:
                expired = (now - existing.created_at) > self._engine_ttl_seconds
                rotated = existing.secret_ref != secret_ref
                if not expired and not rotated:
                    self._pools.move_to_end(store_id, last=True)
                    return existing
                self._pools.pop(store_id)
                evicted_engines.append(existing.engine)

            while len(self._pools) >= self._max_pools:
                _, oldest_entry = self._pools.popitem(last=False)
                evicted_engines.append(oldest_entry.engine)

            password = await self._secret_resolver(secret_ref)
            url = URL.create(
                drivername="postgresql+asyncpg",
                username=self._db_user,
                password=password,
                host=str(meta["db_host"]),
                port=int(meta["db_port"]),
                database=str(meta["db_name"]),
            )
            engine = create_async_engine(
                url,
                pool_size=self._pool_size,
                max_overflow=self._max_overflow,
                pool_timeout=self._pool_timeout,
                pool_pre_ping=True,
                connect_args={
                    "command_timeout": max(1, self._statement_timeout_ms // 1000),
                    "server_settings": {"statement_timeout": str(self._statement_timeout_ms)},
                },
            )
            entry = _PoolEntry(
                engine=engine,
                session_maker=async_sessionmaker(engine, expire_on_commit=False),
                secret_ref=secret_ref,
                created_at=now,
            )
            self._pools[store_id] = entry

        for stale_engine in evicted_engines:
            await stale_engine.dispose()

        return entry

    async def invalidate(self, store_id: UUID) -> None:
        """Evict and dispose a store's engine on config/credential rotation or restore."""
        async with self._lock:
            entry = self._pools.pop(store_id, None)
        if entry:
            await entry.engine.dispose()

    async def close_all(self) -> None:
        async with self._lock:
            entries = list(self._pools.values())
            self._pools.clear()
        for entry in entries:
            await entry.engine.dispose()

    @asynccontextmanager
    async def store_session(self, store_id: UUID) -> AsyncIterator[Tuple[AsyncSession, str]]:
        """Yields (transactional_session, store_status) for the isolated store DB."""
        self._check_circuit(store_id)
        meta = await self._fetch_store_routing(store_id)
        entry = await self._get_or_create_entry(store_id, meta)
        try:
            async with entry.session_maker() as session:
                async with session.begin():
                    yield session, str(meta["status"])
            self._record_success(store_id)
        except Exception:
            self._record_failure(store_id)
            raise

    async def check_store_db(self, store_id: UUID) -> bool:
        try:
            async with self.store_session(store_id) as (session, _):
                await session.execute(text("SELECT 1"))
            return True
        except Exception:
            return False
```

---

## 2. RFQ & Counter-Offer Workflow (Cross-DB Outbox, Negotiations & Quote-to-Sub-Order)

### A. Platform DB Schema (`spmp_platform`)
- **Cross-DB Delivery**: Creating or updating an RFQ emits an `order_outbox_events` / `rfq_outbox_events` record targeting eligible stores; each store consumes it via `inbound_event_dedup` into a local `store_rfq_inbox` projection so `GET /api/v1/stores/{store_id}/rfqs/inbox` queries only that store's isolated DB.
- **Counter-Offers**: `rfq_quote_negotiations` stores full negotiation history (`BUYER_COUNTER` | `STORE_COUNTER`).
- **Quote Acceptance Aggregate**: Accepting a quote creates a `parent_order` (linked via `rfq_id` and `accepted_quote_id`) + 1 `sub_order_routing_index` row + `order_outbox_events` entry so the store receives an idempotent `store_sub_order` with stock reservation.
- **Security & Abuse Controls**: Attachment keys reference first-party object storage (`rfq_attachments`), never arbitrary user URLs; per-buyer open-RFQ caps (`max 10 OPEN`) and scheduled expiry sweep (`EXPIRED` past `expires_at`) prevent inbox spam and stale acceptances.

```sql
CREATE TABLE rfq_requests (
    rfq_id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    rfq_reference       VARCHAR(32) UNIQUE NOT NULL,
    buyer_user_id       UUID NOT NULL REFERENCES platform_users(user_id),
    buyer_contact_json  JSONB NOT NULL CHECK (jsonb_typeof(buyer_contact_json) = 'object'),
    vehicle_json        JSONB NOT NULL CHECK (jsonb_typeof(vehicle_json) = 'object'),
    part_description    TEXT NOT NULL,
    oem_part_number     VARCHAR(100),
    sku_normalized      VARCHAR(100),
    preferred_condition VARCHAR(24) NOT NULL DEFAULT 'ANY'
                        CHECK (preferred_condition IN ('ANY', 'NEW_OEM', 'AFTERMARKET', 'REFURBISHED', 'USED')),
    quantity_needed     INTEGER NOT NULL DEFAULT 1 CHECK (quantity_needed > 0),
    attachment_keys     JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachment_keys) = 'array'),
    status              VARCHAR(24) NOT NULL DEFAULT 'OPEN'
                        CHECK (status IN ('OPEN', 'QUOTED', 'COUNTERED', 'ACCEPTED', 'EXPIRED', 'CANCELLED')),
    expires_at          TIMESTAMPTZ NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE rfq_store_quotes (
    quote_id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    rfq_id              UUID NOT NULL REFERENCES rfq_requests(rfq_id) ON DELETE CASCADE,
    store_id            UUID NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
    offered_part_id     UUID REFERENCES canonical_parts(part_id),
    condition_grade     VARCHAR(24) NOT NULL
                        CHECK (condition_grade IN ('NEW_OEM', 'AFTERMARKET', 'REFURBISHED', 'USED')),
    unit_price          NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
    delivery_fee        NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0),
    currency_code       CHAR(3) NOT NULL DEFAULT 'YER',
    lead_time_hours     INTEGER NOT NULL DEFAULT 24 CHECK (lead_time_hours > 0),
    notes               TEXT,
    status              VARCHAR(24) NOT NULL DEFAULT 'SUBMITTED'
                        CHECK (status IN ('SUBMITTED', 'COUNTERED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN')),
    submitted_by_user_id UUID NOT NULL REFERENCES platform_users(user_id),
    converted_parent_order_id UUID REFERENCES parent_orders(parent_order_id),
    converted_sub_order_id UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (rfq_id, store_id)
);

CREATE TABLE rfq_quote_negotiations (
    negotiation_id      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    quote_id            UUID NOT NULL REFERENCES rfq_store_quotes(quote_id) ON DELETE CASCADE,
    actor_user_id       UUID NOT NULL REFERENCES platform_users(user_id),
    direction           VARCHAR(20) NOT NULL CHECK (direction IN ('BUYER_COUNTER', 'STORE_COUNTER')),
    proposed_unit_price NUMERIC(14, 2) NOT NULL CHECK (proposed_unit_price >= 0),
    proposed_delivery_fee NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (proposed_delivery_fee >= 0),
    message             TEXT,
    accepted            BOOLEAN,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_rfq_buyer_open ON rfq_requests (buyer_user_id, status);
CREATE INDEX idx_rfq_status_expires ON rfq_requests (status, expires_at);
CREATE INDEX idx_rfq_quotes_store ON rfq_store_quotes (store_id, status);
CREATE INDEX idx_rfq_negotiations_quote ON rfq_quote_negotiations (quote_id, created_at ASC);
```

### B. Store DB Projection (`spmp_store_<slug>.store_rfq_inbox`)
```sql
CREATE TABLE store_rfq_inbox (
    rfq_id              UUID PRIMARY KEY,
    rfq_reference       VARCHAR(32) NOT NULL,
    vehicle_json        JSONB NOT NULL,
    part_description    TEXT NOT NULL,
    oem_part_number     VARCHAR(100),
    preferred_condition VARCHAR(24) NOT NULL,
    quantity_needed     INTEGER NOT NULL,
    status              VARCHAR(24) NOT NULL,
    expires_at          TIMESTAMPTZ NOT NULL,
    synced_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```
- **RFQ Endpoints & Roles**:
  - `POST /api/v1/rfqs` (`BUYER` — enforces max 10 `OPEN` RFQs per buyer)
  - `GET /api/v1/rfqs/{rfq_id}/quotes` (Buyer fan-in view of all store quotes + negotiation history)
  - `GET /api/v1/stores/{store_id}/rfqs/inbox` (`catalog:read` — reads local `store_rfq_inbox`)
  - `POST /api/v1/stores/{store_id}/rfqs/{rfq_id}/quotes` (`STORE_OWNER` / `STORE_MANAGER` — emits quote event to platform)
  - `POST /api/v1/rfqs/{rfq_id}/quotes/{quote_id}/counter` & `POST .../withdraw`
  - `POST /api/v1/rfqs/{rfq_id}/quotes/{quote_id}/accept` (rejects `expires_at <= NOW()`, locks FX rate, creates `parent_order` + 1 `sub_order_routing_index` + `order_outbox_events` entry)

---

## 3. Symmetric/Directional Part Equivalents & Outbox-Driven Bulk CSV Import

### A. Part Equivalents (`spmp_platform.part_equivalents`)
- `OEM_SUPERSESSION` is **directional** (`part_id` supersedes `equivalent_part_id`).
- `AFTERMARKET_DIRECT` and `FUNCTIONAL_EQUIV` are **symmetric** (application service writes both `(A, B)` and `(B, A)` inside one transaction).

```sql
CREATE TABLE part_equivalents (
    part_id             UUID NOT NULL REFERENCES canonical_parts(part_id) ON DELETE CASCADE,
    equivalent_part_id  UUID NOT NULL REFERENCES canonical_parts(part_id) ON DELETE CASCADE,
    equivalence_type    VARCHAR(24) NOT NULL
                        CHECK (equivalence_type IN ('OEM_SUPERSESSION', 'AFTERMARKET_DIRECT', 'FUNCTIONAL_EQUIV')),
    compatibility_note  TEXT,
    verified_by_admin   BOOLEAN NOT NULL DEFAULT FALSE,
    verified_by_user_id UUID REFERENCES platform_users(user_id),
    verified_at         TIMESTAMPTZ,
    PRIMARY KEY (part_id, equivalent_part_id),
    CHECK (part_id <> equivalent_part_id)
);

CREATE INDEX idx_part_equiv_reverse ON part_equivalents (equivalent_part_id);
CREATE INDEX idx_part_equiv_verified ON part_equivalents (equivalence_type, verified_by_admin);
```

### B. Outbox-Driven Bulk CSV Import Staging (`spmp_store_<slug>`)
- **Never** writes directly to `spmp_platform.marketplace_offer_index` inside the store import transaction; instead emits `OFFER_UPSERTED` events to `store_outbox_events` for the async projector.

```sql
CREATE TABLE inventory_import_jobs (
    import_id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    idempotency_key     VARCHAR(128) UNIQUE,
    status              VARCHAR(24) NOT NULL DEFAULT 'PREVIEW_READY'
                        CHECK (status IN ('PREVIEW_READY', 'COMMITTING', 'COMPLETED', 'FAILED')),
    source_filename     VARCHAR(255) NOT NULL,
    row_count           INTEGER NOT NULL DEFAULT 0,
    valid_count         INTEGER NOT NULL DEFAULT 0,
    error_count         INTEGER NOT NULL DEFAULT 0,
    created_by_user_id  UUID NOT NULL,
    committed_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE inventory_import_rows (
    import_row_id       UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    import_id           UUID NOT NULL REFERENCES inventory_import_jobs(import_id) ON DELETE CASCADE,
    row_number          INTEGER NOT NULL,
    raw_sku             VARCHAR(100) NOT NULL,
    resolved_part_id    UUID,
    condition_grade     VARCHAR(24),
    unit_price          NUMERIC(14, 2),
    stock_on_hand       INTEGER,
    bin_location        VARCHAR(64),
    action_type         VARCHAR(16) NOT NULL CHECK (action_type IN ('CREATE', 'UPDATE', 'ERROR')),
    error_message       TEXT
);
```

---

## 4. Job-Tracked Post-Restore Reconciliation (`store_restore_jobs` & Exceptions)

### A. Platform DB Restore Job & Drift Exception Tables (`spmp_platform`)
- **Concurrency Guard**: Acquires `pg_try_advisory_lock(hashtext(store_id::text))` so two operators cannot run concurrent restores on the same store.
- **Source-of-Truth Rule**:
  - `spmp_store_<slug>.store_sub_orders` is authoritative for warehouse fulfillment states (`PACKING_READY`, `IN_DISPATCH`, `DELIVERED`) and stock reservations.
  - `spmp_platform.parent_orders` / `sub_order_routing_index` is authoritative for buyer payment capture/refunds after the backup timestamp. Any sub-order created or paid on the platform *after* `backup.created_at` (missing from the restored Store DB) is recorded in `restore_reconciliation_exceptions` for operator replay or refund.

```sql
CREATE TABLE store_restore_jobs (
    restore_id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    store_id            UUID NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
    backup_id           UUID NOT NULL,
    backup_created_at   TIMESTAMPTZ NOT NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'QUEUED'
                        CHECK (status IN ('QUEUED', 'QUIESCING', 'RESTORING', 'MIGRATING', 'RECONCILING', 'REPROJECTING', 'SUCCEEDED', 'FAILED')),
    outbox_paused       BOOLEAN NOT NULL DEFAULT FALSE,
    error_message       TEXT,
    initiated_by        UUID NOT NULL REFERENCES platform_users(user_id),
    started_at          TIMESTAMPTZ,
    finished_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE restore_reconciliation_exceptions (
    exception_id        UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    restore_id          UUID NOT NULL REFERENCES store_restore_jobs(restore_id) ON DELETE CASCADE,
    store_id            UUID NOT NULL REFERENCES stores(store_id) ON DELETE CASCADE,
    sub_order_id        UUID NOT NULL,
    parent_order_id     UUID NOT NULL,
    drift_type          VARCHAR(40) NOT NULL
                        CHECK (drift_type IN ('MISSING_IN_RESTORED_STORE', 'STATUS_DIVERGED', 'LEDGER_MISMATCH')),
    platform_snapshot   JSONB NOT NULL,
    store_snapshot      JSONB,
    resolution_action   VARCHAR(32)
                        CHECK (resolution_action IN ('REPLAY_TO_STORE', 'REFUND_BUYER', 'ACCEPT_STORE_STATE')),
    resolved_by         UUID REFERENCES platform_users(user_id),
    resolved_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_restore_jobs_store ON store_restore_jobs (store_id, created_at DESC);
CREATE INDEX idx_restore_exceptions_open ON restore_reconciliation_exceptions (store_id, resolved_at) WHERE resolved_at IS NULL;
```
- **Deterministic Restore Sequence**:
  1. Acquire store advisory lock -> insert `store_restore_jobs` (`QUIESCING`).
  2. Set `stores.status = 'READ_ONLY'`, `store_settings.is_write_locked = TRUE`, pause `order_outbox_events` for `target_store_id` (`outbox_paused = TRUE`), and call `router.invalidate(store_id)`.
  3. Restore snapshot (`RESTORING`), then run `alembic_store` forward to `stores.schema_version` (`MIGRATING`).
  4. Compare `sub_order_routing_index` vs. restored `store_sub_orders` (`RECONCILING`): re-project status for matching sub-orders where store state is ahead, and insert `restore_reconciliation_exceptions` for post-backup orders missing in the restored DB.
  5. Emit idempotent synthetic `OFFER_UPSERTED` events (`event_id = uuid5(restore_id, store_part_id)`) to rebuild `marketplace_offer_index` (`REPROJECTING`), unpause outbox, and mark `SUCCEEDED`.

---

## 5. Canonical Frontend Types (`frontend/src/types/spmp.ts`)

Aligned with hardened Doc 01 & Doc 02 (`dbName` omitted from store-facing context, canonical `SyncState`, discriminated `ActionLockState`, and order/checkout response shapes):

```ts
export type ShellId =
  | "landing"
  | "marketplace"
  | "client_portal"
  | "store_workspace"
  | "platform_admin";

export type ConditionGrade = "NEW_OEM" | "AFTERMARKET" | "REFURBISHED" | "USED";

export type SubOrderStatus =
  | "AWAITING_STORE"
  | "STORE_REJECTED"
  | "PACKING_READY"
  | "PARTIALLY_DISPATCHED"
  | "IN_DISPATCH"
  | "DELIVERED"
  | "RETURNED_DISPUTED"
  | "PARTIALLY_CANCELLED"
  | "CANCELLED_REFUNDED"
  | "SETTLED";

export type ParentOrderCompositeStatus =
  | "PENDING_PAYMENT"
  | "PROCESSING"
  | "PARTIALLY_DISPATCHED"
  | "COMPLETED"
  | "PARTIALLY_CANCELLED"
  | "CANCELLED";

export type SyncStateStatus = "synced" | "syncing" | "offline_readonly" | "locked";

export interface WorkspaceSyncState {
  transport: "polling" | "sse";
  status: SyncStateStatus;
  outboxPendingCount: number;
  lastSyncedAt: string | null;
}

export type StorePermission =
  | "catalog:read"
  | "catalog:write"
  | "procurement:read"
  | "procurement:write"
  | "procurement:receive"
  | "dispatch:read"
  | "dispatch:ship"
  | "dispatch:override"
  | "treasury:read"
  | "treasury:post"
  | "rbac:manage"
  | "backup:manage";

export type LockKind = "PERMISSION" | "STORE_LOCKED" | "FISCAL_PERIOD";

export type ActionLockState =
  | { locked: false }
  | {
      locked: true;
      kind: LockKind;
      reason: string;
      requiredAction: string;
    };

export interface StoreWorkspaceContext {
  storeId: string;
  storeSlug: string;
  storeName: string;
  baseCurrencyCode: string;
  schemaVersion: string;
  supportedCapabilities: string[];
  permissions: StorePermission[];
  isWriteLocked: boolean;
  lockReason?: string | null;
  lockedAt?: string | null;
  lockedBy?: string | null;
  activePeriodCode: string;
  closedPeriodCodes: string[];
  syncState: WorkspaceSyncState;
}

export interface AdminStoreFleetItem {
  storeId: string;
  slug: string;
  displayName: string;
  dbName: string;
  dbHost: string;
  provisioningState: "PROVISIONING" | "MIGRATING" | "READY" | "FAILED";
  status: "PENDING" | "ACTIVE" | "READ_ONLY" | "SUSPENDED";
  schemaVersion: string;
  currencyCode: string;
}

export interface SubOrderRoutingSummary {
  subOrderId: string;
  storeId: string;
  storeName: string;
  status: SubOrderStatus;
  trackingCode: string | null;
  currencyCode: string;
  subtotal: number;
  deliveryFee: number;
  refundedAmount: number;
}

export interface ParentOrderResponse {
  parentOrderId: string;
  orderReference: string;
  compositeStatus: ParentOrderCompositeStatus;
  paymentStatus: string;
  currencyCode: string;
  baseCurrencyCode: string;
  fxRateToBase: number;
  fxRateCapturedAt: string;
  grandTotal: number;
  subOrders: SubOrderRoutingSummary[];
}
```
