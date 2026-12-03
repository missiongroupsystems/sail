import { mount, settle } from "../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { useReportRange } from "./ReportRange";

/**
 * The reports' default range is the business day of the outlet shown. The server read it for the outlet it rendered;
 * another outlet shown since (Back, a quick switch) has its own, as its day cutoff may differ.
 */

const outlets = [
  { id: "a", name: "A", archived: false, brand_id: "brand" },
  { id: "b", name: "B", archived: false, brand_id: "brand" },
] as unknown as Outlet[];
// The register's business day per outlet: B's cutoff has already rolled it over to the next day.
const days: Record<string, string> = { a: "2026-12-02", b: "2026-12-03" };

function stubRegister() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const outlet = /^\/api\/v1\/outlets\/([^/]+)\/floor$/.exec(new URL(request.url, "http://localhost:3000").pathname)?.[1];
    const body = outlet ? { data: { business_date: days[outlet] } } : { code: "not_found", message: "Not stubbed" };
    return new Response(JSON.stringify(body), { status: outlet ? 200 : 404, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

type Range = ReturnType<typeof useReportRange>;
async function open(scope: Scope, initial?: { from: string | null; to: string | null }) {
  stubRegister();
  const seen: { range?: Range } = {};
  function Harness() {
    // Rendered by the server for outlet A, with A's business day.
    seen.range = useReportRange(outlets, scope, "a", days.a!, initial);
    return null;
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await mount(
    <QueryClientProvider client={qc}>
      <Harness />
    </QueryClientProvider>,
  );
  await settle(20);
  return seen;
}

test("on the outlet the server rendered, the range is that outlet's business day", async () => {
  const seen = await open({ brandId: "brand", outletId: "a" });
  assert.deepEqual([seen.range!.from, seen.range!.to], [days.a, days.a]);
});

test("on another outlet than the server rendered (Back, a quick switch), the range is that outlet's own business day", async () => {
  const seen = await open({ brandId: "brand", outletId: "b" });
  assert.equal(seen.range!.outletId, "b");
  assert.deepEqual([seen.range!.from, seen.range!.to], [days.b, days.b]);
  assert.equal(seen.range!.query.from, days.b);
});

test("switching outlet moves a default range to the new outlet's day, never one picked by hand", async () => {
  const seen = await open({ brandId: "brand", outletId: null });
  assert.equal(seen.range!.outletId, "a");
  await act(async () => seen.range!.setOutletId("b"));
  await settle(20);
  assert.deepEqual([seen.range!.from, seen.range!.to], [days.b, days.b]);

  await act(async () => seen.range!.setFrom("2026-11-01"));
  await act(async () => seen.range!.setOutletId("a"));
  await settle(20);
  assert.deepEqual([seen.range!.from, seen.range!.to], ["2026-11-01", days.b]);
});

test("a range from the address stays on another outlet", async () => {
  const seen = await open({ brandId: "brand", outletId: "b" }, { from: "2026-10-01", to: "2026-10-31" });
  assert.deepEqual([seen.range!.from, seen.range!.to], ["2026-10-01", "2026-10-31"]);
});
