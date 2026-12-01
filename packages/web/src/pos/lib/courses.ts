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

/**
 * The order sheet groups lines by course: a dine-in order whose merchant has courses, with at least one course counted,
 * or with a line being added to a course of the menu's `names` (its header is made at once, see `groupByCourse`).
 */
export function showsCourses(order: Order, names?: ReadonlyMap<number, string>): boolean {
  if (order.order_type !== "dine_in") return false;
  return (order.courses?.length ?? 0) > 0 || order.lines.some((l) => provisional(l, names));
}

/** A line on its way to the register whose course the menu names: it shows under that course at once. */
const provisional = (l: Line, names?: ReadonlyMap<number, string>) => Boolean(l.optimistic && l.status !== "voided" && l.course_no != null && names?.has(l.course_no));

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
 * under, so it goes with the lines that have no course, except a line being added to a course of the menu's `names`:
 * its header is made for it there and then, with nothing to send yet, so the line never shows elsewhere and jumps.
 */
export function groupByCourse<L extends Line>(order: { courses?: OrderCourse[]; lines: L[] }, waiting: ReadonlySet<string>, names?: ReadonlyMap<number, string>): CourseGroups<L> {
  const courses = [...(order.courses ?? [])];
  const known = new Set(courses.map((c) => c.course_no));
  for (const l of order.lines) {
    if (!provisional(l, names) || known.has(l.course_no!)) continue;
    known.add(l.course_no!);
    courses.push({ course_no: l.course_no!, name: names!.get(l.course_no!)!, state: "unsent", fired_at: null, ready_at: null, counts: { pending: 0, held: 0, sent: 0, ready: 0 } });
  }
  courses.sort((a, b) => a.course_no - b.course_no);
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

/**
 * A line added to, or moved into, `courseNo` of a dine-in order starts held when that course already has a held line:
 * the register's rule (`heldCourseNos` on the server), so a line on its way shows held under its course, never as a new
 * line the dock would send alone. The counts leave out a guest round waiting for staff, as the register's do.
 */
export function joinsHeldCourse(order: { order_type: string; courses?: OrderCourse[] } | undefined, courseNo: number | null | undefined): boolean {
  if (!order || order.order_type !== "dine_in" || courseNo == null) return false;
  return (order.courses ?? []).some((c) => c.course_no === courseNo && c.counts.held > 0);
}

export type CourseChip = { label: "Not sent" | "Held" | "Sent" | "Late" | "Ready"; tone: PillTone };

/**
 * The header's state pill. `late` (see `lateCourseNos`) turns it into the alert-tone Late on a course with a line sent
 * and not ready, whatever else it holds: a course partly sent with a new line reads Not sent, and late, Late.
 */
export function courseChip(course: Pick<OrderCourse, "state" | "counts">, late = false): CourseChip {
  if (late && course.counts.sent > 0) return { label: "Late", tone: "alert" };
  switch (course.state) {
    case "unsent":
      return { label: "Not sent", tone: "neutral" };
    case "held":
      return { label: "Held", tone: "neutral" };
    case "sent":
      return { label: "Sent", tone: "sent" };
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

export type CourseMenuItem = { id: "hold-rest" | "hold" | "release"; label: string };

/**
 * The header's ⋯ menu, only what applies (empty: no menu button). "Send and hold the rest" sends this course and holds
 * every later one: offered on the first course with something to send, when a later course has something to send too.
 */
export function courseMenu(course: OrderCourse, courses: readonly OrderCourse[], closed = false): CourseMenuItem[] {
  const can = courseActions(course, closed);
  const items: CourseMenuItem[] = [];
  if (can.send) {
    const unsent = courses.filter(courseHasUnsent).sort((a, b) => a.course_no - b.course_no);
    if (unsent[0]?.course_no === course.course_no && unsent.length > 1) items.push({ id: "hold-rest", label: "Send and hold the rest" });
  }
  if (can.hold) items.push({ id: "hold", label: "Hold" });
  if (can.release) items.push({ id: "release", label: "Release" });
  return items;
}

/**
 * A line's own Held or "ready" mark under a course header: only where it says something the course's pill (`chip`)
 * does not. With no pill (a line with no course), the marks are as they are without courses.
 */
export function lineMark(line: { status: string }, ready: boolean, chip: CourseChip | null): { held: boolean; ready: boolean } {
  return { held: line.status === "held" && chip?.label !== "Held", ready: ready && chip?.label !== "Ready" };
}

/**
 * A guest round's waiting lines, by course with the course's name as a caption, when the round spans more than one
 * course (the lines with no course first, under none); otherwise one group with no caption.
 */
export function roundCourseCaptions<L extends { course_no?: number | null }>(lines: readonly L[], names: ReadonlyMap<number, string>): { caption: string | null; lines: L[] }[] {
  const nos = [...new Set(lines.map((l) => l.course_no ?? null).filter((n): n is number => n != null && names.has(n)))].sort((a, b) => a - b);
  if (nos.length < 2) return [{ caption: null, lines: [...lines] }];
  const none = lines.filter((l) => l.course_no == null || !names.has(l.course_no));
  return [...(none.length ? [{ caption: null, lines: none }] : []), ...nos.map((n) => ({ caption: names.get(n)!, lines: lines.filter((l) => l.course_no === n) }))];
}

/* ---- Requests -------------------------------------------------------------------------------------------------- */

/** `orders.fire` for one course: that course's pending and held lines, with the pending lines that have no course. */
export const fireCourseBody = (courseNo: number) => ({ course_no: courseNo });
/** `orders.fire` for one course, holding every later one. Always names the course, so the send never depends on another device. */
export const fireHoldLaterBody = (courseNo: number) => ({ course_no: courseNo, hold_later: true as const });
/** `rounds.accept` that sends the round's first course and holds the rest (the register picks the course: no course field). */
export const acceptHoldLaterBody = () => ({ hold_later: true as const });

/**
 * A guest round's accept with hold: offered when the round's own lines span more than one course. It names the course
 * the register will send: the lowest with a pending line on the order or a line of the round (`nextCourseNo`). A course
 * the order holds (a held line in its counts) is never it, even with a pending line: the round's lines there stay held.
 */
export function acceptFirstCourse(order: { courses?: OrderCourse[]; lines: Line[] }, roundLineIds: readonly string[], names: ReadonlyMap<number, string>): { course_no: number; name: string } | null {
  const ids = new Set(roundLineIds);
  const roundLines = order.lines.filter((l) => ids.has(l.id) && l.status !== "voided");
  const roundCourses = new Set(roundLines.map((l) => l.course_no).filter((n): n is number => n != null && names.has(n)));
  if (roundCourses.size < 2) return null;
  const pending = new Map<number, number>();
  const held = new Set<number>();
  for (const c of order.courses ?? []) {
    if (c.counts.held > 0) held.add(c.course_no);
    else pending.set(c.course_no, c.counts.pending);
  }
  // A course the order holds is never the round's next: its lines there join it, held, and none of them would go.
  for (const n of roundCourses) if (!held.has(n)) pending.set(n, (pending.get(n) ?? 0) + roundLines.filter((l) => l.course_no === n).length);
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

/** The POS's words for a line that is sent: a sent line's sheet says them, and so does a line change refused as sent. */
export const SENT_LINE = "A sent line cannot be changed. Lower the quantity to void part of it.";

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

export type CourseWriteStep =
  /** The reply was lost: the identical request again (same key, same version) once the station is online. */
  | { do: "replay" }
  /** The register is still working on the same key: wait a moment and ask again with the identical request. */
  | { do: "wait" }
  /** A send that names its course met a version conflict: safe to send again without a version, under a new key. */
  | { do: "unversioned" }
  /** A version conflict on a first tap: today's words (the order changed on another station). */
  | { do: "conflict" }
  /** The send is done already; `say` is the word for a first tap, none for a retry. */
  | { do: "done"; say: string | null }
  /** Dropped, said in words; the order is read again, and `read` names what else is. */
  | { do: "drop"; text: string; remedy: string; read: ("menu" | "rounds")[] }
  /** Anything else: the register's own words, in red. */
  | { do: "fail" };

const STILL_PROCESSING = /still being processed/;

/**
 * What a course write does next after `e`. `retry`: this is a replay of a request whose reply was lost (it may have
 * landed); `namedSend`: an `orders.fire` that names its course; `unversioned`: it already went without a version.
 */
export function courseWriteStep(e: unknown, at: { retry: boolean; namedSend: boolean; unversioned: boolean }): CourseWriteStep {
  if (e instanceof ApiError && e.status === 0 && e.code === "unavailable") return { do: "replay" };
  if (e instanceof ApiError && e.code === "version_conflict") {
    if (at.namedSend && !at.unversioned) return { do: "unversioned" };
    // Replayed with the version it was first sent with, its conflict may be this station's own queued write landing first.
    return at.retry ? { do: "drop", text: "The order changed while offline", remedy: "Check the course and try again.", read: [] } : { do: "conflict" };
  }
  if (e instanceof ApiError && e.status === 409 && e.code === "state_conflict" && STILL_PROCESSING.test(e.message)) return at.retry ? { do: "wait" } : { do: "fail" };
  const r = courseRefusal(e);
  switch (r.kind) {
    case "done":
      // Another device sent it, or this one's earlier try landed: nothing is wrong, so a retry says nothing.
      return { do: "done", say: at.retry ? null : "Already sent" };
    case "stale":
      return { do: "drop", text: r.text, remedy: r.remedy, read: ["menu"] };
    case "waiting_round":
      return { do: "drop", text: r.text, remedy: r.remedy, read: ["rounds"] };
    case "line_sent":
      return { do: "drop", text: r.text, remedy: r.remedy, read: [] };
    case "other":
      return { do: "fail" };
  }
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
 * Courses late in the kitchen: a line sent and not ready (`counts.sent > 0`, whatever else the course holds: a new line
 * added since makes it read "unsent", and it is still late), on a display ticket that has been on the board longer than
 * the kitchen's late minutes, by the register's clock (`registerNow`). It is the display's own rule for a ticket
 * (`kitchen_late_minutes`), but on another clock: the display judges its tickets on its own device's clock, the POS on
 * the register's. With both clocks right a course is late when the kitchen sees one of its tickets late; a display whose
 * clock is wrong can turn a ticket red at a different moment from the POS's Late. A course whose
 * lines reached no display (printed only) never becomes ready, so it is never marked late. Ready clears it; a recall
 * puts the ticket back on the board with its first send time, so the course is late again if it is past the minutes.
 */
export function lateCourseNos(order: { courses?: OrderCourse[]; lines: Line[] }, openTicketLines: ReadonlyMap<string, number>, registerNow: number, lateMinutes: number): Set<number> {
  const late = new Set<number>();
  for (const c of order.courses ?? []) {
    if (c.counts.sent === 0) continue;
    const oldest = Math.min(...order.lines.filter((l) => l.course_no === c.course_no && l.status === "fired" && openTicketLines.has(l.id)).map((l) => openTicketLines.get(l.id)!));
    if (Number.isFinite(oldest) && registerNow - oldest >= lateMinutes * 60_000) late.add(c.course_no);
  }
  return late;
}

/** The order sheet reads the order's open tickets for Late: only while a course has a line sent and not ready. */
export const readsLate = (order: { courses?: OrderCourse[] } | undefined) => Boolean(order?.courses?.some((c) => c.counts.sent > 0));

type BoardTicket = { order_id: string; table_name: string | null; status: string; fired_at: string; lines: { course_no?: number | null; course_name?: string | null; quantity: number; voided_quantity: number }[] };
export type LateTicketCourse = { order_id: string; table_name: string | null; course_no: number; course_name: string | null; since: number };

/**
 * The floor's late courses, from the outlet's open display tickets alone: a ticket still on the board (not bumped, not
 * cancelled) holds sent lines that are not ready, so a course with a line on one older than the late minutes is late.
 * Each course once, from its oldest open ticket, oldest first. The name is the one its ticket was sent with.
 */
export function lateTicketCourses(tickets: readonly BoardTicket[], registerNow: number, lateMinutes: number): LateTicketCourse[] {
  const found = new Map<string, LateTicketCourse>();
  for (const t of tickets) {
    if (t.status === "ready" || t.status === "cancelled") continue;
    const at = Date.parse(t.fired_at);
    for (const l of t.lines) {
      if (l.course_no == null || l.quantity <= l.voided_quantity) continue;
      const k = `${t.order_id}:${l.course_no}`;
      const before = found.get(k);
      if (!before || at < before.since) found.set(k, { order_id: t.order_id, table_name: t.table_name, course_no: l.course_no, course_name: l.course_name ?? before?.course_name ?? null, since: at });
    }
  }
  return [...found.values()].filter((c) => registerNow - c.since >= lateMinutes * 60_000).sort((a, b) => a.since - b.since || a.course_no - b.course_no);
}

/**
 * What a kitchen ticket event (a bump or recall: a course between sent and ready, with no new order version) reads
 * again besides the order's own tickets: the order, only when it has courses on screen (never a takeaway or a
 * `courses: []` order), and the floor's open tickets, only while the merchant has courses.
 */
export function ticketEventReads(cached: { courses?: OrderCourse[] } | undefined, coursesOn: boolean): { order: boolean; board: boolean } {
  return { order: (cached?.courses?.length ?? 0) > 0, board: coursesOn };
}

/** The register's clock, from a read that says when it was answered (`as_of`) and when this device got it. */
export function registerOffset(asOf: string | null | undefined, receivedAt: number): number {
  const at = asOf ? Date.parse(asOf) : NaN;
  return Number.isFinite(at) ? at - receivedAt : 0;
}

