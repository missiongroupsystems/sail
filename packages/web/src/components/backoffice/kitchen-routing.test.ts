import assert from "node:assert/strict";
import { test } from "node:test";
import { ROUTING_CASES, type RoutingPrinter } from "@sail/shared/routing-cases";
import { printsTo, routedTags } from "./kitchen-routing";

// The same table the server's routing is tested against (server test/kitchen-routing-cases.test.ts).
for (const c of ROUTING_CASES) {
  test(c.name, () => {
    const got = printsTo(c.printers, { tags: c.line.tags, source: c.line.source, orderType: c.orderType, stationId: c.stationId });
    assert.deepEqual(got.map((p) => p.id).sort(), c.expect);
  });
}

const p = (id: string, over: Partial<RoutingPrinter> = {}): RoutingPrinter => ({ id, outlet_id: "o", role: "kitchen", archived: false, station_id: null, include_tags: [], exclude_tags: [], order_types: [], sources: [], is_default_kitchen: false, ...over });

test("with no order type, source or station given, a printer limited to some still counts", () => {
  const printers = [p("delivery", { include_tags: ["kitchen"], order_types: ["delivery"] }), p("qr", { include_tags: ["kitchen"], sources: ["guest"] }), p("station", { include_tags: ["kitchen"], station_id: "s" }), p("pass", { is_default_kitchen: true })];
  assert.deepEqual(printsTo(printers, { tags: ["kitchen"] }).map((x) => x.id), ["delivery", "qr", "station"]);
});

test("routed tags are the kitchen printers' include tags, once each, sorted", () => {
  assert.deepEqual(routedTags([p("a", { include_tags: ["kitchen", "bar"] }), p("b", { include_tags: ["bar"] }), p("c", { include_tags: ["old"], archived: true }), p("d", { role: "receipt", include_tags: ["till"] })]), ["bar", "kitchen"]);
});
