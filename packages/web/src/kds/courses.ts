import type { KitchenTicket, KitchenTicketLine, OutletEvent } from "@/pos/api/types";

/** One course's lines on a ticket, under the name it was sent with; `course_no: null` is the lines with no course. */
export type CourseSection = { course_no: number | null; name: string | null; lines: KitchenTicketLine[] };

/**
 * A ticket's lines by the course they were sent with: the lines with no course first, then each course in course
 * order, each line keeping its place within its course. The heading is the line's own `course_name`, as it was sent,
 * never the menu's current name, so a renamed course or one past the current list still reads as the cook was sent it.
 * With courses off the lines carry no course fields and come back as one section with no course.
 */
export function courseSections(lines: readonly KitchenTicketLine[]): CourseSection[] {
  const byCourse = new Map<number | null, CourseSection>();
  for (const l of lines) {
    const no = l.course_no ?? null;
    let s = byCourse.get(no);
    if (!s) {
      s = { course_no: no, name: no == null ? null : (l.course_name ?? null), lines: [] };
      byCourse.set(no, s);
    }
    s.lines.push(l);
  }
  return [...byCourse.values()].sort((a, b) => (a.course_no ?? 0) - (b.course_no ?? 0));
}

/**
 * The tickets on the board that show their order's held courses. Every ticket of one order at one destination carries
 * the same `held_courses`, so it is shown once for each: on the open ticket with the highest round. A recalled ticket
 * (already done once) never shows it, nor does one with nothing left to make, and only the board shows it (not the
 * Done list or the tickets from earlier days): the caller asks only for the board's tickets.
 */
export function heldOwners(tickets: readonly KitchenTicket[], toClear: (t: KitchenTicket) => boolean): Set<string> {
  const best = new Map<string, KitchenTicket>();
  for (const t of tickets) {
    if (!t.held_courses?.length || t.status === "recalled" || toClear(t)) continue;
    const key = `${t.order_id}|${t.destination_id}`;
    const was = best.get(key);
    if (!was || t.round_no > was.round_no) best.set(key, t);
  }
  return new Set([...best.values()].map((t) => t.id));
}

/** "Mains 2 · Desserts 1": each held course's current name and how many items it holds. */
export function heldText(held: readonly { name: string; quantity: number }[]): string {
  return held.map((h) => `${h.name} ${h.quantity}`).join(" · ");
}

/** Order events that can change a ticket's `held_courses` without a `kitchen_ticket.*` event. */
const HELD_EVENTS = new Set(["course.held", "course.released", "order.fired", "order.type_changed"]);

/**
 * Whether a batch of outlet events changes the board. Tickets keep the order as it was sent, so ticket events and a
 * move (which changes the table) always do. Held courses are read live: while courses are on (`courses`), a course held
 * or released, a send, a change of order type, and any `line.*` or `round.*` of an order on the board change them, and
 * new course names (`menu.updated`) can turn them on or off, so that refetches whatever the board holds.
 */
export function boardChanged(events: readonly Pick<OutletEvent, "type" | "aggregate">[], board: { orderIds: ReadonlySet<string>; courses: boolean }): boolean {
  return events.some((e) => {
    if (e.type.startsWith("kitchen_ticket.") || e.type === "order.moved" || e.type === "menu.updated") return true;
    if (!board.courses || e.aggregate.kind !== "order" || !board.orderIds.has(e.aggregate.id)) return false;
    return HELD_EVENTS.has(e.type) || e.type.startsWith("line.") || e.type.startsWith("round.");
  });
}
