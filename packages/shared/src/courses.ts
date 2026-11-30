import { z } from "zod";
import { MAX_COURSES } from "./domain.js";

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
 * - `pending`: not sent and not held: the next plain Send fires them.
 * - `held`: not sent, held back: a plain Send leaves them, and `orders.fire` with this `course_no` sends them.
 * - `sent`: sent to the kitchen and not ready: on a kitchen display ticket not yet bumped, or on no display ticket
 *   at all (printed only, say), which cannot be known to be ready.
 * - `ready`: sent, and every kitchen display ticket that carries the line is bumped.
 */
export type CourseCounts = { pending: number; held: number; sent: number; ready: number };

export const COURSE_STATES = ["unsent", "held", "sent", "ready"] as const;
/**
 * A course's state, from its counts, for a POS header:
 * - `unsent`: something is pending (`pending > 0`), whatever else has happened.
 * - `held`: nothing pending and nothing sent yet: only held lines (`pending = 0`, `sent + ready = 0`, `held > 0`). A
 *   plain Send leaves it, and so does a send by course that names no course; `orders.fire` with its `course_no` sends it.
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
 * The course has a line not yet sent, pending or held (`pending + held > 0`): a POS shows its Send button, and
 * `orders.fire` with its `course_no` sends something. When this is false, that send is refused with
 * `details.reason: "nothing_to_send"`.
 */
export function courseHasUnsent(c: { counts: Pick<CourseCounts, "pending" | "held"> }): boolean {
  return c.counts.pending + c.counts.held > 0;
}

/**
 * The course a send by course that names none sends next (`orders.fire` and `rounds.accept` with `hold_later` and no
 * `course_no`): the lowest course with a pending line. A course with only held lines is never next: it goes out only
 * when it is named. Null when no course has a pending line. The register decides with this same function.
 */
export function nextCourseNo(courses: readonly { course_no: number; counts: Pick<CourseCounts, "pending"> }[]): number | null {
  let next: number | null = null;
  for (const c of courses) if (c.counts.pending > 0 && (next == null || c.course_no < next)) next = c.course_no;
  return next;
}

/**
 * The course fields an order snapshot carries (`orders.get` and every order write's `data`). The OpenAPI document
 * types a mutation's `data` as an untyped record, so this fragment, not the generated schema, is the contract a screen
 * reads courses by. Both are absent while the merchant has no course names.
 */
export type OrderCoursesFields = { courses?: OrderCourse[]; lines: { course_no?: number | null }[] };

/** The course fields a compiled menu carries (`menu.get`): the list, and each product's default course. */
export type MenuCoursesFields = { courses?: MenuCourse[]; products: Record<string, { default_course_no?: number | null }> };

const CourseNo = z.number().int().min(1).max(MAX_COURSES);
const Count = z.number().int().min(0);
/** `MenuCourse` at run time, strict: a field the type does not have fails. */
export const MenuCourseSchema = z.strictObject({ course_no: CourseNo, name: z.string().min(1) });
/** `OrderCourse` at run time, strict, with its state checked against its counts. */
export const OrderCourseSchema = MenuCourseSchema.extend({
  state: z.enum(COURSE_STATES),
  fired_at: z.iso.datetime().nullable(),
  counts: z.strictObject({ pending: Count, held: Count, sent: Count, ready: Count }),
}).refine((c) => courseState(c.counts) === c.state, { message: "state does not match counts" });
/** The course fields of an order snapshot at run time (other fields pass through). */
export const OrderCoursesFieldsSchema = z.object({ courses: z.array(OrderCourseSchema).optional(), lines: z.array(z.object({ course_no: CourseNo.nullable().optional() })) });

// The schemas and the types say the same thing.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameMenu: Same<z.infer<typeof MenuCourseSchema>, MenuCourse> = true;
const sameOrder: Same<z.infer<typeof OrderCourseSchema>, OrderCourse> = true;
void sameMenu;
void sameOrder;

/**
 * One of an order's courses still held, as a kitchen ticket hears of it (`held_courses` on a kitchen display ticket):
 * only the held lines that would route to that ticket's destination count, so a bar never hears of the kitchen's held
 * mains. `quantity` is the number of items held in that course there. The name is the course's current name; a sent
 * line's ticket keeps the name it was sent with instead.
 */
export type HeldCourse = MenuCourse & { quantity: number };
