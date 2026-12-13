import { button, mount, press, settle, type } from "../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Area, Decor, Outlet, Table } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { OP_MIN_ROLE } from "@/lib/op-roles";
import { FloorView } from "./FloorView";

/** The editor's decor against a stubbed register: its text panel, and what a refused save leaves on the plan. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const OUTLET = "00000000-0000-4000-8000-000000000001";
const AREA = "00000000-0000-4000-8000-000000000002";
const outlet = { id: OUTLET, name: "Main", archived: false } as unknown as Outlet;
const area = { id: AREA, outlet_id: OUTLET, name: "Dining", sort: 0, legacy_id: null } as Area;
const table: Table = { id: "00000000-0000-4000-8000-000000000003", outlet_id: OUTLET, area_id: AREA, name: "T1", seats: 2, shape: "square", x: 0, y: 0, w: 2, h: 2, legacy_id: null, archived: false };
const bar: Decor = { id: "00000000-0000-4000-8000-000000000004", outlet_id: OUTLET, area_id: AREA, kind: "bar", label: "Bar", x: 4, y: 0, w: 4, h: 1, archived: false };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The page with one table and one bar. `refuse` makes the register turn down every decor save. */
async function open(opts: { refuse?: boolean; role?: string; tables?: Table[] } = {}) {
  const tables = opts.tables ?? [table];
  const sent: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const stored: Decor[] = [{ ...bar }];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const path = new URL(request.url, "http://localhost:3000").pathname.replace(/^\/api/, "");
    if (path.startsWith("/v1/decor") && request.method !== "GET") {
      const body = JSON.parse(await request.text()) as Record<string, unknown>;
      sent.push({ method: request.method, path, body });
      // A refusal takes a moment, so the plan can be seen before it lands.
      if (opts.refuse) return new Promise<Response>((r) => setTimeout(() => r(json(409, { code: "conflict", message: "The register refused it" })), 30));
      if (request.method === "POST") {
        const made = { ...(body as unknown as Decor), label: null, archived: false };
        stored.push(made);
        return json(201, { data: made, events: [], warnings: [] });
      }
      const row = stored.find((d) => d.id === path.slice("/v1/decor/".length))!;
      Object.assign(row, body);
      return json(200, { data: row, events: [], warnings: [] });
    }
    if (request.method === "GET" && path === "/v1/decor") return json(200, { data: stored.filter((d) => !d.archived) });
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
            <FloorView outlets={[outlet]} scope={{ brandId: null, outletId: null }} initialOutletId={OUTLET} initialAreas={[area]} initialTables={tables} initialDecor={[bar]} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(20);
  const tile = (id: string) => document.querySelector<HTMLElement>(`[data-table-id="${id}"]`);
  const shapes = () => [...document.querySelectorAll<HTMLElement>("[data-table-id]")].filter((el) => el.dataset.tableId !== table.id);
  const patches = () => sent.filter((s) => s.method === "PATCH").map((s) => s.body);
  return { view, sent, patches, tile, shapes };
}

const selectBar = async (p: Awaited<ReturnType<typeof open>>) => {
  await act(() => void p.tile(bar.id)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  await settle(20);
};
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
  await settle(20);
  assert.deepEqual(p.patches(), [{ label: "Pass" }]);
});

test("the text saves on leaving the field", async () => {
  const p = await open();
  await selectBar(p);
  await type("Text", "Coffee");
  await act(async () => void textField().focus());
  await blur();
  await settle(20);
  assert.deepEqual(p.patches(), [{ label: "Coffee" }]);
});

test("an emptied text is saved as none (null)", async () => {
  const p = await open();
  await selectBar(p);
  await type("Text", "   ");
  await submit();
  await settle(20);
  assert.deepEqual(p.patches(), [{ label: null }]);
});

test("24 characters save; 25 are refused in the field and never sent", async () => {
  const p = await open();
  await selectBar(p);
  await type("Text", "x".repeat(25));
  await submit();
  await settle(500);
  assert.deepEqual(p.patches(), []);
  assert.ok(document.body.textContent?.includes("Up to 24 characters"));
  await type("Text", "x".repeat(24));
  await submit();
  await settle(20);
  assert.deepEqual(p.patches(), [{ label: "x".repeat(24) }]);
});

test("a move the register refuses puts the shape back where the register has it", async () => {
  const p = await open({ refuse: true });
  await selectBar(p);
  await act(() => void p.tile(bar.id)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })));
  // Shown at once where it was nudged to.
  assert.equal(p.tile(bar.id)!.dataset.y, "1");
  await settle(100);
  assert.deepEqual(p.patches(), [{ x: 4, y: 1, w: 4, h: 1 }]);
  assert.equal(p.tile(bar.id)!.dataset.y, "0", "back where the register has it");
});

test("a shape whose save is refused leaves the plan", async () => {
  const p = await open({ refuse: true });
  await press(button("Add decor"));
  const pillar = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Decor to add"] button')].find((b) => b.getAttribute("aria-label") === "Pillar")!;
  await act(() => pillar.click());
  // On the plan at once, under the id it is saved with.
  const posted = p.sent.find((s) => s.method === "POST")!;
  assert.ok(p.tile(posted.body.id as string) !== null, "the new shape shows before the answer");
  await settle(100);
  assert.ok(p.tile(posted.body.id as string) === null, "gone once the register refused it");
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
  await settle(100);
  assert.deepEqual(p.patches(), [{ label: "Pass" }]);
  // The plan has the register's text again; the field keeps what was typed, and says it did not save.
  assert.equal(p.tile(bar.id)!.getAttribute("aria-label"), "Bar, Bar");
  assert.equal(textField().value, "Pass");
  assert.match(aside().querySelector('[role="alert"]')?.textContent ?? "", /The register refused it/);
  // Typed back to the register's text: nothing is left unsaved, and nothing is sent.
  await type("Text", "Bar");
  await submit();
  await settle(20);
  assert.equal(aside().querySelector('[role="alert"]'), null);
  assert.deepEqual(p.patches(), [{ label: "Pass" }]);
});

test("Delete waits while a save of the shape is on its way, as Archive does for a table", async () => {
  const p = await open({ refuse: true });
  await selectBar(p);
  assert.equal(deleteButton().disabled || deleteButton().getAttribute("aria-disabled") === "true" || deleteButton().hasAttribute("data-disabled"), false);
  await type("Text", "Pass");
  await submit();
  await settle(5);
  assert.ok(deleteButton().disabled || deleteButton().hasAttribute("data-disabled"), "disabled while the save is pending");
  await settle(100);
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
