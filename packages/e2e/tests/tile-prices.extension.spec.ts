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

type Measured = { id: string; width: number; height: number; outside: string[]; price: string; priceTop: number; count: string | null; countTop: number | null; nameLines: number; keyRole: string };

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
      const price = leaves.find((s) => /\d/.test(s.textContent!) && !/left/.test(s.textContent!));
      const count = leaves.find((s) => /left/.test(s.textContent!));
      const name = tile.querySelector<HTMLElement>(":scope > span > span")!;
      const key = tile.querySelector("svg.lucide-key-round")?.parentElement;
      return {
        id: (cell as HTMLElement).dataset.tile!,
        width: t.width,
        height: t.height,
        outside,
        price: price?.textContent ?? "",
        priceTop: price ? Math.round(price.getBoundingClientRect().top) : 0,
        count: count?.textContent ?? null,
        countTop: count ? Math.round(count.getBoundingClientRect().top) : null,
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
