import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@/lib/api";
import { fieldsFor, FIELDS } from "@/app/(backoffice)/menu/import/import-fields";
import { addCourse, courseItems, courseNamesError, courseNamesPatch, coursePick, courseRefusal, defaultCoursePatch, lineCourseName, moveCourse, NO_COURSE, removeLastCourse, renameCourse } from "./courses";

const NAMES = ["Starters", "Mains", "Desserts"];

test("the list adds up to six names, renames in place, moves within bounds and removes only the last", () => {
  let list: string[] = [];
  for (let i = 0; i < 8; i++) list = addCourse(list);
  assert.equal(list.length, 6, "six at most");
  assert.deepEqual(renameCourse(NAMES, 1, "Mains course"), ["Starters", "Mains course", "Desserts"]);
  assert.deepEqual(moveCourse(NAMES, 2, -1), ["Starters", "Desserts", "Mains"]);
  assert.deepEqual(moveCourse(NAMES, 0, -1), NAMES, "the first cannot move up");
  assert.deepEqual(moveCourse(NAMES, 2, 1), NAMES, "the last cannot move down");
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

test("a default sent back unchanged is left out, so a form saved as it was always saves", () => {
  // Unchanged: nothing is sent, so the stored value stays, even one beyond the list.
  assert.deepEqual(defaultCoursePatch(coursePick(5, NAMES), 5, NAMES), {});
  assert.deepEqual(defaultCoursePatch(coursePick(2, NAMES), 2, NAMES), {});
  assert.deepEqual(defaultCoursePatch(NO_COURSE, null, []), {}, "courses off: nothing new in the body");
  assert.deepEqual(defaultCoursePatch(NO_COURSE, undefined, NAMES), {}, "a new product with no course");
  // Changed: the number, or null for No course.
  assert.deepEqual(defaultCoursePatch("3", 2, NAMES), { default_course_no: 3 });
  assert.deepEqual(defaultCoursePatch(NO_COURSE, 2, NAMES), { default_course_no: null });
  assert.deepEqual(defaultCoursePatch("1", undefined, NAMES), { default_course_no: 1 });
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
  const refused = new ApiError({ code: "state_conflict", message: "Course 3 (Desserts) is still on unsent lines of 2 open orders", remedy: "Send those lines or move them to course 2 or lower first, or keep course 3 in the list." }, 409);
  assert.equal(courseRefusal(refused, true), refused);
  assert.equal(courseRefusal(refused, false), null, "a save that did not change the courses is not about them");
  assert.equal(courseRefusal(null, true), null);
  const named = new ApiError({ code: "validation", message: "The course name Mains is listed twice", details: { field: "course_names" } }, 400);
  assert.equal(courseRefusal(named, true), named);
  const other = new ApiError({ code: "validation", message: "Enter a label", details: { field: "tax_registration_label" } }, 400);
  assert.equal(courseRefusal(other, true), null, "a refusal that names another field stays at the foot");
});

test("the products import offers the course column only while the merchant has course names", () => {
  assert.ok(!fieldsFor("products", false).some((f) => f.name === "course"));
  assert.equal(fieldsFor("products", false).length, FIELDS.products.length - 1);
  assert.ok(fieldsFor("products", true).some((f) => f.name === "course"));
  assert.deepEqual(fieldsFor("menus", false), FIELDS.menus);
});
