import "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MenuSection } from "@/lib/api/types";
import { toDraft, toInput, withCourse } from "./MenusView";

const section = (id: string, default_course_no: number | null, parent_id: string | null = null) => ({ id, name: id, parent_id, sort: 0, items: [], default_course_no }) as unknown as MenuSection;

test("a section's default course is left out of the save until its picker is touched", () => {
  const drafts = toDraft([section("Soups", 5), section("Noodles", 2), section("Broth", null, "Soups")], "en-GB");
  for (const s of toInput(drafts)) assert.ok(!("default_course_no" in s), `${s.name} was sent without a touch`);
});

test("a stored 5 with three names, picked Mains then No course, sends null", () => {
  let drafts = toDraft([section("Soups", 5), section("Noodles", 2)], "en-GB");
  drafts = withCourse(drafts, "Soups", "2");
  drafts = withCourse(drafts, "Soups", "none");
  const sent = toInput(drafts);
  const soups = sent.find((s) => s.name === "Soups");
  const noodles = sent.find((s) => s.name === "Noodles");
  assert.equal(soups!.default_course_no, null);
  assert.ok(!("default_course_no" in noodles!), "the untouched section keeps what it has");
  // A sub-section picked explicitly is sent the same way.
  assert.equal(toInput(withCourse(toDraft([section("Soups", null), section("Broth", 4, "Soups")], "en-GB"), "Broth", "1")).find((s) => s.name === "Broth")!.default_course_no, 1);
});
