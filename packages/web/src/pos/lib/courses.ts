import { courseHasUnsent, nextCourseNo, type OrderCourse } from "@sail/shared";
import type { PillTone } from "@sail/ui";
import { ApiError } from "@/lib/api";

/**
 * Courses on the POS order sheet. The register works out every course's state and counts (`order.courses`); these
 * only decide how the sheet shows them and which request a tap sends. A merchant with no courses, and any order that
 * is not dine-in, gets none of this: the sheet is exactly as it was before courses existed.
 */

type Line = { id: string; status: string; course_no?: number | null; fire_round: number | null; sort: number; optimistic?: boolean };
type Order = { order_type: string; courses?: OrderCourse[]; lines: Line[] };

/** The order sheet groups lines by course: a dine-in order whose merchant has courses, with at least one course counted. */
export function showsCourses(order: Order): boolean {
  return order.order_type === "dine_in" && (order.courses?.length ?? 0) > 0;
}

export type CourseGroup<L> = { course: OrderCourse; lines: L[] };
export type CourseGroups<L> = {
  /** Lines with no course, first and under no header. */
  loose: L[];
  /** One group per course the register counts, in course order; a course with no line has none. */
  groups: CourseGroup<L>[];
  /** Lines taken off before they were sent, under Removed as today. */
  removed: L[];
};

/** Sent first (in the order they went), then held, then not sent, each in the order they were added. */
function byPlace(a: Line, b: Line): number {
  const rank = (l: Line) => (l.fire_round != null ? 0 : l.status === "held" ? 1 : 2);
  return rank(a) - rank(b) || (a.fire_round ?? 0) - (b.fire_round ?? 0) || a.sort - b.sort;
}

/**
 * The order's lines by course. A line of a guest's QR round still waiting for staff (`waiting`) is left out: it stays
 * in the round's Accept block. A line whose course has no entry (all its other lines voided, say) has no header to go
 * under, so it goes with the lines that have no course.
 */
export function groupByCourse<L extends Line>(order: { courses?: OrderCourse[]; lines: L[] }, waiting: ReadonlySet<string>): CourseGroups<L> {
  const courses = [...(order.courses ?? [])].sort((a, b) => a.course_no - b.course_no);
  const known = new Set(courses.map((c) => c.course_no));
  const loose: L[] = [];
  const removed: L[] = [];
  const of = new Map<number, L[]>();
  for (const l of order.lines) {
    if (waiting.has(l.id)) continue;
    if (l.status === "voided" && l.fire_round == null) {
      removed.push(l);
      continue;
    }
    const n = l.course_no ?? null;
    if (n != null && known.has(n)) (of.get(n) ?? of.set(n, []).get(n)!).push(l);
    else loose.push(l);
  }
  return { loose: loose.sort(byPlace), groups: courses.map((course) => ({ course, lines: (of.get(course.course_no) ?? []).sort(byPlace) })), removed };
}

export type CourseChip = { label: "Not sent" | "Held" | "Sent" | "Late" | "Ready"; tone: PillTone };

/** The header's state chip. `late` turns Sent into the alert-tone Late (see `lateCourseNos`). */
export function courseChip(course: Pick<OrderCourse, "state">, late = false): CourseChip {
  switch (course.state) {
    case "unsent":
      return { label: "Not sent", tone: "neutral" };
    case "held":
      return { label: "Held", tone: "neutral" };
    case "sent":
      return late ? { label: "Late", tone: "alert" } : { label: "Sent", tone: "sent" };
    case "ready":
      return { label: "Ready", tone: "paid" };
  }
}

/** "2 held" beside the chip of a course partly sent with a held remainder; null otherwise. */
export function heldRemainder(course: Pick<OrderCourse, "state" | "counts">): string | null {
  return (course.state === "sent" || course.state === "ready") && course.counts.held > 0 ? `${course.counts.held} held` : null;
}

export type CourseActions = { send: boolean; hold: boolean; release: boolean };

/** Send when it has something to send (pending or held); Hold when something is pending; Release when something is held. */
export function courseActions(course: Pick<OrderCourse, "counts">, closed = false): CourseActions {
  if (closed) return { send: false, hold: false, release: false };
  return { send: courseHasUnsent(course), hold: course.counts.pending > 0, release: course.counts.held > 0 };
}

/**
 * The dock's second way to send: the lowest course with something to send, sent with the lines that have no course,
 * every later course held. Offered only when more than one course has something to send. Null otherwise.
 */
export function sendFirstCourse(courses: readonly OrderCourse[]): OrderCourse | null {
  const unsent = courses.filter(courseHasUnsent).sort((a, b) => a.course_no - b.course_no);
  return unsent.length > 1 ? unsent[0]! : null;
}

/** "Send Starters, hold the rest". */
export const sendFirstLabel = (name: string) => `Send ${name}, hold the rest`;

/* ---- Requests -------------------------------------------------------------------------------------------------- */

/** `orders.fire` for one course: that course's pending and held lines, with the pending lines that have no course. */
export const fireCourseBody = (courseNo: number) => ({ course_no: courseNo });
/** `orders.fire` for one course, holding every later one. Always names the course, so the send never depends on another device. */
export const fireHoldLaterBody = (courseNo: number) => ({ course_no: courseNo, hold_later: true as const });
/** `rounds.accept` that sends the round's first course and holds the rest (the register picks the course: no course field). */
export const acceptHoldLaterBody = () => ({ hold_later: true as const });

/**
 * A guest round's accept with hold: offered when the round's own lines span more than one course. It names the course
 * the register will send: the lowest with a pending line on the order or a line of the round (`nextCourseNo`).
 */
export function acceptFirstCourse(order: { courses?: OrderCourse[]; lines: Line[] }, roundLineIds: readonly string[], names: ReadonlyMap<number, string>): { course_no: number; name: string } | null {
  const ids = new Set(roundLineIds);
  const roundLines = order.lines.filter((l) => ids.has(l.id) && l.status !== "voided");
  const roundCourses = new Set(roundLines.map((l) => l.course_no).filter((n): n is number => n != null && names.has(n)));
  if (roundCourses.size < 2) return null;
  const pending = new Map<number, number>();
  for (const c of order.courses ?? []) pending.set(c.course_no, c.counts.pending);
  for (const n of roundCourses) pending.set(n, (pending.get(n) ?? 0) + roundLines.filter((l) => l.course_no === n).length);
  const next = nextCourseNo([...pending].map(([course_no, n]) => ({ course_no, counts: { pending: n } })));
  return next != null && names.has(next) ? { course_no: next, name: names.get(next)! } : null;
}

/* ---- Refusals ------------------------------------------------------------------------------------------------- */

export type CourseRefusal =
  /** The send it asked for is done already (another device, or an earlier try that landed): drop it, read the order again. */
  | { kind: "done" }
  /** The course list or the order changed under it: drop it, read the menu and the order again, and say why in words. */
  | { kind: "stale"; text: string; remedy: string }
  /** The line went to the kitchen meanwhile: read the order again and say so. */
  | { kind: "line_sent"; text: string; remedy: string }
  /** A guest's QR order on this order waits for staff. */
  | { kind: "waiting_round"; text: string; remedy: string }
  /** Anything else: the register's own words, as today (a version conflict is handled before this). */
  | { kind: "other" };

const STALE: Record<string, { text: string; remedy: string }> = {
  courses_off: { text: "Courses are off now", remedy: "The order shows without them." },
  not_dine_in: { text: "This order is no longer dine-in", remedy: "Courses are for dine-in orders." },
  no_such_course: { text: "That course is no longer on the list", remedy: "Check the order's courses and try again." },
};

/** What a course request's refusal means for the screen and for a queued retry. */
export function courseRefusal(e: unknown): CourseRefusal {
  if (!(e instanceof ApiError)) return { kind: "other" };
  const reason = typeof e.details?.reason === "string" ? e.details.reason : null;
  if (e.status === 409 && e.code === "state_conflict" && reason === "nothing_to_send") return { kind: "done" };
  if (e.status === 400 && reason && STALE[reason]) return { kind: "stale", ...STALE[reason] };
  if (e.status === 409 && reason === "line_sent") return { kind: "line_sent", text: "That item was sent meanwhile", remedy: "A sent item keeps its course." };
  if (e.status === 409 && e.details?.waiting_round != null) return { kind: "waiting_round", text: "A QR order is waiting on this order", remedy: "Accept or reject it first." };
  return { kind: "other" };
}

/* ---- Late ----------------------------------------------------------------------------------------------------- */

type Ticket = { status: string; fired_at: string; lines: { order_line_id: string }[] };

/**
 * Lines on a kitchen display ticket still on the board (not bumped, not cancelled; a recalled ticket is back on it),
 * each with the time its oldest such ticket was sent.
 */
export function onOpenTicket(tickets: readonly Ticket[]): Map<string, number> {
  const since = new Map<string, number>();
  for (const t of tickets) {
    if (t.status === "ready" || t.status === "cancelled") continue;
    const at = Date.parse(t.fired_at);
    for (const l of t.lines) {
      const before = since.get(l.order_line_id);
      if (before === undefined || at < before) since.set(l.order_line_id, at);
    }
  }
  return since;
}

/**
 * Courses late in the kitchen: sent, not ready, with a sent line on a display ticket that has been on the board longer
 * than the kitchen's late minutes, by the register's clock (`registerNow`). It is the display's own rule for a ticket
 * (`kitchen_late_minutes`), so a course is late exactly when the kitchen sees one of its tickets late. A course whose
 * lines reached no display (printed only) never becomes ready, so it is never marked late. Ready clears it; a recall
 * puts the ticket back on the board with its first send time, so the course is late again if it is past the minutes.
 */
export function lateCourseNos(order: { courses?: OrderCourse[]; lines: Line[] }, openTicketLines: ReadonlyMap<string, number>, registerNow: number, lateMinutes: number): Set<number> {
  const late = new Set<number>();
  for (const c of order.courses ?? []) {
    if (c.state !== "sent") continue;
    const oldest = Math.min(...order.lines.filter((l) => l.course_no === c.course_no && l.status === "fired" && openTicketLines.has(l.id)).map((l) => openTicketLines.get(l.id)!));
    if (Number.isFinite(oldest) && registerNow - oldest >= lateMinutes * 60_000) late.add(c.course_no);
  }
  return late;
}

/** The register's clock, from a read that says when it was answered (`as_of`) and when this device got it. */
export function registerOffset(asOf: string | null | undefined, receivedAt: number): number {
  const at = asOf ? Date.parse(asOf) : NaN;
  return Number.isFinite(at) ? at - receivedAt : 0;
}

