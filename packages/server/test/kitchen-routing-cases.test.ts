import { describe, expect, it } from "vitest";
import { ROUTING_CASES, type RoutingPrinter } from "@sail/shared/routing-cases";
import { routeLines, type RouteTarget } from "../src/services/kitchen-routing.js";

/** The routing table the back office's "Prints to" read-out is tested against too (web kitchen-routing.test.ts). */

const target = (p: RoutingPrinter): RouteTarget => ({ id: p.id, role: p.role, archivedAt: p.archived ? new Date() : null, stationId: p.station_id, includeTags: p.include_tags, excludeTags: p.exclude_tags, orderTypes: p.order_types, sources: p.sources, isDefaultKitchen: p.is_default_kitchen });

describe("kitchen routing cases", () => {
  for (const c of ROUTING_CASES) {
    it(c.name, () => {
      const routed = routeLines(c.printers.map(target), [{ id: "line", ...c.line }], { orderType: c.orderType }, c.stationId);
      expect(routed.map((r) => r.printer.id).sort()).toEqual(c.expect);
    });
  }
});
