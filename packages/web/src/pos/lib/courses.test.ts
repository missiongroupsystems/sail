import assert from "node:assert/strict";
import { test } from "node:test";
import { courseState, type OrderCourse } from "@sail/shared";
import { ApiError } from "@/lib/api";
import { acceptFirstCourse, acceptHoldLaterBody, courseActions, courseChip, courseMenu, courseRefusal, courseWriteStep, fireCourseBody, fireHoldLaterBody, groupByCourse, heldRemainder, lateCourseNos, lateTicketCourses, lineMark, onOpenTicket, registerOffset, roundCourseCaptions, showsCourses, ticketEventReads } from "./courses";

type Counts = OrderCourse["counts"];
const course = (course_no: number, name: string, counts: Partial<Counts>, fired_at: string | null = null): OrderCourse => {
  const c = { pending: 0, held: 0, sent: 0, ready: 0, ...counts };
  const state = courseState(c)!;
  return { course_no, name, state, fired_at, ready_at: state === "ready" ? "2026-11-30T19:30:00.000Z" : null, counts: c };
};
const line = (id: string, status: string, course_no: number | null, extra: { fire_round?: number | null; sort?: number } = {}) => ({ id, status, course_no, fire_round: extra.fire_round ?? (status === "fired" ? 1 : null), sort: extra.sort ?? 0 });
const NAMES = new Map([
  [1, "Starters"],
  [2, "Mains"],
  [3, "Desserts"],
]);

test("courses show only on a dine-in order whose merchant has courses, once a course is counted", () => {
  assert.equal(showsCourses({ order_type: "dine_in", courses: [course(1, "Starters", { pending: 1 })], lines: [] }), true);
  // Courses off: the snapshot has no courses field at all.
  assert.equal(showsCourses({ order_type: "dine_in", lines: [] }), false);
  // On, but no line has a course yet (only drinks): the sheet stays as it is today.
  assert.equal(showsCourses({ order_type: "dine_in", courses: [], lines: [] }), false);
  // Takeaway: the register sends courses: [] and every course_no null.
  assert.equal(showsCourses({ order_type: "takeaway", courses: [], lines: [] }), false);
  assert.equal(showsCourses({ order_type: "takeaway", courses: [course(1, "Starters", { pending: 1 })], lines: [] }), false);
});

test("lines group under their course in course order, lines with no course first, a waiting QR round's lines nowhere", () => {
  const order = {
    courses: [course(2, "Mains", { pending: 1, held: 1 }), course(1, "Starters", { sent: 1, pending: 1 })],
    lines: [
      line("main-new", "pending", 2, { sort: 5 }),
      line("drink", "fired", null, { sort: 1 }),
      line("starter-sent", "fired", 1, { sort: 2 }),
      line("main-held", "held", 2, { sort: 3 }),
      line("starter-new", "pending", 1, { sort: 4 }),
      line("guest-dessert", "held", 3, { sort: 6 }),
      line("bread-removed", "voided", null, { fire_round: null, sort: 7 }),
      line("starter-voided-after-send", "voided", 1, { fire_round: 1, sort: 8 }),
    ],
  };
  const g = groupByCourse(order, new Set(["guest-dessert"]));
  assert.deepEqual(g.loose.map((l) => l.id), ["drink"]);
  assert.deepEqual(g.groups.map((x) => x.course.name), ["Starters", "Mains"]);
  // Sent first, then held, then not sent.
  assert.deepEqual(g.groups[0]!.lines.map((l) => l.id), ["starter-sent", "starter-voided-after-send", "starter-new"]);
  assert.deepEqual(g.groups[1]!.lines.map((l) => l.id), ["main-held", "main-new"]);
  assert.deepEqual(g.removed.map((l) => l.id), ["bread-removed"]);
  // Nothing is lost or shown twice.
  const shown = [...g.loose, ...g.groups.flatMap((x) => x.lines), ...g.removed].map((l) => l.id).sort();
  assert.deepEqual(shown, order.lines.map((l) => l.id).filter((id) => id !== "guest-dessert").sort());
});

test("a course with no counted line has no header; its leftover lines go with the lines that have no course", () => {
  const g = groupByCourse({ courses: [course(1, "Starters", { pending: 1 })], lines: [line("s", "pending", 1), line("dessert-voided", "voided", 3, { fire_round: 2 })] }, new Set());
  assert.deepEqual(g.groups.map((x) => x.course.course_no), [1]);
  assert.deepEqual(g.loose.map((l) => l.id), ["dessert-voided"]);
});

test("the header's chip says Not sent, Held, Sent, Late or Ready, with a held remainder beside a sent course", () => {
  assert.deepEqual(courseChip(course(1, "Starters", { pending: 2, sent: 1 })), { label: "Not sent", tone: "neutral" });
  assert.deepEqual(courseChip(course(2, "Mains", { held: 2 })), { label: "Held", tone: "neutral" });
  assert.deepEqual(courseChip(course(1, "Starters", { sent: 2 })), { label: "Sent", tone: "sent" });
  assert.deepEqual(courseChip(course(1, "Starters", { sent: 2 }), true), { label: "Late", tone: "alert" });
  assert.deepEqual(courseChip(course(1, "Starters", { ready: 2 })), { label: "Ready", tone: "paid" });
  // Late never shows on a course with nothing sent and not ready.
  assert.equal(courseChip(course(1, "Starters", { ready: 2 }), true).label, "Ready");
  assert.equal(courseChip(course(2, "Mains", { held: 1 }), true).label, "Held");
  assert.equal(courseChip(course(2, "Mains", { pending: 1 }), true).label, "Not sent");
  // A course partly sent with a new line reads Not sent; late, Late takes the pill's place (its Send stays).
  assert.deepEqual(courseChip(course(1, "Starters", { sent: 1, pending: 1 }), true), { label: "Late", tone: "alert" });
  assert.deepEqual(courseChip(course(1, "Starters", { sent: 1, pending: 1 })), { label: "Not sent", tone: "neutral" });
  assert.equal(heldRemainder(course(1, "Starters", { sent: 1, held: 2 })), "2 held");
  assert.equal(heldRemainder(course(1, "Starters", { ready: 1, held: 1 })), "1 held");
  assert.equal(heldRemainder(course(2, "Mains", { held: 3 })), null);
  assert.equal(heldRemainder(course(1, "Starters", { sent: 1 })), null);
});

test("a header offers Send when it has something to send, Hold when something is pending, Release when something is held", () => {
  assert.deepEqual(courseActions(course(1, "Starters", { pending: 2 })), { send: true, hold: true, release: false });
  assert.deepEqual(courseActions(course(2, "Mains", { held: 2 })), { send: true, hold: false, release: true });
  assert.deepEqual(courseActions(course(1, "Starters", { pending: 1, held: 1 })), { send: true, hold: true, release: true });
  assert.deepEqual(courseActions(course(1, "Starters", { sent: 2 })), { send: false, hold: false, release: false });
  assert.deepEqual(courseActions(course(1, "Starters", { sent: 1, held: 1 })), { send: true, hold: false, release: true });
  assert.deepEqual(courseActions(course(1, "Starters", { pending: 1 }), true), { send: false, hold: false, release: false });
});

test("each course action sends the request the register documents", () => {
  assert.deepEqual(fireCourseBody(2), { course_no: 2 });
  // hold_later always names the course the screen shows.
  assert.deepEqual(fireHoldLaterBody(1), { course_no: 1, hold_later: true });
  // rounds.accept takes no course field at all.
  assert.deepEqual(acceptHoldLaterBody(), { hold_later: true });
  assert.equal(Object.keys(acceptHoldLaterBody()).some((k) => k.startsWith("course")), false);
});

test("a guest round offers accept with hold only when its own lines span more than one course, named by the register's rule", () => {
  const lines = [line("g-starter", "held", 1), line("g-main", "held", 2), line("g-drink", "held", null), line("staff-main", "pending", 2)];
  assert.deepEqual(acceptFirstCourse({ courses: [course(2, "Mains", { pending: 1 })], lines }, ["g-starter", "g-main", "g-drink"], NAMES), { course_no: 1, name: "Starters" });
  // One course and a drink: plain Accept only.
  assert.equal(acceptFirstCourse({ courses: [], lines }, ["g-main", "g-drink"], NAMES), null);
  // The order's own pending Starters is lower than the round's lowest course: the register sends Starters.
  const withStarter = [line("staff-starter", "pending", 1), line("g-main", "held", 2), line("g-dessert", "held", 3)];
  assert.deepEqual(acceptFirstCourse({ courses: [course(1, "Starters", { pending: 1 })], lines: withStarter }, ["g-main", "g-dessert"], NAMES), { course_no: 1, name: "Starters" });
  // A course only held by staff is never next.
  assert.deepEqual(acceptFirstCourse({ courses: [course(1, "Starters", { held: 1 })], lines: withStarter }, ["g-main", "g-dessert"], NAMES), { course_no: 2, name: "Mains" });
  // The round's Main joins Mains held by staff (the register keeps it held), so Desserts is next.
  const heldMains = [line("staff-main", "held", 2), line("g-main", "held", 2), line("g-dessert", "held", 3)];
  assert.deepEqual(acceptFirstCourse({ courses: [course(2, "Mains", { held: 1 })], lines: heldMains }, ["g-main", "g-dessert"], NAMES), { course_no: 3, name: "Desserts" });
  // Mains held with one Main released (pending): the register still keeps the round's Main held, so it names Desserts,
  // never "send Mains" while none of the round's Mains would go.
  const releasedMain = [line("staff-main", "held", 2), line("staff-main-2", "pending", 2), line("g-main", "held", 2), line("g-dessert", "held", 3)];
  assert.deepEqual(acceptFirstCourse({ courses: [course(2, "Mains", { held: 1, pending: 1 })], lines: releasedMain }, ["g-main", "g-dessert"], NAMES), { course_no: 3, name: "Desserts" });
});

const refused = (status: number, code: string, details?: Record<string, unknown>) => new ApiError({ code, message: "The register's words", details }, status);

test("refusals: nothing to send is done, a changed course list is dropped with words, a sent line and a waiting round are said", () => {
  assert.deepEqual(courseRefusal(refused(409, "state_conflict", { reason: "nothing_to_send", course_no: 1 })), { kind: "done" });
  for (const reason of ["courses_off", "not_dine_in", "no_such_course"]) {
    const r = courseRefusal(refused(400, "validation", { reason }));
    assert.equal(r.kind, "stale", reason);
    assert.ok(r.kind === "stale" && r.text.length > 0 && !/_/.test(r.text), `${reason} is said in words`);
  }
  assert.equal(courseRefusal(refused(409, "state_conflict", { reason: "line_sent" })).kind, "line_sent");
  assert.equal(courseRefusal(refused(409, "state_conflict", { waiting_round: "r1" })).kind, "waiting_round");
  // A version conflict, a payment needed first and anything unknown keep today's handling.
  assert.equal(courseRefusal(refused(409, "version_conflict")).kind, "other");
  assert.equal(courseRefusal(refused(422, "payment_required")).kind, "other");
  assert.equal(courseRefusal(refused(400, "validation", { reason: "something_new" })).kind, "other");
  assert.equal(courseRefusal(new Error("boom")).kind, "other");
  // Another state conflict is not "done": only the register's own reason says the send is done.
  assert.equal(courseRefusal(refused(409, "state_conflict")).kind, "other");
});

test("late: a sent course with a ticket on the display longer than the kitchen's late minutes, by the register's clock", () => {
  const firedAt = "2026-11-30T19:00:00.000Z";
  const at = (min: number, sec = 0) => Date.parse(firedAt) + min * 60_000 + sec * 1000;
  const ticket = (status: string, lines: string[], fired = firedAt) => ({ status, fired_at: fired, lines: lines.map((order_line_id) => ({ order_line_id })) });
  const order = { courses: [course(1, "Starters", { sent: 1 }, firedAt)], lines: [line("s1", "fired", 1)] };
  const open = onOpenTicket([ticket("new", ["s1"])]);
  // Boundaries: 14:59 is not late, 15:00 is (the display's own rule: seconds >= late × 60).
  assert.deepEqual([...lateCourseNos(order, open, at(14, 59), 15)], []);
  assert.deepEqual([...lateCourseNos(order, open, at(15), 15)], [1]);
  // Bumped: the course is ready and its ticket is off the board: never late.
  const ready = { ...order, courses: [course(1, "Starters", { ready: 1 }, firedAt)] };
  assert.deepEqual([...lateCourseNos(ready, onOpenTicket([ticket("ready", ["s1"])]), at(40), 15)], []);
  // Recalled: back on the board with its first send time, so late again past the minutes.
  assert.deepEqual([...lateCourseNos(order, onOpenTicket([ticket("recalled", ["s1"])]), at(40), 15)], [1]);
  // Printed only, on no display ticket: never ready, so never marked late.
  assert.deepEqual([...lateCourseNos(order, new Map(), at(40), 15)], []);
  // A course with a new line not sent yet reads "unsent", but its first lines went out long ago and are not ready: Late.
  const partly = { courses: [course(2, "Mains", { pending: 1, sent: 1 }, firedAt)], lines: [line("m1", "fired", 2), line("m2", "pending", 2)] };
  assert.equal(partly.courses[0]!.state, "unsent");
  assert.deepEqual([...lateCourseNos(partly, onOpenTicket([ticket("new", ["m1"])]), at(40), 15)], [2]);
  // A held course, or one with nothing sent, is never late, whatever its fired_at.
  const held = { courses: [course(2, "Mains", { held: 1 }, firedAt)], lines: [line("m1", "held", 2)] };
  assert.deepEqual([...lateCourseNos(held, onOpenTicket([ticket("new", ["m1"])]), at(40), 15)], []);
  const unsent = { courses: [course(2, "Mains", { pending: 1 }, firedAt)], lines: [line("m1", "pending", 2)] };
  assert.deepEqual([...lateCourseNos(unsent, onOpenTicket([ticket("new", ["m1"])]), at(40), 15)], []);
  // A sent course with a held remainder is still late.
  const remainder = { courses: [course(1, "Starters", { sent: 1, held: 1 }, firedAt)], lines: [line("s1", "fired", 1), line("s2", "held", 1)] };
  assert.deepEqual([...lateCourseNos(remainder, open, at(16), 15)], [1]);
  // The first Starter bumped long ago, a second one sent a minute ago: the course's fired_at is old, but the kitchen has
  // had nothing of it for long, so it is not late yet.
  const second = { courses: [course(1, "Starters", { ready: 1, sent: 1 }, firedAt)], lines: [line("s1", "fired", 1), line("s2", "fired", 1, { fire_round: 2 })] };
  const tickets = onOpenTicket([ticket("ready", ["s1"]), ticket("new", ["s2"], new Date(at(39)).toISOString())]);
  assert.deepEqual([...lateCourseNos(second, tickets, at(40), 15)], []);
  assert.deepEqual([...lateCourseNos(second, tickets, at(54), 15)], [1]);
  // The device's clock running 20 minutes fast does not make it late: the register's clock decides.
  const deviceNow = at(5) + 20 * 60_000;
  const offset = registerOffset(new Date(at(5)).toISOString(), deviceNow);
  assert.deepEqual([...lateCourseNos(order, open, deviceNow + offset, 15)], []);
  assert.deepEqual([...lateCourseNos(order, open, deviceNow, 15)], [1]);
});

test("only tickets still on the board count as open, each line with its oldest open ticket", () => {
  const t = (status: string, id: string, fired = "2026-11-30T19:00:00.000Z") => ({ status, fired_at: fired, lines: [{ order_line_id: id }] });
  const ids = onOpenTicket([t("new", "a"), t("in_progress", "b"), t("recalled", "c"), t("ready", "d"), t("cancelled", "e"), t("new", "a", "2026-11-30T18:50:00.000Z")]);
  assert.deepEqual([...ids.keys()].sort(), ["a", "b", "c"]);
  assert.equal(ids.get("a"), Date.parse("2026-11-30T18:50:00.000Z"));
  assert.equal(registerOffset(null, 1000), 0);
  assert.equal(registerOffset("not a date", 1000), 0);
});

const NONE = new Set<string>();

test("a line being added shows under its course at once: the header is made for it when the order has no entry for that course yet", () => {
  const optimistic = { ...line("dessert-new", "pending", 3, { sort: 9 }), optimistic: true };
  const order = { order_type: "dine_in", courses: [course(1, "Starters", { sent: 1 })], lines: [line("s", "fired", 1), line("drink", "pending", null), optimistic] };
  const g = groupByCourse(order, NONE, NAMES);
  assert.deepEqual(g.groups.map((x) => x.course.name), ["Starters", "Desserts"]);
  assert.deepEqual(g.groups[1]!.lines.map((l) => l.id), ["dessert-new"]);
  assert.deepEqual(g.loose.map((l) => l.id), ["drink"]);
  // The made header has nothing to send or hold until the register answers: no button jumps in under a tap.
  assert.equal(g.groups[1]!.course.state, "unsent");
  assert.deepEqual(courseActions(g.groups[1]!.course), { send: false, hold: false, release: false });
  assert.deepEqual(courseMenu(g.groups[1]!.course, g.groups.map((x) => x.course)), []);
  // The first course line on an order with none yet turns the grouping on with it.
  const first = { order_type: "dine_in", courses: [], lines: [line("drink", "fired", null), { ...line("starter", "pending", 1), optimistic: true }] };
  assert.equal(showsCourses(first, NAMES), true);
  assert.equal(showsCourses(first), false);
  assert.deepEqual(groupByCourse(first, NONE, NAMES).groups.map((x) => x.course.name), ["Starters"]);
  // A takeaway never groups, whatever its lines say.
  assert.equal(showsCourses({ ...first, order_type: "takeaway" }, NAMES), false);
  // A course no longer on the menu gets no made header: its line waits with the lines that have no course.
  assert.deepEqual(groupByCourse({ courses: [], lines: [{ ...line("x", "pending", 7), optimistic: true }] }, NONE, NAMES).loose.map((l) => l.id), ["x"]);
});

test("the ⋯ menu holds only what applies: 'Send and hold the rest' on the first course to send when a later one has something too, Hold, Release", () => {
  const ids = (c: OrderCourse, all: OrderCourse[], closed = false) => courseMenu(c, all, closed).map((m) => m.label);
  const starters = course(1, "Starters", { pending: 1 });
  const mains = course(2, "Mains", { pending: 2 });
  const desserts = course(3, "Desserts", { held: 1 });
  const all = [starters, mains, desserts];
  assert.deepEqual(ids(starters, all), ["Send and hold the rest", "Hold"]);
  // Not the first course to send: no "hold the rest".
  assert.deepEqual(ids(mains, all), ["Hold"]);
  assert.deepEqual(ids(desserts, all), ["Release"]);
  // The only course with something to send: nothing later to hold.
  assert.deepEqual(ids(starters, [starters, course(2, "Mains", { sent: 1 })]), ["Hold"]);
  // A held first course with a later pending one: send it and hold the rest, or release it.
  const heldStarters = course(1, "Starters", { held: 2 });
  assert.deepEqual(ids(heldStarters, [heldStarters, mains]), ["Send and hold the rest", "Release"]);
  // Pending and held both: Hold and Release.
  const both = course(2, "Mains", { pending: 1, held: 1 });
  assert.deepEqual(ids(both, [course(1, "Starters", { sent: 1 }), both]), ["Hold", "Release"]);
  // Sent, ready, or a closed order: no menu at all.
  assert.deepEqual(ids(course(1, "Starters", { sent: 2 }), all), []);
  assert.deepEqual(ids(course(1, "Starters", { ready: 2 }), all), []);
  assert.deepEqual(ids(starters, all, true), []);
  // The ids are the requests they send.
  assert.deepEqual(courseMenu(starters, all).map((m) => m.id), ["hold-rest", "hold"]);
});

test("a line's Held or ready mark shows only where it says something its course's pill does not", () => {
  const pill = (c: OrderCourse, late = false) => courseChip(c, late);
  // A held course: its held lines need no Held of their own.
  assert.deepEqual(lineMark({ status: "held" }, false, pill(course(2, "Mains", { held: 2 }))), { held: false, ready: false });
  // A course with something not sent: a held line in it says Held.
  assert.deepEqual(lineMark({ status: "held" }, false, pill(course(2, "Mains", { pending: 1, held: 1 }))), { held: true, ready: false });
  // A ready course: its lines need no "ready"; a sent course with one line bumped says which.
  assert.deepEqual(lineMark({ status: "fired" }, true, pill(course(1, "Starters", { ready: 2 }))), { held: false, ready: false });
  assert.deepEqual(lineMark({ status: "fired" }, true, pill(course(1, "Starters", { sent: 1, ready: 1 }))), { held: false, ready: true });
  assert.deepEqual(lineMark({ status: "fired" }, true, pill(course(1, "Starters", { sent: 1, ready: 1 }), true)), { held: false, ready: true });
  // With no course (no pill), the marks stay as they are without courses.
  assert.deepEqual(lineMark({ status: "held" }, false, null), { held: true, ready: false });
  assert.deepEqual(lineMark({ status: "fired" }, true, null), { held: false, ready: true });
});

test("a guest round's waiting lines name their course only when the round spans more than one", () => {
  const l = (id: string, course_no: number | null) => ({ id, course_no });
  assert.deepEqual(roundCourseCaptions([l("a", 1), l("b", 1), l("drink", null)], NAMES), [{ caption: null, lines: [l("a", 1), l("b", 1), l("drink", null)] }]);
  assert.deepEqual(roundCourseCaptions([l("main", 2), l("drink", null), l("starter", 1), l("main2", 2)], NAMES), [
    { caption: null, lines: [l("drink", null)] },
    { caption: "Starters", lines: [l("starter", 1)] },
    { caption: "Mains", lines: [l("main", 2), l("main2", 2)] },
  ]);
  // Courses off: no names, no captions.
  assert.deepEqual(roundCourseCaptions([l("main", 2), l("starter", 1)], new Map()), [{ caption: null, lines: [l("main", 2), l("starter", 1)] }]);
});

test("the floor's late courses come from the open tickets alone: an open ticket of a course older than the late minutes", () => {
  const firedAt = "2026-11-30T19:00:00.000Z";
  const at = (min: number) => Date.parse(firedAt) + min * 60_000;
  type L = { course_no?: number | null; course_name?: string | null; quantity: number; voided_quantity: number };
  const t = (order_id: string, status: string, lines: L[], fired = firedAt, table_name: string | null = "1") => ({ order_id, table_name, status, fired_at: fired, lines });
  const starter: L = { course_no: 1, course_name: "Starters", quantity: 1, voided_quantity: 0 };
  const main: L = { course_no: 2, course_name: "Mains", quantity: 2, voided_quantity: 0 };
  const drink: L = { course_no: null, course_name: null, quantity: 1, voided_quantity: 0 };
  const tickets = [t("o1", "new", [starter, drink]), t("o1", "in_progress", [main], new Date(at(10)).toISOString()), t("o2", "ready", [starter]), t("o3", "cancelled", [starter]), t("o4", "recalled", [{ ...starter, course_name: "Entrées" }], firedAt, "12")];
  // 14:59: none yet; 15:00: the Starters of o1 and the recalled o4; the Mains sent at 10 min are late at 25.
  assert.deepEqual(lateTicketCourses(tickets, at(14) + 59_000, 15), []);
  assert.deepEqual(lateTicketCourses(tickets, at(15), 15).map((c) => `${c.order_id}:${c.course_no}:${c.course_name}:${c.table_name}`), ["o1:1:Starters:1", "o4:1:Entrées:12"]);
  assert.deepEqual(lateTicketCourses(tickets, at(25), 15).map((c) => `${c.order_id}:${c.course_no}`), ["o1:1", "o4:1", "o1:2"]);
  // A line with no course, or voided whole, makes no course late.
  assert.deepEqual(lateTicketCourses([t("o5", "new", [drink, { ...main, voided_quantity: 2 }])], at(60), 15), []);
  // Each course once, from its oldest open ticket.
  const twice = lateTicketCourses([t("o6", "new", [starter], new Date(at(5)).toISOString()), t("o6", "new", [starter])], at(16), 15);
  assert.deepEqual(twice.map((c) => [c.order_id, c.since]), [["o6", Date.parse(firedAt)]]);
});

test("a kitchen ticket event re-reads the order only when it has courses, and the floor's tickets only while courses are on", () => {
  const withCourses = { courses: [course(1, "Starters", { sent: 1 })] };
  assert.deepEqual(ticketEventReads(withCourses, true), { order: true, board: true });
  // A takeaway, or a dine-in order with no course line: courses: [] and nothing changes with a bump.
  assert.deepEqual(ticketEventReads({ courses: [] }, true), { order: false, board: true });
  // Courses off: the snapshot has no courses field, and nothing more is read than before courses.
  assert.deepEqual(ticketEventReads({}, false), { order: false, board: false });
  // Not on this station's screen: nothing to re-read.
  assert.deepEqual(ticketEventReads(undefined, false), { order: false, board: false });
});

test("course writes: what a refusal or a lost reply means, on a first tap and on a retry", () => {
  const offline = new ApiError({ code: "unavailable", message: "The register could not be reached" }, 0);
  const noAnswer = ApiError.noAnswer(true);
  const conflict = refused(409, "version_conflict");
  const processing = new ApiError({ code: "state_conflict", message: "A request with this Idempotency-Key is still being processed", remedy: "Retry in a moment with the same key." }, 409);
  const first = { retry: false, namedSend: true, unversioned: false };
  const retry = { ...first, retry: true };
  // A lost reply: the identical request again, once online.
  assert.deepEqual(courseWriteStep(offline, first), { do: "replay" });
  assert.deepEqual(courseWriteStep(noAnswer, retry), { do: "replay" });
  // A version conflict on a send that names its course: again without the version (safe, as adds are), first tap or retry.
  assert.deepEqual(courseWriteStep(conflict, first), { do: "unversioned" });
  assert.deepEqual(courseWriteStep(conflict, retry), { do: "unversioned" });
  // Already without a version, or a hold or release: never again. A retry's conflict may be this station's own add.
  assert.deepEqual(courseWriteStep(conflict, { ...first, unversioned: true }), { do: "conflict" });
  assert.deepEqual(courseWriteStep(conflict, { ...first, namedSend: false }), { do: "conflict" });
  assert.deepEqual(courseWriteStep(conflict, { ...retry, namedSend: false }), { do: "drop", text: "The order changed while offline", remedy: "Check the course and try again.", read: [] });
  // Still being processed under the same key: wait and ask again on a retry; a first tap never meets it.
  assert.deepEqual(courseWriteStep(processing, retry), { do: "wait" });
  assert.deepEqual(courseWriteStep(processing, first), { do: "fail" });
  // Nothing to send: "Already sent" on a first tap, nothing on a retry (this station's own earlier try landed).
  const done = refused(409, "state_conflict", { reason: "nothing_to_send", course_no: 1 });
  assert.deepEqual(courseWriteStep(done, first), { do: "done", say: "Already sent" });
  assert.deepEqual(courseWriteStep(done, retry), { do: "done", say: null });
  // Each 400 reason: dropped, said in words, the menu read again.
  for (const reason of ["courses_off", "not_dine_in", "no_such_course"]) {
    const step = courseWriteStep(refused(400, "validation", { reason }), first);
    assert.equal(step.do, "drop", reason);
    assert.ok(step.do === "drop" && step.read.includes("menu") && step.text.length > 0 && !/_/.test(step.text), reason);
  }
  assert.deepEqual(courseWriteStep(refused(400, "validation", { reason: "something_new" }), first), { do: "fail" });
  assert.deepEqual(courseWriteStep(refused(409, "state_conflict", { waiting_round: "r1" }), first), { do: "drop", text: "A QR order is waiting on this order", remedy: "Accept or reject it first.", read: ["rounds"] });
  assert.equal(courseWriteStep(refused(409, "state_conflict", { reason: "line_sent" }), first).do, "drop");
  assert.deepEqual(courseWriteStep(refused(422, "payment_required"), first), { do: "fail" });
  assert.deepEqual(courseWriteStep(new Error("boom"), retry), { do: "fail" });
});
