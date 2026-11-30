import type { Page } from "@playwright/test";
import { expect, PRODUCTION, test, watchPages, WEB } from "./fixtures";

/**
 * The watch fixture is what turns a hydration difference between the server's zone and the browser's into a failed
 * test. These load the sign-in page and change its server HTML before the scripts run, so React finds HTML it
 * would not have rendered, and check what the fixture records. In a production build React reports a text difference
 * as "Minified React error #418" through window.reportError, which reaches the fixture as an uncaught error. It does
 * not compare attributes at all: only the development servers report an attribute difference.
 */
async function signInWithServerHtml(page: Page, change: (button: HTMLElement) => void, watch: { allowConsole: (text: RegExp) => void }) {
  // This test's own watcher records the difference; the fixture's lets it through.
  watch.allowConsole(/Minified React error #418|Hydration failed|A tree hydrated but/);
  const seen = watchPages();
  seen.attach(page);
  // Hold the page's scripts while the server HTML is changed, then let React hydrate it.
  let release!: () => void;
  const scripts = new Promise<void>((r) => (release = r));
  await page.route(/\/_next\/static\/chunks\/.+\.js/, async (route) => {
    await scripts;
    await route.continue();
  });
  await page.goto(`${WEB}/login`, { waitUntil: "domcontentloaded" });
  const button = page.getByRole("button", { name: "Sign in" });
  await button.evaluate(change);
  release();
  // Hydrated: React has attached itself to the button.
  await expect.poll(() => page.getByRole("button", { name: /^Sign in/ }).evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactFiber$"))), { timeout: 60_000 }).toBe(true);
  await page.waitForLoadState("networkidle");
  return seen.problems;
}

test("a text the server rendered differently from the browser fails the watch", async ({ page, watch }) => {
  const problems = await signInWithServerHtml(page, (el) => void (el.textContent = "Sign in now"), watch);
  expect(problems.join("\n")).toMatch(PRODUCTION ? /Minified React error #418/ : /Hydration failed because the server rendered text didn't match the client/);
});

test("an attribute the server rendered differently fails the watch on the development servers only", async ({ page, watch }) => {
  const problems = await signInWithServerHtml(page, (el) => el.classList.add("from-the-server"), watch);
  if (PRODUCTION) expect(problems, "production React does not compare attributes; if it starts to, drop this branch").toEqual([]);
  else expect(problems.join("\n")).toMatch(/A tree hydrated but some attributes of the server rendered HTML didn't match the client properties/);
});
