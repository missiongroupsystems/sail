import assert from "node:assert/strict";
import { test } from "node:test";
import { courseState, type OrderCourse } from "@sail/shared";
import { ApiError } from "@/lib/api";
import { acceptFirstCourse, acceptHoldLaterBody, courseActions, courseChip, courseRefusal, fireCourseBody, fireHoldLaterBody, groupByCourse, heldRemainder, lateCourseNos, onOpenTicket, registerOffset, sendFirstCourse, sendFirstLabel, showsCourses } from "./courses";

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
  // Late never shows on a course that is not sent.
  assert.equal(courseChip(course(1, "Starters", { ready: 2 }), true).label, "Ready");
  assert.equal(courseChip(course(2, "Mains", { held: 1 }), true).label, "Held");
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

test("the dock offers 'Send Starters, hold the rest' only when more than one course has something to send", () => {
  const starters = course(1, "Starters", { pending: 1 });
  const mains = course(2, "Mains", { pending: 2 });
  assert.equal(sendFirstCourse([mains, starters])?.name, "Starters");
  assert.equal(sendFirstCourse([starters]), null);
  // Starters already sent: only Mains has something to send.
  assert.equal(sendFirstCourse([course(1, "Starters", { sent: 1 }), mains]), null);
  // A held course counts: Starters held, Mains pending sends Starters (named) and holds Mains.
  assert.equal(sendFirstCourse([course(1, "Starters", { held: 1 }), mains])?.course_no, 1);
  assert.equal(sendFirstLabel("Starters"), "Send Starters, hold the rest");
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
  // A held or unsent course is never late, whatever its fired_at.
  const partly = { courses: [course(2, "Mains", { pending: 1, sent: 1 }, firedAt)], lines: [line("m1", "fired", 2), line("m2", "pending", 2)] };
  assert.deepEqual([...lateCourseNos(partly, onOpenTicket([ticket("new", ["m1"])]), at(40), 15)], []);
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
