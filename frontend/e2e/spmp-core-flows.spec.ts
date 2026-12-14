import { expect, test, type Page } from "@playwright/test";

interface PageGuards {
  assertClean: () => void;
  badMountResponses: string[];
  mountConsoleErrors: string[];
  stopMountCapture: () => void;
}

function attachPageGuards(page: Page): PageGuards {
  const pageErrors: string[] = [];
  const server500s: string[] = [];
  const reactHookErrors: string[] = [];
  const badMountResponses: string[] = [];
  const mountConsoleErrors: string[] = [];
  let capturingMount = true;

  page.on("pageerror", (err) => {
    pageErrors.push(String(err?.stack || err));
  });

  page.on("response", (res) => {
    const status = res.status();
    if (status >= 500) {
      server500s.push(`${status} ${res.request().method()} ${res.url()}`);
    }
    if (capturingMount && (status === 401 || status === 422)) {
      badMountResponses.push(`${status} ${res.request().method()} ${res.url()}`);
    }
  });

  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/#310|Invalid hook call|Rendered more hooks|Rendered fewer hooks/i.test(text)) {
      reactHookErrors.push(text);
    }
    if (capturingMount) {
      mountConsoleErrors.push(text);
    }
  });

  return {
    badMountResponses,
    mountConsoleErrors,
    stopMountCapture: () => {
      capturingMount = false;
    },
    assertClean: () => {
      expect(pageErrors, "Uncaught pageerror exceptions").toEqual([]);
      expect(server500s, "HTTP 5xx server responses").toEqual([]);
      expect(reactHookErrors, "React hook runtime errors").toEqual([]);
    },
  };
}

async function clickWorkspaceNavItem(page: Page, labelPattern: RegExp): Promise<void> {
  const targetBtn = page.getByRole("button", { name: labelPattern }).first();
  if (!(await targetBtn.isVisible().catch(() => false))) {
    const toggleBtn = page
      .locator('header button[aria-label*="القائمة الجانبية"], header button[aria-label*="Navigation Menu"]')
      .first();
    await expect(toggleBtn).toBeVisible();
    await toggleBtn.click();
  }
  await expect(targetBtn).toBeVisible({ timeout: 10_000 });
  await targetBtn.click();
  // Move cursor away from HoverRevealSidebar on desktop so the floating rail drawer collapses cleanly
  if ((page.viewportSize()?.width ?? 1280) >= 1024) {
    await page.mouse.move(720, 360);
    await page.waitForTimeout(220);
  }
}

test.describe.serial("SPMP Core Multi-Tenant & ERP E2E Journeys", () => {
  let storeSlug = "";
  let ownerUsername = "";
  let ownerEmail = "";
  let ownerPhone = "";
  const ownerPassword = "SpmpE2eUser#2026";
  let numericSuffix = "";

  test.beforeAll(({}, testInfo) => {
    const tag = testInfo.project.name.includes("mobile") ? "mob" : "dsk";
    const rand = `${Date.now().toString(36).slice(-5)}${Math.floor(10 + Math.random() * 89)}`;
    numericSuffix = `${Math.floor(100000 + Math.random() * 899999)}`;
    storeSlug = `e2e-${tag}-${rand}`;
    ownerUsername = `e2e.${tag}.${rand}`;
    ownerEmail = `${storeSlug}@e2e.spareparts.local`;
    ownerPhone = `+96777${numericSuffix}`;
  });

  test("1. Landing & RTL/LTR Toggle", async ({ page }) => {
    const guards = attachPageGuards(page);
    await page.goto("/");

    const html = page.locator("html");
    await expect(html).toHaveAttribute("dir", "rtl");

    const isMobile = (page.viewportSize()?.width ?? 1280) < 768;
    if (isMobile) {
      await page.locator('button[aria-label="قائمة المنصة"], button[aria-label="Platform menu"]').first().click();
    }
    await page.getByRole("button", { name: "English" }).first().click();
    await expect(html).toHaveAttribute("dir", "ltr");
    await expect(page.getByText("Launch Your Spare Parts Store in 3 Fast Steps")).toBeVisible();

    if (isMobile && !(await page.getByRole("button", { name: "العربية" }).first().isVisible().catch(() => false))) {
      await page.locator('button[aria-label="قائمة المنصة"], button[aria-label="Platform menu"]').first().click();
    }
    await page.getByRole("button", { name: "العربية" }).first().click();
    await expect(html).toHaveAttribute("dir", "rtl");

    guards.assertClean();
  });

  test("2. Instant Free Store Launch (3-Step Wizard -> /app/<slug> in 1 click)", async ({ page }) => {
    const guards = attachPageGuards(page);
    await page.goto("/");

    const step1 = page.getByTestId("wizard-step-1");
    await step1.scrollIntoViewIfNeeded();
    await expect(step1).toBeVisible();

    await step1.locator('input[name="commercial_store_name"]').fill("وكالة الاختبار الآلي لقطع الغيار");
    await step1.locator('input[name="commercial_store_name_en"]').fill("Automated E2E Parts Store");
    await step1.locator('input[name="workspace_slug"]').fill(storeSlug);
    await step1.locator('input[name="store_city"]').fill("صنعاء");
    await step1.locator('input[name="owner_phone"]').fill(ownerPhone);

    // Wait for debounced slug availability check to settle
    await expect(step1.getByText(/متاح فوراً|Available immediately/i)).toBeVisible({ timeout: 10_000 });
    await step1.getByRole("button", { name: /التالي: حساب المالك|Next: Owner Account/i }).click();

    const step2 = page.getByTestId("wizard-step-2");
    await expect(step2).toBeVisible();
    await step2.locator('input[name="owner_name"]').fill("م. فهد المقطري");
    await step2.locator('input[name="admin_email"]').fill(ownerEmail);
    await step2.locator('input[name="admin_username"]').fill(ownerUsername);
    await step2.locator('input[name="admin_password"]').fill(ownerPassword);
    await step2.locator('input[name="admin_password_confirm"]').fill(ownerPassword);

    await expect(step2.getByText(/اسم المستخدم متاح|Username is available/i)).toBeVisible({
      timeout: 10_000,
    });
    await step2.locator('button[type="submit"]').click();

    const step3 = page.getByTestId("wizard-step-3");
    await expect(step3).toBeVisible({ timeout: 20_000 });
    await step3.getByRole("button", { name: new RegExp(`/app/${storeSlug}`, "i") }).click();

    await expect(page.getByTestId("store-launch-guide")).toBeVisible({ timeout: 20_000 });
    guards.assertClean();
  });

  test("3. Store Control Panel Login & Phase 2/3 ERP Lazy Tabs", async ({ page }) => {
    const guards = attachPageGuards(page);
    await page.goto(`/#/login/${storeSlug}`);
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.goto(`/#/login/${storeSlug}`);

    const idInput = page.locator("#spmpLoginIdentifier");
    const pwInput = page.locator("#spmpLoginPassword");
    await expect(idInput).toBeVisible({ timeout: 15_000 });
    await idInput.fill(ownerUsername);
    await pwInput.fill(ownerPassword);
    await page.locator('form button[type="submit"]').first().click();

    const guide = page.getByTestId("store-launch-guide");
    await expect(guide).toBeVisible({ timeout: 20_000 });
    const collapseBtn = guide.getByRole("button", { name: /طيّ|Collapse|عرض الدليل|Show Guide/i });
    const beforeExpanded = await collapseBtn.getAttribute("aria-expanded");
    await collapseBtn.click();
    await expect(collapseBtn).toHaveAttribute(
      "aria-expanded",
      beforeExpanded === "true" ? "false" : "true"
    );

    // Phase 2 lazy Treasury -> Cost Centers & Budgets tab
    await clickWorkspaceNavItem(page, /الخزائن الـ6 والقوائم المالية|Treasury & GL Statements/i);
    const costCenterTab = page.getByRole("button", {
      name: /مراكز التكلفة والموازنات|Cost Centers & Budgets/i,
    });
    await expect(costCenterTab).toBeVisible({ timeout: 20_000 });
    await costCenterTab.click();
    await expect(
      page.getByRole("heading", {
        name: /مراكز التكلفة وموازنات الفروع والأقسام|Cost Centers & Departmental \/ Branch Budgets/i,
      })
    ).toBeVisible({ timeout: 15_000 });

    // Phase 3 lazy Fixed Assets & Leases (IAS 16 / IFRS 16)
    await clickWorkspaceNavItem(page, /الأصول الثابتة وعقود الإيجار|Fixed Assets & Leases/i);
    await expect(
      page.getByRole("heading", {
        name: /الأصول الثابتة \(IAS 16\) وعقود الإيجار التمويلية \(IFRS 16\)|Fixed Assets \(IAS 16\) & Leases \(IFRS 16\)/i,
      })
    ).toBeVisible({ timeout: 20_000 });

    const leasesTab = page.getByRole("button", {
      name: /عقود الإيجار وحق الاستخدام|Leases & ROU Schedules/i,
    });
    await expect(leasesTab).toBeVisible();
    await leasesTab.click();
    await expect(
      page.getByRole("heading", {
        name: /إثبات عقد إيجار تمويلي جديد \(IFRS 16\)|Recognize New Lease Contract \(IFRS 16\)/i,
      })
    ).toBeVisible();

    guards.assertClean();
  });

  test("4. Storefront & Quick Part Request (RFQ) + Marketplace", async ({ page }) => {
    const guards = attachPageGuards(page);
    await page.goto(`/store/${storeSlug}`);

    const quickRfqBtn = page
      .locator("button:visible", {
        hasText: /طلب قطعة \(RFQ\)|طلب تسعير|Quick RFQ|Quick Part Request/i,
      })
      .first();
    await expect(quickRfqBtn).toBeVisible({ timeout: 20_000 });
    await quickRfqBtn.click();

    const drawer = page.getByRole("dialog", {
      name: /طلب تسعير قطعة سريع|Quick Part Request/i,
    });
    await expect(drawer).toBeVisible();

    await drawer.locator('input[type="text"][required]').first().fill("فلتر ديزل كاتربيلر أصلي");
    await drawer
      .locator('input[placeholder*="اسم الورشة"], input[placeholder*="Your name or workshop"]')
      .fill("ورشة الصقر الهندسية");
    await drawer.locator('input[placeholder*="+967 771"]').fill("+967771234567");
    await drawer.locator('button[type="submit"]').click();

    await expect(
      page.getByText(/تم استلام طلب التسعير وإرساله للمتجر|RFQ Sent to Store Desk/i)
    ).toBeVisible({ timeout: 15_000 });

    await page.goto("/marketplace");
    await expect(
      page.getByPlaceholder(/ابحث بالاسم أو رقم OEM|Search part name or normalized SKU\/OEM/i).first()
    ).toBeVisible({ timeout: 20_000 });

    guards.assertClean();
  });

  test("5. Client Portal Registration & Authenticated Reload", async ({ page }) => {
    const guards = attachPageGuards(page);
    await page.goto(`/portal/${storeSlug}`);

    const registerTabBtn = page.getByRole("button", {
      name: /تسجيل عميل جديد|Register Client/i,
    });
    await expect(registerTabBtn).toBeVisible({ timeout: 20_000 });
    guards.stopMountCapture();

    expect(guards.badMountResponses, "Unexpected 401/422 responses on portal mount").toEqual([]);
    expect(
      guards.mountConsoleErrors.filter((m) => /\b(401|422)\b/.test(m)),
      "Unexpected 401/422 console errors on portal mount"
    ).toEqual([]);

    await registerTabBtn.click();

    const regForm = page
      .locator("form")
      .filter({ has: page.locator('input[type="password"][minlength="4"]') });
    await expect(regForm).toBeVisible();

    const textInputs = regForm.locator('input[type="text"][required]');
    await textInputs.nth(0).fill("ورشة الرواد الحديثة");
    await textInputs.nth(1).fill("م. سالم باوزير");
    await textInputs.nth(2).fill(`773${numericSuffix}`);
    await textInputs.nth(3).fill("صنعاء");
    await regForm.locator('input[type="password"][minlength="4"]').fill("4826");
    await regForm.locator('button[type="submit"]').click();

    await expect(
      page.getByText(/مرحباً بك في بوابة العملاء|Welcome to Client Self-Service Portal/i)
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "ورشة الرواد الحديثة" })).toBeVisible();
    await expect(page.getByText(/COA-6 #1121/)).toBeVisible();

    // Reload and confirm workshop session persists cleanly
    await page.reload();
    await expect(
      page.getByText(/مرحباً بك في بوابة العملاء|Welcome to Client Self-Service Portal/i)
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "ورشة الرواد الحديثة" })).toBeVisible();

    guards.assertClean();
  });
});
