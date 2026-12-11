export interface LocalOutboxMutation {
  id: string;
  operationType: string;
  module: string;
  storeSlug: string;
  summaryAr: string;
  summaryEn: string;
  payload: Record<string, unknown>;
  createdAt: string;
  syncStatus: "queued" | "synced" | "failed";
  syncedAt?: string;
  vectorClock?: number;
}

export interface LocalDbTelemetry {
  dbName: string;
  schemaVersion: number;
  isBrowserOnline: boolean;
  simulatedOffline: boolean;
  effectiveOnline: boolean;
  isSyncing: boolean;
  queuedCount: number;
  syncedCount: number;
  snapshotBytes: number;
  lastSnapshotAt: string | null;
  lastServerSyncAt: string | null;
  serverVectorClock: number;
  deviceId: string;
  outbox: LocalOutboxMutation[];
}

const DB_NAME = "spmp_enterprise_local_db_v1";
const DB_VERSION = 1;
const STORE_SNAPSHOTS = "snapshots";
const STORE_OUTBOX = "sync_outbox";
const STORE_META = "local_meta";

const SIM_OFFLINE_KEY = "spmp_simulated_offline_v1";
const DEVICE_ID_KEY = "spmp_standalone_device_id_v1";

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const created = `SPMP-NODE-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    localStorage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    return "SPMP-NODE-LOCAL";
  }
}

function openLocalIndexedDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          db.createObjectStore(STORE_SNAPSHOTS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveSnapshotToIndexedDb(stateSnapshot: unknown): Promise<{
  bytes: number;
  savedAt: string;
}> {
  const savedAt = new Date().toISOString();
  const serialized = JSON.stringify(stateSnapshot);
  const bytes = new Blob([serialized]).size;
  const db = await openLocalIndexedDb();
  if (!db) return { bytes, savedAt };
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_SNAPSHOTS, STORE_META], "readwrite");
      tx.objectStore(STORE_SNAPSHOTS).put({
        id: "primary_workspace_state",
        savedAt,
        bytes,
        data: serialized,
      });
      tx.objectStore(STORE_META).put({
        key: "last_snapshot",
        savedAt,
        bytes,
      });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
  return { bytes, savedAt };
}

export async function loadSnapshotFromIndexedDb<T>(): Promise<T | null> {
  const db = await openLocalIndexedDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_SNAPSHOTS, "readonly");
      const req = tx.objectStore(STORE_SNAPSHOTS).get("primary_workspace_state");
      req.onsuccess = () => {
        db.close();
        const raw = req.result?.data;
        if (typeof raw === "string") {
          try {
            resolve(JSON.parse(raw) as T);
            return;
          } catch {
            resolve(null);
            return;
          }
        }
        resolve(null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function enqueueOfflineOutboxMutation(
  entry: Omit<LocalOutboxMutation, "id" | "createdAt" | "syncStatus">
): Promise<LocalOutboxMutation> {
  const mutation: LocalOutboxMutation = {
    ...entry,
    id: `outbox-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    syncStatus: "queued",
  };
  const db = await openLocalIndexedDb();
  if (!db) return mutation;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_OUTBOX, "readwrite");
      tx.objectStore(STORE_OUTBOX).put(mutation);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
  return mutation;
}

export async function listOfflineOutboxMutations(): Promise<LocalOutboxMutation[]> {
  const db = await openLocalIndexedDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_OUTBOX, "readonly");
      const req = tx.objectStore(STORE_OUTBOX).getAll();
      req.onsuccess = () => {
        db.close();
        const rows = Array.isArray(req.result) ? (req.result as LocalOutboxMutation[]) : [];
        rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        resolve(rows);
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function clearSyncedOutboxHistory(): Promise<void> {
  const all = await listOfflineOutboxMutations();
  const db = await openLocalIndexedDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_OUTBOX, "readwrite");
      const store = tx.objectStore(STORE_OUTBOX);
      for (const item of all) {
        if (item.syncStatus === "synced") {
          store.delete(item.id);
        }
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function flushOfflineOutboxToServer(): Promise<{
  ok: boolean;
  flushedCount: number;
  vectorClock: number;
  syncedAt: string | null;
}> {
  const all = await listOfflineOutboxMutations();
  const queued = all.filter((m) => m.syncStatus !== "synced");
  const deviceId = getOrCreateDeviceId();

  try {
    const res = await fetch("/api/v1/sync/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId,
        mutations: queued,
      }),
    });
    if (!res.ok) {
      return { ok: false, flushedCount: 0, vectorClock: 0, syncedAt: null };
    }
    const data = await res.json();
    const ackSet = new Set<string>(Array.isArray(data.acknowledgedIds) ? data.acknowledgedIds : []);
    const syncedAt = String(data.syncedAt || new Date().toISOString());
    const vectorClock = Number(data.vectorClock || 1);

    if (ackSet.size > 0) {
      const db = await openLocalIndexedDb();
      if (db) {
        await new Promise<void>((resolve) => {
          try {
            const tx = db.transaction([STORE_OUTBOX, STORE_META], "readwrite");
            const store = tx.objectStore(STORE_OUTBOX);
            for (const item of queued) {
              if (ackSet.has(item.id)) {
                store.put({
                  ...item,
                  syncStatus: "synced",
                  syncedAt,
                  vectorClock,
                });
              }
            }
            tx.objectStore(STORE_META).put({
              key: "last_server_sync",
              syncedAt,
              vectorClock,
            });
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => {
              db.close();
              resolve();
            };
          } catch {
            db.close();
            resolve();
          }
        });
      }
    }

    return {
      ok: true,
      flushedCount: ackSet.size,
      vectorClock,
      syncedAt,
    };
  } catch {
    return { ok: false, flushedCount: 0, vectorClock: 0, syncedAt: null };
  }
}

export function getInitialSimulatedOffline(): boolean {
  try {
    return localStorage.getItem(SIM_OFFLINE_KEY) === "1";
  } catch {
    return false;
  }
}

export function persistSimulatedOffline(val: boolean): void {
  try {
    localStorage.setItem(SIM_OFFLINE_KEY, val ? "1" : "0");
  } catch {
    // ignore
  }
}

export function getStandaloneDeviceId(): string {
  return getOrCreateDeviceId();
}

/** The real, published Android build (kept in sync with app/static/downloads/). */
export const ANDROID_APK = {
  url: "/static/downloads/SPMP-Mobile-spareparts-ye.apk",
  filename: "SPMP-Mobile-spareparts-ye.apk",
  sha256: "0716669623bfb401f7d1ef9ba5be900ae98284897430f142492859d233ccb725",
  sizeBytes: 8_944_360,
  signing: "release",
} as const;

export function formatApkSize(bytes: number = ANDROID_APK.sizeBytes): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB (${bytes.toLocaleString("en-US")} bytes)`;
}

/** Downloads the real APK directly from the server (no generated manifest). */
/** The real, published Windows installer (kept in sync with app/static/downloads/). */
export const WINDOWS_EXE = {
  url: "/static/downloads/SPMP-Setup-Win64.exe",
  filename: "SPMP-Setup-Win64.exe",
  sha256: "a8ea127809e09508e2684567317d5ee07b7d06c5a1ce44409a638c7f419eb87c",
  sizeBytes: 7_207_159,
  arch: "x64",
} as const;

export function formatWindowsExeSize(bytes: number = WINDOWS_EXE.sizeBytes): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB (${bytes.toLocaleString("en-US")} bytes)`;
}

/** Downloads the real Windows installer directly from the server (no generated manifest). */
export function downloadWindowsExe(): void {
  const a = document.createElement("a");
  a.href = WINDOWS_EXE.url;
  a.download = WINDOWS_EXE.filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function downloadAndroidApk(): void {
  const a = document.createElement("a");
  a.href = ANDROID_APK.url;
  a.download = ANDROID_APK.filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function downloadNativePackageBundle(
  target: "windows_exe" | "android_apk" | "local_db_dump",
  context: {
    storeSlug?: string;
    storeName?: string;
    stateSnapshot?: unknown;
  } = {}
): void {
  if (target === "android_apk") {
    downloadAndroidApk();
    return;
  }
  const ts = new Date().toISOString();
  const slug = context.storeSlug || "spareparts-ye";

  let filename = "";
  let content = "";
  let mime = "application/json;charset=utf-8";

  if (target === "windows_exe") {
    downloadWindowsExe();
    return;
  }

  if (target === ("windows_exe_spec" as string)) {
    filename = `SPMP-Desktop-LAN-Win64-${slug}-Architecture.json`;
    content = JSON.stringify(
      {
        package: "SPMP Enterprise Windows Desktop & LAN Node (.exe)",
        version: "2.5.0-win64",
        generatedAt: ts,
        targetTenant: slug,
        runtimeArchitecture: {
          shell: "Tauri v2 / WebView2 Standalone Native Binary (.exe)",
          embeddedDatabase: "SQLite 3.46 WAL Mode + Browser IndexedDB Mirror (spmp_enterprise_local_db_v1)",
          lanServerTopology: {
            mode: "Master Counter + Local LAN Cashiers / Warehouse Terminals",
            bindHost: "0.0.0.0:3000",
            discoveryProtocol: "mDNS (_spmp-erp._tcp.local) + Static LAN IP",
            offlineCapability: "100% Full Read/Write Offline (Catalog, 4-Bucket Stock, POS Invoices, COA-6 Journals, Drafts & Approvals)",
          },
          cloudSyncEngine: {
            endpoint: "https://spareparts-ye.online/api/v1/sync/batch",
            conflictStrategy: "Vector-Clock Outbox + Maker-Checker Governance Reconciliation",
            licenseVerification: "Offline Ed25519 Signed Tenant Certificate",
          },
        },
        tauriConfigTemplate: {
          productName: "SPMP Enterprise ERP",
          version: "2.5.0",
          identifier: `online.sparepartsye.${slug.replace(/[^a-z0-9]/g, "")}`,
          build: { frontendDist: "../dist" },
          app: {
            windows: [
              {
                title: `SPMP Enterprise ERP — ${context.storeName || slug}`,
                width: 1440,
                height: 900,
                resizable: true,
              },
            ],
          },
        },
      },
      null,
      2
    );
  } else {
    filename = `spmp-local-db-${slug}-${ts.slice(0, 10)}.spmpdb.json`;
    content = JSON.stringify(
      {
        engine: DB_NAME,
        exportedAt: ts,
        deviceId: getOrCreateDeviceId(),
        storeSlug: slug,
        snapshot: context.stateSnapshot || {},
      },
      null,
      2
    );
  }

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
