import { settle, mount } from "../../../test/dom";
import { act } from "react";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@sail/ui";
import type { PrintJob } from "../api/types";
import { useSessionStore } from "../state/session";
import { useConnectionStore, useUiStore } from "../state/ui";
import { usePrintAlerts, type PrintAlerts } from "./usePrintAlerts";

/** What the till says of late tickets: moved is not printed, and the "back" line is only for tickets that printed. */

const job = { id: "j1", printer_id: "p1", printer_name: "Kitchen", status: "queued", age_seconds: 60, last_error: null } as unknown as PrintJob;
const NOW = 1_800_000_000_000;
let late: PrintJob[] = [];
let alerts!: PrintAlerts;
let qc!: QueryClient;
function Probe() {
  alerts = usePrintAlerts("outlet-1", NOW);
  return null;
}

beforeEach(async () => {
  late = [job];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = input instanceof Request ? input.method : (init?.method ?? "GET");
    let data: unknown = [];
    if (method === "POST") {
      late = [];
      data = [{ ...job, id: "j2", printer_id: "p2", printer_name: "Bar" }];
    } else if (url.includes("print-jobs")) data = late;
    return new Response(JSON.stringify({ data, next_cursor: null }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  useSessionStore.setState({ token: "pin-session", staff: { id: "s1", name: "Sam", role: "cashier" } } as never);
  useConnectionStore.setState({ status: "online" });
  useUiStore.setState({ notices: [], undo: null });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <Probe />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  await settle(50);
  assert.equal(alerts.late.length, 1);
});

test("tickets moved to another printer are said to be moved, never printed", async () => {
  await act(async () => void (await alerts.reroute([job])));
  await settle(50);
  assert.equal(useUiStore.getState().undo?.label, "Moved 1 ticket to Bar");
  assert.equal(alerts.late.length, 0);
  assert.equal(alerts.recoveredAt, null);
});

test("late tickets that print on their own bring the back line", async () => {
  late = [];
  await act(async () => void (await qc.invalidateQueries()));
  await settle(50);
  assert.equal(alerts.late.length, 0);
  assert.notEqual(alerts.recoveredAt, null);
});
