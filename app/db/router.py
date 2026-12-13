from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.engine import URL
from sqlalchemy.exc import DataError, IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)


class StoreUnavailableError(RuntimeError):
    """The store is not routable or its connection circuit is open."""


_DOMAIN_SQLSTATE_EXACT = {"55000", "55P03", "P0001", "40001", "40P01"}
_DOMAIN_EXC_NAMES = {
    "CheckViolationError",
    "UniqueViolationError",
    "ForeignKeyViolationError",
    "NotNullViolationError",
    "ExclusionViolationError",
    "RaiseError",
}


def is_domain_sql_rejection(exc: BaseException) -> bool:
    """Return True when exc is a constraint/trigger/business-rule rejection rather than a DB outage."""
    if isinstance(exc, (IntegrityError, DataError)):
        return True
    orig = getattr(exc, "orig", None)
    sqlstate = (
        getattr(orig, "sqlstate", None)
        or getattr(orig, "pgcode", None)
        or getattr(exc, "sqlstate", None)
    )
    if isinstance(sqlstate, str) and (
        sqlstate.startswith(("22", "23")) or sqlstate in _DOMAIN_SQLSTATE_EXACT
    ):
        return True
    if orig is not None and orig.__class__.__name__ in _DOMAIN_EXC_NAMES:
        return True
    return False


@dataclass(slots=True)
class _PoolEntry:
    engine: AsyncEngine
    session_maker: async_sessionmaker[AsyncSession]
    secret_ref: str
    created_at: float


@dataclass(slots=True)
class _CircuitState:
    consecutive_failures: int = 0
    opened_until: float = 0.0


SecretResolver = Callable[[str], Awaitable[str]]


class StoreConnectionRouter:
    """Coroutine-safe, bounded LRU router for isolated PostgreSQL store databases.

    `db_secret_ref` is always resolved by the injected provider. Passwords and full
    connection URLs are deliberately not included in exceptions or log messages.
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
        connect_timeout_seconds: int = 5,
        statement_timeout_ms: int = 15_000,
        engine_ttl_seconds: float = 900.0,
        circuit_failure_threshold: int = 3,
        circuit_cooldown_seconds: float = 30.0,
    ) -> None:
        if max_pools < 1 or pool_size < 1 or max_overflow < 0:
            raise ValueError("Pool limits must be positive (max_overflow may be zero)")
        if statement_timeout_ms < 1 or connect_timeout_seconds < 1:
            raise ValueError("Connection and statement timeouts must be positive")
        if engine_ttl_seconds <= 0 or circuit_failure_threshold < 1:
            raise ValueError("TTL and circuit failure threshold must be positive")
        if circuit_cooldown_seconds <= 0:
            raise ValueError("Circuit cooldown must be positive")

        self._platform_session_factory = platform_session_factory
        self._secret_resolver = secret_resolver
        self._db_user = db_user
        self._max_pools = max_pools
        self._pool_size = pool_size
        self._max_overflow = max_overflow
        self._pool_timeout = pool_timeout
        self._connect_timeout_seconds = connect_timeout_seconds
        self._statement_timeout_ms = statement_timeout_ms
        self._engine_ttl_seconds = engine_ttl_seconds
        self._circuit_failure_threshold = circuit_failure_threshold
        self._circuit_cooldown_seconds = circuit_cooldown_seconds
        self._lock = asyncio.Lock()
        self._pools: OrderedDict[UUID, _PoolEntry] = OrderedDict()
        self._circuits: dict[UUID, _CircuitState] = {}

    def _check_circuit(self, store_id: UUID) -> None:
        circuit = self._circuits.get(store_id)
        if circuit and circuit.opened_until > time.monotonic():
            raise StoreUnavailableError("Store database connection circuit is open")

    def _record_success(self, store_id: UUID) -> None:
        self._circuits.pop(store_id, None)

    def _record_failure(self, store_id: UUID) -> None:
        circuit = self._circuits.setdefault(store_id, _CircuitState())
        circuit.consecutive_failures += 1
        if circuit.consecutive_failures >= self._circuit_failure_threshold:
            circuit.opened_until = time.monotonic() + self._circuit_cooldown_seconds

    async def _fetch_store_routing(self, store_id: UUID) -> dict[str, object]:
        async with self._platform_session_factory() as session:
            row = (
                await session.execute(
                    text(
                        """
                        SELECT slug, status, provisioning_state, db_name, db_host, db_port, db_secret_ref
                        FROM stores WHERE store_id = :store_id
                        """
                    ),
                    {"store_id": str(store_id)},
                )
            ).mappings().first()

        if not row:
            raise LookupError("Unknown store")
        if row["db_name"] != f"spmp_store_{row['slug']}":
            raise StoreUnavailableError("Store database routing metadata is invalid")
        if row["provisioning_state"] != "READY":
            raise StoreUnavailableError("Store database is not ready")
        if row["status"] not in ("ACTIVE", "READ_ONLY"):
            raise StoreUnavailableError("Store is not routable")
        return dict(row)

    async def _get_or_create_entry(self, store_id: UUID, meta: dict[str, object]) -> _PoolEntry:
        now = time.monotonic()
        secret_ref = str(meta["db_secret_ref"])
        dispose_after_unlock: list[AsyncEngine] = []

        async with self._lock:
            current = self._pools.get(store_id)
            if current is not None:
                expired = now - current.created_at >= self._engine_ttl_seconds
                rotated = current.secret_ref != secret_ref
                if not expired and not rotated:
                    self._pools.move_to_end(store_id, last=True)
                    entry = current
                else:
                    entry = None
            else:
                entry = None

            if entry is None:
                # Secret resolution is serialized with pool creation so parallel first
                # requests cannot create duplicate engines for the same store.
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
                        "timeout": self._connect_timeout_seconds,
                        "command_timeout": max(1, self._statement_timeout_ms // 1000),
                        "server_settings": {"statement_timeout": str(self._statement_timeout_ms)},
                    },
                )
                # Mutate the LRU only after credential resolution and engine creation
                # succeed; failed rotation leaves the old entry available for retry.
                if current is not None:
                    self._pools.pop(store_id, None)
                    dispose_after_unlock.append(current.engine)
                while len(self._pools) >= self._max_pools:
                    _, oldest = self._pools.popitem(last=False)
                    dispose_after_unlock.append(oldest.engine)
                entry = _PoolEntry(
                    engine=engine,
                    session_maker=async_sessionmaker(engine, expire_on_commit=False),
                    secret_ref=secret_ref,
                    created_at=now,
                )
                self._pools[store_id] = entry

        for stale_engine in dispose_after_unlock:
            await stale_engine.dispose()
        return entry

    async def invalidate(self, store_id: UUID) -> None:
        """Dispose a cached engine after restore, routing change, or secret rotation."""
        async with self._lock:
            entry = self._pools.pop(store_id, None)
            self._circuits.pop(store_id, None)
        if entry:
            await entry.engine.dispose()

    async def close_all(self) -> None:
        async with self._lock:
            entries = list(self._pools.values())
            self._pools.clear()
            self._circuits.clear()
        for entry in entries:
            await entry.engine.dispose()

    @asynccontextmanager
    async def store_session(self, store_id: UUID) -> AsyncIterator[tuple[AsyncSession, str]]:
        self._check_circuit(store_id)
        meta = await self._fetch_store_routing(store_id)
        try:
            entry = await self._get_or_create_entry(store_id, meta)
            async with entry.session_maker() as session:
                async with session.begin():
                    yield session, str(meta["status"])
            self._record_success(store_id)
        except (SQLAlchemyError, TimeoutError, OSError) as exc:
            if is_domain_sql_rejection(exc):
                raise
            self._record_failure(store_id)
            sqlstate = getattr(getattr(exc, "orig", None), "sqlstate", None)
            raise StoreUnavailableError(
                f"Store database request failed ({type(exc).__name__}, sqlstate={sqlstate})"
            ) from None

    async def check_store_db(self, store_id: UUID) -> bool:
        try:
            async with self.store_session(store_id) as (session, _):
                await session.execute(text("SELECT 1"))
            return True
        except (StoreUnavailableError, LookupError, SQLAlchemyError, TimeoutError, OSError):
            return False

    async def pool_store_ids(self) -> tuple[UUID, ...]:
        """Return cached store IDs in LRU-to-MRU order (diagnostics/tests)."""
        async with self._lock:
            return tuple(self._pools.keys())
