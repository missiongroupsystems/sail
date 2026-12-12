/**
 * Kitchen routing cases: which kitchen printers one sent line goes to. The server's routing (services/kitchen-routing.ts)
 * and the back office's "Prints to" read-out are both tested against this one table, so the two cannot drift apart.
 */

/** A printer as the API returns it, with only what routing reads. */
export type RoutingPrinter = {
  id: string;
  outlet_id: string;
  role: "kitchen" | "receipt";
  archived: boolean;
  station_id: string | null;
  include_tags: string[];
  exclude_tags: string[];
  order_types: string[];
  sources: string[];
  is_default_kitchen: boolean;
};

export type RoutingCase = {
  name: string;
  printers: RoutingPrinter[];
  line: { tags: string[]; source: string };
  orderType: string;
  stationId: string | null;
  /** The ids of the printers the line goes to, sorted. */
  expect: string[];
};

const OUTLET = "outlet-1";
const printer = (id: string, over: Partial<RoutingPrinter> = {}): RoutingPrinter => ({ id, outlet_id: OUTLET, role: "kitchen", archived: false, station_id: null, include_tags: [], exclude_tags: [], order_types: [], sources: [], is_default_kitchen: false, ...over });

/** The usual set-up: a kitchen and a bar by tag, and the pass as the default kitchen printer that takes the rest. */
const usual = [printer("kitchen", { include_tags: ["kitchen"] }), printer("bar", { include_tags: ["bar"] }), printer("pass", { is_default_kitchen: true })];
const line = (tags: string[], source = "pos") => ({ tags, source });

export const ROUTING_CASES: RoutingCase[] = [
  { name: "a tagged item goes to the printer that includes its tag", printers: usual, line: line(["kitchen"]), orderType: "dine_in", stationId: null, expect: ["kitchen"] },
  { name: "an item with two routed tags goes to both printers", printers: usual, line: line(["kitchen", "bar"]), orderType: "dine_in", stationId: null, expect: ["bar", "kitchen"] },
  { name: "an item no printer matches goes to the default kitchen printer", printers: usual, line: line([]), orderType: "dine_in", stationId: null, expect: ["pass"] },
  { name: "a tag no printer includes also falls back to the default", printers: usual, line: line(["spicy"]), orderType: "dine_in", stationId: null, expect: ["pass"] },
  { name: "a printer with no include tags takes everything", printers: [printer("all"), printer("pass", { is_default_kitchen: true })], line: line(["spicy"]), orderType: "dine_in", stationId: null, expect: ["all"] },
  { name: "the default printer with include tags matches by them like any other", printers: [printer("kitchen", { include_tags: ["kitchen"], is_default_kitchen: true }), printer("bar", { include_tags: ["bar"] })], line: line(["bar"]), orderType: "dine_in", stationId: null, expect: ["bar"] },
  { name: "an excluded tag keeps the item off a printer", printers: [printer("kitchen", { include_tags: ["kitchen"], exclude_tags: ["cold"] }), printer("pass", { is_default_kitchen: true })], line: line(["kitchen", "cold"]), orderType: "dine_in", stationId: null, expect: ["pass"] },
  { name: "archived and receipt printers take nothing", printers: [printer("old", { include_tags: ["kitchen"], archived: true }), printer("till", { role: "receipt" }), printer("pass", { is_default_kitchen: true })], line: line(["kitchen"]), orderType: "dine_in", stationId: null, expect: ["pass"] },
  { name: "a printer for some order types skips the others", printers: [printer("delivery", { include_tags: ["kitchen"], order_types: ["delivery"] }), printer("pass", { is_default_kitchen: true })], line: line(["kitchen"]), orderType: "dine_in", stationId: null, expect: ["pass"] },
  { name: "a printer for some order types takes those", printers: [printer("delivery", { include_tags: ["kitchen"], order_types: ["delivery"] }), printer("pass", { is_default_kitchen: true })], line: line(["kitchen"]), orderType: "delivery", stationId: null, expect: ["delivery"] },
  { name: "a printer for some sources skips the others", printers: [printer("qr", { include_tags: ["kitchen"], sources: ["guest"] }), printer("pass", { is_default_kitchen: true })], line: line(["kitchen"]), orderType: "dine_in", stationId: null, expect: ["pass"] },
  { name: "a station printer takes items from its station, alongside outlet printers", printers: [printer("bar-station", { include_tags: ["bar"], station_id: "s-bar" }), printer("bar", { include_tags: ["bar"] })], line: line(["bar"]), orderType: "dine_in", stationId: "s-bar", expect: ["bar", "bar-station"] },
  { name: "a station printer takes nothing from another station", printers: [printer("bar-station", { include_tags: ["bar"], station_id: "s-bar" }), printer("pass", { is_default_kitchen: true })], line: line(["bar"]), orderType: "dine_in", stationId: "s-front", expect: ["pass"] },
  { name: "with no default kitchen printer, an unmatched item prints nowhere", printers: [printer("kitchen", { include_tags: ["kitchen"] })], line: line(["bar"]), orderType: "dine_in", stationId: null, expect: [] },
];
