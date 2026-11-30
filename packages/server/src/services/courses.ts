import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { merchantSettings } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";

/**
 * Courses. A merchant lists course names in serving order; course number N is the Nth name. A merchant with no names
 * has courses off: no course is accepted, none is resolved and no read shows one. A line's course is a kitchen fact,
 * never a money fact: nothing here touches prices, bills, receipts or invoices.
 */

export type Course = { course_no: number; name: string };

export async function courseNamesFor(merchantId: string): Promise<string[]> {
  const [s] = await db().select({ names: merchantSettings.courseNames }).from(merchantSettings).where(eq(merchantSettings.merchantId, merchantId)).limit(1);
  if (!s) throw AppError.notFound("merchant settings", merchantId);
  return s.names;
}

export const coursesOf = (names: string[]): Course[] => names.map((name, i) => ({ course_no: i + 1, name }));

/** A course number the merchant's list has. Defaults left over from a longer list are ignored, never applied. */
export const inList = (n: number | null | undefined, names: string[]): n is number => n != null && n >= 1 && n <= names.length;

/** Refuse a course number a merchant cannot use: courses off, beyond its list, or (on a line) an order that is not dine-in. */
export function assertCourseNo(n: number, names: string[], field: string, orderType?: string) {
  if (names.length === 0) throw AppError.validation("Courses are off: this merchant has no course names", { remedy: `Add course names in the merchant settings first, or leave ${field} out.`, details: { field } });
  if (!inList(n, names)) throw AppError.validation(`There is no course ${n}: the courses are 1 to ${names.length} (${names.join(", ")})`, { remedy: `Choose a course from 1 to ${names.length}.`, details: { field, course_count: names.length } });
  if (orderType != null && orderType !== "dine_in") throw AppError.validation("Courses are for dine-in orders only", { remedy: `Leave ${field} out on a ${orderType.replace("_", "-")} order.`, details: { field } });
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
 * A product's default course on a menu: its own, else that of the first section (in menu order) that holds it and has
 * one, a sub-section falling back to its parent's. Only numbers in the merchant's list count.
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

/** Course names a merchant may save: at most six, each 1 to 30 characters after trimming, no two the same. */
export function validCourseNames(names: string[], max: number): string[] {
  const trimmed = names.map((n) => n.trim());
  if (trimmed.length > max) throw AppError.validation(`Too many courses: the most a merchant can have is ${max}`, { remedy: "Remove a course name.", details: { field: "course_names", max } });
  if (trimmed.some((n) => n.length === 0 || n.length > 30)) throw AppError.validation("Each course name needs 1 to 30 characters", { details: { field: "course_names" } });
  const seen = new Set<string>();
  for (const n of trimmed) {
    const k = n.toLocaleLowerCase();
    if (seen.has(k)) throw AppError.validation(`The course name ${n} is listed twice`, { remedy: "Give each course a different name.", details: { field: "course_names" } });
    seen.add(k);
  }
  return trimmed;
}

export type CourseState = "unsent" | "held" | "sent" | "ready";
export type SnapshotCourse = Course & { state: CourseState; fired_at: string | null };

/**
 * Each course on an order, worked out by the register so clients never derive it: unsent while any of its live lines
 * is unsent and not held; held while the rest of what is unsent is held; ready once every line is sent and every
 * kitchen ticket that carried them is bumped; sent otherwise. Courses with no live line are left out, and so are
 * line numbers no longer in the merchant's list. `fired_at` is when its first line was sent.
 */
export function orderCourses(lines: { id: string; courseNo: number | null; status: string; firedAt: Date | null }[], names: string[], tickets: { orderLineId: string; bumpedAt: Date | null; status: string }[]): SnapshotCourse[] {
  const out: SnapshotCourse[] = [];
  for (const course of coursesOf(names)) {
    const live = lines.filter((l) => l.courseNo === course.course_no && l.status !== "voided");
    if (!live.length) continue;
    const fired = live.filter((l) => l.status === "fired");
    const firstFired = fired.map((l) => l.firedAt!.getTime()).sort((a, b) => a - b)[0];
    let state: CourseState;
    if (live.some((l) => l.status === "pending")) state = "unsent";
    else if (live.some((l) => l.status === "held")) state = "held";
    else {
      const ids = new Set(fired.map((l) => l.id));
      const carried = tickets.filter((t) => ids.has(t.orderLineId) && t.status !== "cancelled");
      state = carried.length > 0 && carried.every((t) => t.bumpedAt != null) ? "ready" : "sent";
    }
    out.push({ ...course, state, fired_at: firstFired == null ? null : new Date(firstFired).toISOString() });
  }
  return out;
}
