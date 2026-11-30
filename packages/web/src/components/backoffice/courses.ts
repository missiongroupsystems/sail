import { MAX_COURSES } from "@sail/shared";
import type { ApiError } from "@/lib/api";

/**
 * Courses in the back office. A merchant lists up to six names in serving order; course N is the Nth name, so the list
 * is edited by position: add at the end, rename in place, move, and remove only the last. An empty list is courses off.
 */

/** The picker's key for no course. */
export const NO_COURSE = "none";

export const addCourse = (list: string[]): string[] => (list.length >= MAX_COURSES ? list : [...list, ""]);
export const renameCourse = (list: string[], i: number, name: string): string[] => list.map((n, j) => (j === i ? name : n));
export const removeLastCourse = (list: string[]): string[] => list.slice(0, -1);
export function moveCourse(list: string[], i: number, d: -1 | 1): string[] {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** The register's rules for the names, said before the save: each filled, at most 30 characters, no two the same. */
export function courseNamesError(list: string[]): string | null {
  const trimmed = list.map((n) => n.trim());
  if (trimmed.some((n) => n === "")) return "Name each course";
  if (trimmed.some((n) => n.length > 30)) return "Keep each course name to 30 characters";
  const seen = new Set<string>();
  for (const n of trimmed) {
    const k = n.toLocaleLowerCase();
    if (seen.has(k)) return `The course name ${n} is listed twice`;
    seen.add(k);
  }
  return null;
}

/** The names for the settings patch, only when they changed: a save of other settings never carries the list. */
export function courseNamesPatch(stored: string[], edited: string[]): { course_names?: string[] } {
  const next = edited.map((n) => n.trim());
  return next.length === stored.length && next.every((n, i) => n === stored[i]) ? {} : { course_names: next };
}

/** The register's refusal of a save that changed the list (a course still in use, say), to show beside the list. */
export function courseRefusal(error: ApiError | null, sentNames: boolean): ApiError | null {
  if (!error || !sentNames) return null;
  const field = error.details?.["field"];
  return field === undefined || field === "course_names" ? error : null;
}

/** The default course picker's choices: No course and the names. None while courses are off, so no picker shows. */
export function courseItems(names: string[]): { id: string; label: string }[] {
  return names.length ? [{ id: NO_COURSE, label: "No course" }, ...names.map((name, i) => ({ id: String(i + 1), label: name }))] : [];
}

/** The picker's choice for a stored default. One beyond the current list reads as no course, as the register reads it. */
export function coursePick(stored: number | null | undefined, names: string[]): string {
  return stored != null && stored >= 1 && stored <= names.length ? String(stored) : NO_COURSE;
}

/**
 * The default course for a product or section body. Left out when the choice is what the form opened with, so a form
 * saved as it was keeps the stored value (even one beyond the list) and never needs courses to be on.
 */
export function defaultCoursePatch(pick: string, stored: number | null | undefined, names: string[]): { default_course_no?: number | null } {
  if (pick === coursePick(stored, names)) return {};
  return { default_course_no: pick === NO_COURSE ? null : Number(pick) };
}

/**
 * The course name to show beside an order's line. Only when the order carries courses (`courses` is absent while they
 * are off) and the register gave the line a course; the order's own entry names it, else the merchant's list (a voided
 * line is in no entry).
 */
export function lineCourseName(order: { courses?: { course_no: number; name: string }[] }, line: { course_no?: number | null }, names: string[]): string | null {
  if (!order.courses || line.course_no == null) return null;
  const n = line.course_no;
  return order.courses.find((c) => c.course_no === n)?.name ?? names[n - 1] ?? null;
}
