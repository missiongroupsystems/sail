/**
 * Courses: the shapes the register returns. A merchant lists up to six course names in serving order; course number N
 * is the Nth name, so a name is only a label for a position. With no names, courses are off and none of these fields is
 * present anywhere (not even empty): an order, a line and the menu read exactly as they did before courses existed.
 *
 * Read rules (the register applies them; clients display what it returns):
 * - A stored course number beyond the current list reads as no course (`course_no: null`) and is in no `courses[]`
 *   entry, so nothing sits in a group the list no longer has.
 * - Courses are for dine-in orders. On any other order type each line's `course_no` reads null and `courses` is empty;
 *   the stored numbers are kept, and show again if the order goes back to dine-in.
 * - Lines of a guest's QR round that staff have not accepted yet are not part of the order, so they are in no course
 *   and no count (their own `course_no` still shows on the line).
 */

/** One of the merchant's courses, as the compiled menu lists them (`menu.courses`). */
export type MenuCourse = { course_no: number; name: string };

/**
 * The live lines of one course on one order, by where they are. Lines, not quantities; voided lines are left out.
 * - `pending`: not sent and not held: the next Send fires them.
 * - `held`: not sent, held back.
 * - `sent`: sent to the kitchen and not ready: on a kitchen display ticket not yet bumped, or on no display ticket
 *   at all (printed only, say), which cannot be known to be ready.
 * - `ready`: sent, and every kitchen display ticket that carries the line is bumped.
 */
export type CourseCounts = { pending: number; held: number; sent: number; ready: number };

export const COURSE_STATES = ["unsent", "held", "sent", "ready"] as const;
/**
 * A course's state, from its counts, for a POS header:
 * - `unsent`: something is still to send (`pending > 0`), whatever else has happened.
 * - `held`: nothing to send and nothing sent yet: only held lines (`pending = 0`, `sent + ready = 0`, `held > 0`).
 * - `sent`: nothing to send, something sent, and some of it not ready (`pending = 0`, `sent > 0`).
 * - `ready`: nothing to send, something sent, and all of it ready (`pending = 0`, `sent = 0`, `ready > 0`).
 * A held remainder beside a sent part reads `sent` or `ready` with `counts.held > 0`.
 */
export type CourseState = (typeof COURSE_STATES)[number];

/** One entry of an order's `courses[]`: only courses with at least one counted line, in course order. */
export type OrderCourse = MenuCourse & {
  state: CourseState;
  /** When its first line was sent, or null. */
  fired_at: string | null;
  counts: CourseCounts;
};

/** The state for a course's counts (see `CourseState`). Null when the course has no counted line. */
export function courseState(c: CourseCounts): CourseState | null {
  if (c.pending > 0) return "unsent";
  if (c.sent + c.ready === 0) return c.held > 0 ? "held" : null;
  return c.sent > 0 ? "sent" : "ready";
}

/**
 * One of an order's courses still held, as a kitchen ticket hears of it (`held_courses` on a kitchen display ticket):
 * only the held lines that would route to that ticket's destination count, so a bar never hears of the kitchen's held
 * mains. `quantity` is the number of items held in that course there. The name is the course's current name; a sent
 * line's ticket keeps the name it was sent with instead.
 */
export type HeldCourse = MenuCourse & { quantity: number };
