import { button, mount, press, settle, stubRegister } from "../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand, Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ScopeStateProvider } from "@/components/ScopeState";
import { OrdersView } from "./OrdersView";

/** Orders' cards are the register's counts, never counts of the rows on screen, and Today lists an order still open from an earlier day. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const scope: Scope = { brandId: "brand-a", outletId: "o-1" };
const brands = [{ id: "brand-a", name: "First" }] as unknown as Brand[];
const outlets = [{ id: "o-1", name: "First · Pier", brand_id: "brand-a", archived: false }] as unknown as Outlet[];
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };

const order = (order_no: string, business_date: string, status: string, pax: number) => ({
  id: order_no, order_no, business_date, status, pax, order_type: "takeaway", table_id: null, customer_ref: null,
  opened_at: `${business_date}T12:30:00.000Z`, lines: [{ status: "fired", quantity: 1 }], checks: [], totals: { total: 500 }, paid_total: 0, balance: status === "completed" ? 0 : 500,
});
const all = [order("P-0003", "2026-12-12", "fired", 2), order("P-0002", "2026-12-12", "completed", 3), order("P-0001", "2026-12-11", "open", 4), order("P-0000", "2026-12-11", "completed", 5)];

const OPEN = ["open", "fired"];
async function open(orders = all) {
  const asked: URLSearchParams[] = [];
  stubRegister((method, path) => {
    if (path.startsWith("/v1/outlets/o-1/floor")) return { data: { business_date: "2026-12-12" } };
    if (path.startsWith("/v1/outlets/o-1/orders")) {
      const q = new URL(path, "http://x").searchParams;
      asked.push(q);
      const day = (o: (typeof all)[number]) => o.business_date === q.get("business_date");
      const match = orders.filter((o) => (day(o) || (q.get("include_open") === "true" && OPEN.includes(o.status))) && (q.get("open_only") !== "true" || OPEN.includes(o.status)) && (!q.get("status") || o.status === q.get("status")));
      const done = match.filter((o) => o.status === "completed");
      const counts = { orders: match.length, open: match.length - done.length, completed: done.length, covers: done.reduce((n, o) => n + o.pax, 0) };
      return { data: [...match.filter((o) => !day(o)), ...match.filter(day)].slice(0, Number(q.get("limit"))), next_cursor: null, counts };
    }
    return method === "GET" ? { data: [], next_cursor: null } : undefined;
  });
  const session = { me: { role: "admin" }, merchant: { settings }, scope, brands } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <ScopeStateProvider scope={scope} chosenAt={0} followed={false}>
              <OrdersView outlets={outlets} scope={scope} initialOutletId="o-1" />
            </ScopeStateProvider>
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  const text = () => view.container.textContent ?? "";
  return { text, asked, listed: (): string[] => text().match(/P-\d{4}/g) ?? [] };
}

test("an order still open from yesterday is listed first with its date and counted as open; Completed and Guests are today's completed orders", async () => {
  const { text, listed } = await open();
  assert.deepEqual(listed(), ["P-0001", "P-0003", "P-0002"]);
  assert.match(text(), /P-000111 Dec/);
  assert.match(text(), /^Open2Completed1Guests3/);
});

test("the Open tab has it too; the Completed tab lists today's only", async () => {
  const { listed } = await open();
  await press(button("Open"));
  await settle(50);
  assert.deepEqual(listed(), ["P-0001", "P-0003"]);
  await press(button("Completed"));
  await settle(50);
  assert.deepEqual(listed(), ["P-0002"]);
});

test("on a day of more than 200 orders the cards and the tab count them all, in one read, and the Open tab finds an order the list left out", async () => {
  const busy = [...Array.from({ length: 225 }, (_, i) => order(`P-${1000 + i}`, "2026-12-12", "completed", 2)), ...all];
  const { text, listed, asked } = await open(busy);
  assert.equal(asked.length, 1);
  assert.equal(listed().length, 200);
  assert.ok(!listed().includes("P-0003"));
  assert.match(text(), /^Open2Completed226Guests453/);
  assert.match(text(), /All228/);
  assert.match(text(), /Showing the first 200\./);
  await press(button("Open"));
  await settle(50);
  assert.deepEqual(listed(), ["P-0001", "P-0003"]);
  assert.match(text(), /^Open2/);
});
