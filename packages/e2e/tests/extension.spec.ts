import type { Page, Request } from "@playwright/test";
import { API, expect, register, signInBackOffice, test, WEB } from "./fixtures";

/**
 * The /x/ gate in a back office built with the test extension (extension.config.ts; packages/web/test/extension):
 * each page's role is checked on the server before the page renders, the refusal page names that role, and the rail
 * leaves out a section whose page is above the person's role.
 */

async function signInAs(page: Page, role: "cashier" | "manager" | "admin", path?: string) {
  const suffix = `${role}${String(Date.now()).slice(-6)}`;
  const email = `${suffix}@sail.local`;
  const password = `quiet harbour lantern ${String(Date.now()).slice(-4)} round`;
  const created = await register<{ data: { id: string } }>("POST", "/v1/staff", { name: `Extension ${suffix}`, email, role });
  const link = await register<{ data: { url: string | null } }>("POST", `/v1/staff/${created.data.id}/invite`, {});
  const token = new URL(link.data.url!).hash.replace(/^#token=/, "");
  await fetch(`${API}/v1/auth/links/accept`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ token, password }) });
  // Through the form, or in WebKit by cookie: this config serves a production build (signInBackOffice).
  await signInBackOffice(page, email, password, path);
}

const rail = (page: Page, name: string) => page.getByRole("link", { name, exact: true });

/**
 * The rail loads the page behind each of its links ahead, once the page's scripts have run, and WebKit logs a load that
 * a navigation cuts short as a console error. Call this before the first page opens; the function it returns waits until
 * every rail link on the page now open, but the page's own, has loaded and no other request is left. It waits for those
 * loads by name because a slow machine can start them long after the page itself has gone quiet. A load that fails or
 * never ends fails the test.
 */
function watchRailLoads(page: Page): () => Promise<void> {
  let open = new Set<Request>();
  let loaded = new Set<string>();
  page.on("request", (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) [open, loaded] = [new Set(), new Set()];
    open.add(r);
  });
  page.on("requestfailed", (r) => open.delete(r));
  page.on("requestfinished", async (r) => {
    const [requests, links] = [open, loaded];
    const status = (await r.response())?.status() ?? 0;
    let first = r;
    for (let from = r.redirectedFrom(); from; from = from.redirectedFrom()) first = from;
    const url = new URL(first.url());
    // A section that redirects to its first page has loaded once that page has.
    if (url.searchParams.has("_rsc") && status >= 200 && status < 300) links.add(url.pathname);
    requests.delete(r);
  });
  return async () => {
    await expect(rail(page, "Open the POS")).toBeVisible();
    const waiting = async () => {
      const links = await page.getByRole("complementary").locator('a[href^="/"]').evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).pathname));
      const here = new URL(page.url()).pathname;
      return [...links.filter((path) => path !== here && !loaded.has(path)), ...[...open].map((r) => r.url())];
    };
    await expect.poll(waiting, { message: "rail links and requests still loading" }).toEqual([]);
  };
}

const refusal = (page: Page) => page.getByRole("heading", { name: "This page needs a higher role" });

test("signed out, an extension page sends the person to sign in", async ({ page }) => {
  await page.goto(`${WEB}/x/managers`);
  await expect(page).toHaveURL(`${WEB}/login?next=%2Fx%2Fmanagers`);
});

test("a Cashier gets the refusal page naming the page's role, and the rail leaves out the sections above it", async ({ page, watch }) => {
  watch.allow({ status: 403, url: /\/x\//, why: "the refusal page answers 403" });
  const railLoaded = watchRailLoads(page);
  // A page every staff member may open.
  await signInAs(page, "cashier", "/x/open");
  await expect(page).toHaveTitle(/Harbour/);
  await expect(page.getByText("An extension page")).toBeVisible();
  await expect(rail(page, "Open")).toBeVisible();
  await expect(rail(page, "Managers")).toHaveCount(0);
  await expect(rail(page, "Admins")).toHaveCount(0);
  await railLoaded();
  const res = await page.goto(`${WEB}/x/managers`);
  expect(res?.status()).toBe(403);
  await expect(refusal(page)).toBeVisible();
  await expect(page.getByText("This page needs a Manager or above.")).toBeVisible();
  await expect(page.getByText("An extension page")).toHaveCount(0);
  await railLoaded();
});

test("a Manager gets the Manager's page, and the refusal page for a page with no rail section above them", async ({ page, watch }) => {
  watch.allow({ status: 403, url: /\/x\/finance\/only/, why: "the refusal page answers 403" });
  await signInAs(page, "manager");
  await expect(rail(page, "Managers")).toBeVisible();
  await expect(rail(page, "Admins")).toHaveCount(0);
  await rail(page, "Managers").click();
  await expect(page).toHaveURL(`${WEB}/x/managers`);
  await expect(page.getByText("An extension page")).toBeVisible();
  await expect(refusal(page)).toHaveCount(0);
  const res = await page.goto(`${WEB}/x/finance/only`);
  expect(res?.status()).toBe(403);
  await expect(page.getByText("This page needs a Finance or above.")).toBeVisible();
});

test("an Admin opens the section whose link has a trailing slash and a query", async ({ page }) => {
  await signInAs(page, "admin");
  await rail(page, "Admins").click();
  // Next drops the trailing slash; the page and its role are the same.
  await expect(page).toHaveURL(`${WEB}/x/admins/only?tab=week`);
  await expect(page.getByText("An extension page")).toBeVisible();
});
