import { settle, mount } from "../../../test/dom";
import { act } from "react";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import type { PrintJob } from "../api/types";
import { PrintersView } from "../screens/shift/PrintersView";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { PosProvider, type PosContextValue } from "./PosContext";
import { PrintBanner } from "./PrintBanner";

/**
 * The banner and the Printers page on screen together, against a register that keeps tickets as the real one does: a move
 * leaves the ticket rerouted and makes a new one, a retry makes a second beside the first, and a new ticket is late only
 * after 10 seconds. "All tickets printed" shows only once every late ticket has.
 */

type Row = PrintJob & { late: boolean };
const PRINTERS = [
  { id: "kitchen", name: "Kitchen", backup_printer_id: "bar" },
  { id: "bar", name: "Bar", backup_printer_id: "kitchen" },
].map((p) => ({ ...p, outlet_id: "outlet-1", role: "kitchen", station_id: null, is_default_kitchen: false, supports_status: false, archived: false }));
const LINE = "All tickets printed";

let jobs: Row[] = [];
let seq = 0;
let qc!: QueryClient;
let screen!: HTMLElement;

const add = (printer_id: string, more: Partial<Row> = {}): Row => {
  const row = { id: `j${++seq}`, outlet_id: "outlet-1", printer_id, printer_name: PRINTERS.find((p) => p.id === printer_id)!.name, kind: "kitchen", order_id: null, status: "queued", copies: 1, copy_no: 1, last_error: null, reprint_of: null, rerouted_to: null, rerouted_from: null, created_at: new Date(1_800_000_000_000 + seq).toISOString(), age_seconds: 20, late: false, ...more } as unknown as Row;
  jobs.push(row);
  return row;
};
const isLate = (j: Row) => j.late && ["queued", "claimed", "failed"].includes(j.status);

async function register(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(new URL(String(input), "http://till.test"), init);
  const url = new URL(req.url);
  const answer = (data: unknown) => new Response(JSON.stringify({ data: structuredClone(data), next_cursor: null, events: [], warnings: [] }), { status: 200, headers: { "content-type": "application/json" } });
  if (url.pathname.endsWith("/reroute")) {
    const body = (await req.json()) as { job_ids: string[]; printer_id?: string };
    return answer(
      body.job_ids.map((id) => {
        const from = jobs.find((j) => j.id === id)!;
        const to = add(body.printer_id ?? PRINTERS.find((p) => p.id === from.printer_id)!.backup_printer_id, { rerouted_from: id });
        Object.assign(from, { status: "rerouted", rerouted_to: to.id });
        return to;
      }),
    );
  }
  const retried = /print-jobs\/([^/]+)\/reprint$/.exec(url.pathname);
  if (retried) return answer([add(jobs.find((j) => j.id === retried[1])!.printer_id, { reprint_of: retried[1]! })]);
  if (url.pathname.endsWith("/print-jobs")) return answer(url.searchParams.get("late") === "true" ? jobs.filter(isLate) : jobs);
  if (url.pathname.endsWith("/printers")) return answer(PRINTERS);
  if (url.pathname.endsWith("/relays")) return answer([{ id: "hub", outlet_id: "outlet-1", name: "Hub", paired: true, online: true, last_seen_at: null, version: null, printer_status: {}, archived: false }]);
  return answer([]);
}

const pos = { station: { id: "st", outlet_id: "outlet-1", seats_enabled: false }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, outlet: null, tablesById: new Map(), stationNames: new Map(), offline: false } as unknown as PosContextValue;

beforeEach(() => {
  jobs = [];
  globalThis.fetch = register as typeof fetch;
  useSessionStore.setState({ token: "pin-session", staff: { id: "s", name: "Mia", role: "manager" } } as never);
  useConnectionStore.setState({ status: "online" });
  useUiStore.setState({ notices: [], undo: null });
});

async function show() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos}>
          <div data-part="banner">
            <PrintBanner />
          </div>
          <div data-part="page">
            <PrintersView />
          </div>
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  screen = document.body;
  await settle(100);
}
/** The register's news, as the stream or a poll brings it. */
const news = async () => {
  await act(async () => void (await qc.invalidateQueries({ queryKey: ["pos", "print-jobs"] })));
  await settle(50);
};
const part = (name: string) => screen.querySelector<HTMLElement>(`[data-part=${name}]`)!;
const banner = () => part("banner").textContent ?? "";
const press = async (where: string, label: string) => {
  const b = [...part(where).querySelectorAll("button")].find((x) => x.textContent === label);
  assert.ok(b, `${label} on the ${where}`);
  await act(async () => b.click());
  await settle(100);
};
const print = (...rows: Row[]) => rows.forEach((j) => (j.status = "printed"));

for (const where of ["banner", "page"]) {
  test(`moved from the ${where}: no line while the ticket waits on its new printer, the line once it printed`, async () => {
    add("kitchen", { late: true });
    await show();
    assert.match(banner(), /Kitchen not printing · 1 ticket waiting/);
    await press(where, "Print on Bar");
    assert.equal(useUiStore.getState().undo?.label, "Moved 1 ticket to Bar");
    assert.equal(banner(), "");
    jobs[1]!.late = true;
    await news();
    assert.match(banner(), /Bar not printing · 1 ticket waiting/);
    print(jobs[1]!);
    await news();
    assert.equal(banner(), LINE);
  });

  test(`retried from the ${where}: no line until the ticket and its retry have both printed`, async () => {
    const first = add("kitchen", { late: true });
    await show();
    await press(where, "Retry");
    assert.equal(jobs.length, 2);
    assert.match(banner(), /Kitchen not printing/);
    print(first);
    await news();
    assert.equal(banner(), "");
    print(jobs[1]!);
    await news();
    assert.equal(banner(), LINE);
  });

  test(`moved from the ${where}, then Undo: no line until the ticket printed where it went back to`, async () => {
    add("kitchen", { late: true });
    await show();
    await press(where, "Print on Bar");
    await act(async () => void (await useUiStore.getState().undo!.undo()));
    await settle(100);
    assert.deepEqual(jobs.map((j) => [j.printer_id, j.status]), [["kitchen", "rerouted"], ["bar", "rerouted"], ["kitchen", "queued"]]);
    assert.equal(banner(), "");
    print(jobs[2]!);
    await news();
    assert.equal(banner(), LINE);
  });
}

test("two printers: one printing again, or one moved, is not all of them", async () => {
  const a = add("kitchen", { late: true });
  add("bar", { late: true, age_seconds: 60 });
  await show();
  print(a);
  await news();
  assert.match(banner(), /Bar not printing · 1 ticket waiting/);
  await press("page", "Print on Kitchen");
  assert.equal(banner(), "");
  print(jobs[2]!);
  await news();
  assert.equal(banner(), LINE);
});

test("late tickets that print where they are bring the line", async () => {
  const rows = [add("kitchen", { late: true }), add("kitchen", { late: true })];
  await show();
  print(...rows);
  await news();
  assert.equal(banner(), LINE);
});
