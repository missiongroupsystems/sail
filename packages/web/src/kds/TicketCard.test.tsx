import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { renderToStaticMarkup } from "react-dom/server";
import type { KitchenTicket } from "@/pos/api/types";
import { boardChanged, courseSections, heldOwners, heldText } from "./courses";
import { TicketCard, toClear } from "./TicketCard";

// The Done list's card as the kitchen display renders it (review U2): it says when it was bumped, in words, on screen
// and to a screen reader; its Recall is quiet; a ticket with nothing left to make is shown, not offered; no Changed.
const line = (over: Partial<KitchenTicket["lines"][number]> = {}): KitchenTicket["lines"][number] => ({ id: "l1", order_line_id: "ol1", product_id: "p1", name: "Laksa", quantity: 2, voided_quantity: 0, modifiers: [], notes: null, seat_no: null, source: "pos", ...over });
const ticket = (over: Partial<KitchenTicket> = {}): KitchenTicket =>
  ({ id: "t1", outlet_id: "o1", destination_id: "d1", destination_name: "Hot", order_id: "ord1", order_no: "P-0007", order_type: "dine_in", table_name: "4", customer_name: null, ready_by: null, pax: 2, round_no: 1, server_name: "Sam", status: "ready", changed: true, fired_at: "2026-11-29T14:20:00.000Z", started_at: null, bumped_at: "2026-11-29T14:32:00.000Z", recalled_at: null, cancelled_at: null, lines: [line()], ...over }) as KitchenTicket;
const render = (t: KitchenTicket, recall: boolean, showHeld = false) =>
  renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "GBP", currencyExponent: 2, locale: "en-GB", timeZone: "Europe/London" }}>
      <TicketCard ticket={t} now={Date.parse("2026-11-29T15:00:00.000Z")} warn={8} late={15} pending={false} onBump={() => {}} recall={recall} showHeld={showHeld} />
    </LocaleProvider>,
  );
const ariaLabel = (html: string) => html.match(/aria-label="([^"]*)"/)?.[1] ?? "";

test("a done ticket says it was bumped, and when, on screen and in its name", () => {
  const html = render(ticket(), true);
  assert.match(html, />Bumped 14:32</);
  assert.match(ariaLabel(html), /^Recall Table 4, 2 items, bumped 14:32$/);
});

test("Recall on a done ticket is quiet, not the primary pill", () => {
  const html = render(ticket(), true);
  const pill = html.match(/<span aria-hidden="true" class="([^"]*)">Recall<\/span>/)?.[1];
  assert.ok(pill, html);
  assert.doesNotMatch(pill, /\bbg-primary\b/);
  // The board's Bump keeps the primary pill.
  assert.match(render(ticket({ status: "new", bumped_at: null }), false), /class="[^"]*\bbg-primary\b[^"]*">Bump</);
});

test("a done ticket shows no Changed pill; the board still does", () => {
  assert.doesNotMatch(render(ticket(), true), />Changed</);
  assert.doesNotMatch(ariaLabel(render(ticket(), true)), /changed/);
  assert.match(render(ticket({ status: "new", bumped_at: null }), false), />Changed</);
});

test("a done ticket whose lines were all voided is shown but not offered for recall", () => {
  const html = render(ticket({ lines: [line({ voided_quantity: 2 })] }), true);
  assert.doesNotMatch(html, />Recall</);
  assert.match(html, /\bdisabled=""/);
  assert.match(html, />Voided</);
  assert.doesNotMatch(ariaLabel(html), /^Recall/);
});

// Courses (step 5): sections by the course each line was sent with, and the held courses once per order.
const coursed = (no: number | null, name: string | null, over: Partial<KitchenTicket["lines"][number]> = {}) => line({ course_no: no, course_name: name, ...over });

test("lines group by course number, the lines with no course first under no heading, each course under its sent name", () => {
  const sections = courseSections([coursed(3, "Desserts", { id: "a" }), coursed(1, "Starters", { id: "b" }), coursed(null, null, { id: "c" }), coursed(1, "Starters", { id: "d" }), coursed(2, "Mains", { id: "e" })]);
  assert.deepEqual(
    sections.map((s) => [s.course_no, s.name, s.lines.map((l) => l.id)]),
    [
      [null, null, ["c"]],
      [1, "Starters", ["b", "d"]],
      [2, "Mains", ["e"]],
      [3, "Desserts", ["a"]],
    ],
  );
});

test("a course past the current list keeps its stored name; courses off is one section with no course", () => {
  assert.deepEqual(courseSections([coursed(6, "Petits fours")]).map((s) => [s.course_no, s.name]), [[6, "Petits fours"]]);
  const off = courseSections([line({ id: "x" }), line({ id: "y" })]);
  assert.deepEqual(off.map((s) => [s.course_no, s.name, s.lines.length]), [[null, null, 2]]);
});

const held = [{ course_no: 2, name: "Mains", quantity: 2 }, { course_no: 3, name: "Desserts", quantity: 1 }];
test("held courses show once per order and destination, on its open ticket with the highest round, never on a recalled one", () => {
  const owners = heldOwners(
    [
      ticket({ id: "r1", round_no: 1, status: "new", held_courses: held }),
      ticket({ id: "r2", round_no: 2, status: "in_progress", held_courses: held }),
      ticket({ id: "cold", destination_id: "d2", round_no: 1, status: "new", held_courses: [{ course_no: 3, name: "Desserts", quantity: 1 }] }),
      ticket({ id: "other", order_id: "ord2", round_no: 3, status: "recalled", held_courses: held }),
      ticket({ id: "other-1", order_id: "ord2", round_no: 1, status: "new", held_courses: held }),
      ticket({ id: "none", order_id: "ord3", round_no: 1, status: "new", held_courses: [] }),
      ticket({ id: "off", order_id: "ord4", round_no: 1, status: "new" }),
      ticket({ id: "voided", order_id: "ord5", round_no: 1, status: "new", held_courses: held, lines: [line({ voided_quantity: 2 })] }),
    ],
    toClear,
  );
  assert.deepEqual([...owners].sort(), ["cold", "other-1", "r2"]);
});

test("the held text names each course with its item count", () => {
  assert.equal(heldText(held), "Mains 2 · Desserts 1");
});

test("the board refetches on ticket events, a move and new course names, and on course events of its own orders", () => {
  const ev = (type: string, id = "ord1", kind = "order") => ({ type, aggregate: { kind, id, version: 1 } });
  const on = { orderIds: new Set(["ord1"]), courses: true };
  for (const t of ["kitchen_ticket.created", "kitchen_ticket.bumped", "order.moved"]) assert.equal(boardChanged([ev(t, "elsewhere")], on), true, t);
  assert.equal(boardChanged([ev("menu.updated", "m1", "merchant")], { orderIds: new Set(), courses: false }), true);
  for (const t of ["course.held", "course.released", "order.fired", "order.type_changed", "line.added", "line.voided", "round.accepted", "round.submitted"]) {
    assert.equal(boardChanged([ev(t)], on), true, t);
    assert.equal(boardChanged([ev(t, "ord9")], on), false, `${t} of an order not on the board`);
    assert.equal(boardChanged([ev(t)], { ...on, courses: false }), false, `${t} with courses off`);
  }
  for (const t of ["order.repriced", "payment.captured", "print_job.created"]) assert.equal(boardChanged([ev(t)], on), false, t);
  assert.equal(boardChanged([ev("payment.captured"), ev("line.updated")], on), true, "one change in a batch is enough");
});

test("a ticket shows a heading per course, none for lines with no course, and the held line at its foot", () => {
  const html = render(ticket({ status: "new", bumped_at: null, lines: [coursed(null, null, { id: "w", name: "Water" }), coursed(1, "Starters", { id: "s", name: "Burrata" })], held_courses: held }), false, true);
  assert.match(html, />Starters</);
  assert.equal(html.match(/data-course/g)?.length, 1, "one heading: no heading over the no-course lines");
  assert.ok(html.indexOf(">Water<") < html.indexOf(">Starters<") && html.indexOf(">Starters<") < html.indexOf(">Burrata<"), html);
  assert.match(html, />Held: Mains 2 · Desserts 1</);
  assert.match(ariaLabel(html), /, held Mains 2 · Desserts 1/);
});

test("a single course with no other lines still has its heading; the held line shows only where the board puts it", () => {
  const t = ticket({ status: "new", bumped_at: null, lines: [coursed(2, "Mains")], held_courses: held });
  assert.match(render(t, false), />Mains</);
  assert.doesNotMatch(render(t, false), /Held:/);
  assert.doesNotMatch(render(t, true, true), /Held:/, "never on a Done-list ticket");
});

test("with courses off a ticket renders exactly as before", () => {
  const plain = ticket({ status: "new", bumped_at: null });
  const empty = ticket({ status: "new", bumped_at: null, held_courses: [] });
  assert.equal(render(empty, false, true), render(plain, false));
  assert.doesNotMatch(render(plain, false, true), /data-course|Held:/);
});
