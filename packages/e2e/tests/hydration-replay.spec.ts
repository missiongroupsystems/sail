import { API, devLocal, expect, SG_ADMIN, signInToken, test, WEB } from "./fixtures";

/**
 * A back-office page hydrates without a mismatch when a chunk its frame needs arrives while React is hydrating it.
 *
 * The shell's <main> holds the layout router, whose props name the back office's error page (app/(backoffice)/error.tsx,
 * a chunk of its own). Until that chunk has run, <main>'s child is a pending lazy element, so hydration suspends on
 * <main> and, once the chunk runs, replays it. The React that Next 15.5 bundles then claims <main> again from a cursor
 * already on its first child, finds the page's <header> where it expects <main>, and throws "Hydration failed"
 * (production: "Minified React error #418 … HTML"); React then renders the whole page again on the client. That is the
 * #418 the screenshot-hydration spec met on /settings/merchant in CI, and the `<header class="mb-6">` in place of
 * <main> seen once on /settings/stations. patches/next@15.5.29.patch puts back React 19.3's reset of the cursor.
 *
 * A browser meets it when the chunks of a page arrive in a bad order, which no other spec arranges on purpose. Here the
 * error page's chunk is handed over as a function and run as soon as hydration has reached the rail (<aside>, just
 * before <main>).
 */
const ERROR_CHUNK = /\/_next\/static\/chunks\/app\/\(backoffice\)\/error(-[0-9a-f]+)?\.js(\?.*)?$/;

for (const path of ["/settings/merchant", "/settings/stations"]) {
  test(`${path} hydrates without a mismatch when the error page's chunk runs while React hydrates <main>`, async ({ page }) => {
    test.setTimeout(300_000);
    const token = await signInToken(API, SG_ADMIN, devLocal().admin_password);
    await page.context().addCookies([{ name: "sail_session", value: token, url: WEB, httpOnly: true, sameSite: "Lax" }]);
    // Warm the page first, so a development server has compiled it before the timed loads.
    await page.goto(`${WEB}${path}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 180_000 });

    // The page runs the held chunk itself, at the first moment the rail has a React fiber: hydration has then just
    // reached <main> and suspended on it. React's scheduler posts its next slice to a MessageChannel, so the page checks
    // from a MessageChannel loop of its own: a check is always queued ahead of React's next slice, and the chunk has
    // run, and its element resolved, by the time React looks at <main> again. Its script's load and error handlers are
    // taken off first: webpack listens there and would call the chunk missing when the script ends without running it.
    await page.addInitScript(() => {
      const w = window as unknown as { __heldChunk?: () => void };
      const loop = new MessageChannel();
      const until = performance.now() + 60_000;
      loop.port1.onmessage = () => {
        const rail = document.querySelector("aside");
        if (w.__heldChunk && rail && Object.keys(rail).some((k) => k.startsWith("__reactFiber$"))) return w.__heldChunk();
        if (performance.now() < until) loop.port2.postMessage(null);
      };
      loop.port2.postMessage(null);
    });
    let held = 0;
    await page.route(ERROR_CHUNK, async (route) => {
      const res = await route.fetch();
      held++;
      await route.fulfill({ response: res, body: `(function () { var s = document.currentScript; if (s) { s.onload = null; s.onerror = null; } self.__heldChunk = function () {\n${await res.text()}\n}; })();` });
    });

    for (let i = 0; i < 3; i++) {
      await page.goto(`${WEB}${path}`);
      // Hydrated, or rendered again on the client after a mismatch: <main> has its React fiber.
      await expect.poll(() => page.evaluate(() => Object.keys(document.querySelector("main") ?? {}).some((k) => k.startsWith("__reactFiber$"))), { timeout: 60_000 }).toBe(true);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    }
    expect(held, "the error page's chunk was held on every load").toBeGreaterThanOrEqual(3);
    // The watch fixture fails the test on the "Hydration failed" / "Minified React error #418" that the loads raise.
  });
}
