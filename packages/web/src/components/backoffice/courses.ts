import { MAX_COURSES } from "@sail/shared";
import type { ApiError } from "@/lib/api";

/**
 * Courses in the back office. A merchant lists up to six names in serving order; course N is the Nth name, so the list
 * is edited by position: add at the end, rename in place, and remove only the last. There is no reordering: moving a
 * name would silently relabel every product and section default and every unsent line on that course. An empty list is
 * courses off.
 */

/** The picker's key for no course. */
export const NO_COURSE = "none";

export const addCourse = (list: string[]): string[] => (list.length >= MAX_COURSES ? list : [...list, ""]);
export const renameCourse = (list: string[], i: number, name: string): string[] => list.map((n, j) => (j === i ? name : n));
export const removeLastCourse = (list: string[]): string[] => list.slice(0, -1);

/**
 * The register's rules for the names, said before the save: each filled, at most 30 characters, no two the same. Two
 * names are the same in the merchant's language, as the importer matches a file's course to them.
 */
export function courseNamesError(list: string[], locale?: string): string | null {
  const trimmed = list.map((n) => n.trim());
  if (trimmed.some((n) => n === "")) return "Name each course";
  if (trimmed.some((n) => n.length > 30)) return "Keep each course name to 30 characters";
  const seen = new Set<string>();
  for (const n of trimmed) {
    const k = n.toLocaleLowerCase(locale);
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

/**
 * The register's refusal of a save that changed the list, to show beside the list: a list it would not take (the error
 * names `course_names`), or a shorter list while a course it drops is still on unsent lines (the state conflict whose way
 * out is to send or move those lines). Any other failure (a network failure, a 500, another field) is not about the
 * list and goes where the form's other errors go.
 */
export function courseRefusal(error: ApiError | null, sentNames: boolean): ApiError | null {
  if (!error || !sentNames) return null;
  if (error.details?.["field"] === "course_names") return error;
  const allowed = error.details?.["allowed_transitions"];
  return error.code === "state_conflict" && Array.isArray(allowed) && allowed.includes("move them to another course") ? error : null;
}

/**
 * The default course picker's choices: the unset choice (No course, or what it falls back to) and the names. None while
 * courses are off, so no picker shows.
 */
export function courseItems(names: string[], unset = "No course"): { id: string; label: string }[] {
  return names.length ? [{ id: NO_COURSE, label: unset }, ...names.map((name, i) => ({ id: String(i + 1), label: name }))] : [];
}

/** A stored default as a form holds it: as stored, even beyond the list (that shows as unset, and can still be cleared). */
export const courseValue = (stored: number | null | undefined): string => (stored == null ? NO_COURSE : String(stored));

/** The picker's choice for a stored default. One beyond the current list reads as no course, as the register reads it. */
export function coursePick(stored: number | null | undefined, names: string[]): string {
  return stored != null && stored >= 1 && stored <= names.length ? String(stored) : NO_COURSE;
}

/**
 * The default course for a product or section body. Left out while the control is untouched, so a form saved as it was
 * keeps the stored value (even one beyond the list) and never needs courses to be on. Once touched it is sent as
 * picked: the number, or null for none. Comparing the pick with what showed would lose a clear: a stored 5 with three
 * names shows as none, so picking none again would send nothing and the 5 would come back with a longer list.
 */
export function defaultCoursePatch(touchedPick: string | undefined): { default_course_no?: number | null } {
  if (touchedPick === undefined) return {};
  return { default_course_no: touchedPick === NO_COURSE ? null : Number(touchedPick) };
}

/**
 * The course a sub-section takes from its parent while it has none of its own in the list (the register's fallback),
 * by name; null when it has its own, or the parent has none.
 */
export function inheritedCourseName(ownPick: string, parentPick: string | undefined, names: string[]): string | null {
  const inList = (pick: string | undefined) => pick !== undefined && pick !== NO_COURSE && Number(pick) >= 1 && Number(pick) <= names.length;
  if (inList(ownPick) || !inList(parentPick)) return null;
  return names[Number(parentPick) - 1] ?? null;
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
