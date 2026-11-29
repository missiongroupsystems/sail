import type { Browser, Page } from "@playwright/test";
import { devLocal, expect, register, test, TWIN_ADMIN, WEB } from "./fixtures";

// The back-office and kitchen display walk's findings, checked as a person meets them. Runs last: it adds an outlet to
// the two-brand group (brand-scope.spec.ts builds that group up before it).

const twin = <T>(method: string, path: string, body?: unknown) => register<T>(method, path, body, TWIN_ADMIN);

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto(`${WEB}/login`);
  await expect(async () => {
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(devLocal().admin_password);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await page.waitForURL(`${WEB}/today`, { timeout: 30_000 });
  }).toPass({ timeout: 300_000 });
  return page;
}

test.describe("walk fixes", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the scope a person chose is where their next sign-in opens, in a fresh browser, and falls back once that outlet is archived", async ({ browser }) => {
    test.setTimeout(480_000);
    const { twin: t } = devLocal();
    // Two outlets of the group's first brand: one that sorts first, where a browser with no memory opens, and one to choose.
    const tag = Date.now().toString(36);
    const early = await twin<{ data: { id: string; name: string } }>("POST", "/v1/outlets", { name: `Harbour Noodles · Aa ${tag}`, brand_id: t.brandId });
    const chosen = await twin<{ data: { id: string; name: string } }>("POST", "/v1/outlets", { name: `Harbour Noodles · Zz ${tag}`, brand_id: t.brandId });
    try {
      const first = await signIn(browser, TWIN_ADMIN);
      await first.goto(`${WEB}/settings/stations`);
      await first.getByRole("button", { name: /^Scope:/ }).first().click();
      await first.getByRole("button", { name: /Outlet/ }).click();
      await Promise.all([first.waitForResponse((r) => r.url().endsWith("/api/prefs") && r.ok()), first.getByRole("option", { name: chosen.data.name, exact: true }).click()]);
      const picker = first.getByRole("dialog", { name: "Change scope" });
      await expect(async () => {
        if (await picker.isVisible()) await first.keyboard.press("Escape");
        await expect(picker).toBeHidden({ timeout: 1_000 });
      }).toPass({ timeout: 10_000 });
      await first.getByRole("button", { name: "Sign out" }).click();
      await first.waitForURL(`${WEB}/login`);
      await first.context().close();

      // A fresh browser, with no cookie of its own: the register remembers.
      const second = await signIn(browser, TWIN_ADMIN);
      await second.goto(`${WEB}/settings/stations`);
      await expect(second.getByRole("button", { name: /^Scope: / }).first()).toHaveAccessibleName(new RegExp(`▸ ${chosen.data.name}$`));
      await second.context().close();

      // That outlet archived: the next sign-in opens on the brand's outlets instead, without an error.
      await twin("PATCH", `/v1/outlets/${chosen.data.id}`, { archived: true });
      const third = await signIn(browser, TWIN_ADMIN);
      await third.goto(`${WEB}/settings/stations`);
      await expect(third.getByRole("button", { name: /^Scope: / }).first()).toHaveAccessibleName(/^Scope: Twin Group ▸ Harbour Noodles ▸ All outlets/);
      await third.context().close();
    } finally {
      for (const o of [early, chosen]) await twin("PATCH", `/v1/outlets/${o.data.id}`, { archived: true }).catch(() => null);
    }
  });

  test("a business day already closed is not offered for closing again, on a later visit", async ({ browser }) => {
    test.setTimeout(300_000);
    const { twin: t } = devLocal();
    // A past day with nothing on it, closed through the register: not by this page.
    const day = "2026-01-05";
    await twin("POST", `/v1/outlets/${t.outletId}/business-days/close`, { business_date: day }).catch((e: Error) => {
      if (!/already closed/.test(e.message)) throw e;
    });
    const page = await signIn(browser, TWIN_ADMIN);
    await page.goto(`${WEB}/reports/z-report?outlet=${t.outletId}&date=${day}`);
    await expect(page.getByRole("button", { name: "Business day closed" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Close business day…" })).toHaveCount(0);
    await expect(page.getByText("Closed", { exact: true })).toBeVisible();
    await page.context().close();
  });

  test("the close is not offered until the shown day's own report has loaded", async ({ browser }) => {
    test.setTimeout(300_000);
    const { twin: t } = devLocal();
    const page = await signIn(browser, TWIN_ADMIN);
    // Hold the report for an open past day, as a slow connection would.
    const day = "2026-01-06";
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route(new RegExp(`/z-report\\?.*business_date=${day}`), async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`${WEB}/reports/z-report?outlet=${t.outletId}&date=${day}`);
    const close = page.getByRole("button", { name: "Close business day…" });
    await expect(close).toBeVisible();
    await expect(close).toBeDisabled();
    release();
    await expect(close).toBeEnabled();
    await page.context().close();
  });

  test("signing out forgets the scope on this browser, so the next person does not inherit it", async ({ browser }) => {
    test.setTimeout(300_000);
    const page = await signIn(browser, TWIN_ADMIN);
    await page.goto(`${WEB}/settings/stations`);
    // The register's remembered scope came with the sign-in, so this browser holds it.
    await expect.poll(async () => (await page.context().cookies()).map((c) => c.name)).toContain("sail_scope");
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(`${WEB}/login`);
    const names = (await page.context().cookies()).map((c) => c.name);
    expect(names).not.toContain("sail_session");
    expect(names).not.toContain("sail_scope");
    await page.context().close();
  });
});
