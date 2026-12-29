import { button, buttons, choose, mount, options, press, type } from "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { useState } from "react";
import { CourseList, SectionCourseSelect } from "./CourseList";

/** The list as the merchant form holds it: each change goes through onChange and comes back as the new list. */
function Harness({ start, seen }: { start: string[]; seen: string[][] }) {
  const [names, setNames] = useState(start);
  return (
    <CourseList
      names={names}
      onChange={(next) => {
        seen.push(next);
        setNames(next);
      }}
      disabled={false}
    />
  );
}

test("Add, rename and Remove go through onChange, by position", async () => {
  const seen: string[][] = [];
  const view = await mount(<Harness start={["Starters", "Mains"]} seen={seen} />);
  await press(button("Add course", view.container));
  await type("Course 3", "Desserts", view.container);
  await type("Course 2", "Main courses", view.container);
  await press(button("Remove Desserts", view.container));
  assert.deepEqual(seen, [
    ["Starters", "Mains", ""],
    ["Starters", "Mains", "Desserts"],
    ["Starters", "Main courses", "Desserts"],
    ["Starters", "Main courses"],
  ]);
  await view.unmount();
});

test("an empty list says what a course is for; the line goes with the first course", async () => {
  const view = await mount(<Harness start={[]} seen={[]} />);
  assert.match(view.container.textContent!, /Courses let staff send a table's food in stages/);
  await press(button("Add course", view.container));
  assert.doesNotMatch(view.container.textContent!, /Courses let staff/);
  await view.unmount();
});

test("Add course puts the focus in the new, empty field", async () => {
  const view = await mount(<Harness start={["Starters", "Mains"]} seen={[]} />);
  await press(button("Add course", view.container));
  const focused = document.activeElement as HTMLInputElement | null;
  assert.equal(focused?.getAttribute("aria-label"), "Course 3");
  assert.equal(focused?.value, "");
  await view.unmount();
});

test("the list has no reordering: a course is its position; only the last row can be removed", async () => {
  const view = await mount(<Harness start={["Starters", "Mains", "Desserts"]} seen={[]} />);
  assert.deepEqual(buttons(view.container), ["Remove Desserts", "Add course"]);
  await view.unmount();
});

test("Add course is off at six", async () => {
  const view = await mount(<Harness start={["A", "B", "C", "D", "E", "F"]} seen={[]} />);
  assert.ok(button("Add course", view.container).disabled);
  await view.unmount();
});

test("a section's picker sends the course chosen, and No course for none", async () => {
  const picked: string[] = [];
  const view = await mount(<SectionCourseSelect sectionName="Soups" names={["Starters", "Mains"]} value="5" onChange={(k) => picked.push(k)} disabled={false} />);
  await choose(button("Course for Soups: No course"), "Mains");
  await choose(button("Course for Soups: No course"), "No course");
  assert.deepEqual(picked, ["2", "none"], "none is sent even though a stored 5 already showed as No course");
  await view.unmount();
});

test("a sub-section's unset choice says it follows the section, with that section's course beside it", async () => {
  const view = await mount(<SectionCourseSelect sectionName="Soups" names={["Starters", "Mains"]} value="none" inherited="Mains" onChange={() => {}} disabled={false} />);
  await press(button("Course for Soups: Same as section, Mains"));
  assert.deepEqual(options().map((o) => o.textContent), ["Same as sectionMains", "Starters", "Mains"]);
  await view.unmount();
});
