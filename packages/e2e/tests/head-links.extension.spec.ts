import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, GUEST, test, WEB } from "./fixtures";
import { holdingMetadata } from "./hold-metadata";

/**
 * The guest app's tab and home-screen icon is the extension's brand icon (packages/web/test/extension), and every app's
 * icon and manifest links are in the head once, even on a slow or reconnecting network. With metadata streamed into the
 * body (Next 15.5's default for browsers), a metadata segment that arrived after React had rendered the page added the
 * links a second time; htmlLimitedBots (next.config.ts) puts the metadata in the head, before any of the body, instead.
 * The proxy (hold-metadata.ts) holds back any streamed metadata segment until React has rendered, and reports what it did.
 */

const HARBOUR_ICON = /HARBOUR_ICON =\s*"([^"]+)"/.exec(readFileSync(new URL("../../web/test/extension/guest.ts", import.meta.url), "utf8"))![1]!;
const LINKS = 'link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]';

const linksIn = (page: Page, where: "head" | "body") => page.locator(`${where} :is(${LINKS})`).evaluateAll((ls) => ls.map((l) => `${l.getAttribute("rel")} ${l.getAttribute("href")}`).sort());

for (const [name, origin, path, rels] of [
  ["the POS", WEB, "/pos", ["apple-touch-icon", "icon", "manifest"]],
  ["the guest app", GUEST, "/", ["apple-touch-icon", "icon"]],
] as const) {
  test(`${name}'s icon and manifest links are in the head once when its metadata arrives after React has rendered`, async ({ page }) => {
    const proxy = await holdingMetadata(origin);
    try {
      void page.goto(proxy.url + path, { waitUntil: "commit" }).catch(() => {});
      // React has hydrated the page (it marks each node it owns) and had a frame to commit.
      await page.waitForFunction(() => Object.keys(document.body ?? {}).some((k) => k.startsWith("__reactFiber$")), null, { timeout: 30_000 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100))));
      proxy.release();
      await page.waitForLoadState("load");
      // A held segment, if any, has been through Next's script that moves it into place.
      await page.waitForTimeout(500);
      const rel = (links: string[]) => links.map((l) => l.split(" ")[0]);
      expect({ head: rel(await linksIn(page, "head")), body: rel(await linksIn(page, "body")) }).toEqual({ head: rels, body: [] });
      // What the proxy did with the page: its metadata was in the head, before any of the body, so there was no streamed
      // segment to arrive late. Without htmlLimitedBots the proxy holds that segment back here, and the links double.
      expect(proxy.held.find((h) => h.path.split("?")[0] === path)).toMatchObject({ headRels: rels, segment: null });
    } finally {
      proxy.release();
      await proxy.close();
    }
  });
}

test("the guest app's tab and home-screen icon is the extension's brand icon", async ({ page }) => {
  await page.goto(GUEST);
  await expect(page.locator('head link[rel="icon"]')).toHaveAttribute("href", HARBOUR_ICON);
  await expect(page.locator('head link[rel="apple-touch-icon"]')).toHaveAttribute("href", HARBOUR_ICON);
  await expect(page.locator(LINKS)).toHaveCount(2);
});
