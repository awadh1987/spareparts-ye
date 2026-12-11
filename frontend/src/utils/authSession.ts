import { useEffect, useState } from "react";

/**
 * Browser auth token store.
 *
 * - Password-login *session* tokens (revocable, 7-day, server-side) are mirrored to `sessionStorage`
 *   (tab-scoped, cleared when the tab closes) so reloads and `?tab=` navigation keep the login.
 * - Static API / workspace tokens (`kind === "api"`) are high-privilege and not revocable, so they
 *   stay strictly in JavaScript memory and are never written to Web Storage.
 */
const SESSION_TOKEN_KEY = "spmp_session_token_v1";
const LEGACY_STORAGE_KEYS = [
  "spmp_bearer_token",
  "spmp_api_key",
  "spmp_auth_kind",
  "spmp_workspace_token",
  "spye_api_key",
];
const AUTH_EVENT = "spmp-auth-changed";

/** "session" = password login (platform session); "api" = static API / workspace token. */
export type AuthTokenKind = "session" | "api";

let memoryToken = "";
let memoryKind: AuthTokenKind = "session";
let scrubbedLegacyStorage = false;

function scrubLegacyWebStorage(): void {
  if (typeof window === "undefined") return;
  for (const store of [window.sessionStorage, window.localStorage]) {
    try {
      for (const key of LEGACY_STORAGE_KEYS) {
        store.removeItem(key);
      }
    } catch {
      // Ignore storage access restrictions in sandboxed frames
    }
  }
}

function ensureCleanStorage(): void {
  if (!scrubbedLegacyStorage) {
    scrubbedLegacyStorage = true;
    scrubLegacyWebStorage();
    // Rehydrate a persisted password-login session after a reload.
    if (typeof window !== "undefined" && !memoryToken) {
      try {
        const saved = window.sessionStorage.getItem(SESSION_TOKEN_KEY);
        if (saved) {
          memoryToken = saved;
          memoryKind = "session";
        }
      } catch {
        // storage unavailable: stay memory-only
      }
    }
  }
}

function persistSessionToken(value: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value) window.sessionStorage.setItem(SESSION_TOKEN_KEY, value);
    else window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // ignore storage restrictions
  }
}

export function getAuthToken(): string {
  ensureCleanStorage();
  return memoryToken;
}

export function getAuthTokenKind(): AuthTokenKind {
  ensureCleanStorage();
  return memoryKind;
}

function notify(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(AUTH_EVENT));
  }
}

export function setAuthToken(token: string, kind: AuthTokenKind = "session"): void {
  ensureCleanStorage();
  const value = token.trim();
  if (!value) return;
  memoryToken = value;
  memoryKind = kind;
  persistSessionToken(kind === "session" ? value : null);
  notify();
}

export function clearAuthToken(): void {
  memoryToken = "";
  memoryKind = "session";
  scrubLegacyWebStorage();
  persistSessionToken(null);
  notify();
}

export function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}`, "X-API-Key": token } : {};
}

export function subscribeAuthToken(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(AUTH_EVENT, listener);
  return () => {
    window.removeEventListener(AUTH_EVENT, listener);
  };
}

export function useAuthToken(): string {
  const [token, setToken] = useState<string>(() => getAuthToken());
  useEffect(() => subscribeAuthToken(() => setToken(getAuthToken())), []);
  return token;
}

/** Reads and strips `?reset_token=` from the URL so it is not left in history. */
export function consumeResetTokenFromUrl(): string {
  if (typeof window === "undefined") return "";
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get("reset_token") || "";
    if (token) {
      url.searchParams.delete("reset_token");
      window.history.replaceState(
        window.history.state,
        "",
        `${url.pathname}${url.search}${url.hash}`
      );
    }
    return token;
  } catch {
    return "";
  }
}
