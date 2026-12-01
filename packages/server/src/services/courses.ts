import { courseHasUnsent, courseState, nextCourseNo, type CourseCounts, type MenuCourse, type OrderCourse } from "@sail/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { guestRounds, merchantSettings, orderLines, orders } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import { OPEN_STATUSES, waitingLineIds } from "./open-orders.js";

/**
 * Courses. A merchant lists course names in serving order; course number N is the Nth name. A merchant with no names
 * has courses off: no course is accepted, none is resolved and no read shows one. A line's course is a kitchen fact,
 * never a money fact: nothing here touches prices, bills, receipts or invoices.
 */

export type Course = MenuCourse;

/**
 * The merchant's course names, read without a lock: a line write never waits for a settings save. A merchant whose
 * settings row is missing has no courses, so an order read (`loadSnapshot`) never fails with a 404 for want of it.
 */
export async function courseNamesFor(merchantId: string): Promise<string[]> {
  const [s] = await db().select({ names: merchantSettings.courseNames }).from(merchantSettings).where(eq(merchantSettings.merchantId, merchantId)).limit(1);
  return s?.names ?? [];
}

export const coursesOf = (names: string[]): Course[] => names.map((name, i) => ({ course_no: i + 1, name }));

/** A course number the merchant's list has. Defaults left over from a longer list are ignored, never applied. */
export const inList = (n: number | null | undefined, names: string[]): n is number => n != null && n >= 1 && n <= names.length;

/**
 * The course a stored line number reads as: the number while it is in the merchant's list and the order is dine-in,
 * otherwise no course. The stored number is kept (an order changed back to dine-in, or a list lengthened again, shows it).
 */
export const presentedCourseNo = (n: number | null, names: string[], orderType: string): number | null => (orderType === "dine_in" && inList(n, names) ? n : null);

/**
 * Why a course action or number is refused (400 `validation`), as `details.reason`, so a client or an agent can act on
 * it without reading the words: `courses_off` (the merchant has no course names), `no_such_course` (a number beyond the
 * list) and `not_dine_in` (a course on an order that is not dine-in). A change to a sent line is refused apart, with
 * 409 `state_conflict` and `details.reason: "line_sent"` (`lines.update`), and a send with nothing to send with
 * `nothing_to_send` (`orders.fire`).
 */
export type CourseRefusal = "courses_off" | "no_such_course" | "not_dine_in";

/** Refuse a course action while the merchant has no course names (`details.reason: "courses_off"`). */
export function assertCoursesOn(names: string[], field: string) {
  if (names.length === 0) throw AppError.validation("Courses are off: this merchant has no course names", { remedy: `Add course names in the merchant settings first, or leave ${field} out.`, details: { field, reason: "courses_off" satisfies CourseRefusal } });
}

/**
 * Refuse a course number a merchant cannot use: courses off, beyond its list (`no_such_course`), or (on a line) an order
 * that is not dine-in (`not_dine_in`). See `CourseRefusal`.
 */
export function assertCourseNo(n: number, names: string[], field: string, orderType?: string) {
  assertCoursesOn(names, field);
  if (!inList(n, names)) throw AppError.validation(`There is no course ${n}: the courses are 1 to ${names.length} (${names.join(", ")})`, { remedy: `Choose a course from 1 to ${names.length}.`, details: { field, course_count: names.length, reason: "no_such_course" satisfies CourseRefusal } });
  if (orderType != null && orderType !== "dine_in") throw AppError.validation("Courses are for dine-in orders only", { remedy: `Leave ${field} out on a ${orderType.replace("_", "-")} order.`, details: { field, reason: "not_dine_in" satisfies CourseRefusal } });
}

/**
 * The course of a new line: the one chosen; otherwise the product's default; otherwise its menu section's (both already
 * folded into the compiled product's `default_course_no`); otherwise none. Null chooses no course. Dine-in only.
 */
export function resolveCourseNo(chosen: number | null | undefined, menuDefault: number | null | undefined, names: string[], orderType: string): number | null {
  if (chosen != null) {
    assertCourseNo(chosen, names, "course_no", orderType);
    return chosen;
  }
  if (chosen === null || orderType !== "dine_in") return null;
  return inList(menuDefault, names) ? menuDefault : null;
}

/** The course of a new line built from a compiled menu (which carries the courses only while they are on). */
export function lineCourseNo(menu: { courses?: Course[] }, chosen: number | null | undefined, product: { default_course_no?: number | null }, orderType: string): number | null {
  return resolveCourseNo(chosen, product.default_course_no, (menu.courses ?? []).map((c) => c.name), orderType);
}

/**
 * Sections in the order a menu displays them: each top-level section by (sort, name), and straight after it its
 * sub-sections by their own (sort, name), and so on down. `sort` is saved per parent, so a flat sort would put a
 * sub-section after a later top-level section. `sections` must already be in (sort, name) order.
 */
export function displayOrder<T extends { id: string; parentId: string | null }>(sections: T[]): T[] {
  const ids = new Set(sections.map((s) => s.id));
  const out: T[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null) => {
    for (const s of sections) {
      if (seen.has(s.id)) continue;
      const top = s.parentId == null || !ids.has(s.parentId);
      if (parent == null ? !top : s.parentId !== parent) continue;
      seen.add(s.id);
      out.push(s);
      walk(s.id);
    }
  };
  walk(null);
  // A section in a parent loop (which the writes do not allow) is never reached from the top: it goes last.
  for (const s of sections) if (!seen.has(s.id)) out.push(s);
  return out;
}

/**
 * A product's default course on a menu: its own, else that of the first section holding it (in display order, see
 * `displayOrder`) that has one, a sub-section falling back to its parent's. Only numbers in the merchant's list count.
 * A section that is not available now (an availability rule) still gives its default: the course is what the dish
 * is, not whether it can be ordered now, and an unavailable section's items cannot be added anyway.
 */
export function menuDefaultCourse(productDefault: number | null, sectionIds: string[], sections: Map<string, { defaultCourseNo: number | null; parentId: string | null }>, names: string[]): number | null {
  if (inList(productDefault, names)) return productDefault;
  for (const id of sectionIds) {
    const s = sections.get(id);
    if (!s) continue;
    if (inList(s.defaultCourseNo, names)) return s.defaultCourseNo;
    const parent = s.parentId ? sections.get(s.parentId) : undefined;
    if (inList(parent?.defaultCourseNo, names)) return parent!.defaultCourseNo;
  }
  return null;
}

/**
 * A default course a write may save. Courses off or a number beyond the list is refused, unless the value is the one
 * already stored: a form that sends back what a read showed it (a default left over from a longer list, or from
 * before courses were turned off) saves. Only a change to a number the list does not have is refused.
 */
export function assertDefaultCourse(next: number | null | undefined, stored: number | null | undefined, names: string[], field: string) {
  if (next == null || next === stored) return;
  assertCourseNo(next, names, field);
}

/**
 * Why a shorter course list is refused (409 `state_conflict`, `details.field: "course_names"`), as `details.reason`:
 * `course_in_use` (an open dine-in order's unsent line is on a course the list would drop) or `course_on_waiting_round`
 * (a guest's QR round waiting for staff is). A form places the refusal by the field, never by its words.
 */
export type ShortenRefusal = "course_in_use" | "course_on_waiting_round";

/**
 * Refuse to shorten the list below a course that an open dine-in order's unsent (pending or held) line still carries:
 * those lines would lose their course before they are sent. Sent lines do not count (their course is history), nor do
 * other order types (they show no course). A guest's QR round waiting for staff is named apart, since staff cannot send
 * its lines: they accept or reject it. Renaming and lengthening are always allowed.
 *
 * Best-effort: nothing locks the course list, so a line write that resolves a course in the same millisecond as a
 * shortening can still save a number the new list does not have. That is safe: a number beyond the list reads as no
 * course (`presentedCourseNo`), and the line is sent with a plain send. A lock would make every line add at every
 * outlet of the merchant wait for a settings save, which costs far more than the race.
 */
export async function assertCanShorten(merchantId: string, current: string[], next: string[]) {
  if (next.length >= current.length) return;
  const waitingRound = sql<boolean>`exists (select 1 from ${guestRounds} where ${guestRounds.id} = ${orderLines.roundId} and ${guestRounds.status} = 'pending')`;
  const rows = await db()
    .select({ courseNo: orderLines.courseNo, waiting: waitingRound, orders: sql<number>`count(distinct ${orderLines.orderId})::int` })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(and(eq(orders.merchantId, merchantId), inArray(orders.status, [...OPEN_STATUSES]), eq(orders.orderType, "dine_in"), inArray(orderLines.status, ["pending", "held"]), sql`${orderLines.courseNo} > ${next.length}`))
    .groupBy(orderLines.courseNo, waitingRound)
    .orderBy(sql`${orderLines.courseNo} desc`);
  const course = (n: number) => `Course ${n}${current[n - 1] ? ` (${current[n - 1]})` : ""}`;
  const own = rows.find((r) => !r.waiting);
  if (own?.courseNo != null) {
    const n = own.orders;
    throw new AppError("state_conflict", `${course(own.courseNo)} is still on unsent lines of ${n} open ${n === 1 ? "order" : "orders"}`, { remedy: next.length === 0 ? "Send those lines or take them off their course first, or keep the courses on." : `Send those lines or move them to course ${next.length} or lower first, or keep course ${own.courseNo} in the list.`, details: { allowed_transitions: ["send those lines", "move them to another course"], field: "course_names", reason: "course_in_use" satisfies ShortenRefusal } });
  }
  const waiting = rows.find((r) => r.waiting);
  if (waiting?.courseNo != null) {
    const n = waiting.orders;
    throw new AppError("state_conflict", `${course(waiting.courseNo)} is on ${n === 1 ? "a QR order" : `QR orders at ${n} tables`} waiting for staff`, { remedy: `Accept or reject the waiting QR ${n === 1 ? "order" : "orders"} first, or ${next.length === 0 ? "keep the courses on" : `keep course ${waiting.courseNo} in the list`}.`, details: { allowed_transitions: ["rounds.accept", "rounds.reject"], field: "course_names", reason: "course_on_waiting_round" satisfies ShortenRefusal } });
  }
}

/**
 * Course names a merchant may save: at most six, each 1 to 30 characters after trimming, no two the same. Two names
 * are the same in the merchant's language (`locale`, a BCP 47 tag), never in the server's own default language: in
 * Turkish `Izgara` and `ızgara` are one name.
 */
export function validCourseNames(names: string[], max: number, locale: string): string[] {
  const trimmed = names.map((n) => n.trim());
  if (trimmed.length > max) throw AppError.validation(`Too many courses: the most a merchant can have is ${max}`, { remedy: "Remove a course name.", details: { field: "course_names", max } });
  if (trimmed.some((n) => n.length === 0 || n.length > 30)) throw AppError.validation("Each course name needs 1 to 30 characters", { details: { field: "course_names" } });
  const seen = new Set<string>();
  for (const n of trimmed) {
    const k = n.toLocaleLowerCase(locale);
    if (seen.has(k)) throw AppError.validation(`The course name ${n} is listed twice`, { remedy: "Give each course a different name.", details: { field: "course_names" } });
    seen.add(k);
  }
  return trimmed;
}

export type { CourseState } from "@sail/shared";
export type SnapshotCourse = OrderCourse;

/**
 * Each course on an order, worked out by the register so clients never derive it (see `OrderCourse` in @sail/shared
 * for the counts and the state). Counted: the live lines whose number is in the list, except a guest round's lines
 * still waiting for staff (`waiting`). Non-dine-in orders have none. A sent line is ready once every kitchen display
 * ticket carrying it (cancelled ones aside) is bumped; a sent line on no display ticket stays sent. `fired_at` is
 * when its first line was sent; `ready_at`, while the course is ready, is the latest bump among the display tickets
 * carrying its sent lines (else null: a recall makes it null again, and a course sent to no display never has one).
 */
export function orderCourses(lines: { id: string; courseNo: number | null; status: string; firedAt: Date | null }[], names: string[], tickets: { orderLineId: string; bumpedAt: Date | null; status: string }[], ctx: { orderType: string; waiting: Set<string> }): OrderCourse[] {
  if (ctx.orderType !== "dine_in") return [];
  const ticketsOf = new Map<string, { bumpedAt: Date | null }[]>();
  for (const t of tickets) if (t.status !== "cancelled") ticketsOf.set(t.orderLineId, [...(ticketsOf.get(t.orderLineId) ?? []), t]);
  const out: OrderCourse[] = [];
  for (const course of coursesOf(names)) {
    const live = lines.filter((l) => l.courseNo === course.course_no && l.status !== "voided" && !ctx.waiting.has(l.id));
    const counts: CourseCounts = { pending: 0, held: 0, sent: 0, ready: 0 };
    let firstFired: number | null = null;
    let lastBump: number | null = null;
    for (const l of live) {
      if (l.status === "pending") counts.pending++;
      else if (l.status === "held") counts.held++;
      else if (l.status === "fired") {
        const ts = ticketsOf.get(l.id) ?? [];
        if (ts.length > 0 && ts.every((t) => t.bumpedAt != null)) counts.ready++;
        else counts.sent++;
        for (const t of ts) {
          const bumped = t.bumpedAt?.getTime();
          if (bumped != null && (lastBump == null || bumped > lastBump)) lastBump = bumped;
        }
        const at = l.firedAt?.getTime();
        if (at != null && (firstFired == null || at < firstFired)) firstFired = at;
      }
    }
    const state = courseState(counts);
    if (!state) continue;
    out.push({ ...course, state, fired_at: firstFired == null ? null : new Date(firstFired).toISOString(), ready_at: state === "ready" && lastBump != null ? new Date(lastBump).toISOString() : null, counts });
  }
  return out;
}

/** An unsent line of an order and the course it reads as (`presentedCourseNo`): null is no course. */
export type UnsentCourseLine = { line: typeof orderLines.$inferSelect; course: number | null };

/**
 * The order's own unsent lines (pending or held), in line order, each with the course it reads as. This is what a
 * course hold, release or send works on. A guest's QR round still waiting for staff is left out: its lines are stored
 * as held but are not part of the order, so no course action may move them or send them, unaccepted and unpriced, to
 * the kitchen. Call it under the order lock.
 */
export async function unsentCourseLines(order: { id: string; orderType: string }, names: string[]): Promise<UnsentCourseLine[]> {
  const [rows, waiting] = await Promise.all([
    db().select().from(orderLines).where(and(eq(orderLines.orderId, order.id), inArray(orderLines.status, ["pending", "held"]))).orderBy(asc(orderLines.sort), asc(orderLines.createdAt)),
    waitingLineIds(order.id),
  ]);
  return rows.filter((l) => !waiting.has(l.id)).map((line) => ({ line, course: presentedCourseNo(line.courseNo, names, order.orderType) }));
}

/**
 * The courses of an order that are held: each with at least one of the order's own unsent lines held (a guest's QR round
 * still waiting for staff is already left out by `unsentCourseLines`). An unsent line that enters one starts held with
 * it, so a plain send never takes it to the kitchen alone while the rest of its course waits: a line added by staff
 * (`lines.add`), one moved into it (`lines.update` with `course_no`) and a guest round's line accepted by staff. A guest's
 * round sent at once (hold orders off) goes out whole: no staff step would see a line kept back. An explicit `hold` in
 * the request wins. `except` leaves lines out of the count, such as the line being moved or the
 * round being taken. The register does not record why a line is held, so a line moved out of a held course keeps its
 * status: a line held by hand looks the same as one held with its course.
 */
export function heldCourseNos(unsent: UnsentCourseLine[], except: (u: UnsentCourseLine) => boolean = () => false): Set<number> {
  return new Set(unsent.flatMap((u) => (u.course != null && u.line.status === "held" && !except(u) ? [u.course] : [])));
}

/**
 * Each course's unsent lines of the order, counted (`pending` and `held` only), in course order: what `nextCourseNo` and
 * `courseHasUnsent` from @sail/shared decide on, so the register and the screens apply one rule. `asPending` says which
 * lines count as pending (by default those stored pending; `rounds.accept` counts the round's own lines too).
 */
export function unsentCounts(unsent: UnsentCourseLine[], asPending: (u: UnsentCourseLine) => boolean = (u) => u.line.status === "pending"): { course_no: number; counts: Pick<CourseCounts, "pending" | "held"> }[] {
  const by = new Map<number, { course_no: number; counts: { pending: number; held: number } }>();
  for (const u of unsent) {
    if (u.course == null) continue;
    const c = by.get(u.course) ?? { course_no: u.course, counts: { pending: 0, held: 0 } };
    if (asPending(u)) c.counts.pending++;
    else c.counts.held++;
    by.set(u.course, c);
  }
  return [...by.values()].sort((a, b) => a.course_no - b.course_no);
}

/** The course has something to send (`courseHasUnsent`): what `orders.fire {course_no}` checks before it sends. */
export const courseCanSend = (unsent: UnsentCourseLine[], courseNo: number) => unsentCounts(unsent).some((c) => c.course_no === courseNo && courseHasUnsent(c));

/**
 * What a send by course does, worked out from the order's unsent lines (`unsentCourseLines`):
 * - the course sent is `courseNo`, or with none given `nextCourseNo`: the lowest course with a pending line (by
 *   `asPending`). A course with only held lines is sent only when named, so a repeat of a send that names no course
 *   never sends the next, held course; with no pending course the course is null and only lines with no course go;
 * - it sends that course's lines, pending or held, and the pending lines with no course (a held line with no course
 *   stays held, as a plain send leaves it);
 * - with `holdLater`, it holds the pending lines of every later course; lines of an earlier course are left as they are.
 * A number beyond the list, or any number on an order that is not dine-in, reads as no course.
 */
export function coursePlan(unsent: UnsentCourseLine[], courseNo: number | null, holdLater: boolean, asPending?: (u: UnsentCourseLine) => boolean): { course: number | null; fire: UnsentCourseLine[]; hold: Map<number, UnsentCourseLine[]> } {
  const course = courseNo ?? nextCourseNo(unsentCounts(unsent, asPending));
  const fire = unsent.filter((u) => (u.course == null ? u.line.status === "pending" : u.course === course));
  const hold = new Map<number, UnsentCourseLine[]>();
  if (holdLater && course != null) {
    for (const u of unsent) if (u.course != null && u.course > course && u.line.status === "pending") hold.set(u.course, [...(hold.get(u.course) ?? []), u]);
  }
  return { course, fire, hold: new Map([...hold].sort(([a], [b]) => a - b)) };
}
