import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "@/lib/api";
import { CourseList, SectionCourseSelect } from "./CourseList";

const NAMES = ["Starters", "Mains", "Desserts"];
const render = (names: string[], extra: Partial<Parameters<typeof CourseList>[0]> = {}) => renderToStaticMarkup(<CourseList names={names} onChange={() => {}} disabled={false} {...extra} />);
const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? null;
const disabled = (tag: string | null) => !!tag && /\sdisabled=""/.test(tag);
const addButton = (html: string) => html.match(/<button[^>]*>(?:(?!<\/button>).)*Add course<\/button>/)?.[0] ?? null;

test("courses off: only Add course, no list", () => {
  const html = render([]);
  assert.ok(!html.includes("<ol"), html);
  assert.ok(addButton(html), html);
  assert.ok(!disabled(addButton(html)));
});

test("each name is a field in order; only the last can be removed", () => {
  const html = render(NAMES);
  assert.deepEqual([...html.matchAll(/<input[^>]*aria-label="(Course \d)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2]]), [["Course 1", "Starters"], ["Course 2", "Mains"], ["Course 3", "Desserts"]]);
  assert.equal(button(html, "Remove Starters"), null);
  assert.equal(button(html, "Remove Mains"), null);
  assert.ok(button(html, "Remove Desserts"));
});

test("six names: Add course is off", () => {
  assert.ok(disabled(addButton(render(["A", "B", "C", "D", "E", "F"]))));
  assert.ok(!disabled(addButton(render(["A", "B", "C", "D", "E"]))));
});

test("the register's refusal shows beside the list in its own words", () => {
  const refused = new ApiError({ code: "state_conflict", message: "Course 3 (Desserts) is still on unsent lines of 2 open orders", remedy: "Send those lines or move them to course 2 or lower first, or keep course 3 in the list." }, 409);
  const html = render(["Starters", "Mains"], { error: refused });
  assert.ok(html.includes('role="alert"'), html);
  assert.ok(html.includes("Course 3 (Desserts) is still on unsent lines of 2 open orders"), html);
  assert.ok(html.includes("keep course 3 in the list."), html);
  assert.ok(render(["Starters", ""], { invalid: "Name each course" }).includes(">Name each course<"));
});

test("a section's course picker shows only when the merchant has course names", () => {
  assert.equal(renderToStaticMarkup(<SectionCourseSelect sectionName="Soups" names={[]} value="none" onChange={() => {}} disabled={false} />), "");
  const html = renderToStaticMarkup(<SectionCourseSelect sectionName="Soups" names={NAMES} value="1" onChange={() => {}} disabled={false} />);
  assert.ok(html.includes("Course for Soups"), html);
  assert.ok(html.includes("Starters"), html);
});

test("a section's picker is named with its course, so a screen reader hears the value too", () => {
  const name = (sectionName: string, value: string, inherited?: string | null) => renderToStaticMarkup(<SectionCourseSelect sectionName={sectionName} names={NAMES} value={value} inherited={inherited} onChange={() => {}} disabled={false} />).match(/<button[^>]*aria-label="([^"]*)"/)?.[1];
  assert.equal(name("Hot", "1"), "Course for Hot: Starters", "its own");
  assert.equal(name("Rice", "none"), "Course for Rice: No course", "unset");
  assert.equal(name("Rice", "5"), "Course for Rice: No course", "a stored default beyond the list is none");
  assert.equal(name("Hot", "none", "Starters"), "Course for Hot: Same as section, Starters", "inherited");
  assert.equal(name("Hot", "2", "Starters"), "Course for Hot: Mains", "its own over the section's");
});

test("a section's picker reads its course in the normal ink, and unset in the muted ink", () => {
  const label = (value: string, inherited?: string | null) => renderToStaticMarkup(<SectionCourseSelect sectionName="Soups" names={NAMES} value={value} inherited={inherited} onChange={() => {}} disabled={false} />).match(/<button[^>]*>(<span[^>]*>[^<]*<\/span>)/)?.[1];
  assert.equal(label("2"), "<span>Mains</span>");
  assert.equal(label("none"), '<span class="text-ink-3">No course</span>');
  assert.equal(label("5"), '<span class="text-ink-3">No course</span>', "a stored default beyond the list is none");
  // A sub-section with none of its own takes its parent's, said as that course in the muted ink.
  assert.equal(label("none", "Starters"), '<span class="text-ink-3">Starters</span>');
  assert.equal(label("3", "Starters"), "<span>Desserts</span>");
});
