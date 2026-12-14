import { button, deadline, mount, press, type } from "../../../../test/dom";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Area, Decor, Outlet, Table } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { OP_MIN_ROLE } from "@/lib/op-roles";
import { keys } from "@/lib/query";
import { FloorView } from "./FloorView";

/** The editor's decor against a stubbed register: its text panel, and what a refused save leaves on the plan. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const OUTLET = "00000000-0000-4000-8000-000000000001";
const AREA = "00000000-0000-4000-8000-000000000002";
const outlet = { id: OUTLET, name: "Main", archived: false } as unknown as Outlet;
const area = { id: AREA, outlet_id: OUTLET, name: "Dining", sort: 0, legacy_id: null } as Area;
const table: Table = { id: "00000000-0000-4000-8000-000000000003", outlet_id: OUTLET, area_id: AREA, name: "T1", seats: 2, shape: "square", x: 0, y: 0, w: 2, h: 2, legacy_id: null, archived: false };
const bar: Decor = { id: "00000000-0000-4000-8000-000000000004", outlet_id: OUTLET, area_id: AREA, kind: "bar", label: "Bar", x: 4, y: 0, w: 4, h: 1, archived: false };

// The query client tells the page of a change in a microtask rather than a zero timer, so an act() that waits for the
// register's answer sees it on the page, in order: no test waits a fixed time.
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

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * The page with one table and one bar. `refuse` makes the register turn down every decor save, but only when the test
 * says so (`refuse()`): until then the save is on its way, however slow or busy the machine, so what the plan shows
 * meanwhile can be checked without a race. `accept` turns the register back to saving them.
 */
async function open(opts: { refuse?: boolean; role?: string; tables?: Table[]; holdFirstLoad?: boolean; decor?: Decor[] } = {}) {
  // `holdFirstLoad` keeps the page's first read of the decor on its way until the test lets it land (releaseLoad());
  // holdNextLoad() does the same for its next read.
  let releaseLoad = () => {};
  let loadHeld: Promise<void> | null = null;
  const holdNextLoad = () => void (loadHeld = new Promise<void>((r) => (releaseLoad = r)));
  if (opts.holdFirstLoad) holdNextLoad();
  const tables = opts.tables ?? [table];
  const sent: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const initialDecor = opts.decor ?? [bar];
  const stored: Decor[] = initialDecor.map((d) => ({ ...d }));
  let refusing = opts.refuse ?? false;
  const waiting: (() => void)[] = [];
  let arrived = () => {};
  let arrival = new Promise<void>((r) => (arrived = r));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const path = new URL(request.url, "http://localhost:3000").pathname.replace(/^\/api/, "");
    if (path.startsWith("/v1/decor") && request.method !== "GET") {
      const body = JSON.parse(await request.text()) as Record<string, unknown>;
      sent.push({ method: request.method, path, body });
      // A refusal lands when the test lets it (refuse()), so the plan can be seen before it does.
      if (refusing)
        return new Promise<Response>((r) => {
          waiting.push(() => r(json(409, { code: "conflict", message: "The register refused it" })));
          arrived();
        });
      if (request.method === "POST") {
        const made = { ...(body as unknown as Decor), label: null, archived: false };
        stored.push(made);
        return json(201, { data: made, events: [], warnings: [] });
      }
      const row = stored.find((d) => d.id === path.slice("/v1/decor/".length))!;
      Object.assign(row, body);
      return json(200, { data: row, events: [], warnings: [] });
    }
    if (request.method === "GET" && path === "/v1/decor") {
      const data = stored.filter((d) => !d.archived).map((d) => ({ ...d }));
      const held = loadHeld;
      loadHeld = null;
      if (held) await held;
      return json(200, { data });
    }
    if (request.method === "GET" && path === "/v1/tables") return json(200, { data: tables });
    if (request.method === "GET" && path === "/v1/areas") return json(200, { data: [area] });
    if (request.method === "GET" && path === "/v1/channel-links") return json(200, { data: [{ id: "l-1", enabled: true, outlet_id: OUTLET }] });
    return json(404, { code: "not_found", message: `Not stubbed: ${request.method} ${path}` });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role: opts.role ?? "admin" }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
  const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <FloorView outlets={[outlet]} scope={{ brandId: null, outletId: null }} initialOutletId={OUTLET} initialAreas={[area]} initialTables={tables} initialDecor={initialDecor} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  /** Every read and save the page started has been answered and taken in. */
  const quiet = () => whenClient(qc, "every read and save to be answered", () => qc.isFetching() === 0 && qc.isMutating() === 0);
  /** Every read has been answered and taken in (a save may still be on its way). */
  const loaded = () => whenClient(qc, "every read to be answered", () => qc.isFetching() === 0);
  // The page's first reads (the decor among them) have landed, unless the test holds the decor's.
  if (!opts.holdFirstLoad) await quiet();
  const tile = (id: string) => document.querySelector<HTMLElement>(`[data-table-id="${id}"]`);
  const shapes = () => [...document.querySelectorAll<HTMLElement>("[data-table-id]")].filter((el) => el.dataset.tableId !== table.id);
  const patches = () => sent.filter((s) => s.method === "PATCH").map((s) => s.body);
  /** Wait for a decor save to reach the register (it is on its way, not answered), and the page to show it pending. */
  const onItsWay = () => act(() => deadline("a decor save to reach the register", arrival));
  /** Refuse every decor save that has reached the register, and let the page take the answers in (and read again). */
  const refuse = async () => {
    await onItsWay();
    arrival = new Promise<void>((r) => (arrived = r));
    for (const answer of waiting.splice(0)) answer();
    // A held read: up to the moment the page asks for it, which it does once it has taken the refusal in.
    await (loadHeld ? whenClient(qc, "the decor to be read again", () => qc.isFetching({ queryKey: keys.decor(OUTLET) }) > 0) : quiet());
  };
  const accept = () => void (refusing = false);
  return { view, qc, sent, patches, tile, shapes, onItsWay, refuse, accept, quiet, loaded, holdNextLoad, releaseLoad: () => releaseLoad() };
}

const key = (el: HTMLElement, k: string) => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const selectBar = (p: Awaited<ReturnType<typeof open>>) => act(async () => key(p.tile(bar.id)!, "Enter"));
const textField = () => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim() === "Text")!;
  return document.getElementById(label.htmlFor) as HTMLInputElement;
};
const submit = () => act(async () => textField().form!.requestSubmit());
const blur = () => act(async () => void textField().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));

test("the text saves on Enter, trimmed", async () => {
  const p = await open();
  await selectBar(p);
  await type("Text", "  Pass  ");
  await submit();
  await p.quiet();
  assert.deepEqual(p.patches(), [{ label: "Pass" }]);
});

test("the text saves on leaving the field", async () => {
  const p = await open();
  await selectBar(p);
  await type("Text", "Coffee");
  await act(async () => void textField().focus());
  await blur();
  await p.quiet();
  assert.deepEqual(p.patches(), [{ label: "Coffee" }]);
});

test("an emptied text is saved as none (null)", async () => {
  const p = await open();
  await selectBar(p);
  await type("Text", "   ");
  await submit();
  await p.quiet();
  assert.deepEqual(p.patches(), [{ label: null }]);
});

test("24 characters save; 25 are refused in the field and never sent", async () => {
  const p = await open();
  await selectBar(p);
  // The typing pause that saves the text is run on a mocked clock: past it at once, rather than waited out.
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await type("Text", "x".repeat(25));
    await act(async () => mock.timers.tick(1000));
  } finally {
    mock.timers.reset();
  }
  await submit();
  await p.quiet();
  assert.deepEqual(p.patches(), []);
  assert.ok(document.body.textContent?.includes("Up to 24 characters"));
  await type("Text", "x".repeat(24));
  await submit();
  await p.quiet();
  assert.deepEqual(p.patches(), [{ label: "x".repeat(24) }]);
});

test("a move the register refuses puts the shape back where the register has it", async () => {
  const p = await open({ refuse: true });
  await selectBar(p);
  await act(async () => key(p.tile(bar.id)!, "ArrowDown"));
  // Shown at once where it was nudged to, and still there while the save is on its way.
  assert.equal(p.tile(bar.id)!.dataset.y, "1");
  await p.onItsWay();
  assert.equal(p.tile(bar.id)!.dataset.y, "1");
  await p.refuse();
  assert.deepEqual(p.patches(), [{ x: 4, y: 1, w: 4, h: 1 }]);
  assert.equal(p.tile(bar.id)!.dataset.y, "0", "back where the register has it");
});

test("a nudge made as the page's first read of the plan comes in keeps its place", async () => {
  // The read is held, so the nudge can be made at the one moment that matters: its answer is in, and the query client
  // is about to write it to the plan. A nudge right after the page opens can meet it there.
  const p = await open({ holdFirstLoad: true, refuse: true });
  await selectBar(p);
  const load = p.qc.getQueryCache().find<Decor[]>({ queryKey: keys.decor(OUTLET) })!;
  const write = load.setData.bind(load);
  load.setData = (data, options) => {
    if (!options?.manual) {
      load.setData = write;
      key(p.tile(bar.id)!, "ArrowDown");
    }
    return write(data, options);
  };
  p.releaseLoad();
  await p.loaded();
  await p.onItsWay();
  assert.deepEqual(p.patches(), [{ x: 4, y: 1, w: 4, h: 1 }]);
  assert.equal(p.tile(bar.id)!.dataset.y, "1", "the read that left before the nudge does not put the shape back");
  await p.refuse();
});

test("a shape whose save is refused leaves the plan", async () => {
  const p = await open({ refuse: true });
  await press(button("Add decor"));
  const pillar = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Decor to add"] button')].find((b) => b.getAttribute("aria-label") === "Pillar")!;
  await act(() => pillar.click());
  // On the plan at once, under the id it is saved with.
  const posted = p.sent.find((s) => s.method === "POST")!;
  assert.ok(p.tile(posted.body.id as string) !== null, "the new shape shows before the answer");
  await p.onItsWay();
  assert.ok(p.tile(posted.body.id as string) !== null, "and while it is on its way");
  await p.refuse();
  assert.equal(p.tile(posted.body.id as string), null, "gone once the register refused it");
  assert.deepEqual(p.shapes().map((el) => el.dataset.tableId), [bar.id]);
  assert.ok(document.body.textContent?.includes("The register refused it"), document.body.textContent ?? "");
});

const aside = () => document.querySelector("main aside, aside")!;
const deleteButton = () => [...aside().querySelectorAll("button")].find((b) => b.textContent?.trim() === "Delete")!;

test("a refused text stays in the field, marked not saved with the register's reason, until it is typed back", async () => {
  const p = await open({ refuse: true });
  await selectBar(p);
  await type("Text", "Pass");
  await submit();
  await p.refuse();
  assert.deepEqual(p.patches(), [{ label: "Pass" }]);
  assert.ok(aside().querySelector('[role="alert"]') !== null, "the refusal is on show");
  // The plan has the register's text again; the field keeps what was typed, and says it did not save.
  assert.equal(p.tile(bar.id)!.getAttribute("aria-label"), "Bar, Bar");
  assert.equal(textField().value, "Pass");
  assert.match(aside().querySelector('[role="alert"]')?.textContent ?? "", /The register refused it/);
  // Typed back to the register's text: nothing is left unsaved, and nothing is sent.
  await type("Text", "Bar");
  await submit();
  await p.quiet();
  assert.equal(aside().querySelector('[role="alert"]'), null);
  assert.deepEqual(p.patches(), [{ label: "Pass" }]);
});

test("Delete waits while a save of the shape is on its way, as Archive does for a table", async () => {
  const p = await open({ refuse: true });
  await selectBar(p);
  assert.equal(deleteButton().disabled || deleteButton().getAttribute("aria-disabled") === "true" || deleteButton().hasAttribute("data-disabled"), false);
  await type("Text", "Pass");
  await submit();
  await p.onItsWay();
  assert.ok(deleteButton().disabled || deleteButton().hasAttribute("data-disabled"), "disabled while the save is pending");
  await p.refuse();
  assert.ok(!deleteButton().disabled && !deleteButton().hasAttribute("data-disabled"), "enabled again once it has settled");
});

test("an area with decor and no tables still says it has no tables", async () => {
  await open({ tables: [] });
  assert.ok(document.body.textContent?.includes("No tables in Dining yet"), document.body.textContent ?? "");
});

test("the side panel promises dragging decor only to someone who may change it", async () => {
  // A role that may change tables but not decor (no such role today: tables are an Admin's too).
  const was = { create: OP_MIN_ROLE["tables.create"], update: OP_MIN_ROLE["tables.update"] };
  Object.assign(OP_MIN_ROLE, { "tables.create": "manager", "tables.update": "manager" });
  try {
    const p = await open({ role: "manager" });
    const hint = aside().textContent ?? "";
    assert.match(hint, /Drag to move/);
    assert.doesNotMatch(hint, /decor/);
    await p.view.unmount();
  } finally {
    Object.assign(OP_MIN_ROLE, { "tables.create": was.create, "tables.update": was.update });
  }
  await open();
  assert.match(aside().textContent ?? "", /Select a table or decor to edit it/);
});

const alert = () => aside()?.querySelector('[role="alert"]')?.textContent ?? "";

test("a refused Delete brings the shape back with the register's reason in its panel, until a later save of it goes through", async () => {
  const p = await open({ refuse: true });
  await selectBar(p);
  await press(deleteButton());
  await press(button("Delete bar"));
  await p.refuse();
  assert.ok(p.tile(bar.id) !== null && alert().includes("The register refused it"), "the shape is back, its panel saying why");
  assert.deepEqual(p.patches(), [{ archived: true }]);
  // Still there once the plan has been read again: nothing it shows is the refused change, but the change did not save.
  await p.quiet();
  assert.match(alert(), /The register refused it/);
  // A later save of the shape that goes through ends it.
  p.accept();
  await type("Text", "Pass");
  await submit();
  await p.quiet();
  assert.equal(alert(), "", "gone once a save of the shape went through");
});

test("a refused Delete puts the shape back in its place among the others, and says why under the plan while another piece is selected", async () => {
  // Three shapes, the bar in the middle: it comes back between the others, in the same layer and keyboard order.
  const wall: Decor = { ...bar, id: "00000000-0000-4000-8000-000000000005", kind: "wall", label: null, x: 0, y: 4, w: 4, h: 1 };
  const plant: Decor = { ...bar, id: "00000000-0000-4000-8000-000000000006", kind: "plant", label: null, x: 6, y: 4, w: 1, h: 1 };
  const p = await open({ refuse: true, decor: [wall, bar, plant] });
  await selectBar(p);
  await press(deleteButton());
  await press(button("Delete bar"));
  // The table is selected while the Delete is on its way: the refusal is said under the plan, not in a panel.
  await act(async () => key(p.tile(table.id)!, "Enter"));
  // Checked before the plan is read again, which would put it back in order by itself.
  p.holdNextLoad();
  await p.refuse();
  assert.deepEqual(p.shapes().map((el) => el.dataset.tableId), [wall.id, bar.id, plant.id]);
  p.releaseLoad();
  await p.quiet();
  assert.deepEqual(p.shapes().map((el) => el.dataset.tableId), [wall.id, bar.id, plant.id]);
  assert.equal(alert(), "");
  const underPlan = [...document.querySelectorAll('[role="alert"]')].filter((el) => !aside().contains(el));
  assert.ok(underPlan.some((el) => el.textContent?.includes("The register refused it")), "the refusal is said under the plan");
});

test("a refused resize puts the shape back with the register's reason in its panel, until a later save of it goes through", async () => {
  const p = await open({ refuse: true });
  await selectBar(p);
  // Drag the resize handle one cell to the right: the bar's right edge, measured from its own box on the plan.
  const box = p.tile(bar.id)!.style;
  const cell = parseFloat(box.width) / bar.w;
  const handle = p.tile(bar.id)!.querySelector<HTMLElement>("[data-resize]")!;
  const canvas = document.querySelector<HTMLElement>('[role="application"]')!;
  const at = (x: number, y: number) => ({ bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, button: 0, isPrimary: true });
  const x0 = parseFloat(box.left) + parseFloat(box.width) - 2;
  const y0 = parseFloat(box.top) + parseFloat(box.height) - 2;
  await act(() => void handle.dispatchEvent(new PointerEvent("pointerdown", at(x0, y0))));
  await act(() => void canvas.dispatchEvent(new PointerEvent("pointermove", at(x0 + cell, y0))));
  await act(() => void canvas.dispatchEvent(new PointerEvent("pointerup", at(x0 + cell, y0))));
  assert.equal(p.tile(bar.id)!.dataset.w ?? String(parseFloat(p.tile(bar.id)!.style.width) / cell), String(bar.w + 1), "shown at its new size at once");
  await p.refuse();
  assert.deepEqual(p.patches(), [{ x: 4, y: 0, w: 5, h: 1 }]);
  assert.equal(Math.round(parseFloat(p.tile(bar.id)!.style.width) / cell), bar.w, "back at the size the register has");
  assert.match(alert(), /The register refused it/, "its panel says why");
  p.accept();
  await act(async () => key(p.tile(bar.id)!, "ArrowDown"));
  await p.quiet();
  assert.equal(alert(), "", "gone once a save of the shape went through");
});
