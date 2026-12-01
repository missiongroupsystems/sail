import { button, mount, press, settle } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Outlet, StockEntry } from "@/lib/api/types";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { SoldOutView } from "./SoldOutView";

/** The Sold out page's row actions against a stubbed register: the page shows only the latest action's refusal. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const outlet = { id: "o-1", name: "Main", archived: false } as unknown as Outlet;
// Each test uses its own product: the client shares one answer between identical requests a second apart.
let opened = 0;

type Answer = { status: number; message?: string };
async function open(answers: { restore: Answer[]; cap: Answer[] }) {
  opened += 1;
  const id = `p-${opened}`;
  const entry = { product_id: id, sold_out: true, sold_out_until: null, daily_cap: 10, cap_remaining: 4 } as unknown as StockEntry;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const path = new URL(request.url, "http://localhost:3000").pathname.replace(/^\/api/, "");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const reply = (a: Answer) => (a.status === 200 ? json(200, { data: {}, warnings: [] }) : json(a.status, { code: "conflict", message: a.message }));
    if (path === "/v1/stock/restore") return reply(answers.restore.shift()!);
    if (path === "/v1/stock/daily-cap") return reply(answers.cap.shift()!);
    if (path === "/v1/outlets/o-1/stock") return json(200, { data: [entry] });
    if (path === `/v1/products/${id}`) return json(200, { data: { id, name: "Soup" } });
    return json(404, { code: "not_found", message: `Not stubbed: ${path}` });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: {}, brands: [] } as unknown as Session;
  const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <SoldOutView outlets={[outlet]} scope={{ brandId: null, outletId: null }} initialOutletId="o-1" initialStock={[entry]} />
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  const act = async (name: string) => {
    await press(button(name));
    await settle(50);
  };
  const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((a) => a.textContent ?? "");
  return { view, act, alerts };
}

test("a Restore refusal goes once a Remove cap succeeds", async () => {
  const p = await open({ restore: [{ status: 409, message: "Restore was refused" }], cap: [{ status: 200 }] });
  await p.act("Restore");
  assert.ok(p.alerts().some((a) => a.includes("Restore was refused")), p.alerts().join(" | "));
  await p.act("Remove cap");
  assert.deepEqual(p.alerts(), []);
  await p.view.unmount();
});

test("a Remove cap refusal goes once a Restore succeeds", async () => {
  const p = await open({ restore: [{ status: 200 }], cap: [{ status: 409, message: "Remove cap was refused" }] });
  await p.act("Remove cap");
  assert.ok(p.alerts().some((a) => a.includes("Remove cap was refused")), p.alerts().join(" | "));
  await p.act("Restore");
  assert.deepEqual(p.alerts(), []);
  await p.view.unmount();
});

test("when both are refused, only the latest refusal shows", async () => {
  const p = await open({ restore: [{ status: 409, message: "Restore was refused" }], cap: [{ status: 409, message: "Remove cap was refused" }] });
  await p.act("Restore");
  await p.act("Remove cap");
  const shown = p.alerts().join(" | ");
  assert.ok(shown.includes("Remove cap was refused"), shown);
  assert.ok(!shown.includes("Restore was refused"), shown);
  await p.view.unmount();
});
