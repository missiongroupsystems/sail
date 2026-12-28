import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { renderToStaticMarkup } from "react-dom/server";
import type { KitchenTicket } from "@/pos/api/types";
import { boardChange, boardRefresher, courseSections, coursesOn, heldOwners, heldText } from "./courses";
import { TicketCard, toClear } from "./TicketCard";

// The Done list's card as the kitchen display renders it (review U2): it says when it was bumped, in words, on screen
// and to a screen reader; its Recall is quiet; a ticket with nothing left to make is shown, not offered; no Changed.
const line = (over: Partial<KitchenTicket["lines"][number]> = {}): KitchenTicket["lines"][number] => ({ id: "l1", order_line_id: "ol1", product_id: "p1", name: "Laksa", quantity: 2, voided_quantity: 0, modifiers: [], notes: null, allergy_flags: [], seat_no: null, source: "pos", ...over });
const ticket = (over: Partial<KitchenTicket> = {}): KitchenTicket =>
  ({ id: "t1", outlet_id: "o1", destination_id: "d1", destination_name: "Hot", order_id: "ord1", order_no: "P-0007", order_type: "dine_in", table_name: "4", customer_name: null, ready_by: null, pax: 2, round_no: 1, server_name: "Sam", status: "ready", changed: true, fired_at: "2026-11-29T14:20:00.000Z", started_at: null, bumped_at: "2026-11-29T14:32:00.000Z", recalled_at: null, cancelled_at: null, lines: [line()], ...over }) as KitchenTicket;
const render = (t: KitchenTicket, recall: boolean, showHeld = false) =>
  renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "GBP", currencyExponent: 2, locale: "en-GB", timeZone: "Europe/London" }}>
      <TicketCard ticket={t} now={Date.parse("2026-11-29T15:00:00.000Z")} warn={8} late={15} pending={false} onBump={() => {}} recall={recall} showHeld={showHeld} />
    </LocaleProvider>,
  );
const ariaLabel = (html: string) => html.match(/aria-label="([^"]*)"/)?.[1] ?? "";
/** The held line at a ticket's foot, as markup, and any markup's text. */
const heldLine = (html: string) => html.match(/<span[^>]*>Held: .*?<\/span>(?=<span class="flex items-center justify-between)/)?.[0] ?? "";
const text = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&nbsp;|\u00a0/g, " ");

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

test("a course takes the first name its lines carry, not 'Course N' when only its first line has no name", () => {
  const sections = courseSections([coursed(2, null, { id: "a" }), coursed(2, "", { id: "b" }), coursed(2, "Mains", { id: "c" }), coursed(2, "Later", { id: "d" }), coursed(4, null, { id: "e" })]);
  assert.deepEqual(sections.map((s) => [s.course_no, s.name, s.lines.length]), [[2, "Mains", 4], [4, null, 1]]);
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

test("an order whose only open ticket at a destination is recalled shows its held courses there, on its highest round", () => {
  const owners = heldOwners(
    [
      ticket({ id: "alone", order_id: "ord6", round_no: 1, status: "recalled", held_courses: held }),
      ticket({ id: "older", order_id: "ord7", round_no: 1, status: "recalled", held_courses: held }),
      ticket({ id: "newer", order_id: "ord7", round_no: 2, status: "recalled", held_courses: held }),
      ticket({ id: "hot", order_id: "ord8", round_no: 1, status: "new", held_courses: held }),
      ticket({ id: "cold-recalled", order_id: "ord8", destination_id: "d2", round_no: 2, status: "recalled", held_courses: held }),
    ],
    toClear,
  );
  assert.deepEqual([...owners].sort(), ["alone", "cold-recalled", "hot", "newer"]);
});

test("the held text names each course with its item count", () => {
  assert.equal(heldText(held), "Mains 2 · Desserts 1");
});

test("the board refetches at once on ticket events, a move, new course names and course events of its own orders, and soon on their line events", () => {
  const ev = (type: string, id = "ord1", kind = "order") => ({ type, aggregate: { kind, id, version: 1 } });
  const on = { orderIds: new Set(["ord1"]), courses: true };
  for (const t of ["kitchen_ticket.created", "kitchen_ticket.bumped", "order.moved"]) assert.equal(boardChange([ev(t, "elsewhere")], on), "now", t);
  assert.equal(boardChange([ev("menu.updated", "m1", "merchant")], { orderIds: new Set(), courses: false }), "now");
  for (const t of ["course.held", "course.released", "order.fired", "order.type_changed", "round.accepted", "round.submitted"]) {
    assert.equal(boardChange([ev(t)], on), "now", t);
    assert.equal(boardChange([ev(t, "ord9")], on), null, `${t} of an order not on the board`);
    assert.equal(boardChange([ev(t)], { ...on, courses: false }), null, `${t} with courses off`);
  }
  for (const t of ["line.added", "line.voided", "line.updated"]) {
    assert.equal(boardChange([ev(t)], on), "soon", t);
    assert.equal(boardChange([ev(t, "ord9")], on), null, `${t} of an order not on the board`);
    assert.equal(boardChange([ev(t)], { ...on, courses: false }), null, `${t} with courses off`);
  }
  for (const t of ["order.repriced", "payment.captured", "print_job.created"]) assert.equal(boardChange([ev(t)], on), null, t);
  assert.equal(boardChange([ev("payment.captured"), ev("line.updated")], on), "soon", "one change in a batch is enough");
  assert.equal(boardChange([ev("line.added"), ev("kitchen_ticket.created", "t9", "kitchen_ticket")], on), "now", "a ticket event is never delayed by a line event with it");
});

test("a burst of line events refetches the board once, 200 ms after the last; a ticket event refetches at once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let refetched = 0;
  const board = boardRefresher(() => refetched++);
  for (let i = 0; i < 5; i++) {
    board.soon();
    t.mock.timers.tick(150);
  }
  assert.equal(refetched, 0, "still building the order");
  t.mock.timers.tick(49);
  assert.equal(refetched, 0);
  t.mock.timers.tick(1);
  assert.equal(refetched, 1, "one refetch for the burst");
  t.mock.timers.tick(1000);
  assert.equal(refetched, 1);

  board.now();
  assert.equal(refetched, 2, "a new ticket shows at once");
  board.soon();
  board.now();
  assert.equal(refetched, 3);
  t.mock.timers.tick(1000);
  assert.equal(refetched, 3, "the refetch at once covers the line event waiting before it");

  board.soon();
  board.stop();
  t.mock.timers.tick(1000);
  assert.equal(refetched, 3, "nothing after the board is gone");
});

test("courses are on for the board when any of its tickets carries held_courses, even none held", () => {
  assert.equal(coursesOn([]), false);
  assert.equal(coursesOn([ticket(), ticket({ id: "t2" })]), false);
  assert.equal(coursesOn([ticket(), ticket({ id: "t2", held_courses: [] })]), true);
  assert.equal(coursesOn([ticket({ held_courses: held })]), true);
});

test("a ticket shows a heading per course, none for lines with no course, and the held line at its foot", () => {
  const html = render(ticket({ status: "new", bumped_at: null, lines: [coursed(null, null, { id: "w", name: "Water" }), coursed(1, "Starters", { id: "s", name: "Burrata" })], held_courses: held }), false, true);
  assert.match(html, />Starters</);
  assert.equal(html.match(/data-course/g)?.length, 1, "one heading: no heading over the no-course lines");
  assert.ok(html.indexOf(">Water<") < html.indexOf(">Starters<") && html.indexOf(">Starters<") < html.indexOf(">Burrata<"), html);
  assert.match(text(heldLine(html)), /^Held: Mains 2 · Desserts 1$/);
  assert.match(ariaLabel(html), /, held Mains 2 · Desserts 1/);
});

test("the held line wraps between courses, never truncates, and keeps each course with its count", () => {
  const four = [{ course_no: 2, name: "Mains", quantity: 1 }, { course_no: 3, name: "Desserts", quantity: 3 }, { course_no: 4, name: "Cheese and charcuterie to share", quantity: 2 }, { course_no: 5, name: "Petits fours", quantity: 4 }];
  const html = render(ticket({ status: "new", bumped_at: null, lines: [coursed(1, "Starters")], held_courses: four }), false, true);
  const foot = heldLine(html);
  assert.doesNotMatch(foot, /\btruncate\b|text-ellipsis|whitespace-nowrap|title=/, "nothing cut off, no tooltip");
  assert.equal(text(foot), "Held: Mains 1 · Desserts 3 · Cheese and charcuterie to share 2 · Petits fours 4");
  // Each course and its count is one unit that wraps as a whole where it fits, its count bound to its last word.
  const units = [...foot.matchAll(/<span class="inline-block max-w-full">([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(units, ["Mains\u00a01\u00a0·", "Desserts\u00a03\u00a0·", "Cheese and charcuterie to share\u00a02\u00a0·", "Petits fours\u00a04"]);
  assert.match(ariaLabel(html), /, held Mains 1 · Desserts 3 · Cheese and charcuterie to share 2 · Petits fours 4$/);
});

test("a course heading is in the secondary ink, upper case; a modifier is full ink, a size up from it", () => {
  const html = render(ticket({ status: "new", bumped_at: null, lines: [coursed(1, "Starters", { modifiers: ["No egg"] })] }), false);
  const heading = html.match(/<span data-course="true" class="([^"]*)"/)?.[1] ?? "";
  const modifier = html.match(/<span class="([^"]*)">No egg<\/span>/)?.[1] ?? "";
  const size = (cls: string) => cls.split(" ").filter((c) => /^(min-\[1600px\]:)?text-\[\d/.test(c)).sort();
  assert.deepEqual(size(heading), ["min-[1600px]:text-[17px]", "text-[14.5px]"]);
  assert.deepEqual(size(modifier), ["min-[1600px]:text-[19px]", "text-[16px]"]);
  assert.match(modifier, /\btext-ink\b/);
  assert.doesNotMatch(modifier, /\btext-ink-2\b/);
  assert.match(heading, /\btext-ink-2\b/);
  assert.match(heading, /\buppercase\b/);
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

// T9 look findings: a voided line says so in the footer's pill; an allergy
// note leads with the warning sign.
const PILL = "inline-flex w-fit shrink-0 items-center gap-1.5 rounded-chip font-medium whitespace-nowrap";

test("the card says only what the cook acts on: no server, no QR order, no guest count", () => {
  const html = render(ticket({ status: "new", bumped_at: null, server_name: "Bea Manager" }), false);
  assert.doesNotMatch(text(html), /Bea Manager|guests|QR order|accepted by/);
  const qr = render(ticket({ status: "new", bumped_at: null, server_name: "Bea Manager", lines: [line({ source: "guest" })] }), false);
  assert.doesNotMatch(text(qr), /Bea Manager|QR order|accepted by/);
  // A takeaway says its type under the title.
  assert.match(text(render(ticket({ status: "new", bumped_at: null, order_type: "takeaway", table_name: null }), false)), /Takeaway/);
});

test("an add-on round is a neutral chip 'Round N' on the row under the title, as the printed ticket says it; round 1 shows none", () => {
  const html = render(ticket({ status: "new", bumped_at: null, round_no: 2 }), false);
  assert.match(html, /<span class="shrink-0 rounded-full bg-surface-2 [^"]*text-ink[^"]*">Round 2<\/span>/);
  assert.doesNotMatch(text(html), /round 2/);
  assert.doesNotMatch(text(render(ticket({ status: "new", bumped_at: null }), false)), /Round/);
});

test("Ready by has its own line in ink, not the grey meta line", () => {
  const html = render(ticket({ status: "new", bumped_at: null, order_type: "takeaway", table_name: null, ready_by: "2026-11-29T19:30:00.000Z" }), false);
  assert.match(html, /<span class="min-w-0 text-\[16px\] [^"]*font-semibold text-ink[^"]*">Ready by 19:30<\/span>/);
});

test("a late ticket says so with its red timer only: no Late pill", () => {
  const late = render(ticket({ status: "new", bumped_at: null, changed: false, fired_at: "2026-11-29T14:30:00.000Z" }), false);
  assert.match(late, /bg-status-alert text-surface">30:00</);
  assert.doesNotMatch(text(late), /Late/);
});

test("a ticket started through the API (kitchen_tickets.start) says In progress, a new one says nothing", () => {
  assert.match(text(render(ticket({ status: "in_progress", bumped_at: null }), false)), /In progress/);
  assert.match(text(render(ticket({ status: "in_progress", bumped_at: null, recalled_at: "2026-11-29T14:50:00.000Z" }), false)), /In progress/);
  assert.doesNotMatch(text(render(ticket({ status: "new", bumped_at: null }), false)), /In progress/);
});

test("the order type says how to pack it, at a modifier's size in ink", () => {
  for (const [type, label] of [["takeaway", "Takeaway"], ["delivery", "Delivery"], ["pickup", "Pickup"]] as const) {
    const html = render(ticket({ status: "new", bumped_at: null, order_type: type, table_name: null }), false);
    assert.match(html, new RegExp(`<span class="block text-\\[16px\\] [^"]*text-ink min-\\[1600px\\]:text-\\[19px\\]">${label}</span>`));
  }
});

test("a seat is at a modifier's size in the secondary ink", () => {
  const html = render(ticket({ status: "new", bumped_at: null, lines: [line({ seat_no: 2 })] }), false);
  assert.match(html, /<span class="shrink-0 text-\[16px\] font-medium text-ink-2 tabular min-\[1600px\]:text-\[19px\]">S2<\/span>/);
});

test("a voided line shows the footer's Voided pill, not bare red text, and quiet in the Done list as the footer is", () => {
  const all = ticket({ status: "new", bumped_at: null, lines: [line({ voided_quantity: 2 }), line({ id: "l2", name: "Kopi" })] });
  const board = render(all, false);
  assert.match(board, new RegExp(`<span class="${PILL} h-\\[22px\\] px-2 text-\\[11\\.5px\\] bg-status-alert-tint text-status-alert mt-1 [^"]*">.*?Voided</span>`));
  assert.doesNotMatch(board, /<span class="block text-\[13px\] font-medium text-status-alert/);
  const part = render(ticket({ status: "new", bumped_at: null, lines: [line({ voided_quantity: 1 })] }), false);
  assert.match(part, new RegExp(`<span class="${PILL} [^"]*bg-status-alert-tint text-status-alert mt-1 [^"]*">.*?1 voided</span>`));
  const done = render(ticket({ lines: [line({ voided_quantity: 2 }), line({ id: "l2", name: "Kopi" })] }), true);
  assert.match(done, new RegExp(`<span class="${PILL} [^"]*bg-surface-2 text-ink-2 mt-1 [^"]*">.*?Voided</span>`));
});

test("a typed note that speaks of an allergy reads 'Allergy · no prawns' in the flagged allergen's chip; another note stays a note", () => {
  const html = render(ticket({ status: "new", bumped_at: null, lines: [line({ notes: "no prawns" })] }), false);
  const chip = html.match(/<span role="group" aria-label="Allergy: no prawns" data-allergy[^>]*>(.*?)<\/span><\/span><\/span>/)?.[1] ?? "";
  assert.match(chip, /rounded-chip[^"]*bg-status-alert-tint text-status-alert/);
  assert.match(chip, /<svg[^>]*class="lucide lucide-triangle-alert/);
  assert.equal(text(chip), "Allergy · no prawns");
  // The structured chip, for the same look.
  const flagged = render(ticket({ status: "new", bumped_at: null, lines: [line({ allergy_flags: ["peanuts"] })] }), false);
  assert.match(flagged, /rounded-chip[^"]*bg-status-alert-tint text-status-alert/);
  // The card's name says it too.
  assert.match(html, /aria-label="Bump [^"]*Laksa, allergy: no prawns"/);
  const plain = render(ticket({ status: "new", bumped_at: null, lines: [line({ notes: "Extra spicy" })] }), false);
  assert.match(plain, /italic text-status-sent">Extra spicy<\/span>/);
  assert.doesNotMatch(plain, /data-allergy/);
  // A voided line's note is struck, not flagged.
  assert.doesNotMatch(render(ticket({ status: "new", bumped_at: null, lines: [line({ notes: "no prawns", voided_quantity: 2 }), line({ id: "l2" })] }), false), /Allergy · no prawns/);
});

test("a note that already says allergy shows in the same alert chip without 'Allergy ·' before it", () => {
  for (const note of ["Peanut allergy", "allergic to shellfish", "Allergie: Sesam", "ALLERGY - no nuts"]) {
    const html = render(ticket({ status: "new", bumped_at: null, lines: [line({ notes: note })] }), false);
    const chip = html.match(/<span role="group" aria-label="([^"]*)" data-allergy[^>]*>(.*?)<\/span><\/span><\/span>/);
    assert.ok(chip, note);
    assert.equal(chip![1], note, note);
    assert.match(chip![2]!, /rounded-chip[^"]*bg-status-alert-tint text-status-alert/, note);
    assert.match(chip![2]!, /<svg[^>]*class="lucide lucide-triangle-alert/, note);
    assert.equal(text(chip![2]!), note, note);
    assert.doesNotMatch(html, /Allergy · /, note);
  }
  // A note that does not say the word keeps it.
  assert.match(text(render(ticket({ status: "new", bumped_at: null, lines: [line({ notes: "no prawns" })] }), false)), /Allergy · no prawns/);
});
