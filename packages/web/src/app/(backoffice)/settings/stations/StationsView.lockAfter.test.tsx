import { choose, mount, press, settle } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Outlet, Station } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { StationsView } from "./StationsView";

/**
 * A station's Lock after: a time saved through the API that is none of the choices shows as itself, not as an empty
 * select, and a time over the register's idle limit (which the back office does not know) is refused under the field.
 */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const outlet = { id: "o-1", name: "Main", archived: false } as unknown as Outlet;
const till = (auto_lock_seconds: number | null) => ({ id: "s-1", outlet_id: "o-1", brand_id: null, name: "Front till", kind: "pos", archived: false, paired: false, device_label: null, pay_before_firing: false, seats_enabled: true, home: "floor", auto_lock_seconds, display_destination_ids: [] }) as unknown as Station;

function stub(station: Station) {
  const patches: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const path = new URL(request.url, "http://localhost:3000").pathname.replace(/^\/api/, "");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (request.method === "PATCH" && path === "/v1/stations/s-1") {
      patches.push(JSON.parse(await request.text()));
      return json(400, { code: "validation", message: "Lock after (auto_lock_seconds) is at most the register's idle limit of 600 seconds", remedy: "Pick a shorter time.", details: { field: "auto_lock_seconds" } });
    }
    if (path === "/v1/outlets/o-1/stations") return json(200, { data: [station], next_cursor: null });
    return json(404, { code: "not_found", message: `Not stubbed: ${path}` });
  }) as typeof fetch;
  return patches;
}

const session = { me: { role: "admin" }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

async function openSheet(station: Station) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <StationsView outlets={[outlet]} brands={[]} scope={{ brandId: null, outletId: null }} initialOutletId="o-1" initialStations={[station]} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  const row = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((r) => r.textContent?.includes("Front till"));
  assert.ok(row, "the station row");
  await act(async () => row.click());
  await settle(100);
}

/** The Lock after select's trigger: the button the field's label names. */
function lockAfter(): HTMLButtonElement {
  const label = [...document.querySelectorAll('[role="dialog"] label, [role="dialog"] span')].find((l) => l.textContent?.trim() === "Lock after");
  const field = label?.closest(".react-aria-Select, [data-rac]") ?? label?.parentElement;
  const trigger = field?.querySelector<HTMLButtonElement>("button");
  assert.ok(trigger, "the Lock after select");
  return trigger;
}

test("a saved Lock after that is none of the choices shows as its own choice", async () => {
  stub(till(120));
  await openSheet(till(120));
  assert.equal(lockAfter().textContent?.trim(), "2 minutes");
  await press(lockAfter());
  const listed = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.trim());
  assert.deepEqual(listed, ["Default", "After each order", "30 seconds", "1 minute", "2 minutes", "3 minutes", "5 minutes", "15 minutes"]);
});

test("a Lock after over the register's idle limit is refused under the field", async () => {
  const patches = stub(till(null));
  await openSheet(till(null));
  await choose(lockAfter(), "15 minutes");
  const form = document.querySelector<HTMLFormElement>("#station-form");
  assert.ok(form, "the station form");
  await act(async () => form.requestSubmit());
  await settle(100);
  assert.deepEqual(patches.map((p) => (p as { auto_lock_seconds?: unknown }).auto_lock_seconds), [900]);
  const error = lockAfter().parentElement?.querySelector('[slot="errorMessage"]');
  assert.equal(error?.textContent, "Lock after (auto_lock_seconds) is at most the register's idle limit of 600 seconds");
});
