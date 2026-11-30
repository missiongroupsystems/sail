import type { Page } from "@playwright/test";
import { API, expect, register, signInToken, test, WEB } from "./fixtures";

/**
 * A tile's price is never cut, and neither is "3 left": at 136px "$1,234.50", "Rp 45.000" or "125.000 ₫" leave no room
 * for the count beside them, so it moves to the row above the price (beside the key of an approval), and the name takes
 * one line. A short price keeps the count beside it. Every combination of an approval, a required choice and the stock
 * state, in the Day and Service themes, on the test extension's page of tiles (packages/web/test/extension/TilePrices.tsx).
 */

async function signIn(page: Page) {
  const suffix = `tiles${String(Date.now()).slice(-6)}`;
  const email = `${suffix}@sail.local`;
  const password = `quiet harbour lantern ${String(Date.now()).slice(-4)} round`;
  const created = await register<{ data: { id: string } }>("POST", "/v1/staff", { name: `Tiles ${suffix}`, email, role: "cashier" });
  const link = await register<{ data: { url: string | null } }>("POST", `/v1/staff/${created.data.id}/invite`, {});
  const token = new URL(link.data.url!).hash.replace(/^#token=/, "");
  await fetch(`${API}/v1/auth/links/accept`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ token, password }) });
  // As in extension.spec.ts: WebKit drops the Secure cookie of `next start` on plain-http localhost, so it is set here.
  const session = await signInToken(API, email, password);
  await page.context().addCookies([{ name: "sail_session", value: session, url: WEB, httpOnly: true, sameSite: "Lax" }]);
}

type Measured = { id: string; width: number; choiceMark: boolean; height: number; outside: string[]; price: string; priceTop: number; count: string | null; countTop: number | null; rowWidth: number | null; besideNeeds: number | null; nameLines: number; keyRole: string };

async function measure(page: Page): Promise<Measured[]> {
  return page.locator("[data-tile]").evaluateAll((cells) =>
    cells.map((cell) => {
      const tile = cell.querySelector("button")!;
      const t = tile.getBoundingClientRect();
      const inner = tile.querySelector(":scope > span")!;
      const cs = getComputedStyle(inner);
      const box = { left: t.left + parseFloat(cs.paddingLeft) + 1, right: t.right - parseFloat(cs.paddingRight) - 1, top: t.top + 1, bottom: t.bottom - 1 };
      const outside: string[] = [];
      const leaves = Array.from(tile.querySelectorAll<HTMLElement>("span")).filter((s) => s.children.length === 0 && s.textContent?.trim() && !s.closest(".invisible") && getComputedStyle(s).position !== "absolute");
      for (const s of leaves) {
        const r = s.getBoundingClientRect();
        if (r.right > box.right + 0.5 || r.left < box.left - 0.5 || r.bottom > box.bottom + 0.5 || r.top < box.top - 0.5 || s.scrollWidth > s.clientWidth + 1) outside.push(s.textContent!.trim());
      }
      // The icons too (the needs-a-choice mark, an approval's key): a row that clips them hides them silently.
      for (const svg of Array.from(tile.querySelectorAll<SVGElement>("svg"))) {
        if (svg.closest(".invisible") || getComputedStyle(svg.parentElement!).position === "absolute") continue;
        const r = svg.getBoundingClientRect();
        if (r.right > box.right + 0.5 || r.left < box.left - 0.5 || r.bottom > box.bottom + 0.5 || r.top < box.top - 0.5) outside.push(`icon ${svg.getAttribute("class") ?? ""}`.trim());
      }
      const price = leaves.find((s) => /\d/.test(s.textContent!) && !/left/.test(s.textContent!));
      const count = leaves.find((s) => /left/.test(s.textContent!));
      const name = tile.querySelector<HTMLElement>(":scope > span > span")!;
      const key = tile.querySelector("svg.lucide-key-round")?.parentElement;
      // What "· 3 left" beside the price takes in the price row (the dot, the price, the count and their gaps), from a
      // copy of the count laid out outside the row, so the test knows whether it fits whatever the fonts make of it.
      const dot = tile.querySelector<HTMLElement>("span.size-2");
      let rowWidth: number | null = null;
      let besideNeeds: number | null = null;
      if (dot && count) {
        const row = dot.parentElement!;
        const probe = count.cloneNode() as HTMLElement;
        probe.textContent = `· ${count.textContent!.replace(/^· /, "")}`;
        probe.style.position = "absolute";
        probe.style.visibility = "hidden";
        inner.append(probe);
        const countWidth = probe.getBoundingClientRect().width;
        probe.remove();
        rowWidth = row.getBoundingClientRect().width;
        besideNeeds = dot.getBoundingClientRect().width + dot.nextElementSibling!.getBoundingClientRect().width + countWidth + 2 * parseFloat(getComputedStyle(row).columnGap);
      }
      return {
        id: (cell as HTMLElement).dataset.tile!,
        width: t.width,
        choiceMark: tile.querySelector("svg.lucide-ellipsis") != null,
        height: t.height,
        outside,
        price: price?.textContent ?? "",
        priceTop: price ? Math.round(price.getBoundingClientRect().top) : 0,
        count: count?.textContent ?? null,
        countTop: count ? Math.round(count.getBoundingClientRect().top) : null,
        rowWidth,
        besideNeeds,
        nameLines: Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)),
        keyRole: key?.textContent ?? "",
      };
    }),
  );
}

test("a tile's long price is never cut, and \"3 left\" moves above it, whole, in every combination", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 1400 });
  await signIn(page);
  await page.goto(`${WEB}/x/tile-prices`);
  await expect(page.locator("[data-tile]")).toHaveCount(48);
  await page.evaluate(() => document.fonts.ready);
  // The server draws the count beside the price; once the page is live each tile measures its row.
  await expect(page.locator('[data-tile="usd|-|-|low"]')).toContainText(/^Laksa lemak3 left/);
  for (const theme of ["day", "service"] as const) {
    await page.evaluate((th) => (th === "service" ? (document.documentElement.dataset.theme = "service") : delete document.documentElement.dataset.theme), theme);
    for (const m of await measure(page)) {
      const [currency, approval, , stock] = m.id.split("|");
      const where = `${m.id} (${theme})`;
      expect(m.width, where).toBe(136);
      expect(m.height, where).toBe(96);
      expect(m.outside, `${where}: cut or past the tile's edge`).toEqual([]);
      if (stock === "sold") {
        expect(m.count, where).toBeNull();
        continue;
      }
      expect(m.price, where).toMatch(currency === "short" ? /^\$16\.00$/ : /\d/);
      if (stock !== "low") {
        expect(m.count, where).toBeNull();
        continue;
      }
      if (currency === "short") {
        // Room for both: the count stays beside the price, and an approval keeps its role.
        expect(m.count, where).toBe("· 3 left");
        expect(Math.abs(m.countTop! - m.priceTop), where).toBeLessThan(4);
        if (approval === "approval") expect(m.keyRole, where).toBe("Manager");
      } else {
        // No room: the count is on the row above the price, beside the key alone when there is an approval.
        expect(m.count, where).toBe("3 left");
        expect(m.countTop!, where).toBeLessThan(m.priceTop - 10);
        expect(m.nameLines, where).toBe(1);
        if (approval === "approval") expect(m.keyRole, where).toBe("");
      }
    }
    await page.locator("[data-tile]").first().locator("xpath=..").screenshot({ path: test.info().outputPath(`tile-prices-${theme}.png`) });
  }
});

/** Every tile whole (nothing cut, nothing past its edge, no icon clipped), once each has re-measured its row. */
async function settledWhole(page: Page, where: string): Promise<Measured[]> {
  let last: Measured[] = [];
  await expect
    .poll(async () => {
      last = await measure(page);
      return last.filter((m) => m.outside.length).map((m) => `${m.id}: ${m.outside.join(", ")}`);
    }, { message: `${where}: cut or past the tile's edge` })
    .toEqual([]);
  return last;
}

/** What every tile must show at any width: the price, a low count whole on one row or the other, the mark only whole. */
function expectReadable(all: Measured[], where: string) {
  for (const m of all) {
    const [, , choice, stock] = m.id.split("|");
    if (stock === "sold") continue;
    expect(m.price, `${m.id} (${where})`).toMatch(/\d/);
    if (stock === "low") expect(m.count, `${m.id} (${where})`).toMatch(/^(· )?3 left$/);
    if (choice !== "choice") expect(m.choiceMark, `${m.id} (${where})`).toBe(false);
  }
}

/**
 * "3 left" is beside the price exactly when it fits there, and otherwise on the row above: a fixed outcome near the
 * edge would test the fonts (at 820x1180 "$16.00 · 3 left" missed its row by 1.4px in one Chromium build and fitted it in
 * another). The tile rounds the widths it compares, so within a pixel of the edge either row is right; whole either way.
 */
function expectCountBesideWhenItFits(all: Measured[], where: string) {
  for (const m of all) {
    if (m.besideNeeds == null) continue;
    const at = `${m.id} (${where}): "· 3 left" needs ${m.besideNeeds.toFixed(2)}px of a ${m.rowWidth!.toFixed(2)}px row`;
    if (m.count!.startsWith("· ")) {
      expect(m.besideNeeds, `${at}, but it is beside`).toBeLessThanOrEqual(m.rowWidth! + 1);
    } else {
      expect(m.besideNeeds, `${at}, but it moved up`).toBeGreaterThan(m.rowWidth! - 1);
      expect(m.countTop!, at).toBeLessThan(m.priceTop - 10);
    }
  }
}

const shortLow = (all: Measured[]) => all.filter((m) => m.id.startsWith("short|") && m.id.endsWith("|low"));

test("a tile re-measures its price row when its cell narrows: nothing is cut at 136px, then at 120px", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 1400 });
  await signIn(page);
  await page.goto(`${WEB}/x/tile-prices`);
  await expect(page.locator("[data-tile]")).toHaveCount(48);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('[data-tile="usd|-|-|low"]')).toContainText(/^Laksa lemak3 left/);
  const wide = await settledWhole(page, "136px");
  expectReadable(wide, "136px");
  for (const m of shortLow(wide)) expect(m.count, m.id).toBe("· 3 left");
  // The cells narrow under the tiles, as below 900px; nothing inside the price row changes size.
  await page.evaluate(() => {
    const grid = document.querySelector<HTMLElement>("[data-grid]")!;
    grid.style.gridTemplateColumns = "repeat(6, 120px)";
    for (const cell of Array.from(grid.querySelectorAll<HTMLElement>("[data-tile]"))) cell.style.width = "120px";
  });
  const narrow = await settledWhole(page, "120px");
  for (const m of narrow) expect(m.width, m.id).toBe(120);
  expectReadable(narrow, "120px");
  // The count moves up wherever it no longer fits beside ("$16.00 · 3 left" in the Chromium builds measured so far).
  expectCountBesideWhenItFits(narrow, "120px");
  await page.locator("[data-grid]").screenshot({ path: test.info().outputPath("tile-prices-120px.png") });
});

test("on an iPad turned to portrait and back, the catalogue's tiles stay whole and the count comes back beside a short price", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await signIn(page);
  await page.goto(`${WEB}/x/tile-prices?grid=catalogue`);
  await expect(page.locator('[data-grid="catalogue"]')).toBeVisible();
  await expect(page.locator("[data-tile]")).toHaveCount(48);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('[data-tile="usd|-|-|low"]')).toContainText(/^Laksa lemak3 left/);
  const landscape = await settledWhole(page, "1180x820");
  for (const m of landscape) expect(m.width, m.id).toBe(136);
  expectReadable(landscape, "1180x820");
  await page.screenshot({ path: test.info().outputPath("tile-prices-1180x820.png") });

  await page.setViewportSize({ width: 820, height: 1180 });
  const portrait = await settledWhole(page, "820x1180");
  for (const m of portrait) expect(m.width, m.id).toBeLessThan(124);
  expectReadable(portrait, "820x1180");
  expectCountBesideWhenItFits(portrait, "820x1180");
  await page.screenshot({ path: test.info().outputPath("tile-prices-820x1180.png") });

  // Turned back, the cells widen again and a short price has its count beside it once more.
  await page.setViewportSize({ width: 1180, height: 820 });
  const back = await settledWhole(page, "1180x820 again");
  expectReadable(back, "1180x820 again");
  await expect.poll(async () => shortLow(await measure(page)).map((m) => m.count)).toEqual(Array(4).fill("· 3 left"));
});
