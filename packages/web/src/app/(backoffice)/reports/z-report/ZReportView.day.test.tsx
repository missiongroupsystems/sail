import { mount, settle } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ZReportView } from "./ZReportView";

/** The Z-report's default day is the business day of the outlet shown, not the one the server read for another. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const outlets = [
  { id: "a", name: "A", archived: false, brand_id: "brand" },
  { id: "b", name: "B", archived: false, brand_id: "brand" },
] as unknown as Outlet[];
// B's cutoff has already rolled its business day over to the next.
const days: Record<string, string> = { a: "2026-12-02", b: "2026-12-03" };

async function open(scope: Scope, initialDate: string | null) {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url, "http://localhost:3000");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const floor = /^\/api\/v1\/outlets\/([^/]+)\/floor$/.exec(url.pathname)?.[1];
    if (floor) return json(200, { data: { business_date: days[floor] } });
    if (/\/stations$/.test(url.pathname)) return json(200, { data: [] });
    if (/\/z-report$/.test(url.pathname)) asked.push(`${url.pathname.split("/")[4]} ${url.searchParams.get("business_date")}`);
    return json(503, { code: "unavailable", message: "Not stubbed" });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope, brands: [] } as unknown as Session;
  await mount(
    <QueryClientProvider client={qc}>
      <SessionProvider value={session}>
        <LocaleProvider settings={merchantLocale(settings)}>
          {/* Rendered by the server for outlet A, with A's business day. */}
          <ZReportView outlets={outlets} scope={scope} initialOutletId="a" today={days.a!} initialDate={initialDate} />
        </LocaleProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  await settle(30);
  return asked;
}

test("on another outlet than the server rendered (Back, a quick switch), the report is that outlet's own business day", async () => {
  assert.deepEqual(await open({ brandId: "brand", outletId: "b" }, null), [`b ${days.b}`]);
});

test("on the outlet the server rendered, and for a day from the address, the report is for that day", async () => {
  assert.deepEqual(await open({ brandId: "brand", outletId: "a" }, null), [`a ${days.a}`]);
  assert.deepEqual(await open({ brandId: "brand", outletId: "b" }, "2026-11-30"), ["b 2026-11-30"]);
});
