import type { KitchenTicket, KitchenTicketLine, OutletEvent } from "@/pos/api/types";

/** One course's lines on a ticket, under the name it was sent with; `course_no: null` is the lines with no course. */
export type CourseSection = { course_no: number | null; name: string | null; lines: KitchenTicketLine[] };

/**
 * A ticket's lines by the course they were sent with: the lines with no course first, then each course in course
 * order, each line keeping its place within its course. The heading is the first `course_name` its lines carry, as sent,
 * never the menu's current name, so a renamed course or one past the current list still reads as the cook was sent it.
 * With courses off the lines carry no course fields and come back as one section with no course.
 */
export function courseSections(lines: readonly KitchenTicketLine[]): CourseSection[] {
  const byCourse = new Map<number | null, CourseSection>();
  for (const l of lines) {
    const no = l.course_no ?? null;
    let s = byCourse.get(no);
    if (!s) {
      s = { course_no: no, name: null, lines: [] };
      byCourse.set(no, s);
    }
    // The first name the course's lines carry: a first line sent with only its number does not make it "Course N".
    if (no != null && !s.name && l.course_name) s.name = l.course_name;
    s.lines.push(l);
  }
  return [...byCourse.values()].sort((a, b) => (a.course_no ?? 0) - (b.course_no ?? 0));
}

/**
 * The tickets on the board that show their order's held courses. Every ticket of one order at one destination carries
 * the same `held_courses`, so it is shown once for each: on the open ticket with the highest round that is not recalled,
 * or, when every open ticket of the order there is recalled, on the recalled one with the highest round, so the held
 * courses are never lost from the board. One with nothing left to make never shows it, and only the board shows it (not
 * the Done list or the tickets from earlier days): the caller asks only for the board's tickets.
 */
export function heldOwners(tickets: readonly KitchenTicket[], toClear: (t: KitchenTicket) => boolean): Set<string> {
  const best = new Map<string, KitchenTicket>();
  // A ticket not recalled outranks any recalled one; then the higher round wins.
  const rank = (t: KitchenTicket) => [t.status === "recalled" ? 0 : 1, t.round_no] as const;
  const above = (a: KitchenTicket, b: KitchenTicket) => {
    const [ra, rb] = [rank(a), rank(b)];
    return ra[0] !== rb[0] ? ra[0] > rb[0] : ra[1] > rb[1];
  };
  for (const t of tickets) {
    if (!t.held_courses?.length || toClear(t)) continue;
    const key = `${t.order_id}|${t.destination_id}`;
    const was = best.get(key);
    if (!was || above(t, was)) best.set(key, t);
  }
  return new Set([...best.values()].map((t) => t.id));
}

/** Courses are on for the board when any of its tickets carries `held_courses`, even an empty list; with courses off none does. */
export function coursesOn(tickets: readonly Pick<KitchenTicket, "held_courses">[]): boolean {
  return tickets.some((t) => t.held_courses !== undefined);
}

/** "Mains 2 · Desserts 1": each held course's current name and how many items it holds. */
export function heldText(held: readonly { name: string; quantity: number }[]): string {
  return held.map((h) => `${h.name} ${h.quantity}`).join(" · ");
}

/** Order events that can change a ticket's `held_courses` without a `kitchen_ticket.*` event. */
const HELD_EVENTS = new Set(["course.held", "course.released", "order.fired", "order.type_changed"]);

/**
 * How a batch of outlet events changes the board: `"now"`, `"soon"` or not at all (`null`). Tickets keep the order as it
 * was sent, so ticket events and a move (which changes the table) always do, at once, and new course names
 * (`menu.updated`) can turn courses on or off. Held courses are read live: while courses are on (`courses`), a course
 * held or released, a send, a change of order type and any `round.*` of an order on the board change them at once, and
 * any `line.*` of one (a line added with a hold adds a held course) changes them soon: a server building an order sends
 * a burst of them, and the board refetches once for the burst (boardRefresher). The most urgent event of a batch wins.
 */
export function boardChange(events: readonly Pick<OutletEvent, "type" | "aggregate">[], board: { orderIds: ReadonlySet<string>; courses: boolean }): "now" | "soon" | null {
  let change: "soon" | null = null;
  for (const e of events) {
    if (e.type.startsWith("kitchen_ticket.") || e.type === "order.moved" || e.type === "menu.updated") return "now";
    if (!board.courses || e.aggregate.kind !== "order" || !board.orderIds.has(e.aggregate.id)) continue;
    if (HELD_EVENTS.has(e.type) || e.type.startsWith("round.")) return "now";
    if (e.type.startsWith("line.")) change = "soon";
  }
  return change;
}

/** How long the board waits after the last of a burst of line events before it refetches. */
export const LINE_BURST_MS = 200;

/**
 * The board's refetch: `now()` at once, `soon()` once, `waitMs` after the last of a burst of calls (a trailing
 * debounce). A refetch at once covers a refetch waiting, so it cancels it; `stop()` cancels it when the board goes.
 */
export function boardRefresher(refresh: () => void, waitMs = LINE_BURST_MS): { now: () => void; soon: () => void; stop: () => void } {
  let waiting: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (waiting != null) clearTimeout(waiting);
    waiting = null;
  };
  return {
    now: () => {
      stop();
      refresh();
    },
    soon: () => {
      stop();
      waiting = setTimeout(() => {
        waiting = null;
        refresh();
      }, waitMs);
    },
    stop,
  };
}
