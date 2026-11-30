import type { HeldCourse, MenuCourse } from "@sail/shared";
import { tx } from "../db/client.js";
import { presentedCourseNo } from "./courses.js";

/**
 * Courses in the kitchen. A sent line's course is copied onto its kitchen ticket line and its print with the course's
 * name at that moment, so a rename later never changes a ticket under the cook. The order's held courses are read live,
 * for each ticket routed to its own destination (and, at print time, to each printer): a bar never hears of the
 * kitchen's held mains. Courses are dine-in only, and a stored number beyond the merchant's list is no course (the read
 * rules of `@sail/shared` courses). Nothing here touches money.
 */

/** The course a line is sent with: its number and the name it has now, or null (no course, not dine-in, beyond the list). */
export function sentCourse(courseNo: number | null, names: string[], orderType: string): MenuCourse | null {
  const n = presentedCourseNo(courseNo, names, orderType);
  return n == null ? null : { course_no: n, name: names[n - 1]! };
}

/** A held line as the held-courses reads need it: enough to route it and count it. */
export type HeldLine = { id: string; order_id: string; course_no: number; quantity: number; tags: string[]; source: string };

/**
 * Held lines that count as a held course: held, dine-in, with a number in the list, and not part of a guest's QR round
 * that staff have not accepted yet (those lines are held too, but are not part of the order).
 */
function heldWhere(orderIds: string[], courses: number) {
  const sql = tx();
  return sql`l.order_id = any(${sql.array(orderIds, 2950)}) and l.status = 'held' and o.order_type = 'dine_in'
    and l.course_no between 1 and ${courses}
    and not exists (select 1 from guest_rounds r where r.id = l.round_id and r.status = 'pending')`;
}

const heldJson = `json_build_object('id', l.id, 'order_id', l.order_id, 'course_no', l.course_no, 'quantity', l.quantity, 'tags', l.tags, 'source', l.source) order by l.course_no, l.sort, l.id`;

/** A display destination in the shape `routeLines` reads. */
export type DisplayTarget = { id: string; outletId: string; role: "kitchen"; archivedAt: null; stationId: null; includeTags: string[]; excludeTags: string[]; orderTypes: string[]; sources: string[]; isDefaultKitchen: boolean };

/**
 * For the kitchen tickets read, in one statement: the held lines of the given orders that count, and the live display
 * destinations of the given outlets (to route them by the same rules as a fire). Bounded by the orders on the board.
 */
export async function heldForBoard(orderIds: string[], outletIds: string[], courses: number): Promise<{ lines: HeldLine[]; destinations: DisplayTarget[] }> {
  if (orderIds.length === 0 || courses === 0) return { lines: [], destinations: [] };
  const sql = tx();
  const [row] = await sql<{ lines: HeldLine[]; destinations: DisplayTarget[] }[]>`
    select
      coalesce((select json_agg(${sql.unsafe(heldJson)}) from order_lines l join orders o on o.id = l.order_id where ${heldWhere(orderIds, courses)}), '[]'::json) as lines,
      coalesce((select json_agg(json_build_object('id', d.id, 'outletId', d.outlet_id, 'role', 'kitchen', 'archivedAt', null, 'stationId', null, 'includeTags', d.include_tags, 'excludeTags', d.exclude_tags, 'orderTypes', d.order_types, 'sources', d.sources, 'isDefaultKitchen', d.is_default))
        from display_destinations d where d.outlet_id = any(${sql.array(outletIds, 2950)}) and d.archived_at is null), '[]'::json) as destinations`;
  return row ?? { lines: [], destinations: [] };
}

/** For a fire, in one statement: the merchant's course names and the order's held lines that count. */
export async function courseContextForFire(merchantId: string, orderId: string): Promise<{ names: string[]; held: HeldLine[] }> {
  const sql = tx();
  const [row] = await sql<{ names: string[]; held: HeldLine[] }[]>`
    select s.course_names as names,
      coalesce((select json_agg(${sql.unsafe(heldJson)}) from order_lines l join orders o on o.id = l.order_id where ${heldWhere([orderId], 6)} and l.course_no <= cardinality(s.course_names)), '[]'::json) as held
    from merchant_settings s where s.merchant_id = ${merchantId}`;
  return row ?? { names: [], held: [] };
}

/** Held lines by course, in course order, with the current names: `quantity` is the number of items held in each. */
export function heldCourses(lines: Pick<HeldLine, "course_no" | "quantity">[], names: string[]): HeldCourse[] {
  const byCourse = new Map<number, number>();
  for (const l of lines) if (l.course_no >= 1 && l.course_no <= names.length) byCourse.set(l.course_no, (byCourse.get(l.course_no) ?? 0) + l.quantity);
  return [...byCourse.entries()].sort(([a], [b]) => a - b).map(([course_no, quantity]) => ({ course_no, name: names[course_no - 1]!, quantity }));
}
