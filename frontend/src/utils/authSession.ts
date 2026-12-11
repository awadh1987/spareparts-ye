import { useEffect, useState } from "react";

/**
 * In-memory browser auth token store.
 *
 * Keeps session Bearer tokens and static workspace tokens strictly in JavaScript
 * memory rather than persisting sensitive credentials to Web Storage.
 */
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
  notify();
}

export function clearAuthToken(): void {
  memoryToken = "";
  memoryKind = "session";
  scrubLegacyWebStorage();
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
