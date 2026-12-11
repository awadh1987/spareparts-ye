import { useEffect, useState } from "react";

/**
 * Single source of truth for the browser-side auth token.
 *
 * Tokens are mirrored into both localStorage (survives new tabs / restarts until
 * explicit logout) and sessionStorage (legacy readers). Legacy keys are still read
 * so sessions created before this module existed keep working.
 */
const PRIMARY_KEY = "spmp_api_key";
const BEARER_KEY = "spmp_bearer_token";
const KIND_KEY = "spmp_auth_kind";
const LEGACY_KEYS = ["spmp_workspace_token", "spye_api_key"];
const ALL_TOKEN_KEYS = [BEARER_KEY, PRIMARY_KEY, ...LEGACY_KEYS];
const AUTH_EVENT = "spmp-auth-changed";

/** "session" = password login (platform session); "api" = static API / workspace token. */
export type AuthTokenKind = "session" | "api";

const safe = <T,>(fn: () => T, fallback: T): T => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};

export function getAuthToken(): string {
  if (typeof window === "undefined") return "";
  for (const store of [window.localStorage, window.sessionStorage]) {
    for (const key of ALL_TOKEN_KEYS) {
      const value = safe(() => store.getItem(key), null);
      if (value && value.trim()) {
        if (store === window.localStorage) {
          // Keep the legacy sessionStorage mirror in sync for older readers.
          safe(() => window.sessionStorage.setItem(PRIMARY_KEY, value), undefined);
        }
        return value.trim();
      }
    }
  }
  return "";
}

export function getAuthTokenKind(): AuthTokenKind {
  if (typeof window === "undefined") return "session";
  const kind =
    safe(() => window.localStorage.getItem(KIND_KEY), null) ||
    safe(() => window.sessionStorage.getItem(KIND_KEY), null);
  return kind === "api" ? "api" : "session";
}

function notify() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_EVENT));
}

export function setAuthToken(token: string, kind: AuthTokenKind = "session"): void {
  if (typeof window === "undefined") return;
  const value = token.trim();
  if (!value) return;
  for (const store of [window.sessionStorage, window.localStorage]) {
    for (const key of LEGACY_KEYS) safe(() => store.removeItem(key), undefined);
    safe(() => store.setItem(PRIMARY_KEY, value), undefined);
    safe(() => store.setItem(KIND_KEY, kind), undefined);
    if (kind === "session") safe(() => store.setItem(BEARER_KEY, value), undefined);
    else safe(() => store.removeItem(BEARER_KEY), undefined);
  }
  notify();
}

export function clearAuthToken(): void {
  if (typeof window === "undefined") return;
  for (const store of [window.sessionStorage, window.localStorage]) {
    for (const key of [...ALL_TOKEN_KEYS, KIND_KEY]) safe(() => store.removeItem(key), undefined);
  }
  notify();
}

export function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}`, "X-API-Key": token } : {};
}

/** Subscribes to token changes in this tab (custom event) and other tabs (storage event). */
export function subscribeAuthToken(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || ALL_TOKEN_KEYS.includes(event.key) || event.key === KIND_KEY) {
      if (event.key && event.newValue === null && event.storageArea === window.localStorage) {
        // Explicit logout in another tab: drop this tab's mirrored copy too.
        for (const key of [...ALL_TOKEN_KEYS, KIND_KEY]) safe(() => window.sessionStorage.removeItem(key), undefined);
      }
      listener();
    }
  };
  window.addEventListener(AUTH_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(AUTH_EVENT, listener);
    window.removeEventListener("storage", onStorage);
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
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
    return token;
  } catch {
    return "";
  }
}
