import assert from "node:assert/strict";
import { test } from "node:test";
import { ROUTING_CASES, type RoutingPrinter } from "@sail/shared/routing-cases";
import { printsTo, printsToText, routedTags } from "./kitchen-routing";

// The same table the server's routing is tested against (server test/kitchen-routing-cases.test.ts).
for (const c of ROUTING_CASES) {
  test(c.name, () => {
    const got = printsTo(c.printers, { tags: c.line.tags, source: c.line.source, orderType: c.orderType, stationId: c.stationId });
    assert.deepEqual(got.map((p) => p.id).sort(), c.expect);
  });
}

const p = (id: string, over: Partial<RoutingPrinter> = {}): RoutingPrinter & { name: string } => ({ id, name: id, outlet_id: "o", role: "kitchen", archived: false, station_id: null, include_tags: [], exclude_tags: [], order_types: [], sources: [], is_default_kitchen: false, ...over });
const pass = p("Pass", { is_default_kitchen: true });

test("over every order, a printer limited to some is named with its limit, and the printer that takes the rest", () => {
  assert.equal(printsToText([p("Delivery kitchen", { include_tags: ["kitchen"], order_types: ["delivery"] }), pass], ["kitchen"]), "Delivery kitchen (delivery only), otherwise Pass");
  assert.equal(printsToText([p("QR", { include_tags: ["kitchen"], sources: ["guest"] }), p("Bar station", { include_tags: ["kitchen"], station_id: "s" }), pass], ["kitchen"]), "QR (scan to order only), Bar station (one station only), otherwise Pass");
  assert.equal(printsToText([p("Delivery kitchen", { include_tags: ["kitchen"], order_types: ["delivery", "dine_in"] })], ["kitchen"]), "Delivery kitchen (delivery, dine-in only), otherwise no printer");
});

test("over every order, a printer that takes all orders needs no 'otherwise'", () => {
  assert.equal(printsToText([p("Kitchen", { include_tags: ["kitchen"] }), p("Delivery kitchen", { include_tags: ["kitchen"], order_types: ["delivery"] }), pass], ["kitchen"]), "Kitchen, Delivery kitchen (delivery only)");
  assert.equal(printsToText([p("Kitchen", { include_tags: ["kitchen"] }), pass], ["bar"]), "Pass");
  assert.equal(printsToText([p("Kitchen", { include_tags: ["kitchen"] })], ["bar"]), "no printer");
});

test("over every order, a limited printer that is also the default kitchen printer is named once, without its limit", () => {
  const both = p("Kitchen", { include_tags: ["kitchen"], order_types: ["delivery"], is_default_kitchen: true });
  assert.equal(printsToText([both], ["kitchen"]), "Kitchen");
  assert.equal(printsToText([p("QR", { include_tags: ["kitchen"], sources: ["guest"] }), both], ["kitchen"]), "QR (scan to order only), Kitchen");
});

test("routed tags are the kitchen printers' include tags, once each, sorted", () => {
  assert.deepEqual(routedTags([p("a", { include_tags: ["kitchen", "bar"] }), p("b", { include_tags: ["bar"] }), p("c", { include_tags: ["old"], archived: true }), p("d", { role: "receipt", include_tags: ["till"] })]), ["bar", "kitchen"]);
});
