import type { Browser, Page } from "@playwright/test";
import { devLocal, expect, register, test, TWIN_ADMIN, WEB } from "./fixtures";

// The back-office and kitchen display walk's findings, checked as a person meets them, on the two-brand group's
// merchant. The scope test makes a brand and outlets of its own and archives them after, so it does not depend on what
// earlier specs left on the group.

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
    // A brand of its own with two outlets, so nothing an earlier spec left on the group (its brands, their outlets, the
    // admin's remembered scope) changes what the pages show: one outlet that sorts first, where a one-outlet page opens
    // while the scope covers all outlets, and one to choose.
    const tag = Date.now().toString(36);
    const brand = (await twin<{ data: { id: string; name: string } }>("POST", "/v1/brands", { name: `Walk ${tag}` })).data;
    const early = (await twin<{ data: { id: string; name: string } }>("POST", "/v1/outlets", { name: `Walk ${tag} · Aa`, brand_id: brand.id })).data;
    const chosen = (await twin<{ data: { id: string; name: string } }>("POST", "/v1/outlets", { name: `Walk ${tag} · Zz`, brand_id: brand.id })).data;
    const before = (await twin<{ data: { last_scope: { brand_id: string | null; outlet_id: string | null } | null } }>("GET", "/v1/me")).data.last_scope;
    const scopeButton = (page: Page) => page.getByRole("button", { name: /^Brand and outlet: / }).first();
    try {
      // The admin last worked on all of this brand's outlets.
      await twin("PUT", "/v1/me/scope", { brand_id: brand.id, outlet_id: null });
      const first = await signIn(browser, TWIN_ADMIN);
      await first.goto(`${WEB}/settings/stations`);
      // Stations works on one outlet: with all outlets in scope it shows the brand's first by name, and the trigger says so.
      await expect(scopeButton(first)).toHaveAccessibleName(`Brand and outlet: Twin Group ▸ ${brand.name} ▸ All outlets, showing ${early.name} on this page`);
      await scopeButton(first).click();
      await first.getByRole("button", { name: /Outlet/ }).click();
      await Promise.all([first.waitForResponse((r) => r.url().endsWith("/api/prefs") && r.ok()), first.getByRole("option", { name: chosen.name, exact: true }).click()]);
      const picker = first.getByRole("dialog", { name: "Choose brand and outlet" });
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
      await expect(scopeButton(second)).toHaveAccessibleName(`Brand and outlet: Twin Group ▸ ${brand.name} ▸ ${chosen.name}`);
      await second.context().close();

      // That outlet archived: the next sign-in opens on all of the brand's outlets, without an error, as one with
      // nothing remembered would. A page over all outlets says so; Stations shows the brand's first outlet, as before.
      await twin("PATCH", `/v1/outlets/${chosen.id}`, { archived: true });
      const third = await signIn(browser, TWIN_ADMIN);
      await third.goto(`${WEB}/settings/outlets`);
      await expect(scopeButton(third)).toHaveAccessibleName(`Brand and outlet: Twin Group ▸ ${brand.name} ▸ All outlets`);
      await third.goto(`${WEB}/settings/stations`);
      // Stations shows the brand's one live outlet: with one outlet, all of them is that one, so the trigger says All outlets.
      await expect(scopeButton(third)).toHaveAccessibleName(`Brand and outlet: Twin Group ▸ ${brand.name} ▸ All outlets`);
      await third.context().close();
    } finally {
      for (const o of [early, chosen]) await twin("PATCH", `/v1/outlets/${o.id}`, { archived: true }).catch(() => null);
      await twin("PATCH", `/v1/brands/${brand.id}`, { archived: true }).catch(() => null);
      await twin("PUT", "/v1/me/scope", before ?? { brand_id: null, outlet_id: null }).catch(() => null);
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
    // A scope the register remembers for this person, set here rather than left by an earlier test.
    await twin("PUT", "/v1/me/scope", { brand_id: devLocal().twin.brandId, outlet_id: null });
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
