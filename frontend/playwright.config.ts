/// <reference types="node" />

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseURL = (process.env.SPMP_E2E_BASE_URL || "http://127.0.0.1:8099").trim();

if (/(:8010|spareparts-ye\.online)/i.test(baseURL)) {
  throw new Error(
    `Refusing to run Playwright E2E against live production target: ${baseURL}. Set SPMP_E2E_BASE_URL to an isolated test server.`
  );
}

const localBrowsersPath = path.resolve(__dirname, ".playwright-browsers");
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(localBrowsersPath)) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = localBrowsersPath;
}

const localPwLibsDir = path.resolve(__dirname, ".pw-libs/usr/lib/x86_64-linux-gnu");
const launchEnv: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) {
  if (typeof v === "string") launchEnv[k] = v;
}
if (fs.existsSync(localPwLibsDir)) {
  const mergedLd = process.env.LD_LIBRARY_PATH
    ? `${localPwLibsDir}:${process.env.LD_LIBRARY_PATH}`
    : localPwLibsDir;
  process.env.LD_LIBRARY_PATH = mergedLd;
  launchEnv.LD_LIBRARY_PATH = mergedLd;
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [["list"]],
  use: {
    baseURL,
    headless: true,
    trace: "off",
    screenshot: "only-on-failure",
    launchOptions: {
      env: launchEnv,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    },
  },
  projects: [
    {
      name: "desktop-chromium",
      use: {
        viewport: { width: 1280, height: 800 },
      },
    },
    {
      name: "mobile-chromium",
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
});
