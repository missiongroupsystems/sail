import { button, mount, press, settle, stubRegister } from "../../../../test/dom";
import { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import { PosProvider, type PosContextValue } from "../../components/PosContext";
import { posKeys } from "../../hooks/queries";
import { useOutletStream } from "../../hooks/useOutletStream";
import { useSessionStore } from "../../state/session";
import { useDayCloseStore } from "../../state/ui";
import { FiguresSoFar } from "../ShiftScreen";
import { DayPanel } from "./DayPanel";
import { ZReportView } from "./ZReportView";

/**
 * The POS's day panel at 04:10: it closes the day it names, counts that day's open orders and shifts, drops its confirm
 * sheet when the floor moves under it, and the figures beside it read that day (the stored whole-outlet snapshot once it
 * is shown closed). The real components and hooks, with the register stubbed at `fetch`.
 */
const NIGHT = "2026-12-12";
const NEW_DAY = "2026-12-13";
const CLOSED_AT = "2026-12-12T20:10:00.000Z";
type Floor = { business_date: string; day_to_close: string; day_closed: null | { business_date: string; closed_at: string }; prior_day_closed: null | { business_date: string; closed_at: string } };
const offered: Floor = { business_date: NEW_DAY, day_to_close: NIGHT, day_closed: null, prior_day_closed: null };

const pos = (floor: Floor) =>
  ({ station: { id: "st", outlet_id: "outlet-1", name: "Station 1" }, staff: { id: "s", name: "Mia", initials: null, role: "manager" }, floor, tablesById: new Map(), stationNames: new Map(), offline: false }) as unknown as PosContextValue;
const order = (id: string, business_date: string) => ({ id, order_no: id, business_date, status: "open", table_id: null, order_type: "takeaway", totals: { total: 1200 } });

const failed = () => new Response(JSON.stringify({ code: "internal", message: "Something went wrong on the server" }), { status: 500, headers: { "content-type": "application/json" } });

function register(opts: { orders?: ReturnType<typeof order>[] | "fail"; shifts?: { id: string; business_date: string }[] | "fail" } = {}) {
  return stubRegister((method, path) => {
    if (method === "GET" && path.startsWith("/v1/outlets/outlet-1/orders")) return opts.orders === "fail" ? failed() : { data: opts.orders ?? [] };
    if (method === "GET" && path.startsWith("/v1/outlets/outlet-1/shifts")) return opts.shifts === "fail" ? failed() : { data: opts.shifts ?? [] };
    if (method === "GET" && path.startsWith("/v1/outlets/outlet-1/z-report")) return { data: null };
    if (method === "POST" && path === "/v1/outlets/outlet-1/business-days/close") return { data: { id: "c", business_date: NIGHT, closed_at: CLOSED_AT, report: {} } };
    return undefined;
  });
}

async function render(floor: Floor, ui: () => React.ReactNode = () => <DayPanel />) {
  useSessionStore.setState({ token: "pin-session", staff: { id: "s", name: "Mia", role: "manager" } } as never);
  useDayCloseStore.setState({ justClosed: null });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (f: Floor) => (
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <PosProvider value={pos(f)}>{ui()}</PosProvider>
      </LocaleProvider>
    </QueryClientProvider>
  );
  const view = await mount(tree(floor));
  await settle(20);
  return { qc, move: async (f: Floor) => (await view.rerender(tree(f)), await settle(20)) };
}

const sheetOpen = () => [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Keep the day open");
const disabled = (b: HTMLButtonElement) => b.disabled || b.getAttribute("aria-disabled") === "true" || b.hasAttribute("data-disabled");

test("closing sends exactly the day the panel shows: last night at 04:10, not the clock's day", async () => {
  // Fails if DayPanel closes with no date (the register would pick its own day) or with the floor's business_date.
  const sent = register({ orders: [order("A1", NEW_DAY)], shifts: [{ id: "morning", business_date: NEW_DAY }] });
  await render(offered);
  // The new day's drawer and order do not hold the night.
  assert.equal(disabled(button("Close the business day…")), false);
  await press(button("Close the business day…"));
  assert.ok(sheetOpen());
  const confirm = button("Close business day");
  assert.equal(disabled(confirm), false);
  await press(confirm);
  await settle(20);
  const close = sent.filter((c) => c.method === "POST");
  assert.equal(close.length, 1);
  assert.equal((close[0]!.body as { business_date?: string }).business_date, NIGHT);
});

test("the open shifts counted are the offered day's", async () => {
  // Fails if the shift filter uses the floor's business_date (the new day) instead of the day offered.
  register({ orders: [order("N1", NIGHT), order("A1", NEW_DAY), order("A2", NEW_DAY)], shifts: [{ id: "night", business_date: NIGHT }, { id: "m", business_date: NEW_DAY }] });
  await render(offered);
  assert.ok(document.body.textContent?.includes("Close every shift first (1 open)."), document.body.textContent ?? "");
  assert.equal(disabled(button("Close the business day…")), true);
});

test("the open orders counted are the offered day's; confirm stays disabled while that day has an open order", async () => {
  // Fails if the order filter uses the floor's business_date (two orders, the button enabled) instead of the day offered.
  register({ orders: [order("N1", NIGHT), order("A1", NEW_DAY), order("A2", NEW_DAY)] });
  await render(offered);
  await press(button("Close the business day…"));
  assert.ok(document.body.textContent?.includes("1 order is still open:"), document.body.textContent ?? "");
  assert.equal(disabled(button("Close business day")), true);
});

test("the confirm sheet closes when another iPad closes the day", async () => {
  // Fails if the sheet keeps its own open flag: it would stay up, enabled, on a day already closed.
  register();
  const closedElsewhere = await render(offered);
  await press(button("Close the business day…"));
  assert.ok(sheetOpen());
  await closedElsewhere.move({ business_date: NEW_DAY, day_to_close: NEW_DAY, day_closed: null, prior_day_closed: { business_date: NIGHT, closed_at: CLOSED_AT } });
  assert.equal(sheetOpen(), false);
});

test("the confirm sheet closes when the clock moves the offered day on, and opens again on the new day", async () => {
  // Fails if the sheet keeps its own open flag: its title would silently become the new day.
  register();
  // 03:58 on a night with no trading: the clock's day is offered, then at 04:00 the next one is.
  const quiet: Floor = { business_date: NIGHT, day_to_close: NIGHT, day_closed: null, prior_day_closed: null };
  const clock = await render(quiet);
  await press(button("Close the business day…"));
  assert.ok(sheetOpen());
  await clock.move({ business_date: NEW_DAY, day_to_close: NEW_DAY, day_closed: null, prior_day_closed: null });
  assert.equal(sheetOpen(), false);
  // Opened again, it names the new day.
  await press(button("Close the business day…"));
  assert.ok(sheetOpen());
});

test("the figures so far and the Z-report tab read the panel's day, with no station once it shows closed", async () => {
  // Fails if FiguresSoFar sends its station for a closed day (live figures for one station, not the stored snapshot).
  const reads = (sent: ReturnType<typeof register>) => sent.filter((c) => c.path.startsWith("/v1/outlets/outlet-1/z-report")).map((c) => new URL(c.path, "http://x").searchParams.toString());
  const closed: Floor = { business_date: NEW_DAY, day_to_close: NEW_DAY, day_closed: null, prior_day_closed: { business_date: NIGHT, closed_at: CLOSED_AT } };

  let sent = register();
  await render(closed, () => <FiguresSoFar blind={false} />);
  assert.deepEqual(reads(sent), [`business_date=${NIGHT}`]);
  sent = register();
  await render(closed, () => <ZReportView />);
  assert.deepEqual(reads(sent), [`business_date=${NIGHT}`]);

  // Still open: this station's figures of the night.
  sent = register();
  await render(offered, () => <FiguresSoFar blind={false} />);
  assert.deepEqual(reads(sent), [`station_id=st&business_date=${NIGHT}`]);
});

/** The register's event stream for the hook: a `hello` on each connection, then the `change` each `change(seq)` pushes. */
function streamRegister(events: { seq: number; type: string; aggregate: { kind: string; id: string; version: number } }[]) {
  const sent = register();
  const answer = globalThis.fetch;
  const open: ReadableStreamDefaultController<Uint8Array>[] = [];
  const line = (event: string, data: unknown) => new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith("/stream"))
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            open.push(c);
            c.enqueue(line("hello", { seq: 0 }));
            init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    if (url.pathname.endsWith("/events")) {
      const after = Number(url.searchParams.get("after") ?? 0);
      const data = events.filter((e) => e.seq > after).map((e) => ({ ...e, outlet_id: "outlet-1", actor: { principal_type: "staff", principal_id: "x", station_id: null, name: null }, payload: {}, occurred_at: CLOSED_AT }));
      return new Response(JSON.stringify({ data, latest_seq: events.at(-1)?.seq ?? 0, has_more: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return answer(input, init);
  }) as typeof fetch;
  return { sent, change: (seq: number) => open.at(-1)!.enqueue(line("change", { seq })), connections: () => open.length };
}

function Stream() {
  useOutletStream("outlet-1", true, new Map());
  return null;
}

const dayReads = (qc: QueryClient) => {
  qc.setQueryData(posKeys.floor("outlet-1"), offered);
  qc.setQueryData(posKeys.shifts("outlet-1", "open"), []);
  qc.setQueryData(posKeys.zReport("outlet-1", "st", NIGHT), null);
};
const invalidated = (qc: QueryClient) => [posKeys.floor("outlet-1"), posKeys.shifts("outlet-1", "open"), posKeys.zReport("outlet-1", "st", NIGHT)].map((k) => qc.getQueryState(k)?.isInvalidated ?? false);

test("a shift or business-day event on the stream reads the floor again, so an opened drawer offers the new day at once", async () => {
  // Through the hook's own stream. Fails if the hook does not hand its events to onDayEvents, or if shift events refresh
  // only the shifts and Z-reports: the panel would show the night closed for up to a minute.
  const log: Parameters<typeof streamRegister>[0] = [];
  const stream = streamRegister(log);
  const { qc } = await render(offered, () => <Stream />);
  const event = async (type: string, kind: string) => {
    dayReads(qc);
    log.push({ seq: log.length + 1, type, aggregate: { kind, id: "x", version: 1 } });
    await act(async () => stream.change(log.length));
    await settle(20);
    return invalidated(qc);
  };
  assert.deepEqual(await event("table.updated", "table"), [true, false, false]); // a table event reads the floor, not the day's reads
  assert.deepEqual(await event("shift.opened", "shift"), [true, true, true]);
  assert.deepEqual(await event("business_day.closed", "business_day"), [true, true, true]);
});

test("a reconnect reads the shifts and the Z-report again, with the floor and the orders", async () => {
  // Fails if the hook's reconnect leaves the shifts and Z-reports: a drawer opened or a day closed while away stays unseen.
  const stream = streamRegister([]);
  const { qc } = await render(offered, () => <Stream />);
  dayReads(qc);
  await act(async () => void window.dispatchEvent(new Event("offline")));
  await settle(20);
  await act(async () => void window.dispatchEvent(new Event("online")));
  await settle(20);
  assert.equal(stream.connections(), 2);
  assert.deepEqual(invalidated(qc), [true, true, true]);
});

test("a failed read of the open shifts holds the close, as while it loads, and says so", async () => {
  // Fails if a failed read counts as none open: the panel would offer the close.
  register({ shifts: "fail" });
  await render(offered);
  assert.ok(document.body.textContent?.includes("Couldn't check open shifts."), document.body.textContent ?? "");
  assert.equal(disabled(button("Close the business day…")), true);
});

test("a failed read of the open orders holds the confirm, as while it loads, and says so", async () => {
  // Fails if a failed read counts as none open: the sheet would say "No orders are open." and offer the close.
  register({ orders: "fail" });
  await render(offered);
  await press(button("Close the business day…"));
  assert.ok(document.body.textContent?.includes("Couldn't check open orders."), document.body.textContent ?? "");
  assert.equal(document.body.textContent?.includes("No orders are open."), false);
  assert.equal(disabled(button("Close business day")), true);
});

test("a double tap on Close business day sends one close", async () => {
  // Fails without the in-flight guard: both taps land before the re-render that disables the button.
  const sent = register();
  await render(offered);
  await press(button("Close the business day…"));
  const confirm = button("Close business day");
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  await settle(20);
  assert.equal(sent.filter((c) => c.method === "POST").length, 1);
});

test("right after a close, the figures beside the panel are the closed day's whole outlet, before the floor is read again", async () => {
  // Fails if the figures ignore the panel's own close: they would stay on this station's live figures of the night.
  const reads = (sent: ReturnType<typeof register>) => sent.filter((c) => c.path.startsWith("/v1/outlets/outlet-1/z-report")).map((c) => new URL(c.path, "http://x").searchParams.toString());
  const sent = register();
  await render(offered, () => (
    <>
      <DayPanel />
      <FiguresSoFar blind={false} />
    </>
  ));
  assert.deepEqual(reads(sent), [`station_id=st&business_date=${NIGHT}`]);
  await press(button("Close the business day…"));
  await press(button("Close business day"));
  await settle(20);
  assert.equal(reads(sent).at(-1), `business_date=${NIGHT}`);
});

test("right after a close from the Z-report tab, its figures are the closed day's whole outlet", async () => {
  // Fails if the Z-report tab ignores its panel's own close: it would stay on this station's live figures of the night.
  const reads = (sent: ReturnType<typeof register>) => sent.filter((c) => c.path.startsWith("/v1/outlets/outlet-1/z-report")).map((c) => new URL(c.path, "http://x").searchParams.toString());
  const sent = register();
  await render(offered, () => <ZReportView />);
  assert.deepEqual(reads(sent), [`station_id=st&business_date=${NIGHT}`]);
  await press(button("Close the business day…"));
  await press(button("Close business day"));
  await settle(20);
  assert.equal(reads(sent).at(-1), `business_date=${NIGHT}`);
});
