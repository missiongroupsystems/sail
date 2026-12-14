import { button, deadline, mount, press, type } from "../../../../test/dom";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Area, Outlet, Table } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { keys } from "@/lib/query";
import { SessionProvider, type Session } from "@/lib/session-context";
import { FloorView } from "./FloorView";

/** The floor editor's Add table tray against a stubbed register whose table saves answer when the test says. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const OUTLET = "00000000-0000-4000-8000-000000000001";
const AREA = "00000000-0000-4000-8000-000000000002";
const outlet = { id: OUTLET, name: "Main", archived: false } as unknown as Outlet;
const area = { id: AREA, outlet_id: OUTLET, name: "Dining", sort: 0, legacy_id: null } as Area;
const existing: Table = { id: "00000000-0000-4000-8000-000000000003", outlet_id: OUTLET, area_id: AREA, name: "T1", seats: 2, shape: "square", x: 0, y: 0, w: 2, h: 2, legacy_id: null, archived: false };

// The query client tells the page of a change in a microtask rather than a zero timer, so an act() that waits for the
// register's answer sees it on the page, in order: no test waits a fixed time (as in FloorView.decor.test.tsx).
notifyManager.setScheduler(queueMicrotask);

/** Wait, inside act(), until `done` holds: checked each time the query client's reads or saves change, not on a timer, and failing after 10 s. */
const whenClient = (qc: QueryClient, what: string, done: () => boolean) =>
  act(() =>
    deadline(
      what,
      new Promise<void>((resolve) => {
        const off: (() => void)[] = [];
        const check = () => {
          if (!done()) return;
          for (const f of off.splice(0)) f();
          resolve();
        };
        off.push(qc.getQueryCache().subscribe(() => queueMicrotask(check)), qc.getMutationCache().subscribe(() => queueMicrotask(check)));
        check();
      }),
    ),
  );

/** `answer` lands the save and waits, inside act(), until the page has read the register's answer and acted on it. */
type Save = { body: Table; answer: (ok: boolean) => Promise<void> };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Calls `read` once the client has read the body of this answer (or of a copy of it). */
function watch(res: Response, read: () => void): Response {
  const clone = res.clone.bind(res);
  res.clone = () => watch(clone(), read);
  for (const m of ["json", "text", "arrayBuffer", "blob"] as const) {
    const f = res[m].bind(res) as () => Promise<never>;
    res[m] = () => f().finally(read);
  }
  return res;
}

/** The page with one table, and every table save held until the test calls its `answer`: however slow the machine, it is on its way till then. */
async function open() {
  const saves: Save[] = [];
  const arrivals: (() => void)[] = [];
  // Every call to the register but the plan's reads, in order: "PATCH /v1/tables/<id> {...}".
  const sent: string[] = [];
  let rows: Table[] = [{ ...existing }];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const path = new URL(request.url, "http://localhost:3000").pathname.replace(/^\/api/, "");
    if (request.method === "PATCH" && path.startsWith("/v1/tables/")) {
      const body = JSON.parse(await request.text()) as Partial<Table>;
      sent.push(`PATCH ${path} ${JSON.stringify(body)}`);
      const row = rows.find((r) => r.id === path.slice("/v1/tables/".length));
      if (!row) return json(404, { code: "not_found", message: "No such table" });
      Object.assign(row, body);
      return json(200, { data: row, warnings: [] });
    }
    if (request.method === "POST" && path === "/v1/tables") {
      const body = JSON.parse(await request.text()) as Table;
      return new Promise<Response>((resolve) => {
        const answer = (ok: boolean) =>
          act(
            () =>
              new Promise<void>((taken) => {
                // What the page does with an answer it has read runs in microtasks: one turn of the event loop later it is done.
                const read = () => void setImmediate(taken);
                if (!ok) return resolve(watch(json(409, { code: "conflict", message: "The table was refused" }), read));
                const saved = { ...body, legacy_id: null, archived: false };
                rows = [...rows, saved];
                resolve(watch(json(201, { data: saved, warnings: [] }), read));
              }),
          );
        saves.push({ body, answer });
        for (const f of arrivals.splice(0)) f();
      });
    }
    if (request.method === "GET" && path === "/v1/tables") return json(200, { data: rows });
    if (request.method === "GET" && path === "/v1/areas") return json(200, { data: [area] });
    if (request.method === "GET" && path === "/v1/decor") return json(200, { data: [] });
    if (request.method === "GET" && path === "/v1/channel-links") return json(200, { data: [{ id: "l-1", enabled: true, outlet_id: OUTLET }] });
    return json(404, { code: "not_found", message: `Not stubbed: ${request.method} ${path}` });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
  const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <FloorView outlets={[outlet]} scope={{ brandId: null, outletId: null }} initialOutletId={OUTLET} initialAreas={[area]} initialTables={[existing]} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  /** Every read and save the page started has been answered and taken in. */
  const quiet = () => whenClient(qc, "every read and save to be answered", () => qc.isFetching() === 0 && qc.isMutating() === 0);
  /** Until the cache's plan holds `done` of the table with this id (undefined once it is off the plan). */
  const cached = (id: string, done: (t: Table | undefined) => boolean) => whenClient(qc, `table ${id} on the cached plan to change`, () => done(qc.getQueryData<Table[]>(keys.tables(OUTLET))?.find((t) => t.id === id)));
  /** Until `n` table saves have reached the register (on their way, not answered). */
  const posted = (n: number) => act(() => deadline(`${n} table save(s) to reach the register`, new Promise<void>(function wait(resolve) { if (saves.length >= n) resolve(); else arrivals.push(() => wait(resolve)); })));
  await quiet();
  await press(button("Add table"));
  const tray = () => document.querySelector<HTMLElement>('[aria-label="Tables to add"]');
  const item = (label: string) => [...tray()!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label")?.startsWith(`${label},`))!;
  const tiles = () => [...document.querySelectorAll<HTMLElement>("[data-table-id]")];
  const tile = (id: string) => document.querySelector<HTMLElement>(`[data-table-id="${id}"]`);
  const place = (el: HTMLElement) => ({ x: Number(el.dataset.x), y: Number(el.dataset.y), w: Number(el.dataset.w), h: Number(el.dataset.h) });
  const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((a) => a.textContent ?? "");
  return { view, saves, sent, rows: () => rows, tray, item, tiles, tile, place, alerts, quiet, cached, posted };
}

/** Add a preset as a click does, without waiting for anything after it. */
const add = (el: HTMLElement) => act(() => el.click());

test("the tray says how to use it to assistive technology only", async () => {
  const p = await open();
  const tray = p.tray()!;
  assert.ok(tray, "the tray is open");
  const hint = document.getElementById(tray.getAttribute("aria-describedby") ?? "");
  assert.equal(hint?.textContent?.trim(), "Drag one onto the plan, or select it to add it.");
  assert.ok(hint.classList.contains("sr-only"), "the description is visually hidden");
  // Nothing else on the page carries the sentence.
  const others = [...document.querySelectorAll("p, span, div")].filter((el) => el !== hint && !el.contains(hint) && el.textContent?.includes("Drag one onto the plan"));
  assert.deepEqual(others.map((el) => el.outerHTML), []);
  await p.view.unmount();
});

test("each item names its shape and its seats to assistive technology", async () => {
  const p = await open();
  const names = [...p.tray()!.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(names, ["Square for 2, 2 seats", "Square for 4, 4 seats", "Round for 4, 4 seats", "Long for 6, 6 seats", "Long for 8, 8 seats", "Bar seat, 1 seat"]);
  // What shows is the drawing and the seats, with no icon beside them.
  const first = p.tray()!.querySelector("button")!;
  assert.equal(first.textContent, "2 seats");
  assert.equal(first.querySelectorAll("svg").length, 1);
  await p.view.unmount();
});

test("a table added while its save is on its way is on the plan, selected and focused at once, and stays put when the save lands", async () => {
  const p = await open();
  await add(p.item("Round for 4"));
  await p.posted(1);
  assert.equal(p.saves.length, 1, "the save is on its way");
  const id = p.saves[0]!.body.id;
  const el = p.tile(id);
  assert.ok(el, `the new table is on the plan before the answer: ${p.tiles().map((t) => t.getAttribute("aria-label")).join(" | ")}`);
  assert.match(el.getAttribute("aria-label")!, /^T2, 4 seats, round/);
  assert.equal(el.getAttribute("aria-pressed"), "true");
  assert.equal(document.activeElement, el);
  const before = p.place(el);
  assert.deepEqual({ x: before.x, y: before.y }, { x: p.saves[0]!.body.x, y: p.saves[0]!.body.y });
  await p.saves[0]!.answer(true);
  await p.quiet();
  const after = p.tile(id);
  assert.equal(after, el, "the same element, so focus and a drag on it survive");
  assert.deepEqual(p.place(after), before);
  assert.equal(after.getAttribute("aria-pressed"), "true");
  assert.equal(document.activeElement, after);
  assert.deepEqual(p.alerts(), []);
  await p.view.unmount();
});

test("a refused save takes the table off the plan and shows the refusal", async () => {
  const p = await open();
  await add(p.item("Square for 4"));
  await p.posted(1);
  const id = p.saves[0]!.body.id;
  assert.ok(p.tile(id));
  await p.saves[0]!.answer(false);
  await p.cached(id, (t) => t === undefined);
  assert.equal(p.tile(id), null);
  assert.ok(p.alerts().some((a) => a.includes("The table was refused")), p.alerts().join(" | "));
  assert.equal(p.tiles().length, 1);
  await p.view.unmount();
});

test("three quick adds get three names and three places of their own, whatever order the answers come in", async () => {
  const p = await open();
  for (const label of ["Square for 2", "Square for 2", "Long for 6"]) await add(p.item(label));
  await p.posted(3);
  assert.equal(p.saves.length, 3);
  const names = p.saves.map((s) => s.body.name);
  assert.equal(new Set(names).size, 3, names.join(", "));
  const shown = () => p.tiles().map((el) => p.place(el));
  const apart = (boxes: { x: number; y: number; w: number; h: number }[]) => boxes.every((a, i) => boxes.every((b, j) => i === j || a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h));
  const placed = shown();
  assert.equal(placed.length, 4);
  assert.ok(apart(placed), JSON.stringify(placed));
  for (const s of [...p.saves].reverse()) await s.answer(true);
  await p.quiet();
  assert.deepEqual(shown(), placed);
  assert.deepEqual(p.tiles().map((el) => el.getAttribute("aria-label")!.split(",")[0]).sort(), ["T1", ...names].sort());
  // The last one added is still the one selected.
  assert.equal(p.tile(p.saves[2]!.body.id)!.getAttribute("aria-pressed"), "true");
  await p.view.unmount();
});

test("the arrow keys move between the items, and Escape closes the tray and gives the focus back to Add table", async () => {
  const p = await open();
  const items = [...p.tray()!.querySelectorAll<HTMLButtonElement>("button")];
  assert.deepEqual(items.map((b) => b.tabIndex), [0, -1, -1, -1, -1, -1], "one stop in the tab order");
  await act(() => items[0]!.focus());
  const key = (k: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
  await key("ArrowRight");
  assert.equal(document.activeElement, items[1]);
  await key("ArrowLeft");
  await key("ArrowLeft");
  assert.equal(document.activeElement, items[5], "it wraps round");
  await key("Escape");
  assert.equal(p.tray(), null);
  assert.equal(document.activeElement, button("Add table"));
  await p.view.unmount();
});

const pointer = (type: string, target: EventTarget, clientX: number, clientY: number) =>
  act(() => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX, clientY, pointerId: 1, button: 0, isPrimary: true })));
const plan = () => document.querySelector<HTMLElement>('[role="application"]')!;
/** Where a table's middle is on screen: the test DOM has no layout, so the plan is at 0,0 and the drawing where its styles put it. */
function middle(el: HTMLElement) {
  const drawing = el.parentElement!;
  return { x: parseFloat(drawing.style.left) + parseFloat(el.style.left) + parseFloat(el.style.width) / 2, y: parseFloat(drawing.style.top) + parseFloat(el.style.top) + parseFloat(el.style.height) / 2 };
}
/** Take a table by its middle and move it this many cells; let go on the plan unless told otherwise. */
async function drag(el: HTMLElement, dx: number, dy: number, release: "plan" | "held" = "plan") {
  const cell = Number(plan().dataset.cell);
  const from = middle(el);
  await pointer("pointerdown", el, from.x, from.y);
  await pointer("pointermove", plan(), from.x + dx * cell, from.y + dy * cell);
  if (release === "plan") await pointer("pointerup", plan(), from.x + dx * cell, from.y + dy * cell);
  return { x: from.x + dx * cell, y: from.y + dy * cell };
}

test("a refused add drops the changes queued behind it: no request for a table that is not there, and one refusal on show", async () => {
  const p = await open();
  await add(p.item("Square for 2"));
  await p.posted(1);
  const id = p.saves[0]!.body.id;
  const start = p.place(p.tile(id)!);
  await drag(p.tile(id)!, 0, 1);
  await p.cached(id, (t) => t?.y === start.y + 1);
  await drag(p.tile(id)!, 1, 0);
  await p.cached(id, (t) => t?.x === start.x + 1);
  await p.saves[0]!.answer(false);
  await p.quiet();
  assert.deepEqual(p.sent, [], "nothing is sent for the refused table");
  assert.equal(p.tile(id), null, "the table is off the plan");
  const shown = p.alerts().filter((a) => a.trim());
  assert.deepEqual(shown, ["The table was refused"], shown.join(" | "));
  await p.view.unmount();
});

test("a table refused while in hand ends its drag: the background deselects and the next drag of another table saves", async () => {
  const p = await open();
  await add(p.item("Square for 2"));
  await p.posted(1);
  const id = p.saves[0]!.body.id;
  const at = await drag(p.tile(id)!, 0, 1, "held");
  await p.saves[0]!.answer(false);
  await p.cached(id, (t) => t === undefined);
  assert.equal(p.tile(id), null);
  // Let go away from the plan, where it never hears of it.
  await pointer("pointerup", document.body, at.x, at.y + 400);
  const t1 = p.tile(existing.id)!;
  await drag(t1, 0, 3);
  await p.quiet();
  assert.deepEqual(p.sent, [`PATCH /v1/tables/${existing.id} {"x":0,"y":3,"w":2,"h":2}`]);
  assert.equal(p.tile(existing.id)!.getAttribute("aria-pressed"), "true");
  await pointer("pointerdown", plan(), 2, 2);
  assert.equal(p.tile(existing.id)!.getAttribute("aria-pressed"), "false", "a tap on the background deselects");
  await p.view.unmount();
});

test("a new table moved and renamed before its save answers gets both changes, once each, once the save lands", async () => {
  const p = await open();
  await add(p.item("Square for 2"));
  await p.posted(1);
  const id = p.saves[0]!.body.id;
  const first = p.saves[0]!.body;
  await drag(p.tile(id)!, 0, 3);
  await p.cached(id, (t) => t?.y === first.y + 3);
  // The typing pause that saves the name is run on a mocked clock: past it at once, rather than waited out.
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await type("Name", "Window");
    await act(async () => mock.timers.tick(1000));
  } finally {
    mock.timers.reset();
  }
  await p.cached(id, (t) => t?.name === "Window");
  assert.deepEqual(p.sent, [], "both wait for the save");
  await p.saves[0]!.answer(true);
  await p.quiet();
  assert.deepEqual(p.sent, [`PATCH /v1/tables/${id} ${JSON.stringify({ x: first.x, y: first.y + 3, w: 2, h: 2 })}`, `PATCH /v1/tables/${id} {"name":"Window"}`]);
  assert.deepEqual(p.rows().find((r) => r.id === id), { ...first, x: first.x, y: first.y + 3, name: "Window", legacy_id: null, archived: false });
  assert.deepEqual(p.alerts().filter((a) => a.trim()), []);
  await p.view.unmount();
});
