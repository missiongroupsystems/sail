import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { expect, GUEST, test, WEB } from "./fixtures";

/**
 * The guest app's tab and home-screen icon is the extension's brand icon (packages/web/test/extension), and every app's
 * icon and manifest links are in the head once, even when the part of the page that carries the metadata arrives after
 * React has rendered (a slow or reconnecting network).
 */

const HARBOUR_ICON = /HARBOUR_ICON =\s*"([^"]+)"/.exec(readFileSync(new URL("../../web/test/extension/index.tsx", import.meta.url), "utf8"))![1]!;
const LINKS = 'link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]';

/**
 * A proxy to `origin` that sends a page's HTML without its streamed metadata (Next 15.5 streams it into the body for
 * browsers: the title, metas and links, then the boundary's $RC script) and keeps the response open until release().
 * With the metadata in the head there is nothing to hold back, and the page passes through whole.
 */
async function holdingMetadata(origin: string) {
  let release = () => {};
  const released = new Promise<void>((r) => (release = r));
  const server = createServer(async (req, res) => {
    const upstream = await fetch(origin + req.url, { headers: { "user-agent": req.headers["user-agent"] ?? "", accept: req.headers.accept ?? "*/*" }, redirect: "manual" });
    const headers: Record<string, string> = {};
    upstream.headers.forEach((value, key) => void (["content-encoding", "content-length", "transfer-encoding"].includes(key) || (headers[key] = value)));
    res.writeHead(upstream.status, headers);
    const body = Buffer.from(await upstream.arrayBuffer());
    if (!headers["content-type"]?.includes("text/html")) return res.end(body);
    const html = body.toString();
    const start = html.indexOf("<title>", html.indexOf("<body"));
    const end = start < 0 ? -1 : html.indexOf("</script>", html.indexOf("$RC(", start)) + "</script>".length;
    if (start < 0 || end <= start) return res.end(html);
    res.write((html.slice(0, start) + html.slice(end)).replace(/<\/body><\/html>$/, ""));
    await released;
    res.end(html.slice(start, end) + "</body></html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, release, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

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
      // The streamed segment, if any, has been through Next's script that moves icon links into the head.
      await page.waitForTimeout(500);
      const rel = (links: string[]) => links.map((l) => l.split(" ")[0]);
      expect({ head: rel(await linksIn(page, "head")), body: rel(await linksIn(page, "body")) }).toEqual({ head: rels, body: [] });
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
