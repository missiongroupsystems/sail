import { mount, settle } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Outlet, Station } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { DisplayDestinations } from "../../printing/printers/DisplayDestinations";
import { StationsView } from "./StationsView";

/**
 * Printing › Printers lists the outlet's display destinations with the archived ones, and a display station's sheet
 * offers only the active ones. The two reads share the client's cache (10 s stale time in the app): each must keep
 * its own answer, so the sheet never offers an archived destination the register would refuse.
 */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const outlet = { id: "o-1", name: "Main", archived: false } as unknown as Outlet;
const station = { id: "s-1", outlet_id: "o-1", brand_id: null, name: "Pass screen", kind: "display", archived: false, paired: false, device_label: null, pay_before_firing: false, seats_enabled: true, home: "floor", display_destination_ids: [] } as unknown as Station;
const destination = (id: string, name: string, archived: boolean) => ({ id, outlet_id: "o-1", name, include_tags: [], exclude_tags: [], order_types: [], sources: [], is_default: false, archived });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(String(input), init);
  const url = new URL(request.url, "http://localhost:3000");
  const path = url.pathname.replace(/^\/api/, "");
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (path === "/v1/display-destinations") {
    const all = [destination("d-1", "Hot line", false), destination("d-2", "Old bar", true)];
    return json(200, { data: url.searchParams.get("include_archived") === "true" ? all : all.filter((d) => !d.archived), next_cursor: null });
  }
  if (path === "/v1/outlets/o-1/stations") return json(200, { data: [station], next_cursor: null });
  return json(404, { code: "not_found", message: `Not stubbed: ${path}` });
}) as typeof fetch;

const session = { me: { role: "admin" }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const wrap = (qc: QueryClient, ui: React.ReactNode) => (
  <AppRouterContext.Provider value={router as never}>
    <QueryClientProvider client={qc}>
      <SessionProvider value={session}>
        <LocaleProvider settings={merchantLocale(settings)}>{ui}</LocaleProvider>
      </SessionProvider>
    </QueryClientProvider>
  </AppRouterContext.Provider>
);
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 }, mutations: { retry: false } } });

/** The station sheet as Settings › Stations opens it: the names it offers as destinations. */
async function stationSheet(qc: QueryClient) {
  const view = await mount(wrap(qc, <StationsView outlets={[outlet]} brands={[]} scope={{ brandId: null, outletId: null }} initialOutletId="o-1" initialStations={[station]} />));
  await settle(50);
  const row = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((r) => r.textContent?.includes("Pass screen"));
  assert.ok(row, "the station row");
  await act(async () => row.click());
  await settle(100);
  const offered = [...document.querySelectorAll('[role="dialog"] label')].map((l) => l.textContent?.trim() ?? "");
  await view.unmount();
  return offered;
}

/** Printing › Printers' Kitchen displays, with Show archived on: the names it lists. */
async function printersList(qc: QueryClient) {
  const view = await mount(wrap(qc, <DisplayDestinations outletId="o-1" stations={[station]} canEdit />));
  await settle(50);
  const toggle = [...document.querySelectorAll<HTMLElement>("label")].find((l) => l.textContent?.trim() === "Show archived");
  assert.ok(toggle, "Show archived");
  await act(async () => toggle.click());
  await settle(50);
  const listed = [...document.querySelectorAll('[role="rowheader"]')].map((c) => c.textContent?.replace("Archived", "").trim() ?? "");
  await view.unmount();
  return listed;
}

test("a display station's sheet opened just after Printers offers no archived destination", async () => {
  const qc = client();
  await printersList(qc);
  const offered = await stationSheet(qc);
  assert.ok(offered.includes("Hot line"), `offered: ${offered.join(" | ")}`);
  assert.ok(!offered.includes("Old bar"), `offered: ${offered.join(" | ")}`);
});

test("Printers opened just after a display station's sheet still lists the archived destination", async () => {
  const qc = client();
  await stationSheet(qc);
  const listed = await printersList(qc);
  assert.deepEqual(listed.sort(), ["Hot line", "Old bar"]);
});
