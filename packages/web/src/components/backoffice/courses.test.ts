import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@/lib/api";
import { fieldsFor, FIELDS, mapCourseColumns } from "@/app/(backoffice)/menu/import/import-fields";
import { addCourse, courseItems, courseNamesError, courseNamesPatch, coursePick, courseRefusal, courseValue, defaultCoursePatch, inheritedCourseName, lineCourseName, NO_COURSE, removeLastCourse, renameCourse } from "./courses";

const NAMES = ["Starters", "Mains", "Desserts"];

test("the list adds up to six names, renames in place and removes only the last", () => {
  let list: string[] = [];
  for (let i = 0; i < 8; i++) list = addCourse(list);
  assert.equal(list.length, 6, "six at most");
  assert.deepEqual(renameCourse(NAMES, 1, "Mains course"), ["Starters", "Mains course", "Desserts"]);
  assert.deepEqual(removeLastCourse(NAMES), ["Starters", "Mains"]);
  assert.deepEqual(removeLastCourse([]), []);
  // The edits never change the list they were given.
  assert.deepEqual(NAMES, ["Starters", "Mains", "Desserts"]);
});

test("names are checked as the register checks them: filled, at most 30 characters, no two the same", () => {
  assert.equal(courseNamesError(NAMES), null);
  assert.equal(courseNamesError([]), null, "an empty list is courses off");
  assert.equal(courseNamesError(["Starters", " "]), "Name each course");
  assert.equal(courseNamesError(["x".repeat(31)]), "Keep each course name to 30 characters");
  assert.equal(courseNamesError(["Mains", " mains "]), "The course name mains is listed twice");
});

test("two names are the same in the merchant's language, as the importer matches them", () => {
  // In Turkish the capital of i is İ, so these two are one name; in English they are two.
  assert.equal(courseNamesError(["İçecek", "içecek"], "tr-TR"), "The course name içecek is listed twice");
  assert.equal(courseNamesError(["İçecek", "içecek"], "en-GB"), null);
});

test("agrees with the register on the Turkish pairs its own test uses (server test/courses-locale.test.ts)", () => {
  // The register: in tr-TR Izgara and ızgara are one name and Ince and ince are two; in en-GB the other way round.
  assert.equal(courseNamesError(["Çorba", "Izgara", "ızgara"], "tr-TR"), "The course name ızgara is listed twice");
  assert.equal(courseNamesError(["Ince", "ince"], "tr-TR"), null);
  assert.equal(courseNamesError(["Izgara", "ızgara"], "en-GB"), null);
  assert.equal(courseNamesError(["Ince", "ince"], "en-GB"), "The course name ince is listed twice");
});

test("the save sends the trimmed names only when they changed", () => {
  assert.deepEqual(courseNamesPatch(NAMES, [" Starters ", "Mains", "Desserts"]), {});
  assert.deepEqual(courseNamesPatch([], []), {}, "a merchant that never uses courses sends nothing new");
  assert.deepEqual(courseNamesPatch(NAMES, ["Starters", "Mains"]), { course_names: ["Starters", "Mains"] });
  assert.deepEqual(courseNamesPatch(NAMES, []), { course_names: [] });
});

test("the picker offers No course and the names; a stored default beyond the list reads as none", () => {
  assert.deepEqual(courseItems([]), [], "no names: no picker");
  assert.deepEqual(courseItems(NAMES), [{ id: NO_COURSE, label: "No course" }, { id: "1", label: "Starters" }, { id: "2", label: "Mains" }, { id: "3", label: "Desserts" }]);
  assert.equal(coursePick(2, NAMES), "2");
  assert.equal(coursePick(null, NAMES), NO_COURSE);
  assert.equal(coursePick(undefined, NAMES), NO_COURSE);
  assert.equal(coursePick(5, NAMES), NO_COURSE, "beyond the list");
  assert.equal(coursePick(2, []), NO_COURSE, "courses off");
});

test("a default course is sent only once its control was touched, then as the number or null", () => {
  // Untouched: nothing is sent, so the stored value stays, even one beyond the list.
  assert.deepEqual(defaultCoursePatch(undefined), {});
  // Touched: what was picked, even when it reads the same as what showed.
  assert.deepEqual(defaultCoursePatch("3"), { default_course_no: 3 });
  assert.deepEqual(defaultCoursePatch(NO_COURSE), { default_course_no: null });
});

test("the form holds a stored default as stored, so a stored 5 with three names can be cleared", () => {
  assert.equal(courseValue(5), "5");
  assert.equal(courseValue(2), "2");
  assert.equal(courseValue(null), NO_COURSE);
  assert.equal(courseValue(undefined), NO_COURSE);
});

test("a sub-section with no course of its own shows its parent's, while the parent's is in the list", () => {
  assert.equal(inheritedCourseName(NO_COURSE, "2", NAMES), "Mains");
  assert.equal(inheritedCourseName("5", "1", NAMES), "Starters", "its own is beyond the list, so the parent's counts");
  assert.equal(inheritedCourseName("3", "1", NAMES), null, "its own course");
  assert.equal(inheritedCourseName(NO_COURSE, NO_COURSE, NAMES), null);
  assert.equal(inheritedCourseName(NO_COURSE, "5", NAMES), null, "the parent's is beyond the list");
  assert.equal(inheritedCourseName(NO_COURSE, undefined, NAMES), null, "a top-level section");
});

test("the unset choice can be named for what it falls back to", () => {
  assert.deepEqual(courseItems(NAMES, "From its section")[0], { id: NO_COURSE, label: "From its section" });
});

test("an order's line shows its course only when the order carries courses", () => {
  const on = { courses: [{ course_no: 2, name: "Mains" }] };
  assert.equal(lineCourseName({}, { course_no: undefined }, NAMES), null, "courses off: the fields are absent");
  assert.equal(lineCourseName({ courses: [] }, { course_no: null }, NAMES), null, "a takeaway, or a line with no course");
  assert.equal(lineCourseName(on, { course_no: 2 }, NAMES), "Mains");
  // A voided line is in no course entry: the merchant's names name it.
  assert.equal(lineCourseName(on, { course_no: 1 }, NAMES), "Starters");
  assert.equal(lineCourseName(on, { course_no: 1 }, []), null);
});

test("a refusal of the course list is said beside the list in the register's words", () => {
  // As the register refuses a shorter list: a state conflict whose way out is to send or move the lines.
  const refused = new ApiError({ code: "state_conflict", message: "Course 3 (Desserts) is still on unsent lines of 2 open orders", remedy: "Send those lines or move them to course 2 or lower first, or keep course 3 in the list.", details: { allowed_transitions: ["send those lines", "move them to another course"], field: "course_names", reason: "course_in_use" } }, 409);
  assert.equal(courseRefusal(refused, true), refused);
  assert.equal(courseRefusal(refused, false), null, "a save that did not change the courses is not about them");
  assert.equal(courseRefusal(null, true), null);
  // The other shortening refusal: a course a QR order waiting for staff still uses. Placed by its field, not its words.
  const waiting = new ApiError({ code: "state_conflict", message: "Course 3 (Desserts) is on a QR order waiting for staff", remedy: "Accept or reject the waiting QR order first, or keep course 3 in the list.", details: { allowed_transitions: ["rounds.accept", "rounds.reject"], field: "course_names", reason: "course_on_waiting_round" } }, 409);
  assert.equal(courseRefusal(waiting, true), waiting);
  const named = new ApiError({ code: "validation", message: "The course name Mains is listed twice", details: { field: "course_names" } }, 400);
  assert.equal(courseRefusal(named, true), named);
  const other = new ApiError({ code: "validation", message: "Enter a label", details: { field: "tax_registration_label" } }, 400);
  assert.equal(courseRefusal(other, true), null, "a refusal that names another field stays at the foot");
});

test("only the register's course refusals are said beside the list; any other failure of the save stays at the foot", () => {
  const failed = new ApiError({ code: "internal", message: "The register replied with status 500", remedy: "Try again." }, 500);
  assert.equal(courseRefusal(failed, true), null, "a 500");
  const unreachable = new ApiError({ code: "network", message: "The register could not be reached", remedy: "Check the connection and try again." }, 0);
  assert.equal(courseRefusal(unreachable, true), null, "a network failure");
  const otherConflict = new ApiError({ code: "state_conflict", message: "The merchant was changed by someone else", details: { allowed_transitions: ["reload"] } }, 409);
  assert.equal(courseRefusal(otherConflict, true), null, "a conflict that is not the shorten refusal");
  const unnamed = new ApiError({ code: "validation", message: "Something is wrong" }, 400);
  assert.equal(courseRefusal(unnamed, true), null, "a refusal that names no field");
});

test("the products import offers the course column only while the merchant has course names", () => {
  assert.ok(!fieldsFor("products", false).some((f) => f.name === "course"));
  assert.equal(fieldsFor("products", false).length, FIELDS.products.length - 1);
  assert.ok(fieldsFor("products", true).some((f) => f.name === "course"));
  assert.deepEqual(fieldsFor("menus", false), FIELDS.menus);
});

test("course names arriving after a file was dropped map its course column, and nothing else", () => {
  const headers = ["name", "price", "Course"];
  const columns = { name: "name" };
  assert.deepEqual(mapCourseColumns("products", headers, columns), { name: "name", course: "Course" }, "price, left unmapped, stays so");
  const chosen = { name: "name", course: "price" };
  assert.equal(mapCourseColumns("products", headers, chosen), chosen, "a course column already mapped is kept, and nothing changes");
  assert.equal(mapCourseColumns("menus", ["name", "course"], columns), columns, "an entity without a course field is unchanged");
});
