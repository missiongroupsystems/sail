import { devLocal, expect, keyIn, register, test, WEB } from "./fixtures";

// Throwaway probe: where WebKit leaves a kitchen board of more than one screen, and which CSS is the cause.
const { outletId, brandId } = devLocal();
for (const viewport of [{ width: 1180, height: 820 }, { width: 1920, height: 1080 }]) {
  test(`probe ${viewport.width}`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize(viewport);
    const products = new Map((await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=500")).data.map((p) => [p.name, p.id]));
    for (let i = 0; i < 30; i++) {
      const o = await register<{ data: { id: string } }>("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "takeaway", outlet_id: outletId, brand_id: brandId });
      await register("POST", `/v1/orders/${o.data.id}/lines`, { lines: ["Mee Goreng", "Char Kway Teow"].map((n) => ({ line_id: crypto.randomUUID(), product_id: products.get(n)!, quantity: 1 })) });
      await register("POST", `/v1/orders/${o.data.id}/fire`, {});
    }
    const stations = await register<{ data: { id: string; kind: string }[] }>("GET", `/v1/outlets/${outletId}/stations`);
    const display = stations.data.find((s) => s.kind === "display")!;
    const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${display.id}/pairing-code`, {});
    await page.goto(`${WEB}/kds`);
    await expect(page.getByRole("heading", { name: "Pair this screen to a station" })).toBeVisible({ timeout: 180_000 });
    await keyIn(page, "PIN keys", data.code);
    await page.getByRole("button", { name: "Pair this screen", exact: true }).click();
    await expect(page.locator("[data-ticket]").nth(20)).toBeAttached();
    await page.waitForTimeout(1500);
    const probe = () =>
      page.evaluate(async () => {
        const el = document.querySelector("[data-ticket]")!.closest(".overflow-x-auto") as HTMLElement;
        const cols = el.firstElementChild as HTMLElement;
        const spacer = el.querySelector("span[aria-hidden]") as HTMLElement;
        const wait = () => new Promise((r) => setTimeout(r, 700));
        const at0 = async () => {
          el.scrollTo({ left: 0 });
          await wait();
          return el.scrollLeft;
        };
        const b = el.getBoundingClientRect();
        const lefts = [...new Set([...el.querySelectorAll<HTMLElement>("[data-ticket]")].map((c) => Math.round((c.getBoundingClientRect().left - b.left + el.scrollLeft) * 100) / 100))];
        const out: Record<string, unknown> = { dpr: devicePixelRatio, boardLeft: b.left, boardWidth: b.width, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, colsWidth: cols.getBoundingClientRect().width, spacerLeft: spacer.style.left, columnLefts: lefts, initial: el.scrollLeft, asIs: await at0() };
        const cards = [...el.querySelectorAll<HTMLElement>("[data-ticket]")];
        cards.forEach((c) => (c.style.scrollSnapAlign = "none"));
        out.noCardSnap = await at0();
        cards.forEach((c) => (c.style.scrollSnapAlign = ""));
        out.restored = await at0();
        el.style.scrollSnapType = "none";
        out.noSnapType = await at0();
        el.style.scrollSnapType = "";
        spacer.style.display = "none";
        out.noSpacer = await at0();
        spacer.style.display = "";
        cards.forEach((c) => (c.style.marginBottom = "0px"));
        out.noMargin = await at0();
        cards.forEach((c) => (c.style.marginBottom = ""));
        cards.forEach((c) => (c.style.transform = "none"));
        out.firstCardSnapLeftAfter = cards[0]!.getBoundingClientRect().left - b.left;
        // Snap areas: each card's left as WebKit lays it out, from offsetLeft too.
        out.offsetLefts = [...new Set(cards.map((c) => c.offsetLeft))];
        return out;
      });
    console.log(`PROBE ${viewport.width} ${JSON.stringify(await probe())}`);
  });
}
