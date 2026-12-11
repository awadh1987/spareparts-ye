/**
 * Platform-Wide Concurrency, Single-Flight & Idempotency Engine
 *
 * Handles two core operational guarantees across the platform and all stores:
 * 1. Double-Click / Duplicate-Submit Prevention:
 *    - Synchronous single-flight action locks (`acquireSingleFlightLock`) block rapid double-clicks
 *      on buttons and forms from creating duplicate orders, RFQs, stock movements, or ledger posts.
 *    - Deterministic `X-Idempotency-Key` headers ensure network retries or rapid clicks are replayed
 *      safely by the backend rather than executed twice.
 * 2. High-Concurrency Client Coalescing (1,000+ Concurrent Users):
 *    - Identical concurrent `GET` requests are coalesced in-flight so multiple widgets mounting
 *      together share a single network round-trip.
 */

const activeSingleFlightLocks = new Map<string, number>();
const inFlightGetPromises = new Map<string, Promise<Response>>();

export interface ClientConcurrencyStats {
  blockedDuplicateClicks: number;
  coalescedGetRequests: number;
  idempotentMutationsSent: number;
  lastBlockedAction?: string;
  lastBlockedAt?: number;
}

const stats: ClientConcurrencyStats = {
  blockedDuplicateClicks: 0,
  coalescedGetRequests: 0,
  idempotentMutationsSent: 0,
};

const listeners = new Set<() => void>();

function emitStatsUpdate() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function getClientConcurrencyStats(): ClientConcurrencyStats {
  return { ...stats };
}

export function subscribeClientConcurrencyStats(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordBlockedDuplicateClick(actionLabel?: string): void {
  stats.blockedDuplicateClicks += 1;
  stats.lastBlockedAction = actionLabel;
  stats.lastBlockedAt = Date.now();
  emitStatsUpdate();
}

function pruneExpiredLocks(now: number): void {
  if (activeSingleFlightLocks.size < 250) return;
  for (const [key, expiresAt] of activeSingleFlightLocks.entries()) {
    if (expiresAt <= now) {
      activeSingleFlightLocks.delete(key);
    }
  }
}

/**
 * Synchronously acquires a short-lived lock for a user mutation or navigation action.
 * Returns `true` if the caller acquired the lock and should proceed, or `false` if an identical
 * action is already in flight / within its double-click guard window.
 */
export function acquireSingleFlightLock(actionKey: string, cooldownMs = 750): boolean {
  const now = Date.now();
  pruneExpiredLocks(now);
  const expiresAt = activeSingleFlightLocks.get(actionKey);
  if (expiresAt !== undefined && expiresAt > now) {
    recordBlockedDuplicateClick(actionKey);
    return false;
  }
  activeSingleFlightLocks.set(actionKey, now + Math.max(150, cooldownMs));
  return true;
}

export function releaseSingleFlightLock(actionKey: string, delayMs = 0): void {
  if (delayMs > 0) {
    activeSingleFlightLocks.set(actionKey, Date.now() + delayMs);
    return;
  }
  activeSingleFlightLocks.delete(actionKey);
}

/**
 * Wraps an async handler so rapid double-clicks while the Promise is pending are ignored.
 */
export async function runSingleFlightAsync<T>(
  actionKey: string,
  task: () => Promise<T>,
  minHoldMs = 450
): Promise<{ executed: true; result: T } | { executed: false }> {
  if (!acquireSingleFlightLock(actionKey, 15_000)) {
    return { executed: false };
  }
  const startedAt = Date.now();
  try {
    const result = await task();
    const elapsed = Date.now() - startedAt;
    const remaining = minHoldMs - elapsed;
    if (remaining > 0) {
      activeSingleFlightLocks.set(actionKey, Date.now() + remaining);
    } else {
      releaseSingleFlightLock(actionKey);
    }
    return { executed: true, result };
  } catch (err) {
    releaseSingleFlightLock(actionKey);
    throw err;
  }
}

/**
 * Fast deterministic FNV-1a 32-bit hash for generating reproducible Idempotency-Keys
 * across a short double-click time bucket (3 seconds).
 */
export function fastFingerprintHash(input: string): string {
  let h1 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h1 ^= input.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0");
}

/**
 * Generates a deterministic idempotency key for mutating requests within a 3-second double-click window.
 * Two identical clicks within 3 seconds produce the exact same key so the backend replays the first response.
 */
export function buildMutationIdempotencyKey(
  method: string,
  path: string,
  payload: unknown,
  storeSlug?: string,
  bucketMs = 3000
): string {
  const timeBucket = Math.floor(Date.now() / Math.max(1000, bucketMs));
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload ?? {});
  const hashA = fastFingerprintHash(`${method.toUpperCase()}|${path}|${storeSlug || "global"}|${serialized}`);
  const hashB = fastFingerprintHash(`${serialized.length}|${timeBucket}|${hashA}`);
  stats.idempotentMutationsSent += 1;
  return `spmp-idem-${timeBucket}-${hashA}${hashB}`;
}

/**
 * Coalesces identical concurrent GET requests in-flight so simultaneous renders share 1 fetch.
 */
export async function coalescedGetFetch(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const authSig = fastFingerprintHash(headers.Authorization || headers["X-API-Key"] || "anon");
  const key = `${url}::${headers["X-Tenant-Slug"] || ""}::${authSig}`;
  const existing = inFlightGetPromises.get(key);
  if (existing) {
    stats.coalescedGetRequests += 1;
    const res = await existing;
    return res.clone();
  }
  const promise = fetch(url, { headers }).finally(() => {
    inFlightGetPromises.delete(key);
  });
  inFlightGetPromises.set(key, promise);
  const res = await promise;
  return res.clone();
}
